// Runs the models off the page's main thread so the page never freezes.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { refillPiano, transcribe } from './transcribe.js';
import { separate } from './separate.js';
import { fetchModel, saveModel } from './models.js';
import { drop } from './dsp.js';
import { toVoice } from './listen.js';

const here = new URL('../', import.meta.url).href;
// The end of the published splitter, where all its weights are.
const SPLITTER = { url: 'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx', mb: 55, from: 81355445 };
// Browsers keep these files for good, so give one that changes a new ?v=
// lean: what phones run on the processor. The same results in far less memory (see tools/lean_splitter.py and lean_beats.py), but up to 20% slower.
const MODELS = {
  beats: { url: here + 'models/beats.onnx', mb: 83, lean: { url: here + 'models/beats-lean.onnx', mb: 2, weights: { url: here + 'models/beats.onnx', mb: 83 } } },
  pitch: { url: here + 'models/pitch.onnx', mb: 0.3 },
  piano: { url: here + 'models/piano.onnx', mb: 30, gpu: true, check: true, lean: { url: here + 'models/piano.onnx', mb: 30 } },
  'piano-heads': { url: here + 'models/piano-heads.onnx', mb: 2 },
  drums: { url: here + 'models/drums.onnx', mb: 1 },
  // the steps are ours (see tools/slim_splitter.py), the weights are read from the published file
  splitter: { url: here + 'models/splitter.onnx?v=2', mb: 1, gpu: true, weights: SPLITTER, lean: { url: here + 'models/splitter-lean.onnx', mb: 1, weights: SPLITTER } },
};
ort.env.wasm.wasmPaths = here + 'vendor/ort/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.max(1, navigator.hardwareConcurrency - 1)) : 1;
ort.env.logLevel = 'error';

// The page shows four steps: 1 splitting, 2 notes, 3 beat and key, 4 writing (which the page does itself).
let step = 1;
const say = (stage, value) => postMessage({ type: 'progress', step, stage, value });
const report = (now, stage, value) => { step = now; say(stage, value); };

const sessions = {};
let gpuWorks = true, lean = false;
const warm = new Set();
async function graphicsCard() {
  const card = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  return card && !(card.info?.isFallbackAdapter ?? card.isFallbackAdapter); // a pretend one is slower than the processor
}

/** Starts a model. The library has its own copy of the files afterwards, so ours can go. */
async function start(lib, m, options) {
  const data = await fetchModel(m, say), weights = m.weights && await fetchModel(m.weights, say);
  say('Starting up', null);
  const s = await lib.InferenceSession.create(data, { ...options, ...(weights && { externalData: [{ path: 'weights', data: weights }] }) });
  drop(data, ...(weights ? [weights] : []));
  return { lib, s };
}

async function session(name, allowGpu = true) {
  const m = MODELS[name];
  if (m.gpu && allowGpu && gpuWorks && (await graphicsCard())) {
    try {
      const gpu = await import('../vendor/ort/ort.webgpu.min.mjs');
      gpu.env.wasm.wasmPaths = here + 'vendor/ort/';
      gpu.env.wasm.numThreads = 1;
      gpu.env.webgpu.powerPreference = 'high-performance';
      gpu.env.logLevel = 'error';
      return await start(gpu, m, { executionProviders: ['webgpu'] });
    } catch (e) { console.warn('The graphics card cannot be used, so the processor does the work', e); }
  }
  // the library rewrites models to make them faster, which takes hundreds of MB more
  if (lean && m.lean) return start(ort, m.lean, { executionProviders: ['wasm'], graphOptimizationLevel: 'disabled' });
  return start(ort, m, { executionProviders: ['wasm'] });
}

/** From the graphics card to the processor. False if it was on the processor already. */
async function toProcessor(name) {
  const now = await sessions[name];
  if (!now) return true; // on its way there
  if (now.lib === ort) return false;
  gpuWorks = false;
  sessions[name] = null;
  now.s.release().catch(() => {});
  return true;
}

const inputs = (lib, feeds) => Object.fromEntries(Object.entries(feeds).map(([k, [data, dims]]) => [k, new lib.Tensor('float32', data, dims)]));
const close = (a, b) => {
  let off = 0, level = 0;
  for (let i = 0; i < b.length; i++) { off += (a[i] - b[i]) ** 2; level += b[i] ** 2; }
  return off <= 1e-3 * level; // about 3%; also false when a value is not a number
};

async function run(name, feeds) {
  const { lib, s } = await (sessions[name] ??= session(name)), plain = {};
  const began = performance.now();
  try {
    for (const [k, t] of Object.entries(await s.run(inputs(lib, feeds)))) plain[k] = t.data;
    // the first run also prepares the card; after that, a slow card is worse than the processor
    const took = (performance.now() - began) / 1000;
    if (lib === ort) return plain;
    if (took > (warm.has(name) ? 10 : 60)) await toProcessor(name);
    else if (MODELS[name].check && !warm.has(name)) { // compare the first results with the processor's
      const { s: careful } = await session(name, false), right = await careful.run(inputs(ort, feeds));
      if (Object.keys(plain).every((k) => close(plain[k], right[k].data))) await careful.release();
      else {
        await toProcessor(name);
        sessions[name] = { lib: ort, s: careful };
        for (const k of Object.keys(plain)) plain[k] = right[k].data;
      }
    }
    warm.add(name);
  } catch (e) {
    if (!(await toProcessor(name))) throw e;
    console.warn('The graphics card gave up, so the processor takes over', e);
    return run(name, feeds);
  }
  return plain;
}
const engine = async (name) => ((await sessions[name])?.lib === ort ? 'processor' : 'graphics card');
async function free(name) {
  const s = await sessions[name];
  delete sessions[name];
  await s?.s.release();
}

const buffers = (...arrays) => arrays.filter(Boolean).map((c) => c.buffer);

/** stem: the instrument alone. harmony, vocals: what else a guitar or piano part needs. voice: for the lyrics, if someone asks for them later. */
async function split(mix, instrument) {
  const groups = [[instrument]];
  if (instrument !== 'drums') groups.push({ names: ['bass', 'other', 'guitar', 'piano'], mono: true });
  if (instrument === 'piano') groups.push({ names: ['other'], mono: true }, { names: ['guitar'], mono: true });
  const wanted = [...groups, { names: ['vocals'], mono: true }];
  let first = null; // the time left is measured from the first finished piece, not from the download
  const parts = await separate(mix, wanted, run, async (p) => {
    const using = await engine('splitter');
    first ??= { at: performance.now(), p };
    const left = p > first.p ? ((performance.now() - first.at) / 1000) * ((1 - p) / (p - first.p)) : null;
    report(1, `Splitting the song into instruments, using your ${using}${left ? ` (about ${left > 90 ? `${Math.round(left / 60)} min` : `${Math.ceil(left)} s`} left)` : ''}`, p);
  }, () => toProcessor('splitter'));
  await free('splitter');
  const sung = parts.pop(), voice = toVoice(sung);
  let vocals = null;
  if (instrument === 'guitar') [vocals] = sung; else drop(sung[0]); // the tune of a guitar arrangement
  const [stem, harmony = null] = parts;
  if (instrument === 'piano') {
    refillPiano(stem, parts[2][0], parts[3][0]);
    drop(parts[2][0], parts[3][0]);
  }
  return { stem, harmony, vocals, voice };
}

// parts: what split() gave an earlier worker
onmessage = async ({ data: { mix, instrument, full, apple, small, parts } }) => {
  // On iPhones and iPads the graphics card version of ONNX Runtime takes gigabytes just to start, and the page gets closed
  // (https://bugs.webkit.org/show_bug.cgi?id=304810).
  if (apple) gpuWorks = false;
  lean = small;
  try {
    step = full ? 1 : 2;
    if (lean && !parts) await saveModel(MODELS.beats.lean.weights, say);
    if (full && !parts) {
      parts = await split(mix, instrument);
      // Memory the splitter used only comes back when its worker closes, so on phones a new one does the rest.
      if (lean) return postMessage({ type: 'split', parts }, buffers(...parts.stem, ...(parts.harmony ?? []), parts.vocals, parts.voice));
    }
    const { stem = null, harmony = null, vocals = null, voice = null } = parts ?? {};
    const windows = instrument === 'piano' ? new Float32Array(await (await fetch(here + 'models/piano-windows.f32')).arrayBuffer()) : null;
    const result = await transcribe({ mix, stem, harmony, vocals, instrument, windows }, run, report);
    // the stem goes along so the page can play it on its own
    postMessage({ type: 'done', result, stem, voice }, buffers(...(stem ?? []), voice));
  } catch (e) {
    console.error(e);
    postMessage({ type: 'error', message: e?.message ?? String(e) });
  }
};
