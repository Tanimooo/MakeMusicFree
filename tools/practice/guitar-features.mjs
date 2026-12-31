// Step 1 of training the guitar network: ORT=/folder/with/node_modules node guitar-features.mjs OUT.bin FOLDER...
// Writes what js/guitarnet.js sees of each possible note, then 1 if it was really played and 0 if not. FOLDERs are made by songs.py, real.py or split.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { halveRate, toMono } from '../../js/dsp.js';
import { SEES, candidates, views } from '../../js/guitarnet.js';
import { tabActivations } from '../../js/guitab.js';
import { pitchActivations } from '../../js/pitch.js';
import { match } from './score.mjs';

const ort = createRequire(path.join(process.env.ORT, 'x.js'))('onnxruntime-node');
const load = (name) => ort.InferenceSession.create(fileURLToPath(new URL(`../../models/${name}.onnx`, import.meta.url)), { logSeverityLevel: 3 });
const models = { pitch: await load('pitch'), 'guitar-tabs': await load('guitar-tabs') };
const run = async (name, feeds) => {
  const input = Object.fromEntries(Object.entries(feeds).map(([k, [data, dims]]) => [k, new ort.Tensor('float32', data, dims)]));
  return Object.fromEntries(Object.entries(await models[name].run(input)).map(([k, v]) => [k, v.data]));
};
const [out, ...folders] = process.argv.slice(2), parts = [];
for (const dir of folders.flatMap((f) => fs.readdirSync(f).map((n) => path.join(f, n)))) {
  const truth = JSON.parse(fs.readFileSync(path.join(dir, 'truth.json')));
  if (truth.target !== 'guitar') continue;
  const hear = (name, model = pitchActivations) => {
    const b = fs.readFileSync(path.join(dir, `${name}.f32`)), a = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), half = a.length / 2;
    return model(halveRate(toMono([a.subarray(0, half), a.subarray(half)])), run);
  };
  const has = (name) => fs.existsSync(path.join(dir, `${name}.f32`)), own = has('stem') ? 'stem' : 'mix', act = await hear(own), tab = await hear(own, tabActivations), all = has('stem') && has('harmony') ? await hear('harmony') : act;
  const found = candidates(act, all).map((n) => ({ ...n, t: n.start, p: n.pitch })), x = views(act, all, tab, found);
  const real = new Set(match(truth.notes.map(([t, , p]) => ({ t, p: Math.round(p) })), found, 0.05, (s, f) => s.p === f.p).map(([, f]) => f));
  const rows = new Float32Array(found.length * (SEES + 1));
  found.forEach((n, i) => { rows.set(x.subarray(i * SEES, (i + 1) * SEES), i * (SEES + 1)); rows[i * (SEES + 1) + SEES] = +real.has(n); });
  parts.push(Buffer.from(rows.buffer));
}
fs.writeFileSync(out, Buffer.concat(parts));
