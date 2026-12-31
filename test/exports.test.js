// Checks that what goes into a sheet, edits included, comes out of the exported files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { toMusicXml } from '../js/musicxml.js';
import { BEAT, TUNINGS, shownVoices, writeSheet } from '../js/score.js';

const module = { exports: {} };
vm.runInThisContext(`(function (module, exports, require) {${readFileSync(new URL('../vendor/alphatab/alphaTab.min.js', import.meta.url))}\n})`)(module, module.exports, () => ({}));
const alphaTab = module.exports;

const base = { title: 'Test & <co>', tuning: 'standard', capo: 0, tempo: 96, perBar: 4, bars: 2, triplets: [], chords: [] };
const sheets = {
  guitar: { ...base, instrument: 'guitar', capo: 2, key: { signature: 'D' }, triplets: [1], chords: [{ t: 0, name: 'C' }, { t: 48, name: 'G' }],
    voices: [[{ t: 0, d: 12, n: [{ s: 1, f: 3 }, { s: 3, f: 0 }] }, { t: 12, d: 4, n: [{ s: 2, f: 2 }] }, { t: 16, d: 8, n: [{ s: 3, f: 0 }] }, { t: 36, d: 24, n: [{ s: 5, f: 0 }] }]] },
  piano: { ...base, instrument: 'piano', perBar: 3, key: { signature: 'Eb' }, chords: [{ t: 0, name: 'Eb' }],
    voices: [[{ t: 0, d: 12, n: [{ p: 63 }, { p: 67 }] }, { t: 18, d: 30, n: [{ p: 70 }] }], [{ t: 0, d: 36, n: [{ p: 39 }] }, { t: 45, d: 3, n: [{ p: 44 }] }]] },
  drums: { ...base, instrument: 'drums', key: null,
    voices: [[{ t: 0, d: 6, n: [{ p: 35 }, { p: 49 }] }, { t: 6, d: 6, n: [{ p: 42 }] }, { t: 12, d: 12, n: [{ p: 38 }] }, { t: 60, d: 12, n: [{ p: 47 }] }, { t: 72, d: 6, n: [{ p: 46 }, { p: 51 }] }, { t: 78, d: 6, n: [{ p: 48 }] }, { t: 84, d: 12, n: [{ p: 43 }] }]] },
};

/** [tick, pitch] of every note struck, straight from the sheet. */
const expected = (sheet, view) => shownVoices(sheet, view).flat().flatMap((ev) => ev.n.map((n) => [ev.t, n.p ?? TUNINGS[sheet.tuning].strings[n.s] + sheet.capo + n.f]));
const sorted = (list) => list.map(([t, p]) => `${t}:${p}`).sort();

function fromXml(xml, sheet) {
  const notes = [], barTicks = sheet.perBar * BEAT;
  const measures = [...xml.matchAll(/<measure .*?<\/measure>/gs)];
  assert.equal(measures.length, sheet.bars);
  measures.forEach(([measure], bar) => {
    let at = 0, start = 0;
    for (const [el] of measure.matchAll(/<note>.*?<\/note>|<backup>.*?<\/backup>/gs)) {
      const get = (tag) => el.match(new RegExp(`<${tag}>(.*?)</${tag}>`))?.[1];
      if (el.startsWith('<backup>')) { assert.equal(at, barTicks, `bar ${bar + 1} is full`); at -= +get('duration'); continue; }
      if (!el.includes('<chord/>')) { start = at; at += +get('duration'); }
      if (el.includes('<rest/>') || el.includes('<tie type="stop"/>') || (sheet.instrument === 'guitar' && get('staff') === '2')) continue;
      const pitch = sheet.instrument === 'drums' ? +el.match(/P1-I(\d+)/)[1]
        : 'C D EF G A B'.indexOf(get('step')) + +(get('alter') ?? 0) + 12 * (+get('octave') + 1);
      notes.push([bar * barTicks + start, pitch]);
    }
    assert.equal(at, barTicks, `bar ${bar + 1} is full`);
  });
  return notes;
}

const load = (sheet, view) => alphaTab.importer.ScoreLoader.loadAlphaTex(writeSheet(sheet, view));
const fromScore = (score) => score.tracks[0].staves.flatMap((s) => s.bars.flatMap((b) => b.voices.flatMap((v) => v.beats.flatMap((beat) =>
  beat.notes.filter((n) => !n.isTieDestination).map((n) => [Math.round(beat.absolutePlaybackStart / 80), n.isPercussion ? n.getPercussionArticulation().outputMidiNumber : n.realValue])))));

function fromMidi(score) {
  const file = new alphaTab.midi.MidiFile();
  new alphaTab.midi.MidiFileGenerator(score, new alphaTab.Settings(), new alphaTab.midi.AlphaSynthMidiFileHandler(file, true)).generate();
  assert.equal(String.fromCharCode(...file.toBinary().slice(0, 4)), 'MThd');
  return file.events.filter((e) => e.type === alphaTab.midi.MidiEventType.NoteOn && e.noteVelocity > 0).map((e) => [Math.round(e.tick / 80), e.noteKey]);
}

for (const [name, sheet] of Object.entries(sheets)) for (const view of name === 'drums' ? ['full'] : ['full', 'chords']) {
  test(`${name}, ${view}: MusicXML, MIDI and Guitar Pro hold the same notes as the sheet`, () => {
    const want = sorted(expected(sheet, view));
    assert.ok(want.length);
    assert.deepEqual(sorted(fromXml(toMusicXml(sheet, view), sheet)), want, 'MusicXML');
    const score = load(sheet, view);
    assert.deepEqual(sorted(fromMidi(score)), want, 'MIDI');
    const gp = alphaTab.importer.ScoreLoader.loadScoreFromBytes(new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings()));
    assert.deepEqual(sorted(fromScore(gp)), want, 'Guitar Pro');
    assert.equal(gp.tempo, sheet.tempo);
  });
}

test('triplets are bracketed in MusicXML', () => {
  const xml = toMusicXml(sheets.guitar);
  assert.equal(xml.match(/<tuplet type="start"\/>/g).length, 2); // notation and tab
  assert.equal(xml.match(/<tuplet type="stop"\/>/g).length, 2);
});
