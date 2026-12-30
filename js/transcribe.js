// The whole pipeline: audio in, notes + beats + chords out. Runs in the page's worker and in the tests.
import { toMono, halveRate } from './dsp.js';
import { detectBeats } from './beats.js';
import { pitchActivations, decodeNotes, frameTime } from './pitch.js';
import { detectChords } from './chords.js';
import { drumActivations, drumNotes } from './drums.js';
import { pianoNotes } from './piano.js';

/**
 * mix: [left, right] at 44.1 kHz. stem: the chosen instrument alone, if it has been separated.
 * run(model, feeds): runs one of the ONNX models. windows: piano-windows.f32
 */
export async function transcribe({ mix, stem = null, harmony = null, instrument, windows }, run, report = () => {}) {
  const mono = toMono(mix), target = stem ? toMono(stem) : mono;
  const mix22 = halveRate(mono);
  const { beats, downbeats } = await detectBeats(mix22, run, (p) => report('Finding the beat', p));
  const duration = mono.length / 44100;
  if (instrument === 'drums') {
    const act = await drumActivations(target, run, (p) => report('Listening to the drums', p));
    return { instrument, duration, beats, downbeats, chords: [], notes: drumNotes(act) };
  }
  const act = await pitchActivations(stem ? halveRate(target) : mix22, run, (p) => report('Listening to the notes', p));
  // chords come from everything except voice and drums when we have it
  const forChords = harmony ? await pitchActivations(halveRate(toMono(harmony)), run, (p) => report('Working out the chords', p)) : act;
  const chords = detectChords(forChords, frameTime, beats, downbeats);
  const notes = instrument === 'piano'
    ? await pianoNotes(target, windows, run, (p) => report('Listening to the piano', p))
    : decodeNotes(act, { low: 38, high: 88 });
  return { instrument, duration, beats, downbeats, chords, notes };
}
