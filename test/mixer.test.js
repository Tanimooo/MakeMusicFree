import test from 'node:test';
import assert from 'node:assert/strict';
import { audible, pace, tempoMap, timeAt } from '../js/mixer.js';
import { stretch } from '../js/stretch.js';
import { dropHidden, hiddenNotes, simplified } from '../js/simplify.js';
import { makeSheet, shownVoices } from '../js/score.js';
import { toMusicXml } from '../js/musicxml.js';
import { eventAt, insertBar, setNotes } from '../js/editor.js';

const make = (instrument = 'guitar', more = {}) => ({
  instrument, title: 'Test', tuning: 'standard', capo: 0, bars: 3, tempo: 100, perBar: 4, key: { name: 'C major', signature: 'C' }, triplets: [], chords: [],
  voices: [[
    { t: 0, d: 12, n: [{ s: 1, f: 3, c: 0.9 }, { s: 2, f: 2, c: 0.2 }] }, { t: 12, d: 12, n: [{ s: 3, f: 0, c: 0.1 }] },
    { t: 24, d: 12, n: [{ s: 4, f: 1 }] }, { t: 36, d: 12, n: [{ s: 0, f: 3, c: 0.1 }] },
    { t: 48, d: 12, n: [{ s: 0, f: 3, c: 0.1 }] }, { t: 60, d: 36, n: [{ s: 1, f: 0, c: 0.8 }] }, { t: 96, d: 48, n: [{ s: 1, f: 2, c: 0.1 }] },
  ]], ...more,
});

test('the slider hides only unsure notes and changes nothing in the sheet', () => {
  const sheet = make('guitar', { simplify: 50 }), before = JSON.stringify(sheet), [v] = simplified(sheet).voices;
  assert.deepEqual(v.map((e) => [e.t, e.d, e.n.length]), [[0, 24, 1], [24, 12, 1], [60, 36, 1]]);
  assert.equal(hiddenNotes(sheet), 5);
  assert.equal(JSON.stringify(sheet), before);
  assert.equal(simplified({ ...sheet, simplify: 0 }).voices, sheet.voices);
});

test('notes a person entered stay at every setting, with their length', () => {
  const [v] = simplified(make('guitar', { simplify: 100 })).voices;
  assert.deepEqual(v.find((e) => e.t === 24), { t: 24, d: 12, n: [{ s: 4, f: 1 }] });
});

test('exports leave out what the page leaves out', () => {
  const sheet = make('guitar', { simplify: 50 });
  assert.equal(shownVoices(sheet, 'full')[0].length, 3);
  assert.ok(toMusicXml(sheet, 'full').length < toMusicXml({ ...sheet, simplify: 0 }, 'full').length);
});

test('an edit next to hidden notes keeps what is on the page and what was typed', () => {
  const sheet = make('guitar', { simplify: 50 }), page = simplified(sheet).voices[0];
  dropHidden(sheet, 0, 36);
  assert.deepEqual(simplified(sheet).voices[0], page);
  assert.equal(eventAt(sheet, 0, 36), null);
  setNotes(sheet, 0, 36, [{ s: 5, f: 7 }], 24);
  assert.deepEqual(eventAt(sheet, 0, 36), { t: 36, d: 24, n: [{ s: 5, f: 7 }] });
  sheet.simplify = 100;
  assert.ok(simplified(sheet).voices[0].some((e) => e.t === 36));
  // no two events overlap
  sheet.voices[0].forEach((e, i, all) => assert.ok(!i || all[i - 1].t + all[i - 1].d <= e.t));
});

test('every beat of a new sheet knows its place in the recording', () => {
  const beats = Array.from({ length: 20 }, (_, i) => 1 + i * 0.5);
  const notes = beats.slice(4, 16).map((t) => ({ start: t, end: t + 0.4, pitch: 52, amp: 0.8, attack: 0.9 }));
  const sheet = makeSheet({ instrument: 'guitar', duration: 12, beats, downbeats: [0, 4, 8, 12, 16], chords: beats.map(() => null), notes });
  assert.equal(sheet.sync.length, sheet.bars * sheet.perBar);
  assert.ok(Math.abs(timeAt(sheet, 0) - 3) < 0.01);
  assert.ok(Math.abs(timeAt(sheet, 960 * 2.5) - 4.25) < 0.01);
  assert.ok(sheet.voices[0].every((e) => e.n.every((n) => n.c > 0.5 && n.c <= 1)));
  assert.ok(tempoMap(sheet).every(({ bpm }) => Math.abs(bpm - 120) < 1));
  sheet.tempo = 60;
  assert.equal(pace(sheet), 0.5);
  assert.ok(Math.abs(tempoMap(sheet)[3].bpm - 60) < 1);
  insertBar(sheet, 1);
  assert.equal(timeAt(sheet, 960 * 5), null);
  assert.ok(Math.abs(timeAt(sheet, 960 * 8) - 5) < 0.01);
});

test('solo wins over the switches, and missing tracks never sound', () => {
  const t = (on, solo = false) => ({ on, solo }), all = { original: true, stem: true, synth: true };
  assert.deepEqual(audible({ original: t(true), stem: t(false), synth: t(true) }, all), ['original', 'synth']);
  assert.deepEqual(audible({ original: t(true), stem: t(false, true), synth: t(true) }, all), ['stem']);
  assert.deepEqual(audible({ original: t(true), stem: t(false, true), synth: t(true) }, { ...all, stem: false }), ['original', 'synth']);
});

test('a recording played slower or faster keeps its pitch, its level and its timing', () => {
  const tone = Float32Array.from({ length: 44100 * 4 }, (_, i) => 0.6 * Math.sin((2 * Math.PI * 330 * i) / 44100) * (i < 88200 ? 0.5 : 1));
  for (const rate of [0.5, 0.75, 1.3]) {
    const [out] = stretch([tone, tone], rate), peak = (from, to) => out.slice(Math.round(from * 44100 / rate), Math.round(to * 44100 / rate)).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.equal(out.length, Math.floor(tone.length / rate));
    let ups = 0;
    for (let i = 22051; i <= 22050 + 44100; i++) ups += out[i - 1] < 0 && out[i] >= 0;
    assert.ok(Math.abs(ups - 330) < 3, `${ups} Hz at ${rate}`);
    assert.ok(Math.abs(peak(0.5, 1.9) - 0.3) < 0.02 && Math.abs(peak(2.1, 3.9) - 0.6) < 0.02);
  }
});

test('two tracks slowed down together stay together', () => {
  const noise = Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i * i * 0.0007) * 0.5), half = noise.map((v) => v / 2);
  const [a] = stretch([noise], 0.75), [b] = stretch([half], 0.75, [noise]);
  assert.ok(a.every((v, i) => Math.abs(v / 2 - b[i]) < 1e-6));
});
