import test from 'node:test';
import assert from 'node:assert/strict';
import { holdable } from '../js/arrange.js';
import { steadyBeats } from '../js/steady.js';
import { SCRAPS, guitarShare, makeSheet, writeSheet, BEAT, TUNINGS } from '../js/score.js';
import { simplified } from '../js/simplify.js';
import { readSong, writeSong } from '../js/songfile.js';

const near = (a, b, by) => Math.abs(a - b) <= by;

test('a song counted at two speeds, partly on the off-beats, comes back at one', () => {
  const beats = [], down = [];
  for (let b = 0; b < 40; b++) { if (b % 4 === 0) down.push(beats.length); beats.push(b * 0.8); }
  for (let h = 80; h < 140; h++) { if (h % 4 === 0) down.push(beats.length); beats.push(h * 0.4); } // counted double
  for (let b = 70; b < 90; b++) beats.push((b + 0.5) * 0.8); // off the beat
  for (let b = 91; b < 140; b++) { if (b % 4 === 0) down.push(beats.length); beats.push(b * 0.8); }
  const out = steadyBeats({ beats, downbeats: down });
  out.beats.forEach((t, i) => assert.ok(near(t, i * 0.8, 0.05), `beat ${i} at ${t}`));
  assert.ok(out.beats.length >= 139);
  assert.ok(out.downbeats.length > 20 && out.downbeats.every((d) => d % 4 === 0));
});

test('a song that already has one speed is left alone', () => {
  const song = { beats: Array.from({ length: 60 }, (_, i) => i * 0.5 + (i % 3) * 0.02), downbeats: [0, 4, 8] };
  assert.deepEqual(steadyBeats(song), song);
});

// a made-up song: 16 bars of G, Em, C, D with a tune on top, quiet first and loud after
const CHORDS = [[7, ''], [4, 'm'], [0, ''], [2, '']].map(([root, type]) => ({ root, type, name: `${['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G'][root]}${type}` }));
const TUNE = [71, 74, 72, 71, 67, 69, 71, 74];
const heard = (more = {}) => {
  const beats = Array.from({ length: 65 }, (_, i) => i * 0.6), tune = [];
  for (let b = 0; b < 64; b++) tune.push({ start: b * 0.6 + 0.01, end: b * 0.6 + 0.5, pitch: TUNE[b % 8], amp: 0.8, attack: 0.9 });
  const chords = Array.from({ length: 64 }, (_, b) => CHORDS[(b >> 2) % 4]);
  const backing = chords.flatMap((c, b) => (b % 4 ? [] : [0, c.type ? 3 : 4, 7].map((s) => ({ start: b * 0.6, end: b * 0.6 + 2.2, pitch: 48 + c.root + s, amp: 0.7, attack: 0.9 }))));
  return { instrument: 'guitar', arranged: true, duration: 39, beats, downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0), chords, notes: backing, backing, tune, level: beats.slice(1).map((_, i) => (i < 32 ? -35 : -15)), ...more };
};
const pitchOf = (sheet, n) => TUNINGS[sheet.tuning].strings[n.s] + sheet.capo + n.f;

test('an arrangement plays the tune over the chords, in shapes a hand can hold, for every tuning and capo', () => {
  for (const tuning of Object.keys(TUNINGS)) for (const capo of ['auto', 0, 2, 5]) {
    const sheet = makeSheet(heard(), { tuning, capo }), [voice] = sheet.voices, label = `${tuning} capo ${capo}`;
    assert.equal(sheet.part, 'tune');
    for (const ev of voice) {
      assert.ok(holdable(ev.n), `${label}: ${JSON.stringify(ev.n)}`);
      assert.ok(ev.n.every((n) => n.f >= 0 && n.f <= 14) && ev.d > 0);
    }
    for (let b = 0; b < 64; b++) {
      const ev = voice.find((e) => e.t === b * BEAT), top = Math.max(...ev.n.map((n) => pitchOf(sheet, n)));
      assert.equal(top % 12, TUNE[b % 8] % 12, `${label}: beat ${b}`);
    }
    voice.forEach((ev, i) => assert.ok(ev.t + ev.d <= (voice[i + 1]?.t ?? sheet.bars * 48)));
    writeSheet(sheet);
  }
});

test('the simplifier keeps the tune of an arrangement', () => {
  const sheet = makeSheet(heard()), few = simplified({ ...sheet, simplify: 100 });
  const count = (s) => s.voices[0].reduce((sum, e) => sum + e.n.length, 0);
  assert.ok(count(few) < count(sheet));
  for (let b = 0; b < 64; b++) assert.ok(few.voices[0].some((e) => e.t === b * BEAT), `beat ${b}`);
});

test('strum and sing picks the quiet part, strums the loud part, and survives saving', () => {
  const sheet = makeSheet(heard(), { part: 'strum' }), [voice] = sheet.voices, half = 8 * 48;
  assert.ok(voice.filter((e) => e.t < half - 48).every((e) => !e.stroke && e.n.length <= 2));
  assert.ok(voice.filter((e) => e.t >= half + 48).every((e) => e.stroke && e.n.length >= 4));
  assert.ok(voice.every((e) => holdable(e.n)));
  assert.deepEqual(readSong(writeSong(sheet)).sheet.voices, sheet.voices);
});

test('works with no singing, and leaves a real guitar alone unless asked', () => {
  assert.ok(makeSheet(heard({ tune: [] })).voices[0].length > 32);
  const real = heard({ arranged: false });
  assert.equal(makeSheet(real).part, 'recorded');
  assert.equal(makeSheet(real, { part: 'tune' }).part, 'tune');
  assert.equal(makeSheet({ ...heard(), chords: new Array(64).fill(null), tune: [] }), null);
});

test('one beat with no chord, or in the wrong mode, is smoothed over', () => {
  const song = heard();
  song.chords[5] = null; song.chords[42] = { root: 6, type: '', name: 'F#' }; song.chords[17] = { root: 7, type: 'm', name: 'Gm' };
  assert.deepEqual(makeSheet(song).chords.map((c) => c.name), makeSheet(heard()).chords.map((c) => c.name));
});

test('scraps of a piano in the guitar track are not taken for a guitar', () => {
  // one repeated note for half of the song, as "piano song through the splitter" gave on a phone
  const scraps = Array.from({ length: 60 }, (_, i) => ({ start: i * 0.3, end: i * 0.3 + 0.25, pitch: 58, amp: 0.8, attack: 0.9 }));
  const piano = heard({ arranged: false, split: true, notes: scraps });
  assert.ok(guitarShare(piano) < SCRAPS);
  assert.equal(makeSheet(piano).part, 'tune');
  const real = heard({ arranged: false, split: true });
  assert.ok(guitarShare(real) > 0.9);
  assert.equal(makeSheet(real).part, 'recorded');
  assert.equal(makeSheet({ ...piano, split: false }).part, 'recorded'); // someone's own recording of only a guitar
});
