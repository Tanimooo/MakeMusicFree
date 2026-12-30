// The whole pipeline: audio in, notes + beats + chords out. Runs in the page's worker and in the tests.
import { toMono, halveRate } from './dsp.js';
import { detectBeats } from './beats.js';
import { pitchActivations, decodeNotes, frameTime } from './pitch.js';
import { detectChords } from './chords.js';
import { drumActivations, drumNotes } from './drums.js';
import { pianoNotes } from './piano.js';

const BLOCK = 22050; // half a second
const loudness = (x) => Array.from({ length: Math.ceil(x.length / BLOCK) }, (_, b) => {
  const part = x.subarray(b * BLOCK, (b + 1) * BLOCK);
  return part.reduce((acc, v) => acc + v * v, 0) / part.length;
});
/** Silence the faint leftovers of other instruments. Returns how much of the song the stem plays in, 0-1. */
export function cleanStem(stem, loudest) {
  const level = loudness(stem), heard = (b) => level[b] > loudest * 1e-5; // 50 dB below the loudest moment
  level.forEach((_, b) => { if (!heard(b - 1) && !heard(b) && !heard(b + 1)) stem.fill(0, b * BLOCK, (b + 1) * BLOCK); });
  return level.filter((v) => v > loudest * 3e-4).length / (level.length || 1);
}

/**
 * mix: [left, right] at 44.1 kHz. stem: the chosen instrument alone, if it has been separated.
 * run(model, feeds): runs one of the ONNX models. report(step, text, share done): step 2 is notes, 3 is beat and key.
 * windows: piano-windows.f32
 */
export async function transcribe({ mix, stem = null, harmony = null, instrument, windows }, run, report = () => {}) {
  const mono = toMono(mix), rest = harmony && toMono(harmony);
  let target = stem ? toMono(stem) : mono, arranged = false;
  if (stem) {
    const share = cleanStem(target, loudness(mono).reduce((a, b) => Math.max(a, b), 0));
    // hardly any of this instrument in the song: play what the other instruments play instead
    if (rest && share < 0.2) { target = rest; arranged = true; }
  }
  const mix22 = halveRate(mono), duration = mono.length / 44100;
  const listen = (audio, step, text) => pitchActivations(audio, run, (p) => report(step, text, p));

  let notes, forChords = null;
  if (instrument === 'drums') {
    notes = drumNotes(await drumActivations(target, run, (p) => report(2, 'Listening to the drums', p)));
  } else if (instrument === 'piano') {
    notes = await pianoNotes(target, windows, run, (p) => report(2, 'Listening to the piano', p));
  } else {
    const act = await listen(target === mono ? mix22 : halveRate(target), 2, 'Listening to the guitar');
    if (target === (rest ?? mono)) forChords = act; // no need to listen to the same thing twice
    notes = decodeNotes(act, { low: 38, high: 88 });
  }

  const { beats, downbeats } = await detectBeats(mix22, run, (p) => report(3, 'Finding the beat', p));
  let chords = [];
  if (instrument !== 'drums') {
    // chords come from everything except voice and drums when we have it
    forChords ??= await listen(rest ? halveRate(rest) : mix22, 3, 'Working out the key and chords');
    chords = detectChords(forChords, frameTime, beats, downbeats);
  }
  return { instrument, arranged, duration, beats, downbeats, chords, notes };
}
