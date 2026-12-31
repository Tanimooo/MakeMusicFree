import test from 'node:test';
import assert from 'node:assert/strict';
import { suits, placeChart, readChart, readChord } from '../js/chart.js';
import { parseChord } from '../js/chords.js';

const names = (chart) => chart.lines.map((l) => l.chords.map((c) => 'C C# D Eb E F F# G Ab A Bb B'.split(' ')[c.root] + c.type).join(' '));

test('reads chords over words, and leaves the words alone', () => {
  const chart = readChart(`Capo: 3rd fret
[Verse 1]
G          Em
A made up line about a day
C      D/F#
Am I in time or am I late

[Chorus]
| C  G | Am  F | (x2)
[Verse 2]
[Chorus]`);
  assert.equal(chart.capo, 3);
  assert.deepEqual(names(chart), ['G Em', 'C D', 'C G Am F', 'C G Am F', 'G Em', 'C D', 'C G Am F', 'C G Am F']);
  assert.equal(chart.lines[1].chords[1].bass, 6);
});

test('reads other ways to write a chart', () => {
  assert.deepEqual(names(readChart('[G]Some [D]made up [Em7]words\nno chords here')), ['G D Em7']);
  assert.deepEqual(names(readChart('[ch]Bb[/ch]   [ch]Gm[/ch]\nwords')), ['Bb Gm']);
  assert.deepEqual(names(readChart('Verse: C - G - Am - F x2')), ['C G Am F', 'C G Am F']);
  assert.deepEqual(names(readChart('C-G-Am-F')), ['C G Am F']);
  assert.deepEqual(names(readChart('e|--0--2--3--|\nB|--1--3--0--|\nE  A')), ['E A']);
  assert.deepEqual(names(readChart('A day in the sun\nI am not a chord')), []);
  assert.equal(readChart('Capo 2\nno chords').lines.length, 0);
});

test('turns unusual chords into the closest one the library has', () => {
  for (const [text, want] of [['F#m11', 'F#m7'], ['Bb6/9', 'Bb'], ['Cmaj13', 'Cmaj7'], ['G(add9)', 'Gadd9'], ['Dm7sus2', 'Dm7'], ['E♭', 'Eb'], ['A7sus4', 'A7sus4'], ['Gm7b5', 'Gm7b5']]) assert.deepEqual(readChord(text), parseChord(want), text);
  for (const text of ['Hello', 'Add', 'Bad', 'Go', 'a', 'Am I']) assert.equal(readChord(text), null, text);
});

const beatsOf = (text, each) => text.split(' ').flatMap((n) => new Array(each).fill({ ...parseChord(n), name: n }));
const bars = (n) => Array.from({ length: n / 4 }, (_, i) => i * 4);

test('finds when each chord is played, in another key and with parts repeated', () => {
  const played = beatsOf('Bb Gm Eb F Bb Gm Eb F Eb Bb F F Bb Gm Eb F Eb Bb F F', 4);
  const heard = played.map((c, i) => (i % 11 === 5 ? null : i % 13 === 6 ? { ...parseChord('C'), name: 'C' } : c)); // with slips
  const got = placeChart(readChart('Capo 3\nVerse:\nG Em C D\nChorus:\nC G D D'), suits(heard), bars(heard.length));
  assert.equal(got.up, 3);
  assert.deepEqual(got.chords.map((c) => c.name), played.map((c) => c.name));
  assert.ok(got.match > 0.7);
});

test('says when a chart is of another song', () => {
  const heard = beatsOf('C Am F G C Am F G Dm G C C', 4);
  assert.ok(placeChart(readChart('Eb Bm G# Dm F#m\nC#m B Ebm Caug Bm'), suits(heard), bars(heard.length)).match < 0.8);
  assert.equal(placeChart(readChart('nothing'), suits(heard), []), null);
});
