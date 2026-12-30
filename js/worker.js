// Runs the models off the page's main thread so the page never freezes.
import * as cpu from '../vendor/ort/ort.wasm.min.mjs';
import { transcribe } from './transcribe.js';
import { separate } from './separate.js';

const here = new URL('../', import.meta.url).href;
const MODELS = {
  beats: { url: here + 'models/beats.onnx', mb: 83 },
  pitch: { url: here + 'models/pitch.onnx', mb: 0.3 },
  piano: { url: here + 'models/piano.onnx', mb: 30 },
  'piano-heads': { url: here + 'models/piano-heads.onnx', mb: 2 },
  drums: { url: here + 'models/drums.onnx', mb: 1 },
  splitter: { url: 'https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx', mb: 136, gpu: true },
};
cpu.env.wasm.wasmPaths = here + 'vendor/ort/';
cpu.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.max(1, navigator.hardwareConcurrency - 1)) : 1;
cpu.env.logLevel = 'error';

// The page shows four steps: 1 splitting, 2 notes, 3 beat and key, 4 writing (which the page does itself).
let step = 1;
const say = (stage, value) => postMessage({ type: 'progress', step, stage, value });
const report = (now, stage, value) => { step = now; say(stage, value); };

/** Downloads once, then reads from the browser's cache. */
async function fetchModel({ url, mb }) {
  let cache = null;
  try { cache = await caches.open('models-v1'); } catch { /* private window */ }
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download a model (${res.status}). Check your connection and try again.`);
  const size = +res.headers.get('content-length') || mb * 1e6, parts = [];
  let got = 0;
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (mb > 5) say(`Downloading a model (${mb} MB, first time only)`, Math.min(1, got / size));
  }
  const data = new Uint8Array(await new Blob(parts).arrayBuffer());
  try { await cache?.put(url, new Response(data)); } catch { /* storage full: just download again next time */ }
  return data;
}

const sessions = {};
let engine = 'processor';
async function session(name) {
  const m = MODELS[name], data = await fetchModel(m);
  say('Starting up', null);
  if (m.gpu && (await navigator.gpu?.requestAdapter().catch(() => null))) {
    try {
      const gpu = await import('../vendor/ort/ort.webgpu.min.mjs');
      gpu.env.wasm.wasmPaths = here + 'vendor/ort/';
      gpu.env.logLevel = 'error';
      const s = await gpu.InferenceSession.create(data, { executionProviders: ['webgpu'] });
      engine = 'graphics card';
      return { ort: gpu, s };
    } catch (e) { console.warn('Graphics card not usable, using the processor instead', e); }
  }
  return { ort: cpu, s: await cpu.InferenceSession.create(data, { executionProviders: ['wasm'] }) };
}

async function run(name, feeds) {
  const { ort, s } = await (sessions[name] ??= session(name));
  const input = {};
  for (const [k, [data, dims]] of Object.entries(feeds)) input[k] = new ort.Tensor('float32', data, dims);
  const out = await s.run(input), plain = {};
  for (const [k, t] of Object.entries(out)) { plain[k] = t.data; }
  return plain;
}
async function free(name) {
  const s = await sessions[name];
  delete sessions[name];
  await s?.s.release();
}

onmessage = async ({ data: { mix, instrument, full } }) => {
  try {
    let stem = null, harmony = null;
    step = full ? 1 : 2;
    if (full) {
      const groups = [[instrument]];
      if (instrument !== 'drums') groups.push(['bass', 'other', 'guitar', 'piano']);
      const t = performance.now();
      [stem, harmony = null] = await separate(mix, groups, run, (p) => {
        const left = ((performance.now() - t) / 1000) * (1 / p - 1);
        report(1, `Splitting the song into instruments, using your ${engine}${p < 1 ? ` (about ${left > 90 ? `${Math.round(left / 60)} min` : `${Math.ceil(left)} s`} left)` : ''}`, p);
      });
      await free('splitter');
    }
    const windows = instrument === 'piano' ? new Float32Array(await (await fetch(here + 'models/piano-windows.f32')).arrayBuffer()) : null;
    const result = await transcribe({ mix, stem, harmony, instrument, windows }, run, report);
    // the stem goes along so the page can play it on its own
    postMessage({ type: 'done', result, stem }, stem ? stem.map((c) => c.buffer) : []);
  } catch (e) {
    console.error(e);
    postMessage({ type: 'error', message: e?.message ?? String(e) });
  }
};
