import test from 'node:test';
import assert from 'node:assert/strict';
import { holdable } from '../js/arrange.js';
import { hitsOf, patterns } from '../js/rhythm.js';
import { strumOf } from '../js/strum.js';
import { steadyBeats } from '../js/steady.js';
import { SCRAPS, findKey, guitarShare, makeSheet, writeSheet, BEAT, TUNINGS } from '../js/score.js';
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

// hits for 16 bars: the band leans on 1, the and of 2, and 4
const HITS = Array.from({ length: 16 }, () => [1, 0, 0.1, 0, 0.3, 0, 0.9, 0.1, 0.2, 0, 0.1, 0, 0.8, 0, 0.1, 0]).flat();

test('the strumming follows the rhythm of the song, and survives saving', () => {
  const sheet = makeSheet(heard({ hits: HITS }), { part: 'strum' }), loud = sheet.voices[0].filter((e) => e.stroke);
  const places = new Set(loud.map((e) => e.t % 48));
  assert.ok([0, 18, 36].every((t) => places.has(t)) && places.size <= 5, [...places].join(' '));
  assert.ok(loud.filter((e) => e.t % 48 === 18).every((e) => /u/i.test(e.stroke)), 'up between the beats');
  assert.ok(loud.every((e) => holdable(e.n)));
  assert.equal(strumOf(sheet).from, 'song');
  assert.deepEqual(readSong(writeSong(sheet)).sheet.groove, sheet.groove);
  for (const part of ['tune', 'strum']) writeSheet(makeSheet(heard({ hits: HITS }), { part }));
  assert.equal(makeSheet(heard({ hits: HITS }), { part: 'recorded' }).groove, undefined);
});

test('a strumming hand is never asked for too much, or left waiting', () => {
  const busy = new Array(16 * 16).fill(1), still = HITS.map((v, i) => (i % 16 ? 0 : 1)), loud = new Array(16).fill(null);
  for (const beatSeconds of [0.35, 0.5, 0.8, 1.1]) for (const hits of [busy, still, HITS]) {
    const rows = patterns(hits, { bars: 16, perBar: 4, from: 0, loud, beatSeconds });
    assert.equal(rows.length, 16);
    for (const row of rows) {
      const gaps = row.map((s, i) => ((row[i + 1]?.at ?? 16) - s.at) * beatSeconds / 4);
      assert.equal(row[0].at, 0);
      assert.ok(Math.min(...gaps) >= 0.17, `${beatSeconds}: ${gaps}`);
      assert.ok(Math.max(...gaps) <= Math.max(0.9, 1.5 * beatSeconds) + 0.01, `${beatSeconds}: ${gaps}`);
      assert.ok(row.length <= Math.max(5, 4 * beatSeconds * 3.3));
    }
  }
  assert.equal(patterns([], { bars: 4, perBar: 4, from: 0, loud, beatSeconds: 0.5 }), null);
});

test('drum hits are found on the right quarter of the beat', () => {
  const beats = Array.from({ length: 9 }, (_, i) => i * 0.5), drums = new Float32Array(4.2 * 44100);
  for (let b = 0; b < 8; b++) for (let i = 0; i < 3000; i++) drums[Math.round((b + 0.5) * 22050) + i] = Math.sin(i / 5) * Math.exp(-i / 800);
  const hits = hitsOf({ onset: new Float32Array(88 * 300), T: 300 }, drums, beats);
  assert.equal(hits.length, 32);
  hits.forEach((v, i) => assert.ok(i % 4 === 2 ? v > 0.25 : v < 0.1, `${i}: ${v}`));
});

test('a chord with another bass note gets its own shape', () => {
  const D = { root: 2, type: '', name: 'D' }, over = { root: 2, type: '', bass: 6, name: 'D/F#' };
  const chords = Array.from({ length: 64 }, (_, b) => ((b >> 2) % 2 ? over : D)), sheet = makeSheet(heard({ chords }), { part: 'strum', capo: 0 });
  const low = (bar) => Math.min(...sheet.voices[0].find((e) => e.t === bar * 48).n.map((n) => pitchOf(sheet, n))) % 12;
  assert.deepEqual([low(12), low(13)], [2, 6]);
});

test('a strum that is slightly spread out is written as one chord, and quick notes stay apart', () => {
  const beats = Array.from({ length: 17 }, (_, i) => i * 0.5), note = (start, pitch) => ({ start, end: start + 0.3, pitch, amp: 0.8, attack: 0.9 });
  // six strings 6 ms apart, right across the line between two sixteenths, then two quick single notes
  const strum = [40, 47, 52, 56, 59, 64].map((p, i) => note(1.045 + i * 0.006, p));
  const sheet = makeSheet({ instrument: 'guitar', duration: 8, beats, downbeats: [0, 4, 8, 12], chords: beats.map(() => null), notes: [note(0, 40), ...strum, note(2, 64), note(2.125, 67)] }, { capo: 0 });
  assert.deepEqual(sheet.voices[0].map((e) => e.n.length), [1, 6, 1, 1]);
});

test('a song that came without loudness, like the sample riff, still gets every kind of guitar part', () => {
  const song = heard();
  delete song.level;
  for (const part of ['strum', 'tune']) assert.ok(makeSheet(song, { part }).voices[0].length > 0, part);
});

// what a piano plays under the same chords: low octave on 1, then a broken chord with a tune note on top
const PIANO = Array.from({ length: 64 }, (_, b) => {
  const root = [43, 40, 36, 38][(b >> 2) % 4], third = root === 40 ? 3 : 4, at = b * 0.6, note = (t, pitch, amp = 0.7) => ({ start: at + t, end: at + t + 0.28, pitch, amp, attack: 0.9 });
  return [...(b % 4 ? [] : [note(0, root)]), note(0.002, root + 12 + [0, 7, third, 7][b % 4]), note(0.3, root + 12 + 7), note(0.004, TUNE[b % 8])];
}).flat();

test('what a piano plays is moved to guitar: same rhythm, bass and tune, in reach of one hand', () => {
  for (const capo of ['auto', 0, 3]) for (const tuning of ['standard', 'dropD']) {
    const sheet = makeSheet(heard({ piano: PIANO, pianoShare: 0.8 }), { capo, tuning }), [voice] = sheet.voices;
    assert.equal(sheet.part, 'piano');
    assert.ok(voice.every((e) => holdable(e.n) && e.n.every((n) => n.f >= 0 && n.f <= 14)));
    const at = (t) => voice.find((e) => e.t === t)?.n.map((n) => pitchOf(sheet, n)) ?? [];
    let tune = 0, bass = 0, between = 0;
    for (let b = 0; b < 64; b++) {
      const p = at(b * BEAT);
      if (Math.max(...p) % 12 === TUNE[b % 8] % 12) tune++;
      if (b % 4 === 0 && Math.min(...p) % 12 === [7, 4, 0, 2][(b >> 2) % 4]) bass++;
      if (at(b * BEAT + 6).length) between++;
    }
    assert.ok(tune >= 58 && bass >= 14 && between === 64, `${capo} ${tuning}: ${tune} ${bass} ${between}`);
    assert.equal(readSong(writeSong(sheet)).sheet.part, 'piano');
    writeSheet(sheet);
  }
  assert.equal(makeSheet(heard({ piano: PIANO, pianoShare: 0.3 })).part, 'tune'); // mostly other instruments
});

test('a riff that comes back is played in the same place each time, whatever comes before it', () => {
  const riff = [52, 56, 63, 57, 59, 66, 59, 56], S = TUNINGS.standard.strings, notes = [];
  const bar = (b, pitches) => pitches.forEach((pitch, i) => notes.push({ start: b * 2 + i / 4, end: b * 2 + (i + 1) / 4, pitch, amp: 0.8, attack: 0.9, sure: 0.9 }));
  const high = [76, 74, 73, 71, 73, 74, 76, 78];
  [riff, riff, high, riff, riff, high, riff].forEach((p, b) => bar(b, p));
  const beats = Array.from({ length: 29 }, (_, i) => i / 2);
  const sheet = makeSheet({ instrument: 'guitar', duration: 14, beats, downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0), chords: beats.map(() => null), notes }, { part: 'recorded', capo: 0 });
  const bars = [0, 1, 3, 4, 6].map((b) => sheet.voices[0].filter((e) => Math.floor(e.t / 48) === b).map((e) => `${e.n[0].s}/${e.n[0].f}`).join(' '));
  assert.equal(new Set(bars).size, 1, bars.join('\n'));
  assert.deepEqual(sheet.voices[0].map((e) => S[e.n[0].s] + e.n[0].f), [riff, riff, high, riff, riff, high, riff].flat(), 'every note is still there');
});

test('minor keys written with sharps are named with sharps', () => {
  const scale = [1, 3, 4, 6, 8, 9, 11], notes = [...scale, 1, 1, 8, 4].map((p, i) => ({ start: i, end: i + 1, pitch: 60 + p, amp: 1 }));
  assert.deepEqual([findKey(notes).name, findKey(notes).signature], ['C# minor', 'E']);
});
