// Writing music from a blank page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ALL_KEYS, blankSheet, setUp } from '../js/blank.js';
import { BEAT, stepAt, writeSheet } from '../js/score.js';
import { readSong, writeSong } from '../js/songfile.js';
import { toMusicXml } from '../js/musicxml.js';
import * as ed from '../js/editor.js';

const mod = { exports: {} };
vm.runInThisContext(`(function (module, exports) {${readFileSync(new URL('../vendor/alphatab/alphaTab.min.js', import.meta.url), 'utf8')}\n})`)(mod, mod.exports);
const at = mod.exports;
const parse = (sheet) => at.importer.ScoreLoader.loadAlphaTex(writeSheet(sheet), new at.Settings());
const beats = (sheet, voice = 0) => parse(sheet).tracks[0].staves[voice].bars.flatMap((b) => b.voices[0].beats);
const plain = (x) => JSON.parse(JSON.stringify(x));
const NOTE = { guitar: { s: 2, f: 4 }, piano: { p: 64 }, drums: { p: 51 } };

test('a blank page can be drawn, exported, saved and opened again, in every key and tuning', () => {
  for (const instrument of ['guitar', 'piano', 'drums']) for (const { name } of ALL_KEYS) {
    const s = blankSheet(instrument, { title: ' My  song ', tempo: '90', perBar: '3', key: name, tuning: 'dropD', capo: '2' });
    assert.deepEqual([s.title, s.tempo, s.perBar, s.capo], ['My song', 90, 3, instrument === 'guitar' ? 2 : 0]);
    assert.equal(beats(s).length, s.bars);
    assert.ok(toMusicXml(s).includes('<rest/>'));
    assert.deepEqual(plain(readSong(writeSong(s)).sheet), plain(s), `${instrument} in ${name}`);
  }
});

test('nonsense in the form falls back to something that works', () => {
  const s = blankSheet('guitar', { tempo: 'x', perBar: '99', key: 'H dur', tuning: 'constructor', capo: '' });
  assert.deepEqual([s.tempo, s.perBar, s.key.name, s.tuning, s.capo], [100, 7, 'C major', 'standard', 0]);
});

test('writing note after note fills the bar in the picked lengths, triplets too', () => {
  const s = blankSheet('guitar');
  let t = 0;
  for (const pen of [6, 6, 4, 4, 4, 18, 3, 3]) {
    ed.putNotes(s, { voice: 0, t, pen }, [NOTE.guitar]);
    t = ed.stepFrom(s, 0, t, 1, pen);
  }
  assert.deepEqual(s.voices[0].map((e) => [e.t, e.d]), [[0, 6], [6, 6], [12, 4], [16, 4], [20, 4], [24, 18], [42, 3], [45, 3]]);
  assert.deepEqual(s.triplets, [1]);
  assert.equal(t, 48);
  while (ed.stepFrom(s, 0, t, -1, 6) !== null) t = ed.stepFrom(s, 0, t, -1, 6);
  assert.equal(t, 0);
});

test('silence can be stepped through, and a note can go in the middle of it', () => {
  const s = blankSheet('piano');
  assert.equal(ed.stepFrom(s, 1, 0, 1, 12), 12);
  ed.putNotes(s, { voice: 1, t: 30, pen: 48 }, [{ p: 40 }]);
  assert.deepEqual(s.voices[1], [{ t: 30, d: 48, n: [{ p: 40 }] }]);
  ed.putNotes(s, { voice: 1, t: 24, pen: 48 }, [{ p: 41 }]);
  assert.equal(s.voices[1][0].d, 6); // up to the next note
  assert.equal(ed.stepFrom(s, 0, s.bars * 48 - 12, 1, 12), null);
});

test('a chord name over a rest shows where it was put', () => {
  const s = blankSheet('guitar');
  ed.setChord(s, 0, 'C'); ed.setChord(s, 24, 'G');
  assert.deepEqual(beats(s).filter((b) => b.hasChord).map((b) => [Math.round(b.absolutePlaybackStart / 80), b.chord.name]), [[0, 'C'], [24, 'G']]);
  const first = toMusicXml(s).match(/<measure number="1">.*?<\/measure>/s)[0];
  assert.equal(first.match(/<harmony>/g).length, 2);
});

test('repeating a bar fills the empty one after it, or adds one', () => {
  const s = blankSheet('drums');
  for (const t of [0, 12, 24, 36]) ed.putNotes(s, { voice: 0, t, pen: t === 12 ? 4 : 12 }, [NOTE.drums]);
  ed.repeatBar(s, 0);
  assert.equal(s.bars, 4);
  ed.repeatBar(s, 0);
  assert.equal(s.bars, 5);
  assert.deepEqual(s.voices[0].map((e) => e.t), [0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 132]);
  assert.deepEqual([...s.triplets].sort((a, b) => a - b), [1, 5, 9]);
});

test('page setup keeps every note, also with other bars', () => {
  const s = blankSheet('guitar');
  for (let t = 0; t < 192; t += 12) ed.putNotes(s, { voice: 0, t, pen: 12 }, [NOTE.guitar]);
  const was = plain(s.voices);
  setUp(s, { ...s, key: 'E minor', perBar: '3' });
  assert.deepEqual([s.bars, s.key.signature, plain(s.voices)], [6, 'G', was]);
  assert.equal(beats(s).filter((b) => !b.isRest).length, 16);
});

for (const instrument of ['guitar', 'piano', 'drums']) test(`any mix of writing on a blank ${instrument} page fits and can be drawn`, () => {
  let seed = 11;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const s = blankSheet(instrument, { perBar: 4 }), at = s.voices.map(() => 0), pens = [48, 36, 24, 18, 12, 9, 8, 6, 4, 3];
  for (let i = 0; i < 400; i++) {
    const voice = rnd(s.voices.length), pen = pens[rnd(pens.length)], op = rnd(12), t = at[voice] = Math.min(at[voice], s.bars * 48 - 12), ev = ed.eventAt(s, voice, t);
    if (op < 4) ed.putNotes(s, { voice, t, pen }, [NOTE[instrument]]);
    else if (op === 4) ed.setNotes(s, voice, t, []);
    else if (op === 5 && ev) ed.setLength(ev, ed.fitLength(s, voice, ev.t, pen));
    else if (op === 6 && s.bars < 8) ed.repeatBar(s, Math.floor(t / 48));
    else if (op === 7 && s.bars > 3) ed.deleteBar(s, rnd(s.bars));
    else {
      const to = ed.stepFrom(s, voice, t, rnd(4) ? 1 : -1, pen);
      if (to !== null) { assert.notEqual(to, t); at[voice] = to; } else at[voice] = 0;
      assert.equal((at[voice] % BEAT) % stepAt(s, at[voice]), 0, `step ${i}: on the grid`);
    }
    s.voices.forEach((list, v) => {
      list.forEach((e, k) => {
        assert.ok(e.d > 0 && e.t + e.d <= (list[k + 1]?.t ?? s.bars * 48), `step ${i}: ${JSON.stringify(e)} fits`);
        for (const x of [e.t, e.t + e.d]) assert.equal((x % BEAT) % stepAt(s, x), 0, `step ${i}: ${x} is on the grid`);
      });
      const drawn = beats(s, v).filter((b) => b.notes.some((n) => !n.isTieDestination)).map((b) => ed.tickOf(s, b));
      assert.deepEqual(drawn, list.map((e) => e.t), `step ${i}`);
    });
    for (const b of parse(s).tracks[0].staves[0].bars) assert.equal(b.voices[0].beats.reduce((n, x) => n + x.playbackDuration, 0), 3840);
  }
});

test('hammer-ons, pull-offs and slides are drawn, saved and exported, and only into the next note on the string', () => {
  const s = blankSheet('guitar'), put = (t, pen, notes) => ed.putNotes(s, { voice: 0, t, pen }, notes), key = (t, k, line = 2) => ed.keyAction(s, { voice: 0, t, pen: 12, line }, { key: k }).edit(s);
  put(0, 12, [{ s: 2, f: 5 }, { s: 5, f: 0 }]); key(0, 'h');
  assert.ok(!writeSheet(s).includes('{h}'), 'nothing to lead into yet');
  put(12, 12, [{ s: 2, f: 7 }]); key(12, 'h');
  put(24, 48, [{ s: 2, f: 5 }]); key(24, 's'); // tied over the bar line
  put(72, 12, [{ s: 2, f: 9 }]); key(72, 's');
  put(96, 12, [{ s: 2, f: 7 }]); // after a rest
  const read = (score) => score.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats).flatMap((b) => b.notes).filter((n) => n.string === 3).map((n) => `${n.fret}${n.isHammerPullOrigin ? 'h' : ''}${n.slideOutType ? 's' : ''}`);
  const want = ['5h', '7h', '5', '5s', '9', '7'];
  assert.deepEqual(read(parse(s)), want);
  assert.deepEqual(read(at.importer.ScoreLoader.loadScoreFromBytes(new at.exporter.Gp7Exporter().export(parse(s), new at.Settings()))), want);
  assert.deepEqual(plain(readSong(writeSong(s)).sheet), plain(s));
  const file = new at.midi.MidiFile();
  new at.midi.MidiFileGenerator(parse(s), new at.Settings(), new at.midi.AlphaSynthMidiFileHandler(file, true)).generate();
  assert.equal(file.events.filter((e) => e.type === at.midi.MidiEventType.NoteOn).length, 6);
  const xml = toMusicXml(s), count = (re) => xml.match(re)?.length ?? 0;
  assert.deepEqual([count(/<hammer-on type="start"/g), count(/<pull-off type="start"/g), count(/<pull-off type="stop"/g), count(/<slide type="start"/g), count(/<slide type="stop"/g), count(/<slur /g)], [1, 1, 1, 2, 2, 8]);
  key(24, '+'); assert.equal(ed.eventAt(s, 0, 24).n[0].x, 's', 'another fret keeps the slide');
  ed.split(s, 0, ed.eventAt(s, 0, 24)); assert.deepEqual(s.voices[0].filter((e) => e.t >= 24 && e.t < 72).map((e) => e.n[0].x), [undefined, 's']);
  key(0, 'h'); assert.equal(ed.eventAt(s, 0, 0).n[0].x, undefined);
});

test('bends are drawn, saved and exported, and never on an open string', () => {
  const s = blankSheet('guitar'), sel = (t) => ({ voice: 0, t, pen: 12, line: 2 }), put = (t, pen, f) => ed.putNotes(s, { ...sel(t), pen }, [{ s: 2, f }]), x = (t) => ed.eventAt(s, 0, t).n[0].x;
  const key = (t, k) => ed.keyAction(s, sel(t), { key: k })?.edit(s);
  ['b1', 'b2', 'b3', 'b1r', 'b2r', 'b3r'].forEach((b, i) => { put(i * 12, 12, 7); ed.lead(s, sel(i * 12), 2, b); });
  put(84, 24, 7); key(84, 'b'); // tied over the bar line
  put(120, 12, 0); key(120, 'b'); ed.lead(s, sel(120), 2, 'b2');
  assert.equal(x(120), undefined);
  const read = (score) => score.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats).flatMap((b) => b.notes).filter((n) => !n.isTieDestination).map((n) => (n.bendPoints ?? []).map((p) => p.value).join());
  const want = ['0,2', '0,4', '0,6', '0,2,2,0', '0,4,4,0', '0,6,6,0', '0,4', ''];
  assert.deepEqual(read(parse(s)), want);
  assert.deepEqual(read(at.importer.ScoreLoader.loadScoreFromBytes(new at.exporter.Gp7Exporter().export(parse(s), new at.Settings()))), want);
  assert.deepEqual(plain(readSong(writeSong(s)).sheet), plain(s));
  const file = new at.midi.MidiFile();
  new at.midi.MidiFileGenerator(parse(s), new at.Settings(), new at.midi.AlphaSynthMidiFileHandler(file, true)).generate();
  assert.equal(file.events.filter((e) => e.type === at.midi.MidiEventType.NoteOn).length, 8);
  const xml = toMusicXml(s);
  assert.deepEqual([...xml.matchAll(/<bend-alter>(.*?)<\/bend-alter>/g)].map((m) => +m[1]), [1, 2, 3, 1, -1, 2, -2, 3, -3, 2]);
  assert.equal(xml.match(/<release\/>/g).length, 3);
  key(12, '+'); assert.equal(x(12), 'b2');
  key(12, '0'); assert.equal(x(12), undefined, 'gone on an open string');
  key(0, 's'); assert.equal(x(0), 's', 'a slide takes its place');
  key(84, 'b'); assert.equal(x(84), undefined);
});
