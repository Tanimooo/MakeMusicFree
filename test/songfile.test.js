import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeSheet, writeSheet } from '../js/score.js';
import { SongError, readSong, writeSong } from '../js/songfile.js';
import { insertBar } from '../js/editor.js';
import { useChord } from '../js/chordpicker.js';
import { toMusicXml } from '../js/musicxml.js';

const heard = JSON.parse(readFileSync(new URL('../samples/indie-riff.json', import.meta.url)));
const riff = () => {
  const rate = 44100, mix = [0, 1].map(() => Float32Array.from({ length: rate * 20 }, (_, i) => Math.sin(i / 20) * ((i % 22050) / 22050)));
  const sheet = makeSheet({ ...heard, mix }, { title: 'Sample indie riff' });
  sheet.recording = { name: 'Sample indie riff', seconds: 20.12 };
  return sheet;
};
/** As it would be after a save in the browser: no undefined fields. */
const plain = (x) => JSON.parse(JSON.stringify(x));
const same = (sheet) => { const { sheet: back, whole } = readSong(writeSong(sheet)); assert.ok(whole); assert.deepEqual(plain(back), plain(sheet)); };

// This also fails when a sheet gets a field that the song file forgets.
test('a detected sheet comes back exactly, with every field', () => same(riff()));

test('edits, own shapes, strum and lyrics come back too', () => {
  const s = riff();
  insertBar(s, 1);
  s.voices[0][0].n = [{ s: 0, f: 12 }, { s: 5, f: 0 }];
  s.title = 'Notes "live" #2: it\'s | mine'; s.simplify = 35; s.tempo = 92;
  s.strum = ['D', '', 'd', 'u', '', 'U', 'd', ''];
  s.chords = s.chords.filter((c) => c.t > 60);
  useChord(s, 0, { name: 'Bedroom | chord 7', frets: [null, 3, 5, 0, 12, 0] });
  s.lyrics = [{ words: [{ t: -7, d: 5, text: 'Hey,' }, { t: 1, d: 11, text: '1:0+6' }] }, { words: [{ t: 50, d: 9, text: '"don\'t"' }] }];
  same(s);
  same({ ...s, lyrics: [], title: '' });
});

test('piano and drums come back', () => {
  const beats = Array.from({ length: 24 }, (_, i) => 0.5 + i * 0.5), downbeats = [0, 3, 6, 9, 12, 15, 18, 21];
  const notes = (ps) => beats.slice(1, 20).flatMap((t, i) => [0, 1 / 6, 1 / 3].map((o) => ({ start: t + o, end: t + o + 0.12, pitch: ps[i % ps.length], amp: 0.7 })));
  for (const [instrument, ps] of [['piano', [40, 61, 64, 47]], ['drums', [35, 42, 38, 47, 49]]]) {
    const s = makeSheet({ instrument, duration: 12, beats, downbeats, chords: beats.map(() => null), notes: notes(ps) }, { title: instrument });
    assert.ok(s.triplets.length && s.perBar === 3);
    same(s);
  }
});

test('text that lost its # and ``` marks, or has a message around it, still opens', () => {
  const s = riff(), text = writeSong(s);
  const chat = text.replace(/^#+ |^```$|^- /gm, '').replace(/\n/g, '\r\n').replace(/\n\r\n/g, '\n');
  assert.deepEqual(plain(readSong(chat).sheet), plain(s));
  assert.deepEqual(plain(readSong(`yo learn this for friday\n\n${text}\nsee you!`).sheet), plain(s));
});

test('half a song opens, but says so', () => {
  const text = writeSong(riff()), { sheet, whole } = readSong(text.slice(0, text.indexOf('\n4 | ')));
  assert.equal(whole, false);
  assert.ok(sheet.voices[0].length > 3);
});

test('mistakes are explained', () => {
  const text = writeSong(riff()), bad = (from, to, says) => assert.throws(() => readSong(text.replace(from, to)), (e) => e instanceof SongError && says.test(e.message), String(from));
  for (const nothing of ['', '  \n', 'hello', '# Song\n- tempo: 3', null]) assert.throws(() => readSong(nothing), SongError);
  bad('instrument: guitar', 'instrument: kazoo', /guitar, piano, drums/);
  bad(/bars: \d+/, 'bars: 1e9', /whole number/);
  bad(/tuning: \w+/, 'tuning: constructor', /standard/);
  bad(/\n1 \| .*/, '\n1 | 0+12 9/3', /^Line \d+ .*9\/3/);
  bad(/\n1 \| .*/, '\n999 | 0+12 5/3', /past the last bar/);
  bad('format: 1', 'format: 2', /newer/);
});

test('notes typed by hand always end up somewhere the score can write', () => {
  const text = writeSong({ ...riff(), bars: 2, sync: null, voices: [[]], chords: [] }).replace('\n1\n', '\n1 | 1+40 5/3 | 7+1 4/2 | 12+500 3/0\n').replace('\n2\n', '\n2 | 47+99 1/24 | 47+1 2/1\n');
  const { sheet } = readSong(text);
  assert.deepEqual(sheet.voices[0].map((e) => [e.t, e.d, e.n.length]), [[0, 6, 1], [6, 3, 1], [12, 81, 1], [93, 3, 2]]);
  writeSheet(sheet); toMusicXml(sheet, 'full');
});

test('a nasty file cannot smuggle anything in', () => {
  const text = writeSong(riff()).replace('## Notes', '## Chord shapes\n```\nx 0 2 2 1 0 __proto__\n0 0 0 0 0 0 <img src=x onerror=alert(1)>\n```\n\n## Notes').replace('- format: 1', '- format: 1\n- __proto__: 1\n- voices: 2');
  const { sheet } = readSong(text);
  assert.equal(Object.getPrototypeOf(sheet.shapes), Object.prototype);
  assert.ok(Object.values(sheet.shapes).every((f) => f.length === 6 && f.every((v) => v === null || Number.isInteger(v))));
  assert.deepEqual(Object.keys(sheet).filter((k) => !(k in riff())), []);
});
