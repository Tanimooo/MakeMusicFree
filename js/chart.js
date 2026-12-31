// Chords someone pasted in: reads them out of a chord sheet, and finds out when each one is played in the recording.
import { parseChord } from './chords.js';

const PITCHES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** A chord name as people write it to { root, type, bass? }. A type the library doesn't know becomes the closest plain chord. null: not a chord. */
export function readChord(text) {
  const name = text.replace(/♭/g, 'b').replace(/♯/g, '#').replace(/[()*~']/g, '').replace(/Δ/g, 'maj7');
  const known = /^[A-G]o$/.test(name) ? null : parseChord(name); // Go and Do are words
  if (known) return known;
  const m = /^([A-G][#b]?)((?:maj|min|m|M|dim|aug|sus|add|no|[-+°ø]|[#b]?\d+|\/(?=\d))*)(?:\/([A-G][#b]?))?$/.exec(name);
  if (!m) return null;
  const [, root, kind, bass] = m, minor = /^(m(?!aj)|min|-)/.test(kind);
  const type = /^(dim|°|ø)/.test(kind) || (minor && /b5/.test(kind)) ? 'dim' : minor ? (/7|9|11|13/.test(kind) ? 'm7' : 'm') : /^aug|^\+/.test(kind) ? 'aug' : /sus2/.test(kind) ? 'sus2' : /sus/.test(kind) ? 'sus4'
    : /^(maj|M)\d/.test(kind) ? 'maj7' : /^(7|9|11|13)/.test(kind) ? '7' : '';
  return parseChord(`${root}${type}${bass ? `/${bass}` : ''}`);
}

const HEADING = /^\W*((?:pre|post)?[\s-]*(?:intro|verse|chorus|refrain|bridge|outro|ending|end|solo|instrumental|interlude|break|hook|riff|coda|tag|middle|drop|build|breakdown|part|section|turnaround|vamp)\b[^\n:\]]*)[\]:)]*\s*(.*)$/i;
const TAB_LINE = /^\s*(?:[A-Ga-g][#b]?\s*)?[|:].*-{2}|-{4,}/;
const TIMES = /^[([]?(?:x\s*(\d+)|(\d+)\s*x)[)\]]?$/i;
const FILLER = /^(?:[|/\\.,:;%–—-]+|n\.?c\.?|\|?\d\/\d\|?|repeat|&|and|then|to)$/i;

/** The chords in a line of a chord sheet, or null when it is words. */
function chordLine(line) {
  const parts = line.replace(/([([]?(?:x\s*\d+|\b\d+\s*x)[)\]]?)/gi, (m) => ` ${m.replace(/\s/g, '')} `).replace(/[|,]/g, ' ').replace(/\s[-–—>]+\s/g, ' ').trim().split(/\s+/).filter(Boolean);
  let times = 1, others = 0;
  const chords = [];
  for (const part of parts) {
    const repeat = TIMES.exec(part), bare = part.replace(/^[([{]+|[)\]}.,;:]+$/g, '');
    if (repeat) { times = Math.min(16, +(repeat[1] ?? repeat[2])); continue; }
    // C-G-Am in one go
    const list = (bare.includes('-') && !readChord(bare) ? bare.split('-') : [bare]).map(readChord);
    if (list.every(Boolean)) chords.push(...list); else if (!FILLER.test(part) && !FILLER.test(bare)) others++;
  }
  if (!chords.length || others > chords.length / 4) return null;
  return { chords, times };
}

/**
 * Reads a pasted chord sheet: chords over words, [G]chords in the words, or just chords.
 * Gives { lines: [{ part, chords: [{ root, type, bass? }] }], capo } with lines in the order they were written.
 */
export function readChart(text) {
  const lines = [], first = new Map();
  let part = '', capo = null, empty = null;
  const again = () => { // a heading with nothing under it means: play that part again
    if (empty) for (const chords of first.get(empty) ?? []) lines.push({ part: empty, chords });
    empty = null;
  };
  const add = (chords, times = 1) => {
    if (!first.has(part)) first.set(part, []);
    empty = null;
    for (let i = 0; i < times; i++) { lines.push({ part, chords }); first.get(part).push(chords); }
  };
  for (const raw of text.replace(/\r/g, '').replace(/\[\/?(?:ch|tab)\]/g, '').replace(/\u00a0/g, ' ').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const told = /^\W*capo\b\D{0,24}?(\d+)/i.exec(line) ?? /\bcapo\b\D{0,12}(\d+)/i.exec(line);
    if (told && +told[1] <= 11 && !chordLine(line)) { capo ??= +told[1]; continue; }
    if (TAB_LINE.test(line)) continue;
    const heading = !chordLine(line) && HEADING.exec(line);
    if (heading && line.length < 60) {
      again();
      const name = heading[1].toLowerCase().replace(/[^a-z\s-]|\bx\b/g, '').replace(/\s+/g, ' ').trim();
      part = name; empty = first.has(name) ? name : null;
      const rest = chordLine(heading[2]);
      if (rest) add(rest.chords, rest.times);
      continue;
    }
    const inWords = [...line.matchAll(/\[([^\]\s]{1,12})\]/g)].map((m) => readChord(m[1]));
    if (inWords.length && inWords.every(Boolean)) { add(inWords); continue; }
    const found = chordLine(line);
    if (found) add(found.chords, found.times);
  }
  again();
  return { lines, capo };
}

export const isMinor = (type) => /^(m(?!aj)|dim)/.test(type);
const isOpen = (type) => /^(5|sus|7sus)/.test(type); // neither major nor minor

/**
 * How well each of the 24 plain chords (12 major, 12 minor) suits each beat, from the chords that were heard and, when
 * there is one, what the chord network thought (fits from transcribe.js).
 */
export function suits(chords, fits = null) {
  const notes = (root, minor) => [root, (root + (minor ? 3 : 4)) % 12, (root + 7) % 12];
  return chords.map((c, b) => Array.from({ length: 24 }, (_, k) => {
    const own = c && notes(c.root, isMinor(c.type)), shared = own && notes(k % 12, k > 11).filter((n) => own.includes(n)).length;
    const guess = own ? [-6, -5, -3, 0][shared] : -2;
    return fits ? (guess + fits[b][k]) / 2 : guess;
  }));
}

const NEXT = { bar: 0.4, beat: 1.4 }; // what it costs to go on to the next chord, on a bar line and elsewhere
const JUMP = { line: 1.5, part: 3, middle: 7 }; // extra for playing a line again, for going to another line, and for doing so halfway

const HOLD = 16; // beats a chord is counted for; longer ones stay on the last count
/**
 * The best way through the chart when everything in it sounds `up` semitones higher than written.
 * usual: how many beats a chord normally lasts, or 0 when that isn't known yet.
 */
function follow(states, fits, isBar, up, usual) {
  const n = states.length, H = usual ? HOLD : 1;
  const own = states.map(({ root, type }) => ({ k: (root + up) % 12, open: isOpen(type), minor: isMinor(type) }));
  const odd = Float64Array.from({ length: H }, (_, h) => (usual ? Math.abs(Math.log2((h + 1) / usual)) : 0));
  let score = new Float64Array(n * H).fill(-1e9);
  for (let i = 0; i < n; i++) score[i * H] = i === 0 ? 0 : states[i].start ? -JUMP.part : -JUMP.middle;
  const back = [];
  fits.forEach((fit, b) => {
    const from = new Int32Array(n * H), next = new Float64Array(n * H).fill(-1e9), go = NEXT[isBar.has(b) ? 'bar' : 'beat'];
    // leaving each chord now: from which count, and what that is worth
    const out = new Float64Array(n), count = new Int32Array(n);
    let any = 0, end = -1;
    for (let i = 0; i < n; i++) {
      let best = -Infinity;
      for (let h = 0; h < H; h++) { const v = score[i * H + h] - odd[h]; if (v > best) { best = v; count[i] = i * H + h; } }
      out[i] = best - go;
      if (out[i] > out[any]) any = i;
      if (states[i].end && (end < 0 || out[i] > out[end])) end = i;
    }
    for (let i = 0; i < n; i++) {
      const { k, open, minor } = own[i], here = open ? Math.max(fit[k], fit[k + 12]) : fit[minor ? k + 12 : k];
      if (!b) { next[i * H] = score[i * H] + here; continue; }
      let best = -Infinity, at = 0;
      const come = (j, cost) => { if (out[j] - cost > best) { best = out[j] - cost; at = count[j]; } };
      if (i) come(i - 1, 0);
      if (states[i].start) { come(states[i].last, JUMP.line); come(end, JUMP.part); come(any, JUMP.middle); }
      if (H === 1) { if (score[i] > best) { best = score[i]; at = i; } }
      next[i * H] = best + here; from[i * H] = at;
      for (let h = 1; h < H; h++) { next[i * H + h] = score[i * H + h - 1] + here; from[i * H + h] = i * H + h - 1; }
      const last = i * H + H - 1;
      if (H > 1 && score[last] - 0.5 + here > next[last]) { next[last] = score[last] - 0.5 + here; from[last] = last; }
    }
    back.push(from);
    score = next;
  });
  let s = score.reduce((m, v, i, all) => (v > all[m] ? i : m), 0);
  const total = score[s], path = new Array(fits.length);
  for (let b = fits.length - 1; b >= 0; b--) { path[b] = Math.floor(s / H); s = back[b][s]; }
  return { total, path, up };
}

/** How many beats most chords last. */
function usualLength(path) {
  const lengths = [];
  path.forEach((i, b) => { if (b && i === path[b - 1]) lengths[lengths.length - 1]++; else lengths.push(1); });
  return lengths.sort((a, b) => a - b)[lengths.length >> 1];
}

/**
 * Lays a chart along the recording.
 * fits: for each beat, how well the 24 plain chords suit it (see suits()). downbeats: the beats that start a bar.
 * Gives { chords: one { root, type, bass?, name } per beat, up: how many semitones higher than written it sounds, match: 0 to 1 }.
 */
export function placeChart({ lines, capo }, fits, downbeats) {
  const states = lines.flatMap(({ chords }) => chords.map((c, i) => ({ ...c, start: !i, end: i === chords.length - 1, size: chords.length })));
  states.forEach((s, i) => { if (s.start) s.last = i + s.size - 1; });
  if (!states.length || !fits.length) return null;
  const isBar = new Set(downbeats), ways = Array.from({ length: 12 }, (_, up) => follow(states, fits, isBar, up, 0));
  // when two keys do about as well, believe the capo in the sheet, or else that it is written as it sounds
  const worth = (w) => w.total + (w.up === (capo ?? 0) ? 0.05 * fits.length : 0);
  const rough = ways.reduce((a, b) => (worth(b) > worth(a) ? b : a)), { up } = rough;
  const { path } = follow(states, fits, isBar, up, usualLength(rough.path));
  let good = 0, counted = 0;
  const chords = path.map((i, b) => {
    const { root, type, bass } = states[i], r = (root + up) % 12, low = bass === undefined ? undefined : (bass + up) % 12, fit = fits[b];
    const best = Math.max(...fit), mine = isOpen(type) ? Math.max(fit[r], fit[r + 12]) : fit[isMinor(type) ? r + 12 : r];
    if (best - Math.min(...fit) > 1) { counted++; if (mine > best - 1.5) good++; }
    return { root: r, type, ...(low !== undefined && { bass: low }), name: PITCHES[r] + type + (low === undefined ? '' : `/${PITCHES[low]}`) };
  });
  return { chords, up, match: counted ? good / counted : 0 };
}
