// The whole pipeline: audio in, notes + beats + chords out. Runs in the page's worker and in the tests.
import { drop, toMono, halveRate } from './dsp.js';
import { detectBeats, pairBars, usualCount } from './beats.js';
import { pitchActivations, decodeNotes, frameTime, tidyNotes } from './pitch.js';
import { usualPart } from './score.js';
import { guitarNotes } from './guitarnet.js';
import { tabActivations } from './guitab.js';
import { detectChords } from './chords.js';
import { chordLabels, netFits, plainFits } from './chordnet.js';
import { drumActivations, drumNotes } from './drums.js';
import { pianoNotes } from './piano.js';
import { steadyBeats } from './steady.js';
import { hitsOf } from './rhythm.js';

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

/** A second opinion on the chords: what the chord network hears in the whole song and in the song without voice and drums, on average. */
async function askNetwork(sounds, beats, run, report) {
  try {
    const all = [];
    for (const [i, x] of sounds.entries()) all.push(netFits(await chordLabels(x, run, (p) => report((i + p) / sounds.length)), beats));
    return all[0].map((fit, b) => fit.map((v, k) => (v + (all[1] ?? all[0])[b][k]) / 2));
  } catch (e) {
    console.warn('The chord network did not run, so the chords come from the notes alone', e); // no connection, or too little memory
    return null;
  }
}

const power = (x) => x.reduce((sum, v) => sum + v * v, 1e-9) / x.length;
/**
 * The splitter often mistakes a piano, and electric pianos most of all, for a guitar or for "other". When one of those
 * is far louder than what it calls piano, it goes back in. piano: [left, right], changed in place. other, guitar: in mono.
 */
export function refillPiano(piano, other, guitar) {
  const level = power(toMono(piano)), found = [[other, 10], [guitar, 16]].filter(([x, times]) => power(x) > times * level);
  for (const [x] of found) for (const side of piano) for (let i = 0; i < side.length; i++) side[i] += x[i];
  return found.length;
}

/**
 * mix: [left, right] at 44.1 kHz. stem: the chosen instrument alone, if it has been separated.
 * vocals: the separated voice in mono, for the tune of a guitar arrangement.
 * run(model, feeds): runs one of the ONNX models. report(step, text, share done): step 2 is notes, 3 is beat and key.
 * windows(): piano-windows.f32. pianoShare: how much of the band is piano, 0 to 1. lean: spare a phone the big piano model.
 */
export async function transcribe({ mix, stem = null, harmony = null, vocals = null, instrument, windows, pianoShare = null, lean = false }, run, report = () => {}) {
  const mono = toMono(mix), rest = harmony && toMono(harmony);
  let target = stem ? toMono(stem) : mono, arranged = false;
  if (stem) {
    const share = cleanStem(target, loudness(mono).reduce((a, b) => Math.max(a, b), 0));
    // hardly any of this instrument in the song: play what the other instruments play instead
    if (rest && share < 0.2) { target = rest; arranged = true; }
  }
  const mix22 = halveRate(mono), duration = mono.length / 44100;
  const listen = async (audio, step, text, model = pitchActivations) => {
    const half = audio === mono ? mix22 : halveRate(audio), heard = await model(half, run, (p) => report(step, text, p));
    if (half !== mix22) drop(half);
    return heard;
  };

  let notes, forChords = null, guitar = null, tab = null;
  if (instrument === 'drums') {
    notes = drumNotes(await drumActivations(target, run, (p) => report(2, 'Listening to the drums', p)));
  } else if (instrument === 'piano') {
    notes = await pianoNotes(target, await windows(), run, (p) => report(2, 'Listening to the piano', p));
  } else {
    guitar = await listen(target, 2, 'Listening to the guitar');
    tab = await listen(target, 2, 'Listening again, for strings and frets', tabActivations);
    if (target === (rest ?? mono)) forChords = guitar; // no need to listen to the same thing twice
  }

  if (stem && target !== rest && !stem.includes(target)) drop(target); // our own copy
  const counted = usualCount(steadyBeats(await detectBeats(mix22, run, (p) => report(3, 'Finding the beat', p)))), { beats } = counted;
  let { downbeats } = counted;
  let chords = [], fits = null;
  if (instrument !== 'drums') {
    // chords come from everything except voice and drums when we have it
    forChords ??= await listen(rest ?? mono, 3, 'Working out the key and chords');
    if (guitar) notes = guitarNotes(guitar, tab, rest ? forChords : guitar);
    // in a slow song chords change between beats too, so look twice in each beat
    const slow = beats.length > 1 && (beats.at(-1) - beats[0]) / (beats.length - 1) > 0.5;
    const half = beats.flatMap((b, i) => (i < beats.length - 1 ? [b, (b + beats[i + 1]) / 2] : [b]));
    const at = slow ? half : beats;
    const second = await askNetwork(rest ? [mix22, halveRate(rest)] : [mix22], at, run, (p) => report(3, 'Working out the chords', p));
    chords = detectChords(forChords, frameTime, at, slow ? downbeats.map((d) => 2 * d) : downbeats, second);
    if (second) fits = second.map(plainFits);
    if (slow) { // back to one for each beat
      chords = chords.filter((_, i) => i % 2 === 0);
      fits &&= chords.map((_, b) => fits[2 * b].map((v, k) => +((v + fits[2 * b + 1][k]) / 2).toFixed(1)));
    }
  }
  downbeats = pairBars({ beats, downbeats }, chords);
  const heard = { instrument, arranged, duration, beats, downbeats, chords, fits, notes };
  if (instrument !== 'guitar') return heard;
  heard.split = !!rest;
  // what js/arrange.js needs to write a guitar part from the whole song
  heard.backing = rest ? decodeNotes(forChords, { low: 38, high: 88 }) : notes;
  heard.tune = vocals ? decodeNotes(await listen(vocals, 3, 'Working out the tune'), { low: 38, high: 84 }) : [];
  heard.pianoShare = pianoShare;
  // A song that is mostly piano gets a guitar part made from what the piano plays, so listen with the model that knows
  // pianos best. Where that hears nothing, the notes above fill in; on a phone they have to do on their own.
  if (rest && !lean && usualPart(heard) === 'piano') {
    const keys = await pianoNotes(rest, await windows(), run, (p) => report(3, 'Listening to the piano', p));
    heard.piano = [...keys, ...tidyNotes(heard.backing).filter((n) => !keys.some((k) => Math.abs(k.start - n.start) < 0.3))].sort((a, b) => a.start - b.start);
  }
  // what is left of the song without the band and the voice is the drums
  const kit = rest && vocals ? mono.map((v, i) => v - rest[i] - vocals[i]) : null;
  heard.hits = hitsOf(forChords, kit, beats);
  if (kit) drop(kit);
  heard.level = beats.slice(1).map((end, b) => {
    const part = mono.subarray(Math.round(Math.max(0, beats[b]) * 44100), Math.round(end * 44100));
    return Math.round(10 * Math.log10(part.reduce((acc, v) => acc + v * v, 0) / (part.length || 1) + 1e-9));
  });
  return heard;
}
