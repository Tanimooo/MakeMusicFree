// Runs the models off the page's main thread so the page never freezes.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { refillPiano, transcribe } from './transcribe.js';
import { separate } from './separate.js';
import { findAlone } from './guitarsplit.js';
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
  chords: { url: here + 'models/chords.onnx', mb: 12.5, lean: { url: here + 'models/chords.onnx', mb: 12.5 } }, // see tools/chord_net.py
  'guitar-tabs': { url: here + 'models/guitar-tabs.onnx', mb: 21 },
  piano: { url: here + 'models/piano.onnx', mb: 30, gpu: true, check: true, lean: { url: here + 'models/piano.onnx', mb: 30 } },
  'piano-heads': { url: here + 'models/piano-heads.onnx', mb: 2 },
  drums: { url: here + 'models/drums.onnx', mb: 1 },
  // the steps are ours (see tools/slim_splitter.py), the weights are read from the published file
  splitter: { url: here + 'models/splitter.onnx?v=2', mb: 1, gpu: true, weights: SPLITTER, lean: { url: here + 'models/splitter-lean.onnx', mb: 1, weights: SPLITTER } },
  'guitar-splitter': { url: here + 'models/guitar-splitter.onnx', mb: 27, gpu: true, check: true }, // see tools/guitar_splitter.py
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

/** wanted: the names of the outputs to work out, if not all of them. */
async function run(name, feeds, wanted) {
  if (name === 'beats') await free('guitar-tabs'); // done with it, and phones need the room
  const { lib, s } = await (sessions[name] ??= session(name)), plain = {};
  const began = performance.now();
  try {
    for (const [k, t] of Object.entries(await s.run(inputs(lib, feeds), ...(wanted ? [wanted] : [])))) plain[k] = t.data;
    // the first run also prepares the card; after that, a slow card is worse than the processor
    const took = (performance.now() - began) / 1000;
    if (lib === ort) return plain;
    if (took > (warm.has(name) ? 10 : 60)) await toProcessor(name);
    else if (MODELS[name].check && !warm.has(name)) { // compare the first results with the processor's
      const { s: careful } = await session(name, false), right = await careful.run(inputs(ort, feeds), ...(wanted ? [wanted] : []));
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
    return run(name, feeds, wanted);
  }
  return plain;
}
const engine = async (name) => ((await sessions[name])?.lib === ort ? 'processor' : 'graphics card');
async function free(name) {
  const s = await sessions[name];
  delete sessions[name];
  await s?.s.release();
}

const timeLeft = (s) => `about ${s > 90 ? `${Math.round(s / 60)} min` : `${Math.ceil(s)} s`} left`;
const PATIENCE = 150; // seconds

/**
 * The guitar or piano alone, from a splitter that is better at just those. It is slow without a graphics card, so when it
 * would take more than PATIENCE it gives up (null), unless the person chose to wait.
 */
async function listenAgain(mix, instrument, patient) {
  const name = 'guitar-splitter';
  try {
    await (sessions[name] ??= session(name));
    let at = performance.now(), pieces = 0;
    return await findAlone(mix, instrument, run, async (p) => {
      const now = performance.now(), left = (((now - at) / 1000) * ++pieces * (1 - p)) / p, using = await engine(name);
      at = now;
      if (using === 'processor' && !patient && left > PATIENCE) return false;
      report(1, `Listening again for just the ${instrument}, using your ${using} (${timeLeft(left)})`, p);
      return true;
    });
  } catch (e) {
    console.warn('The second splitter did not work, so the first one has to do', e); // no connection, or too little memory
    return null;
  } finally { await free(name).catch(() => {}); }
}

onmessage = async ({ data: { mix, instrument, full, patient, apple, small } }) => {
  // On iPhones and iPads the graphics card version of ONNX Runtime takes gigabytes just to start, and the page gets closed
  // (https://bugs.webkit.org/show_bug.cgi?id=304810).
  if (apple) gpuWorks = false;
  lean = small;
  try {
    let rushed = false, stem = null, harmony = null, vocals = null, pianoShare = null, voice = null; // voice is for the lyrics, if someone asks for them later
    step = full ? 1 : 2;
    if (lean) await saveModel(MODELS.beats.lean.weights, say);
    if (full) {
      const groups = [[instrument]];
      if (instrument !== 'drums') groups.push({ names: ['bass', 'other', 'guitar', 'piano'], mono: true });
      if (instrument === 'piano') groups.push({ names: ['other'], mono: true }, { names: ['guitar'], mono: true });
      // how much of the song is piano; the splitter often takes a piano for a guitar, so the two count together
      if (instrument === 'guitar') groups.push({ names: ['guitar', 'piano'], power: true }, { names: ['guitar', 'piano', 'other'], power: true });
      const wanted = [...groups, { names: ['vocals'], mono: true }];
      let first = null; // the time left is measured from the first finished piece, not from the download
      const split = await separate(mix, wanted, run, async (p) => {
        const using = await engine('splitter');
        first ??= { at: performance.now(), p };
        const left = p > first.p ? ((performance.now() - first.at) / 1000) * ((1 - p) / (p - first.p)) : null;
        report(1, `Splitting the song into instruments, using your ${using}${left ? ` (${timeLeft(left)})` : ''}`, p);
      }, () => toProcessor('splitter'));
      await free('splitter');
      const sung = split.pop();
      voice = toVoice(sung);
      if (instrument === 'guitar') [vocals] = sung; else drop(sung[0]); // the tune of a guitar arrangement
      [stem, harmony = null] = split;
      if (instrument === 'guitar') pianoShare = split[2] / (split[3] || 1);
      if (instrument === 'piano') {
        refillPiano(stem, split[2][0], split[3][0]);
        drop(split[2][0], split[3][0]);
      }
      const better = instrument === 'drums' || lean ? null : await listenAgain(mix, instrument, patient); // too much for a phone
      if (better) { drop(...stem); stem = better; } else rushed = instrument !== 'drums' && !lean && !patient;
    }
    const windows = async () => new Float32Array(await (await fetch(here + 'models/piano-windows.f32')).arrayBuffer());
    const result = await transcribe({ mix, stem, harmony, vocals, instrument, windows, pianoShare, lean }, run, report);
    // the stem goes along so the page can play it on its own
    postMessage({ type: 'done', result: { ...result, rushed }, stem, voice }, [...(stem ?? []), ...(voice ? [voice] : [])].map((c) => c.buffer));
  } catch (e) {
    console.error(e);
    postMessage({ type: 'error', message: e?.message ?? String(e) });
  }
};
