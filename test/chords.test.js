import test from 'node:test';
import assert from 'node:assert/strict';
import { LIBRARY, chordFrets, chordShapes, nameChord, parseChord } from '../js/chords.js';
import { TUNINGS, shapeOf, shownVoices, writeSheet } from '../js/score.js';
import { wordChart } from '../js/chordsheet.js';
import { useChord } from '../js/chordpicker.js';
import { loudness, strumOf } from '../js/strum.js';
import { toMusicXml } from '../js/musicxml.js';

const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

test('every shape in the library plays its chord and fits a hand, in every tuning', () => {
  for (const root of ROOTS) for (const type of Object.keys(LIBRARY)) for (const over of ['', '/E', '/G', '/B', '/F#', '/C']) for (const [key, tune] of Object.entries(TUNINGS)) {
    const name = root + type + over, chord = parseChord(name), shapes = chordShapes(chord, tune);
    assert.ok(shapes.length || over, `${name} has a shape`);
    for (const f of shapes) {
      const label = `${name} ${key} ${f}`, on = f.filter((v) => v > 0);
      const pitches = f.flatMap((v, s) => (v === null ? [] : [tune.strings[s] + v]));
      const heard = new Set(pitches.map((p) => p % 12)), steps = LIBRARY[type][1].map((s) => (chord.root + s) % 12);
      for (const p of heard) assert.ok(steps.includes(p) || p === chord.bass, `${label}: wrong note ${p}`);
      // only the fifth may be left out, and only when other notes tell the chord apart
      for (const [i, p] of steps.entries()) assert.ok(heard.has(p) || (LIBRARY[type][1][i] === 7 && steps.length > 3) || over, `${label}: misses ${p}`);
      assert.equal(Math.min(...pitches) % 12, chord.bass ?? chord.root, `${label}: lowest note`);
      assert.ok(Math.max(...on, 0) <= 17 && (key === 'dropD' || !on.length || Math.max(...on) - Math.min(...on) <= 4), `${label}: too wide`);
    }
  }
});

test('chord names people type', () => {
  assert.deepEqual(parseChord('Bbmin7'), { root: 10, type: 'm7' });
  assert.deepEqual(parseChord('D/F#'), { root: 2, type: '', bass: 6 });
  assert.deepEqual(parseChord('C/C'), { root: 0, type: '' });
  for (const odd of ['', 'H', 'nonsense', 'Gconstructor', 'G/H', null]) assert.equal(parseChord(odd), null, odd);
  assert.deepEqual(chordFrets(parseChord('F'), {}), [1, 3, 3, 2, 1, 1]);
});

test('shapes get their own name back', () => {
  const pitches = (f) => f.flatMap((v, s) => (v === null ? [] : [TUNINGS.standard.strings[s] + v]));
  for (const n of ['C', 'F#m7', 'Bbmaj7', 'D/F#', 'G/B', 'Cadd9', 'E7', 'Asus2', 'B5', 'Gdim7']) assert.deepEqual(nameChord(pitches(chordFrets(parseChord(n), {}))), parseChord(n), n);
  assert.equal(nameChord([60, 61, 62]), null);
});

const song = (more = {}) => ({ instrument: 'guitar', title: 'T', tuning: 'standard', capo: 0, bars: 4, tempo: 100, perBar: 4, key: { signature: 'C' }, triplets: [], chords: [{ t: 0, name: 'C' }, { t: 60, name: 'My one' }, { t: 96, name: null }, { t: 144, name: 'G' }], shapes: { 'My one': [null, 0, 2, 2, 5, 0] }, voices: [[]], ...more });

const guitarOn = (on) => ({ voices: [[0, 1, 2, 3].flatMap((b) => on.map((t) => ({ t: b * 48 + t, d: 6, n: [{ s: 0, f: 3, c: 0.9 }] })))] });
test('the strum follows the song, and always suggests something', () => {
  assert.equal(strumOf(song()).from, 'usual');
  const steady = song(guitarOn([0, 12, 18, 30, 36, 42]));
  assert.deepEqual(strumOf(steady), { from: 'heard', loud: false, slots: ['d', '', 'D', 'u', '', 'u', 'D', 'u'] });
  assert.deepEqual(strumOf({ ...steady, loud: [1, 0.5, 0.6, 0.6, 0.5, 0.9, 0.6, 0.6] }).slots, ['D', '', 'd', 'u', '', 'U', 'd', 'u']);
  assert.equal(strumOf({ ...steady, strum: new Array(8).fill('D') }).from, 'yours');
  const loose = song({ voices: [[0, 12, 54, 66, 72, 90, 96, 102, 114, 126, 132, 150, 156, 168, 180].map((t) => ({ t, d: 6, n: [{ s: 0, f: 3 }] }))] });
  assert.equal(strumOf(loose).from, 'fits');
  for (const perBar of [2, 3, 4, 5, 6, 7]) for (const tempo of [60, 200]) {
    const { slots } = strumOf(song({ perBar, tempo }));
    assert.equal(slots.length, perBar * 2);
    assert.ok(slots.some((s) => 'DU'.includes(s) && s) && slots.some((s) => 'du'.includes(s) && s), `${perBar} at ${tempo}: hard and soft`);
  }
});

test('loudness finds the loud half beats of the bar', () => {
  const left = new Float32Array(44100 * 9), sync = Array.from({ length: 16 }, (_, i) => [i / 2, (i + 1) / 2]);
  for (let h = 0; h < 32; h++) for (let i = 0; i < 9000; i++) left[h * 11025 + i] = Math.sin(i / 20) * Math.exp(-i / 1500) * (h % 8 === 2 || h % 8 === 6 ? 0.8 : 0.3);
  const loud = loudness([left, left], sync, 4);
  assert.deepEqual(loud.map((v) => v > 0.8), [false, false, true, false, false, false, true, false]);
});

test('strummed chords change on time, use saved shapes and stay quiet where there is no chord', () => {
  const s = song({ triplets: [3] }), [list] = shownVoices(s, 'strum');
  assert.ok(list.every((e, i) => e.d > 0 && e.t + e.d <= (list[i + 1]?.t ?? 192)));
  assert.deepEqual(list.filter((e) => e.t >= 96 && e.t < 144), []);
  assert.deepEqual(list.find((e) => e.t === 60).n.map((n) => n.f), [0, 2, 2, 5, 0]);
  assert.ok(list.some((e) => e.t === 44 && e.stroke === 'u')); // the "and" of a triplet beat
  assert.match(writeSheet(s, 'strum'), /bu dy p\}/);
  assert.match(toMusicXml(s, 'strum'), /<words>My one<\/words>/);
});

test('chords land over the right words', () => {
  const words = (t, text) => ({ words: text.split(' ').map((w, i) => ({ t: t + i * 10, d: 9, text: w })) });
  const s = song({ bars: 8, chords: [{ t: 0, name: 'C' }, { t: 48, name: 'G' }, { t: 72, name: 'Am' }, { t: 192, name: 'F' }, { t: 336, name: 'C' }], lyrics: [words(52, 'one two three'), words(300, 'four five six seven')] });
  const rows = wordChart(s).map((r) => r.words.map((w) => `${w.ghost ? `(${w.ghost})` : ''}${w.chords.map((c) => c.name).join()}:${w.text}`).join(' '));
  assert.deepEqual(rows, ['C:', 'G:one :two Am:three', 'F:', '(F):four :five :six C:seven']);
});

test('a chosen shape travels with the song, and renaming can cover every copy', () => {
  const s = song({ chords: [{ t: 0, name: 'C' }, { t: 48, name: 'G' }, { t: 96, name: 'C' }], shapes: {} });
  useChord(s, 0, { name: 'Sad one', frets: [null, 3, 2, 0, 0, 0], all: true, old: 'C' });
  assert.deepEqual(s.chords.map((c) => c.name), ['Sad one', 'G', 'Sad one']);
  assert.deepEqual(shapeOf(s, 'Sad one'), [null, 3, 2, 0, 0, 0]);
  useChord(s, 48, { name: 'G', frets: [3, 2, 0, 0, 3, 3] });
  assert.deepEqual(shapeOf(s, 'G'), [3, 2, 0, 0, 3, 3]);
  useChord(s, 48, { name: 'G', frets: [3, 2, 0, 0, 0, 3] });
  assert.ok(!('G' in s.shapes)); // back to the library's own
});
