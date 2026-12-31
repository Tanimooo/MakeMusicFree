// Runs the models off the page's main thread so the page never freezes.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { refillPiano, transcribe } from './transcribe.js';
import { separate } from './separate.js';
import { splitBand } from './bandsplit.js';
import { findAlone, loudest } from './guitarsplit.js';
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
  // no gpu: its answers there were wrong when tried
  'guitar-tabs': { url: here + 'models/guitar-tabs.onnx', mb: 21, lean: { url: here + 'models/guitar-tabs.onnx', mb: 21 } },
  piano: { url: here + 'models/piano.onnx', mb: 30, gpu: true, check: true, lean: { url: here + 'models/piano.onnx', mb: 30 } },
  'piano-heads': { url: here + 'models/piano-heads.onnx', mb: 2 },
  drums: { url: here + 'models/drums.onnx', mb: 1 },
  // the steps are ours (see tools/slim_splitter.py), the weights are read from the published file
  splitter: { url: here + 'models/splitter.onnx?v=2', mb: 1, gpu: true, weights: SPLITTER, lean: { url: here + 'models/splitter-lean.onnx', mb: 1, weights: SPLITTER } },
  // drums, bass, voice and the rest; see tools/scnet_splitter.py. A graphics card cannot do all of its steps
  'band-splitter': { url: here + 'models/band-splitter.onnx', mb: 18, lean: { url: here + 'models/band-splitter.onnx', mb: 18 } },
  // guitar and piano; see tools/guitar_splitter.py
  'guitar-splitter': { url: here + 'models/guitar-splitter.onnx', mb: 27, gpu: true, check: true, lean: { url: here + 'models/guitar-splitter-lean.onnx', mb: 31 } },
  // guitar only, better still, but too much work for a processor; see tools/mega_splitter.py. short: what to check it on
  'guitar-mega': { url: here + 'models/guitar-mega.onnx', mb: 42, gpu: true, check: true, short: loudest, only: 'gpu' },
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
      const { s: careful } = await session(name, false), some = MODELS[name].short?.(feeds), names = wanted ? [wanted] : [];
      const mine = some ? Object.fromEntries(Object.entries(await s.run(inputs(lib, some), ...names)).map(([k, t]) => [k, t.data])) : plain;
      const right = await careful.run(inputs(ort, some ?? feeds), ...names);
      if (Object.keys(mine).every((k) => close(mine[k], right[k].data))) await careful.release();
      else if (some) { // the processor would take too long over the whole piece
        await careful.release();
        throw new Error('The graphics card got its sums wrong');
      } else {
        await toProcessor(name);
        sessions[name] = { lib: ort, s: careful };
        for (const k of Object.keys(plain)) plain[k] = right[k].data;
      }
    }
    warm.add(name);
  } catch (e) {
    if (!(await toProcessor(name)) || MODELS[name].only) throw e;
    console.warn('The graphics card gave up, so the processor takes over', e);
    return run(name, feeds, wanted);
  }
  return plain;
}
const engine = async (name) => ((await sessions[name])?.lib === ort || !gpuWorks || !MODELS[name].gpu ? 'processor' : 'graphics card');
async function free(name) {
  const s = await sessions[name];
  delete sessions[name];
  await s?.s.release();
}

const timeLeft = (s) => `about ${s > 90 ? `${Math.round(s / 60)} min` : `${Math.ceil(s)} s`} left`;
const PATIENCE = 150; // seconds

/** The guitar or piano alone, from splitters that are better at just those. Null if none of them can do it in time. */
async function listenAgain(mix, instrument, patient) {
  if (instrument === 'guitar' && !lean && gpuWorks && (await graphicsCard())) {
    const best = await listenWith('guitar-mega', mix, instrument, (using, left) => using === 'graphics card' && (patient || left <= PATIENCE));
    if (best) return best;
  }
  return listenWith('guitar-splitter', mix, instrument, (using, left) => using === 'graphics card' || patient || left <= PATIENCE);
}

/** goOn(using, seconds left) is asked after each piece; if it says no, the splitter gives up (null). also: see findAlone(). */
async function listenWith(name, mix, instrument, goOn, also = null) {
  try {
    sessions[name] ??= session(name);
    await sessions[name];
    if (!goOn(await engine(name), 0)) return null;
    let at = performance.now(), pieces = 0;
    return await findAlone(mix, instrument, run, async (p) => {
      const now = performance.now(), left = (((now - at) / 1000) * ++pieces * (1 - p)) / p, using = await engine(name);
      at = now;
      const known = pieces > 1 || using === 'processor'; // the first piece on a graphics card includes getting it ready
      if (!goOn(using, known ? left : 0)) return false;
      report(1, `Listening again for just the ${instrument}, using your ${using}${known ? ` (${timeLeft(left)})` : ''}`, p);
      return true;
    }, name, also);
  } catch (e) {
    console.warn(`${name} did not work, so another splitter has to do`, e); // no connection, or too little memory
    return null;
  } finally { await free(name).catch(() => {}); }
}

/** A progress report for the first split, with the time left measured from the first finished piece, not from the download. */
function splitting(name) {
  let first = null;
  return async (p) => {
    const using = await engine(name);
    first ??= { at: performance.now(), p };
    const left = p > first.p ? ((performance.now() - first.at) / 1000) * ((1 - p) / (p - first.p)) : null;
    report(1, `Splitting the song into instruments, using your ${using}${left ? ` (${timeLeft(left)})` : ''}`, p);
  };
}

/**
 * The quick way on a processor: SCNet for the voice, the drums and the harmony, and the second splitter for the guitar or
 * the piano, without Demucs. Null if it does not work out. Gives { stem, harmony, sung, pianoShare }.
 */
async function splitWithoutDemucs(mix, instrument) {
  const drums = instrument === 'drums', groups = [{ names: ['vocals'], mono: true }, drums ? ['drums'] : { names: ['bass', 'other'], mono: true }, ...(instrument === 'guitar' ? [{ names: ['other'], power: true }] : [])];
  try {
    const [sung, other, power] = await splitBand(mix, groups, run, splitting('band-splitter'));
    await free('band-splitter');
    if (drums) return { stem: other, harmony: null, sung };
    const keys = { name: 'piano', power: 0 }, guitar = instrument === 'guitar'; // see splitWithDemucs for what it is for
    const stem = await listenWith('guitar-splitter', mix, instrument, () => true, guitar ? keys : null);
    if (stem) return { stem, harmony: other, sung, pianoShare: guitar ? keys.power / (power || 1) : null };
    drop(sung[0], other[0]);
  } catch (e) {
    console.warn('SCNet did not work, so Demucs takes over', e);
    await free('band-splitter').catch(() => {});
  }
  return null;
}

/** Demucs for everything, and then, if there is time and memory for it, a better splitter for the guitar or the piano. */
async function splitWithDemucs(mix, instrument, patient) {
  const groups = [[instrument]];
  if (instrument !== 'drums') groups.push({ names: ['bass', 'other', 'guitar', 'piano'], mono: true });
  if (instrument === 'piano') groups.push({ names: ['other'], mono: true }, { names: ['guitar'], mono: true });
  // how much of the song is piano; the splitter often takes a piano for a guitar, so the two count together
  if (instrument === 'guitar') groups.push({ names: ['guitar', 'piano'], power: true }, { names: ['guitar', 'piano', 'other'], power: true });
  const split = await separate(mix, [...groups, { names: ['vocals'], mono: true }], run, splitting('splitter'), () => toProcessor('splitter'));
  await free('splitter');
  const sung = split.pop();
  let [stem, harmony = null] = split;
  const pianoShare = instrument === 'guitar' ? split[2] / (split[3] || 1) : null;
  if (instrument === 'piano') {
    refillPiano(stem, split[2][0], split[3][0]);
    drop(split[2][0], split[3][0]);
  }
  const better = instrument === 'drums' || lean ? null : await listenAgain(mix, instrument, patient);
  if (better) { drop(...stem); stem = better; }
  return { stem, harmony, sung, pianoShare, rushed: instrument !== 'drums' && !better && !patient };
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
      // Demucs is the one that can use a graphics card; without one, SCNet is faster, and on a phone it leaves room for a better guitar or piano
      const quick = (instrument === 'drums' || patient) && (lean || !gpuWorks || !(await graphicsCard())) ? await splitWithoutDemucs(mix, instrument) : null;
      const split = quick ?? await splitWithDemucs(mix, instrument, patient);
      ({ stem, harmony, pianoShare = null } = split);
      rushed = !!split.rushed;
      voice = toVoice(split.sung);
      if (instrument === 'guitar') [vocals] = split.sung; else drop(split.sung[0]); // the tune of a guitar arrangement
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
