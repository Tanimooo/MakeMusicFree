// Runs the models off the page's main thread so the page never freezes.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { transcribe } from './transcribe.js';
import { separate } from './separate.js';
import { fetchModel } from './models.js';
import { toVoice } from './listen.js';

const here = new URL('../', import.meta.url).href;
const MODELS = {
  beats: { url: here + 'models/beats.onnx', mb: 83 },
  pitch: { url: here + 'models/pitch.onnx', mb: 0.3 },
  piano: { url: here + 'models/piano.onnx', mb: 30 },
  'piano-heads': { url: here + 'models/piano-heads.onnx', mb: 2 },
  drums: { url: here + 'models/drums.onnx', mb: 1 },
  // the steps are ours (see tools/slim_splitter.py), the weights are read from the published file
  splitter: { url: here + 'models/splitter.onnx', mb: 1, gpu: true,
    weights: { url: 'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx', mb: 136 } },
};
ort.env.wasm.wasmPaths = here + 'vendor/ort/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.max(1, navigator.hardwareConcurrency - 1)) : 1;
ort.env.logLevel = 'error';

// The page shows four steps: 1 splitting, 2 notes, 3 beat and key, 4 writing (which the page does itself).
let step = 1;
const say = (stage, value) => postMessage({ type: 'progress', step, stage, value });
const report = (now, stage, value) => { step = now; say(stage, value); };

const sessions = {};
let gpuWorks = true, warm = false;
async function graphicsCard() {
  const card = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  return card && !(card.info?.isFallbackAdapter ?? card.isFallbackAdapter); // a pretend one is slower than the processor
}

async function session(name) {
  const m = MODELS[name], data = await fetchModel(m, say);
  const options = m.weights ? { externalData: [{ path: 'weights', data: await fetchModel(m.weights, say) }] } : {};
  say('Starting up', null);
  if (m.gpu && gpuWorks && (await graphicsCard())) {
    try {
      const gpu = await import('../vendor/ort/ort.webgpu.min.mjs');
      gpu.env.wasm.wasmPaths = here + 'vendor/ort/';
      gpu.env.wasm.numThreads = 1;
      gpu.env.webgpu.powerPreference = 'high-performance';
      gpu.env.logLevel = 'error';
      return { lib: gpu, s: await gpu.InferenceSession.create(data, { ...options, executionProviders: ['webgpu'] }) };
    } catch (e) { console.warn('The graphics card cannot be used, so the processor does the work', e); }
  }
  return { lib: ort, s: await ort.InferenceSession.create(data, { ...options, executionProviders: ['wasm'] }) };
}

/** From the graphics card to the processor. False if it was on the processor already. */
async function toProcessor(name) {
  const { lib, s } = await sessions[name];
  if (lib === ort) return false;
  gpuWorks = false;
  sessions[name] = null;
  s.release().catch(() => {});
  return true;
}

async function run(name, feeds) {
  const { lib, s } = await (sessions[name] ??= session(name)), input = {}, plain = {};
  for (const [k, [data, dims]] of Object.entries(feeds)) input[k] = new lib.Tensor('float32', data, dims);
  const began = performance.now();
  try {
    for (const [k, t] of Object.entries(await s.run(input))) plain[k] = t.data;
    // the first run also prepares the card; after that, a slow card is worse than the processor
    const took = (performance.now() - began) / 1000;
    if (lib !== ort && took > (warm ? 10 : 60)) await toProcessor(name);
    else if (lib !== ort) warm = true;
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

onmessage = async ({ data: { mix, instrument, full } }) => {
  try {
    let stem = null, harmony = null, vocals = null, bass = null, voice = null; // voice is for the lyrics, if someone asks for them later
    step = full ? 1 : 2;
    if (full) {
      const groups = [[instrument]];
      if (instrument !== 'drums') groups.push(['bass', 'other', 'guitar', 'piano']);
      const wanted = [...groups, { names: ['vocals'], mono: true }];
      if (instrument === 'guitar') wanted.push({ names: ['bass'], mono: true }); // for arranging a guitar part
      let first = null; // the time left is measured from the first finished piece, not from the download
      const split = await separate(mix, wanted, run, async (p) => {
        const using = await engine('splitter');
        first ??= { at: performance.now(), p };
        const left = p > first.p ? ((performance.now() - first.at) / 1000) * ((1 - p) / (p - first.p)) : null;
        report(1, `Splitting the song into instruments, using your ${using}${left ? ` (about ${left > 90 ? `${Math.round(left / 60)} min` : `${Math.ceil(left)} s`} left)` : ''}`, p);
      }, () => toProcessor('splitter'));
      await free('splitter');
      if (instrument === 'guitar') [bass] = split.pop();
      const sung = split.pop();
      voice = toVoice(sung);
      if (instrument === 'guitar') [vocals] = sung;
      [stem, harmony = null] = split;
    }
    const windows = instrument === 'piano' ? new Float32Array(await (await fetch(here + 'models/piano-windows.f32')).arrayBuffer()) : null;
    const result = await transcribe({ mix, stem, harmony, vocals, bass, instrument, windows }, run, report);
    // the stem goes along so the page can play it on its own
    postMessage({ type: 'done', result, stem, voice }, [...(stem ?? []), ...(voice ? [voice] : [])].map((c) => c.buffer));
  } catch (e) {
    console.error(e);
    postMessage({ type: 'error', message: e?.message ?? String(e) });
  }
};
