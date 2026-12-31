// Runs the app's own splitter on songs: ORT=/folder/with/node_modules node split.mjs SPLITTER.onnx OUT_FOLDER FOLDER
// So that a fix can be checked on what the splitter really gives, with its mistakes. About 10 seconds for a song of 24 seconds.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { separate } from '../../js/separate.js';
import { refillPiano } from '../../js/transcribe.js';
import { toMono } from '../../js/dsp.js';

const ort = createRequire(path.join(process.env.ORT, 'x.js'))('onnxruntime-node'), [model, out, folder] = process.argv.slice(2);
const net = await ort.InferenceSession.create(model, { logSeverityLevel: 3, graphOptimizationLevel: 'disabled' });
const run = async (_, { mix: [data, dims] }) => ({ stems: (await net.run({ mix: new ort.Tensor('float32', data, dims) })).stems.data });
for (const name of fs.readdirSync(folder)) {
  const from = path.join(folder, name), to = path.join(out, name), truth = JSON.parse(fs.readFileSync(path.join(from, 'truth.json')));
  if (fs.existsSync(path.join(to, 'truth.json'))) continue;
  const b = fs.readFileSync(path.join(from, 'mix.f32')), x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), mix = [x.slice(0, x.length / 2), x.slice(x.length / 2)];
  const [stem, harmony, other, guitar] = await separate(mix, [[truth.target], ['bass', 'other', 'guitar', 'piano'], ['other'], ['guitar']], run);
  if (truth.target === 'piano') refillPiano(stem, toMono(other), toMono(guitar));
  fs.mkdirSync(to, { recursive: true });
  for (const [file, sides] of Object.entries({ mix, stem, harmony })) fs.writeFileSync(path.join(to, `${file}.f32`), Buffer.concat(sides.map((s) => Buffer.from(s.buffer, s.byteOffset, s.byteLength))));
  fs.writeFileSync(path.join(to, 'truth.json'), JSON.stringify(truth)); // last, so a stopped run starts this song again
}
