// Runs the app's detection on songs with known answers and says what it got right.
//
//   ORT=/folder/with/node_modules node score.mjs FOLDER [KIND] [--list] [--json out.json]
//
// FOLDER holds songs made by songs.py or real.py. Scores are F1 (1 is perfect) or a share of the time or notes.
// What the models say is kept in FOLDER/../said, so after a change to the code around them a second run takes seconds.
// JOBS is how many songs to do at once (3; use 2 for piano, which needs more memory).
// Needs onnxruntime-node. JS=/other/js scores another copy of the app's code.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const HERE = path.dirname(fileURLToPath(import.meta.url)), APP = path.join(HERE, '../..'), JS = path.resolve(process.env.JS ?? path.join(APP, 'js'));
const load = (f) => import(pathToFileURL(path.join(JS, f)).href);

// ------------------------------------------------------------------ comparing

/** Pairs each true thing with the closest unused detected one. */
export function match(truth, found, near, same = () => true) {
  const used = new Set(), pairs = [];
  for (const t of truth) {
    let best = -1, d = near;
    found.forEach((f, i) => { const e = Math.abs(f.t - t.t); if (e <= d && !used.has(i) && same(t, f)) { best = i; d = e; } });
    if (best >= 0) { used.add(best); pairs.push([t, found[best]]); }
  }
  return pairs;
}
const f1 = (hits, truth, found) => (truth + found ? (2 * hits) / (truth + found) : null);
const third = (type) => (/^(m(?!aj)|dim)/.test(type) ? 'm' : /^(sus|5|7sus)/.test(type) ? null : '');

function chordScores(truth, got, beats) {
  const s = { root: 0, triad: 0, type: 0, all: 0, triads: 0, none: 0 };
  let change = 0, changes = 0;
  for (const c of truth) for (let t = c.start + 0.05; t < c.end; t += 0.1) {
    let b = -1;
    while (b + 1 < beats.length && beats[b + 1] <= t) b++;
    const g = got[b] ?? null, q = third(c.type);
    s.all++;
    if (!g) s.none++;
    if (g?.root === c.root) { s.root++; if (g.type === c.type) s.type++; }
    if (q !== null) { s.triads++; if (g?.root === c.root && third(g.type) === q) s.triad++; }
  }
  return { root: s.root / s.all, triad: s.triads ? s.triad / s.triads : null, type: s.type / s.all, none: s.none / s.all };
}

export async function scoreSong(dir, run) {
  const truth = JSON.parse(fs.readFileSync(path.join(dir, 'truth.json'))), out = { name: path.basename(dir) }, { target } = truth;
  const audio = (n) => {
    if (!fs.existsSync(path.join(dir, `${n}.f32`))) return null;
    const b = fs.readFileSync(path.join(dir, `${n}.f32`)), a = new Float32Array(b.buffer, b.byteOffset, b.length / 4), half = a.length / 2;
    return [a.slice(0, half), a.slice(half)];
  };
  const { transcribe } = await load('transcribe.js'), { tidyNotes } = await load('pitch.js'), { Grid, findKey } = await load('score.js');
  const w = fs.readFileSync(path.join(APP, 'models/piano-windows.f32')), windows = new Float32Array(w.buffer.slice(w.byteOffset, w.byteOffset + w.length));
  const r = await transcribe({ mix: audio('mix'), stem: audio('stem'), harmony: target === 'drums' ? null : audio('harmony'), instrument: target, windows: () => windows }, run);
  const notes = target === 'guitar' ? tidyNotes(r.notes) : r.notes, end = truth.scoreTo ?? Infinity;
  const kit = (p) => ([35, 36].includes(p) ? 35 : [37, 38, 40].includes(p) ? 38 : [42, 44, 46, 22, 26].includes(p) ? 42 : [41, 43, 45, 47, 48, 50, 58].includes(p) ? 47 : 49);
  let want = (truth.notes ?? []).filter((n) => n[0] < end).map(([t, e, p, v]) => ({ t, e, p: target === 'drums' ? kit(p) : Math.round(p), v, pedal: p === 44 }));
  const heard = notes.filter((n) => n.start < end).map((n) => ({ t: n.start, e: n.end, p: n.pitch, n }));
  const pairs = want.length ? match(want, heard, 0.05, (a, b) => a.p === b.p) : [];
  if (target === 'drums') { // hits too soft to hear, and the hi-hat pedal, are fine to find and fine to miss
    const found = new Set(pairs.map(([t]) => t));
    want = want.filter((n) => found.has(n) || !(n.v < 25 || n.pedal));
  }
  if (want.length) {
    out.notes = f1(pairs.length, want.length, heard.length);
    out.missed = 1 - pairs.length / want.length; out.extra = heard.length ? 1 - pairs.length / heard.length : 0;
    if (target === 'drums') for (const [k, p] of Object.entries({ kick: 35, snare: 38, hat: 42, tom: 47, cymbal: 49 })) {
      const a = want.filter((n) => n.p === p).length, b = heard.filter((n) => n.p === p).length;
      out[k] = a ? f1(pairs.filter(([x]) => x.p === p).length, a, b) : null;
    }
  }
  const grid = new Grid(r.beats, r.downbeats, notes.map((n) => n.start), r.duration);
  if (truth.beats?.length > 4) {
    const at = (list) => list.filter((t) => t < end).map((t) => ({ t })), T = at(truth.beats), B = at(grid.beats);
    out.beat = f1(match(T, B, 0.07).length, T.length, B.length);
    if (truth.downbeats) {
      const TD = at(truth.downbeats.map((i) => truth.beats[i])), BD = at(grid.beats.filter((_, i) => i % grid.perBar === grid.phase % grid.perBar));
      out.bar = f1(match(TD, BD, 0.07).length, TD.length, BD.length);
      out.meter = +(grid.perBar === truth.perBar);
    }
    const mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1], gaps = truth.beats.slice(1).map((b, i) => b - truth.beats[i]);
    out.pulse = Math.round((mid(gaps) / grid.gap) * 100) / 100; // 1 is the right speed, 2 is double
    // does the written rhythm have the right spaces between the notes?
    const pos = (t) => { let i = 0; while (i < truth.beats.length - 2 && truth.beats[i + 1] <= t) i++; return i + (t - truth.beats[i]) / (truth.beats[i + 1] - truth.beats[i]); };
    let good = 0, all = 0;
    for (let i = 1; i < pairs.length; i++) {
      const gap = pos(pairs[i][0].t) - pos(pairs[i - 1][0].t);
      if (gap < 0.12 || gap > 4) continue;
      all++;
      good += Math.abs((grid.tick(pairs[i][1].t) - grid.tick(pairs[i - 1][1].t)) / 12 - gap) < 0.125;
    }
    out.rhythm = all ? good / all : null;
  }
  if (truth.chords?.length && target !== 'drums') Object.assign(out, chordScores(truth.chords, r.chords, r.beats));
  if (truth.key !== undefined && target !== 'drums' && notes.length) {
    const sig = (truth.key + ({ minor: 3 }[truth.mode] ?? 0)) % 12;
    out.key = +(findKey(notes).sig === sig);
  }
  out.info = `${target} ${truth.program ?? ''} ${Math.round(truth.bpm ?? 0)}bpm ${truth.perBar ?? '?'}/4${truth.swing ? ' swing' : ''} ${truth.style ?? truth.mode ?? ''} ${truth.cents ? `${truth.cents}c` : ''}`;
  return out;
}

// ------------------------------------------------------------------ running

if (!isMainThread) {
  const ort = createRequire(path.join(process.env.ORT ?? HERE, 'x.js'))('onnxruntime-node'), sessions = {};
  const run = async (model, feeds) => {
    const h = createHash('sha1').update(model);
    for (const [k, [d, s]] of Object.entries(feeds)) h.update(k + s).update(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
    const at = path.join(workerData.said, h.digest('hex'));
    const keep = !model.startsWith('piano'); // too big to keep
    if (keep && fs.existsSync(at)) {
      const b = fs.readFileSync(at), n = b.readUInt32LE(0), head = JSON.parse(b.subarray(4, 4 + n)), all = b.buffer.slice(b.byteOffset + 4 + n, b.byteOffset + b.length);
      let from = 0;
      return Object.fromEntries(head.map(([k, len]) => { const v = new Float32Array(all, from * 4, len); from += len; return [k, v]; }));
    }
    sessions[model] ??= await ort.InferenceSession.create(path.join(APP, `models/${model}.onnx`), { logSeverityLevel: 3, intraOpNumThreads: 2, enableCpuMemArena: false, enableMemPattern: false });
    const x = {};
    for (const [k, [d, s]] of Object.entries(feeds)) x[k] = new ort.Tensor('float32', d, s);
    const out = Object.fromEntries(Object.entries(await sessions[model].run(x)).map(([k, v]) => [k, Float32Array.from(v.data)]));
    const head = Buffer.from(JSON.stringify(Object.entries(out).map(([k, v]) => [k, v.length]))), size = Buffer.alloc(4);
    size.writeUInt32LE(head.length);
    if (!keep) return out;
    const part = `${at}.${process.pid}.${Math.random()}`; // renamed when whole, so a stopped run leaves nothing half written
    fs.writeFileSync(part, Buffer.concat([size, head, ...Object.values(out).map((v) => Buffer.from(v.buffer))]));
    fs.renameSync(part, at);
    return out;
  };
  parentPort.on('message', async (dir) => {
    try { parentPort.postMessage(await scoreSong(dir, run)); } catch (e) { parentPort.postMessage({ name: path.basename(dir), error: e.stack }); }
  });
  parentPort.postMessage(null);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), json = args.includes('--json') ? args.splice(args.indexOf('--json'), 2)[1] : null, list = args.includes('--list');
  const [folder, kind] = args.filter((a) => !a.startsWith('--')), said = path.join(folder, '../said');
  fs.mkdirSync(said, { recursive: true });
  const songs = fs.readdirSync(folder).filter((n) => !kind || kind.split(',').some((k) => n.startsWith(`${k}-`))).sort(), left = [...songs], results = [];
  await Promise.all(Array.from({ length: Math.min(+(process.env.JOBS ?? 3), songs.length) }, () => new Promise((done) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { said } });
    w.on('error', (e) => { console.error(e); done(); });
    w.on('message', (r) => {
      if (r) results.push(r);
      const next = left.shift();
      if (next) w.postMessage(path.join(folder, next)); else w.terminate().then(done);
    });
  })));
  results.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  if (json) fs.writeFileSync(json, JSON.stringify(results));
  for (const r of results) if (r.error) console.log(r.name, r.error);
  const show = (r) => Object.entries(r).filter(([k, v]) => typeof v === 'number').map(([k, v]) => `${k} ${v.toFixed(2)}`).join('  ');
  if (list) for (const r of results) console.log(r.name.padEnd(12), r.info?.padEnd(34), show(r));
  for (const k of [...new Set(results.map((r) => r.name.replace(/-\d+$/, '')))]) {
    const rows = results.filter((r) => r.name.replace(/-\d+$/, '') === k && !r.error), keys = [...new Set(rows.flatMap(Object.keys))], mean = {};
    for (const q of keys) {
      if (q === 'pulse') { mean.speed = rows.filter((r) => Math.abs(r.pulse - 1) < 0.1).length / rows.filter((r) => r.pulse !== undefined).length; continue; }
      const v = rows.map((r) => r[q]).filter((x) => typeof x === 'number'); if (v.length) mean[q] = v.reduce((a, b) => a + b) / v.length;
    }
    console.log(`${k} (${rows.length})`.padEnd(14), show(mean));
  }
}
