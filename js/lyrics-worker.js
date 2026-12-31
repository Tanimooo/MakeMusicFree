// Hears the lyrics when someone asks for them. A worker of its own, so the splitter is out of memory by then.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { fetchModel } from './models.js';
import { hearWords, toVoice } from './listen.js';
import { whisper } from './whisper.js';

const here = new URL('../', import.meta.url).href;
const from = (name, version) => `https://huggingface.co/onnx-community/whisper-${name}_timestamped/resolve/${version}/onnx/`;
// follow: the attention heads that keep time with the audio, [layer, head], from each model's own settings
const EARS = {
  quick: { url: from('base', '608c49e61301901684bc36cac8f74b95ff6b5a8e'), mb: [23, 54], layers: 6, heads: 8, size: 64,
    follow: [[3, 1], [4, 2], [4, 3], [4, 7], [5, 1], [5, 2], [5, 4], [5, 6]] },
  careful: { url: from('small', '65caa70f294b46e1c33ff820aae6b16d048ab818'), mb: [92, 157], layers: 12, heads: 12, size: 64,
    follow: [[5, 3], [5, 9], [8, 0], [8, 4], [8, 7], [8, 8], [9, 0], [9, 7], [9, 9], [10, 5]] },
};
// signs and sound effects ("[Music]", "♪") that Whisper is told never to write, from its own settings
const QUIET = [1, 2, 7, 8, 9, 10, 14, 25, 26, 27, 28, 29, 31, 58, 59, 60, 61, 62, 63, 90, 91, 92, 93, 359, 503, 522, 542, 873, 893, 902, 918, 922, 931, 1350, 1853, 1982, 2460, 2627, 3246, 3253, 3268, 3536, 3846, 3961, 4183, 4667, 6585, 6647, 7273, 9061, 9383, 10428, 10929, 11938, 12033, 12331, 12562, 13793, 14157, 14635, 15265, 15618, 16553, 16604, 18362, 18956, 20075, 21675, 22520, 26130, 26161, 26435, 28279, 29464, 31650, 32302, 32470, 36865, 42863, 47425, 49870, 50254];

ort.env.wasm.wasmPaths = here + 'vendor/ort/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.max(1, navigator.hardwareConcurrency - 1)) : 1;
ort.env.logLevel = 'error';

const say = (stage, value) => postMessage({ type: 'progress', stage, value });

/** voice: the separated vocals at 16 kHz, or null to listen to mix, the whole recording at 44.1 kHz. song: how loud the recording is. */
onmessage = async ({ data: { voice, mix, song, ears } }) => {
  try {
    const { url, mb, ...shape } = EARS[ears], sessions = [];
    const words = await (await fetch(here + 'models/whisper-words.json')).json();
    for (const [i, name] of ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'].entries()) {
      sessions.push(await ort.InferenceSession.create(await fetchModel({ url: url + name, mb: mb[i] }, say), { executionProviders: ['wasm'] }));
    }
    say('Listening to the singing', null);
    const { lines } = await hearWords(voice ?? toVoice(mix), whisper(ort, ...sessions, shape), { words, quiet: QUIET, song, report: (p) => say('Listening to the singing', p) });
    postMessage({ type: 'done', lines });
  } catch (e) {
    console.error(e);
    postMessage({ type: 'error', message: e?.message ?? String(e) });
  }
};
