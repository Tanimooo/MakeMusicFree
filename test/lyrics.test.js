import test from 'node:test';
import assert from 'node:assert/strict';
import { addLine, lineText, moveLyrics, placeLyrics, setLine, sungAt } from '../js/lyrics.js';
import { deleteBar, insertBar } from '../js/editor.js';
import { align, loudness, pieces, sungParts, toVoice, whisperMel } from '../js/listen.js';
import { separate } from '../js/separate.js';

const make = () => ({ // half a second to a beat, first bar line at 1 s
  instrument: 'guitar', bars: 3, perBar: 4, tempo: 120, triplets: [], chords: [], voices: [[]],
  sync: Array.from({ length: 12 }, (_, b) => [1 + b / 2, 1.5 + b / 2]),
});
const heard = [
  [{ start: 0.75, end: 1, text: 'Oh' }, { start: 1, end: 1.5, text: 'hello' }, { start: 1.5, end: 2, text: 'moon' }],
  [{ start: 3, end: 3.5, text: 'Stay' }, { start: 3.5, end: 4, text: 'here' }],
];
const times = (s) => s.lyrics.map((l) => l.words.map((w) => [w.t, w.d, w.text]));

test('words land on the beat they are sung on, pickups before the first bar', () => {
  const s = make();
  s.lyrics = placeLyrics(heard, s);
  assert.deepEqual(times(s), [[[-6, 6, 'Oh'], [0, 12, 'hello'], [12, 12, 'moon']], [[48, 12, 'Stay'], [60, 12, 'here']]]);
  assert.deepEqual(sungAt(s.lyrics, 15), { line: 0, word: 2 });
  assert.deepEqual(sungAt(s.lyrics, 30), { line: 0, word: -1 });
  assert.deepEqual(sungAt(s.lyrics, -20), { line: -1, word: -1 });
});

test('lyrics follow bars that are added, removed or start elsewhere', () => {
  const s = make();
  s.lyrics = placeLyrics(heard, s);
  insertBar(s, 1);
  assert.equal(s.lyrics[1].words[0].t, 96);
  deleteBar(s, 1);
  assert.equal(s.lyrics[1].words[0].t, 48);
  const later = { ...make(), sync: make().sync.map(([a, b]) => [a + 2, b + 2]) };
  later.lyrics = moveLyrics(s, later);
  assert.equal(later.lyrics[1].words[0].t, 0);
  deleteBar(s, 0);
  assert.deepEqual(times(s), [[[-6, 6, 'Oh']], [[0, 12, 'Stay'], [12, 12, 'here']]]);
});

test('fixing a line keeps the time of every word that stays', () => {
  const s = make();
  const reset = () => { s.lyrics = placeLyrics(heard, s); };
  reset(); setLine(s, 0, 'Oh yellow moon');
  assert.deepEqual(times(s)[0], [[-6, 6, 'Oh'], [0, 12, 'yellow'], [12, 12, 'moon']]);
  reset(); setLine(s, 0, 'Oh hell no moon');
  assert.deepEqual(times(s)[0], [[-6, 6, 'Oh'], [0, 6, 'hell'], [6, 6, 'no'], [12, 12, 'moon']]);
  reset(); setLine(s, 0, 'Oh hello big moon');
  assert.deepEqual(times(s)[0], [[-6, 6, 'Oh'], [0, 6, 'hello'], [6, 6, 'big'], [12, 12, 'moon']]);
  reset(); setLine(s, 0, 'So oh hello moon');
  assert.equal(lineText(s.lyrics[0]), 'So oh hello moon');
  reset(); setLine(s, 0, 'And Oh hello moon');
  assert.deepEqual(times(s)[0].map((w) => w[2]), ['And', 'Oh', 'hello', 'moon']);
  reset(); setLine(s, 0, 'Oh moon');
  assert.deepEqual(times(s)[0], [[-6, 6, 'Oh'], [12, 12, 'moon']]);
  reset(); setLine(s, 0, ' ');
  assert.equal(s.lyrics.length, 1);
  addLine(s, 24, 'la la');
  assert.deepEqual(times(s)[0], [[24, 12, 'la'], [36, 12, 'la']]);
});

test('singing is cut into pieces Whisper can take, at the breaths', () => {
  const rate = 16000, voice = new Float32Array(70 * rate);
  for (let i = 0; i < voice.length; i++) { const s = i / rate; if (s > 5 && s < 65 && s % 10 < 9) voice[i] = Math.sin(i / 10) * 0.3; }
  const parts = sungParts(voice), list = pieces(parts, voice.length);
  assert.equal(parts.length, 7);
  assert.ok(list.every(([a, b]) => b - a <= 30 * rate));
  assert.ok(list.every(([a, b], i) => !i || a >= list[i - 1][1]));
  for (const [a, b] of parts) assert.ok(list.some(([x, y]) => x <= a * 800 && y >= b * 800), 'no part is lost');
  assert.deepEqual(sungParts(new Float32Array(rate * 10)), []);
});

test('resampling keeps pitch and level, and drops what 16 kHz cannot hold', () => {
  const tone = (hz) => Float32Array.from({ length: 44100 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 44100));
  const low = toVoice([tone(1000)]), high = toVoice([tone(12000)]);
  for (let i = 1000; i < 1200; i++) {
    assert.ok(Math.abs(low[i] - Math.sin((2 * Math.PI * 1000 * i) / 16000)) < 0.01);
    assert.ok(Math.abs(high[i]) < 0.01);
  }
  assert.equal(whisperMel(low).length, 80 * 3000);
});

test('alignment follows the brightest path', () => {
  const looks = new Float32Array(3 * 9).fill(-1);
  [[0, 0], [0, 1], [0, 2], [1, 3], [1, 4], [2, 5], [2, 6], [2, 7], [2, 8]].forEach(([r, f]) => { looks[r * 9 + f] = 1; });
  assert.deepEqual(align(looks, 3, 9), [0, 3, 5]);
});

test('splitting can also give one mono group, and leaves the others alone', async () => {
  const L = Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i)), R = L.map((v) => v / 2), SEG = 343980;
  const run = async (_, { mix: [x] }) => { const waves = new Float32Array(12 * SEG); for (let s = 0; s < 6; s++) waves.set(x.map((v) => v * (s + 1)), s * 2 * SEG); return { waves, spectra: new Float32Array(24 * 2048 * 336) }; };
  const [[a, b]] = await separate([L, R], [['guitar']], run), [[c, d], [mid, none]] = await separate([L, R], [['guitar'], { names: ['vocals'], mono: true }], run);
  assert.deepEqual([c, d], [a, b]);
  assert.equal(none, undefined);
  assert.ok(Math.abs(mid[100] / ((a[100] + b[100]) / 2) - 4 / 5) < 1e-5);
});

test('what the splitter leaves behind is not singing, but quiet singing is', () => {
  const rate = 16000, tone = (level, from, to, out) => { for (let i = from * rate; i < to * rate; i++) out[i] = Math.sin(i / 10) * level; return out; };
  const song = loudness([new Float32Array(44100 * 30).map((_, i) => Math.sin(i / 20) * 0.4)], 8);
  assert.ok(Math.abs(song - 0.08) < 0.001);
  assert.deepEqual(sungParts(tone(0.0008, 0, 30, new Float32Array(rate * 30)), song), []); // 54 dB below the song
  const quiet = tone(0.01, 12, 18, tone(0.3, 0, 10, new Float32Array(rate * 30))); // a verse 30 dB below the rest
  assert.deepEqual(sungParts(tone(0.0008, 20, 30, quiet), song), [[0, 200], [240, 360]]);
});
