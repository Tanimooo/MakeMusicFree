// Step 1 of training the chord network: node chord-features.mjs OUT FOLDER... writes what it sees in each beat and the right chord.
// Same settings as score.mjs. Rows: 60 numbers from beatNotes(), level, song number, root (-1 for none), type number.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { beatNotes, WIDTH } from '../../js/chordnet.js';
import { frameTime, pitchActivations } from '../../js/pitch.js';
import { halveRate, toMono } from '../../js/dsp.js';

export const TYPES = ['', 'm', '7', 'm7', 'maj7', 'sus4', 'sus2', 'add9', '5', 'dim'];
if (isMainThread) {
  const [out, ...folders] = process.argv.slice(2), left = folders.flatMap((f) => fs.readdirSync(f).map((n) => path.join(f, n))).filter((d) => JSON.parse(fs.readFileSync(path.join(d, 'truth.json'))).chords?.length);
  const total = left.length, parts = [];
  let id = 0;
  await Promise.all([1, 2, 3, 4].map(() => new Promise((done) => {
    const w = new Worker(fileURLToPath(import.meta.url));
    w.on('message', (r) => { if (r) parts.push(Buffer.from(r)); const dir = left.shift(); if (dir) w.postMessage({ dir, id: id++ }); else w.terminate().then(done); });
    w.on('error', (e) => { throw e; });
  })));
  fs.writeFileSync(out, Buffer.concat(parts));
  console.log(total, 'songs', Buffer.concat(parts).length / 4 / (WIDTH + 4), 'beats');
} else {
  const ort = createRequire(path.join(process.env.ORT, 'x.js'))('onnxruntime-node');
  const s = await ort.InferenceSession.create(fileURLToPath(new URL('../../models/pitch.onnx', import.meta.url)), { logSeverityLevel: 3, intraOpNumThreads: 1 });
  const run = async (_, feeds) => Object.fromEntries(Object.entries(await s.run(Object.fromEntries(Object.entries(feeds).map(([k, [d, z]]) => [k, new ort.Tensor('float32', d, z)])))).map(([k, v]) => [k, v.data]));
  parentPort.on('message', async ({ dir, id }) => {
    const truth = JSON.parse(fs.readFileSync(path.join(dir, 'truth.json'))), rows = [];
    for (const name of ['mix', 'harmony']) {
      if (!fs.existsSync(path.join(dir, `${name}.f32`))) continue;
      const b = fs.readFileSync(path.join(dir, `${name}.f32`)), a = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
      const act = await pitchActivations(halveRate(toMono([a.slice(0, a.length / 2), a.slice(a.length / 2)])), run);
      const whole = truth.beats.map((t) => t + (Math.random() - 0.5) * 0.04), half = whole.flatMap((b, i) => (i < whole.length - 1 ? [b, (b + whole[i + 1]) / 2] : [b]));
      // slow songs are looked at twice in each beat
      for (const [turn, beats] of (whole[1] - whole[0] > 0.5 ? [whole, half] : [whole]).entries()) {
      const { x, level } = beatNotes(act, frameTime, beats);
      for (let i = 0; i < level.length; i++) {
        const mid = (beats[i] + beats[i + 1]) / 2, c = truth.chords.find((q) => q.start <= mid && mid < q.end);
        rows.push(...x.subarray(i * WIDTH, (i + 1) * WIDTH), level[i], id * 4 + turn * 2 + (name === 'mix' ? 0 : 1), c ? c.root : -1, c ? TYPES.indexOf(c.type) : -1);
      }
      }
    }
    parentPort.postMessage(Float32Array.from(rows).buffer);
  });
  parentPort.postMessage(null);
}
