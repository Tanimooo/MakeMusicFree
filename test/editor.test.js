import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { BEAT, stepAt, writeSheet } from '../js/score.js';
import * as ed from '../js/editor.js';

const mod = { exports: {} };
vm.runInThisContext(`(function (module, exports) {${readFileSync(new URL('../vendor/alphatab/alphaTab.min.js', import.meta.url), 'utf8')}\n})`)(mod, mod.exports);
const at = mod.exports;
const parse = (sheet) => at.importer.ScoreLoader.loadAlphaTex(writeSheet(sheet), new at.Settings());

const make = (instrument) => ({
  instrument, title: 'Test', tuning: 'standard', capo: 0, bars: 3, tempo: 100, perBar: 4, key: { name: 'C major', signature: 'C' }, triplets: [2, 5],
  chords: instrument === 'drums' ? [] : [{ t: 0, name: 'C' }, { t: 48, name: 'G' }],
  voices: {
    guitar: [[{ t: 0, d: 12, n: [{ s: 1, f: 3 }] }, { t: 12, d: 12, n: [{ s: 2, f: 2 }, { s: 3, f: 0 }] }, { t: 28, d: 20, n: [{ s: 4, f: 1 }] }, { t: 60, d: 36, n: [{ s: 0, f: 3 }] }]],
    piano: [[{ t: 0, d: 12, n: [{ p: 60 }, { p: 64 }] }, { t: 24, d: 24, n: [{ p: 67 }] }], [{ t: 0, d: 60, n: [{ p: 48 }] }]],
    drums: [[0, 1, 2, 3, 4, 5].map((i) => ({ t: i * 12, d: 12, n: [{ p: 35 }, { p: 42 }] }))],
  }[instrument],
});
const press = (sheet, sel, key, more = {}) => { const a = ed.keyAction(sheet, sel, { key, ...more }); a?.edit?.(sheet); return a; };

/** What the drawn score contains: [tick, notes] for every struck event. */
function struck(sheet, voice) {
  const out = [];
  for (const bar of parse(sheet).tracks[0].staves[voice].bars) {
    const beats = bar.voices[0].beats;
    assert.equal(beats.reduce((s, b) => s + b.playbackDuration, 0), sheet.perBar * 960, `bar ${bar.index} adds up`);
    for (const b of beats) {
      const n = b.notes.filter((x) => !x.isTieDestination).map((x) => (sheet.instrument === 'guitar' ? `${x.string - 1}:${x.fret}` : `${x.realValue}`));
      if (n.length) out.push([ed.tickOf(sheet, b), n.sort().join()]);
    }
  }
  return out;
}

test('typing frets, two digits, strings and delete on guitar', () => {
  const s = make('guitar'), sel = { voice: 0, t: 0, rest: 12, line: 1 };
  const one = press(s, sel, '1');
  assert.equal(s.voices[0][0].n[0].f, 1);
  const two = press(s, sel, '2', { typed: one.typed });
  assert.equal(two.again, true);
  assert.equal(s.voices[0][0].n[0].f, 12);
  assert.equal(press(s, sel, 'ArrowUp').line, 2);
  press(s, { ...sel, line: 5 }, '0');
  assert.deepEqual(s.voices[0][0].n, [{ s: 1, f: 12 }, { s: 5, f: 0 }]);
  press(s, sel, 'Delete');
  assert.deepEqual(s.voices[0][0].n, [{ s: 5, f: 0 }]);
  assert.equal(press(s, sel, 'x'), null);
});

test('a note typed on a long rest lasts one beat', () => {
  const s = make('guitar');
  press(s, { voice: 0, t: 96, rest: 48, line: 3 }, '7');
  assert.deepEqual(s.voices[0].at(-1), { t: 96, d: BEAT, n: [{ s: 3, f: 7 }] });
});

test('moving, swapping and adding notes on piano', () => {
  const s = make('piano'), sel = { voice: 0, t: 0, rest: 12, line: 64 };
  assert.equal(press(s, sel, 'ArrowDown').line, 63);
  assert.equal(press(s, { ...sel, line: 63 }, 'ArrowUp', { shift: true }).line, 75);
  assert.equal(press(s, { ...sel, line: 75 }, 'e').line, 76);
  press(s, { ...sel, line: 76 }, 'G', { shift: true });
  assert.deepEqual(s.voices[0][0].n.map((n) => n.p), [60, 76, 79]);
});

test('switching drums', () => {
  const s = make('drums'), sel = { voice: 0, t: 0, rest: 12, line: 42 };
  press(s, sel, '1'); press(s, sel, '2');
  assert.deepEqual(s.voices[0][0].n.map((n) => n.p), [38, 42]);
});

test('every edit to an event clears how sure the detection was, and leaves other events alone', () => {
  const edits = {
    swap: (s, sel) => press(s, sel, '9'), shorter: (s, sel) => press(s, sel, '['),
    later: (s, sel) => ed.nudge(s, 0, ed.eventAt(s, 0, sel.t), 1), split: (s, sel) => ed.split(s, 0, ed.eventAt(s, 0, sel.t)),
  };
  for (const [name, edit] of Object.entries(edits)) {
    const s = make('guitar');
    for (const e of s.voices[0]) for (const n of e.n) n.c = 0.2;
    edit(s, { voice: 0, t: 12, rest: 12, line: 2 });
    const left = s.voices[0].filter((e) => e.n.some((n) => 'c' in n)).map((e) => e.t);
    assert.deepEqual(left, [0, 28, 60], name);
  }
});

test('adding and deleting bars keeps the recording lined up', () => {
  const s = make('guitar');
  s.sync = Array.from({ length: 12 }, (_, i) => [i, i + 1]);
  ed.insertBar(s, 1);
  assert.deepEqual([s.sync.length, s.sync[3], s.sync[4], s.sync[7], s.sync[8]], [16, [3, 4], null, null, [4, 5]]);
  ed.deleteBar(s, 0);
  assert.deepEqual([s.sync.length, s.sync[0], s.sync[4]], [12, null, [4, 5]]);
});

test('chord names: a name written over a later note is found, replaced and cleared', () => {
  const s = make('guitar'); // the G at 48 is drawn over the note at 60 when the rest before it is skipped
  assert.equal(ed.chordAt(s, 60, 47).name, 'G');
  ed.setChord(s, 60, 'A"m', 47);
  assert.deepEqual(s.chords.map((c) => c.name), ['C', 'A"m']);
  struck(s, 0);
  ed.setChord(s, 60, '', 47);
  assert.equal(s.chords.length, 1);
});

for (const instrument of ['guitar', 'piano', 'drums']) test(`any mix of edits leaves a ${instrument} score that can be drawn and matches the sheet`, () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const s = make(instrument), keys = [...'0123456789+-[]abcdefg', 'ArrowUp', 'ArrowDown', 'Delete'];
  for (let i = 0; i < 400; i++) {
    const voice = rnd(s.voices.length), beats = parse(s).tracks[0].staves[voice].bars.flatMap((b) => b.voices[0].beats);
    const place = ed.placeOf(s, beats[rnd(beats.length)]), sel = { ...place, line: ed.pickLine(s, place) };
    const ev = ed.eventAt(s, voice, sel.t), bar = rnd(s.bars), op = rnd(12);
    if (op === 0 && ev) ed.nudge(s, voice, ev, rnd(2) ? 1 : -1);
    else if (op === 1 && ev) ed.split(s, voice, ev);
    else if (op === 2 && s.bars < 6) ed.insertBar(s, bar + 1);
    else if (op === 3 && rnd(2)) ed.deleteBar(s, bar);
    else if (op === 4 && voice === 0 && instrument !== 'drums') ed.setChord(s, sel.t, ['Am', 'Bb7', 'nonsense', ''][rnd(4)]);
    else press(s, sel, keys[rnd(keys.length)], { shift: !rnd(3) });
    s.voices.forEach((list, v) => {
      list.forEach((e, k) => {
        assert.ok(e.d > 0 && e.n.length && e.t + e.d <= (list[k + 1]?.t ?? s.bars * s.perBar * BEAT), `step ${i}: ${JSON.stringify(e)} fits`);
        assert.equal((e.t % BEAT) % stepAt(s, e.t), 0, `step ${i}: starts on the grid`);
      });
      const want = list.map((e) => [e.t, e.n.map((n) => (instrument === 'guitar' ? `${n.s}:${n.f}` : `${n.p}`)).sort().join()]);
      assert.deepEqual(struck(s, v), want, `step ${i}`);
    });
  }
});
