import test from 'node:test';
import assert from 'node:assert/strict';
import { pairBars, usualCount } from '../js/beats.js';
import { detectChords } from '../js/chords.js';
import { drumActivations } from '../js/drums.js';
import { LABEL_TYPES, frameSeconds, netFits, plainFits } from '../js/chordnet.js';
import { candidates, guitarNotes } from '../js/guitarnet.js';
import { constantQ, tabActivations } from '../js/guitab.js';
import { frameTime, tidyNotes } from '../js/pitch.js';
import { refillPiano } from '../js/transcribe.js';

const steady = (n, gap) => Array.from({ length: n }, (_, i) => i * gap);
const every = (n, k) => Array.from({ length: Math.ceil(n / k) }, (_, i) => i * k);

test('slow bars of two become bars of four, and quick bars of six become slow beats of three', () => {
  const slow = usualCount({ beats: steady(33, 1), downbeats: every(33, 2) });
  assert.equal(slow.beats.length, 65);
  assert.deepEqual(slow.downbeats.slice(0, 3), [0, 4, 8]);
  const quick = usualCount({ beats: steady(61, 0.33), downbeats: every(61, 6) });
  assert.equal(quick.beats.length, 21);
  assert.ok(Math.abs(quick.beats[1] - 0.99) < 1e-9);
  assert.deepEqual(quick.downbeats.slice(0, 3), [0, 2, 4]);
  const usual = { beats: steady(33, 0.5), downbeats: every(33, 4) };
  assert.deepEqual(usualCount(usual), usual);
});

test('bars of two are paired so that the chords change on the bar line', () => {
  const beats = steady(33, 0.5), chords = beats.slice(1).map((_, b) => ({ name: Math.floor((b + 2) / 4) % 2 ? 'C' : 'G' }));
  assert.deepEqual(pairBars({ beats, downbeats: every(33, 2) }, chords).slice(0, 3), [2, 6, 10]);
  assert.deepEqual(pairBars({ beats, downbeats: every(33, 3) }, chords), every(33, 3));
});

/** What the note model gives for these held notes: [first second, last second, pitches]. */
function heard(parts, seconds) {
  const T = Math.round(seconds * 86), note = new Float32Array(T * 88), onset = new Float32Array(T * 88);
  for (const [a, b, pitches] of parts) for (const p of pitches) {
    const from = Math.round(a * 86.13);
    for (let t = from; t < Math.min(T, Math.round(b * 86.13)); t++) note[t * 88 + p - 21] = 0.8 - 0.004 * (t - from);
    // the pitch model hears a real attack for about seven frames
    [0.3, 0.6, 0.9, 0.95, 0.9, 0.6, 0.3].forEach((v, i) => { const t = from - 2 + i; if (t >= 0 && t < T) onset[t * 88 + p - 21] = Math.max(onset[t * 88 + p - 21], v); });
  }
  return { note, onset, T };
}

test('chords are named, with the bass on another note too', () => {
  const act = heard([[0, 2, [36, 60, 64, 67]], [2, 4, [47, 62, 67, 71]], [4, 6, [45, 60, 64, 69]], [6, 8, [41, 60, 65, 69]]], 8);
  const names = detectChords(act, frameTime, steady(17, 0.5), [0, 4, 8, 12, 16]).map((c) => c?.name);
  assert.deepEqual([names[1], names[5], names[9], names[13]], ['C', 'G', 'Am', 'F']);
  assert.ok(detectChords(heard([], 8), frameTime, steady(17, 0.5), [0, 4, 8, 12]).every((c) => c === null));
});

test('guitar notes come with how sure they are', () => {
  const played = heard([[0.5, 1, [52]], [1, 1.5, [55]], [1.5, 2, [59]]], 3), notes = guitarNotes(played, played);
  assert.deepEqual(tidyNotes(notes).map((n) => n.pitch), [52, 55, 59]);
  assert.ok(notes.every((n) => n.sure > 0 && n.sure <= 1));
});

test('the guitar model gets the right pitches at the right times', async () => {
  // a plucked A2 after a second of silence: 110 Hz with overtones
  const x = Float32Array.from({ length: 22050 * 3 }, (_, i) => (i < 22050 ? 0 : [1, 2, 3, 4].reduce((sum, h) => sum + Math.sin((2 * Math.PI * 110 * h * i) / 22050) / h, 0) * Math.exp(-(i - 22050) / 22050)));
  const cq = constantQ(x), T = cq.length / 288, loudest = (t) => cq.subarray(t * 288, (t + 1) * 288).reduce((best, v, k, row) => (v > row[best] ? k : best), 0);
  assert.equal(T, Math.floor(x.length / 256) + 1);
  assert.equal(loudest(130), 51); // 17 semitones above E1, 3 steps each
  assert.ok(cq.subarray(0, 20 * 288).every((v) => v < 0.3) && cq.every((v) => v >= 0 && v <= 1));
  // a model that hears the open A string start at frame 86 of its first piece
  const run = async () => { const tab = new Float32Array(432 * 126), onset = new Float32Array(432 * 6); onset[86 * 6 + 1] = 0.9; for (let t = 86; t < 160; t++) tab[(t * 6 + 1) * 21 + 1] = 1; return { tab, onset }; };
  const act = await tabActivations(x, run);
  assert.ok(Math.abs(act.onset[86 * 88 + 45 - 21] - 0.9) < 1e-6 && act.onset.filter((v) => v > 0).length === 1);
});

test('guitar that the splitter left in another track is still looked at', () => {
  const alone = heard([[0.5, 1, [52]]], 3), all = heard([[0.5, 1, [52]], [1, 1.5, [55]]], 3), found = candidates(alone, all);
  assert.deepEqual(found.filter((n) => n.pitch === 52).map((n) => n.found), [1]);
  assert.ok(found.some((n) => n.pitch === 55 && n.found === 2));
});

test('drums are heard the same however loud the recording is', async () => {
  const hit = Float32Array.from({ length: 44100 }, (_, i) => (i % 22050 < 2000 ? Math.sin(i / 9) * Math.exp(-(i % 22050) / 500) : 0));
  const seen = async (gain) => { const all = []; await drumActivations(hit.map((v) => v * gain), async (_, { x: [d] }) => { all.push(...d); return { y: new Float32Array((d.length / 84) * 5) }; }); return all; };
  const [loud, soft] = [await seen(0.9), await seen(0.01)];
  assert.ok(loud.every((v, i) => Math.abs(v - soft[i]) < 1e-3));
});

test('a piano the splitter took for something else is put back', () => {
  const tone = (v) => new Float32Array(1000).fill(v), piano = [tone(0.01), tone(0.01)];
  assert.equal(refillPiano(piano, tone(0.2), tone(0.02)), 1);
  assert.ok(Math.abs(piano[0][5] - 0.21) < 1e-6 && Math.abs(piano[1][5] - 0.21) < 1e-6);
  const clear = [tone(0.1), tone(0.1)];
  assert.equal(refillPiano(clear, tone(0.2), tone(0.2)), 0);
  assert.ok(Math.abs(clear[0][5] - 0.1) < 1e-6);
});

/** The same chords, struck again every half second so that they don't fade. */
const struck = (parts) => parts.flatMap(([a, b, p]) => Array.from({ length: (b - a) * 2 }, (_, i) => [a + i / 2, a + i / 2 + 0.5, p]));

/** What the chord network would say if it were nearly sure of these: [first second, last second, root, type]. */
function fitsOf(parts, beats) {
  const T = Math.ceil(beats.at(-1) / frameSeconds) + 1, labels = new Float32Array(T * 170).fill(-9);
  for (const [a, b, root, type] of parts) for (let t = Math.round(a / frameSeconds); t < b / frameSeconds; t++) labels[t * 170 + root * 14 + LABEL_TYPES.indexOf(type)] = -0.01;
  return netFits({ labels, T }, beats);
}

test('the chord network is read beat by beat, and settles what the notes leave open', () => {
  const beats = steady(17, 0.5), fits = fitsOf([[0, 4, 0, 'm'], [4, 8, 7, 'sus2']], beats);
  assert.equal(plainFits(fits[2]).indexOf(Math.max(...plainFits(fits[2]))), 12); // C minor
  assert.equal(plainFits(fits[12]).indexOf(Math.max(...plainFits(fits[12]))), 7); // G
  const fifths = heard(struck([[0, 4, [36, 55, 60]], [4, 8, [43, 62, 67]]]), 8); // no thirds, so it could be major or minor
  assert.equal(detectChords(fifths, frameTime, beats, [0, 4, 8, 12, 16], fits)[4].name, 'Cm');
  const broken = fits.map((f, b) => (b === 2 ? f.map(() => NaN) : f)); // one bad beat must not stop the rest
  assert.equal(detectChords(fifths, frameTime, beats, [0, 4, 8, 12, 16], broken)[4].name, 'Cm');
});

test('a short chord is kept when it is clear, and one stray note does not change the chord', () => {
  const beats = steady(33, 0.5), bars = every(33, 4);
  const C = [36, 60, 64, 67], Dm = [38, 62, 65, 69], F = [41, 60, 65, 69];
  const quick = heard(struck([[0, 5, C], [5, 6, Dm], [6, 8, F], [8, 13, C], [13, 14, Dm], [14, 16, F]]), 16); // Dm for two beats, from the third beat
  const names = detectChords(quick, frameTime, beats, bars).map((c) => c?.name);
  assert.deepEqual([names[9], names[10], names[11], names[12]], ['C', 'Dm', 'Dm', 'F']);
  const stray = heard([...struck([[0, 16, C]]), [5, 5.5, [69]], [11, 11.5, [65]]], 16);
  assert.ok(detectChords(stray, frameTime, beats, bars).every((c) => c.name === 'C'));
});
