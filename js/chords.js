// Chord names, worked out from which notes sound during each beat.
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Name a chord the way the key signature would. sig: the major key with the same signature, 0-11. */
export function spell({ root, type, bass }, sig) {
  const table = [5, 10, 3, 8, 1].includes(sig) ? FLATS : [7, 2, 9, 4, 11, 6].includes(sig) ? SHARPS : NAMES;
  const name = (n) => table[((n % 12) + 12) % 12];
  return name(root) + type + (bass === undefined ? '' : `/${name(bass)}`);
}
const SCALE = [0, 2, 4, 5, 7, 9, 11];
const TYPES = { '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], sus4: [0, 5, 7] };
// plain chords win unless the extra note is really there
const COST = { '': 0, m: 0, 7: 0.05, m7: 0.05, maj7: 0.05, sus4: 0.12 };

const CHORDS = [];
for (let r = 0; r < 12; r++) for (const [type, steps] of Object.entries(TYPES)) {
  const v = new Float64Array(12);
  for (const s of steps) v[(r + s) % 12] = s === 10 || s === 11 ? 0.7 : 1;
  const n = Math.hypot(...v);
  CHORDS.push({ root: r, type, name: NAMES[r] + type, v: v.map((q) => q / n) });
}

/** How well the lowest note suits a chord: the root is best, but D/F# and C/G are common too. */
const lowNote = (bass, { root, type }) => bass[root] + 0.7 * bass[(root + TYPES[type][1]) % 12] + 0.3 * bass[(root + 7) % 12];

/** One chord (or null) per beat. */
export function detectChords({ note, T }, frameTime, beats, downbeats) {
  const nB = beats.length - 1;
  if (nB < 1) return [];
  const all = [], bass = [];
  let t = 0;
  for (let b = 0; b < nB; b++) {
    const c = new Float64Array(12), low = new Float64Array(12);
    while (t < T && frameTime(t) < beats[b]) t++;
    let n = 0;
    for (; t < T && frameTime(t) < beats[b + 1]; t++, n++) {
      let lowest = -1;
      for (let k = 0; k < 88; k++) {
        const a = note[t * 88 + k];
        if (a < 0.2) continue;
        if (lowest < 0 && k < 36) lowest = k;
        c[(k + 9) % 12] += a;
      }
      if (lowest >= 0) low[(lowest + 9) % 12] += 1;
    }
    all.push(c.map((v) => v / (n || 1)));
    bass.push(low.map((v) => v / (n || 1)));
  }
  // the key: chords that fit it are a little more likely
  const sum = all.reduce((acc, c) => acc.map((v, i) => v + c[i]), new Array(12).fill(0));
  const fit = sum.map((_, k) => SCALE.reduce((acc, d) => acc + sum[(k + d) % 12], 0));
  const key = fit.indexOf(Math.max(...fit));
  const outside = CHORDS.map((c) => TYPES[c.type].filter((d) => !SCALE.includes((c.root + d - key + 24) % 12)).length);
  const S = CHORDS.length, isDown = new Set(downbeats);
  let score = new Float64Array(S + 1);
  const back = [];
  for (let b = 0; b < nB; b++) {
    const norm = Math.hypot(...all[b]);
    const emit = new Float64Array(S + 1);
    for (let s = 0; s < S; s++) {
      let dot = 0;
      if (norm > 0) for (let i = 0; i < 12; i++) dot += all[b][i] * CHORDS[s].v[i];
      emit[s] = norm > 0.15 ? dot / norm + 0.45 * lowNote(bass[b], CHORDS[s]) - COST[CHORDS[s].type] - 0.05 * outside[s] : 0;
    }
    emit[S] = norm > 0.15 ? 0.3 : 0.9; // "no chord"
    if (norm > 0.15) { // a beat with only one or two different notes says little about the chord
      const sum = all[b].reduce((x, y) => x + y, 0), sure = Math.min(1, Math.max(0.1, (sum / norm) ** 2 - 1));
      for (let s = 0; s <= S; s++) emit[s] *= sure;
    }
    const change = isDown.has(b) ? 0.1 : 0.5;
    let best = 0;
    for (let s = 1; s <= S; s++) if (score[s] > score[best]) best = s;
    const next = new Float64Array(S + 1), from = new Int16Array(S + 1);
    for (let s = 0; s <= S; s++) {
      const stay = score[s] >= score[best] - change;
      from[s] = stay ? s : best;
      next[s] = emit[s] + (stay ? score[s] : score[best] - change);
    }
    back.push(from);
    score = next;
  }
  let s = score.indexOf(Math.max(...score));
  const out = new Array(nB);
  for (let b = nB - 1; b >= 0; b--) { out[b] = s === S ? null : CHORDS[s]; s = back[b][s]; }
  // a sus4 that never moves to its own plain chord is usually a note held through the changes
  for (let a = 0, b; a < nB; a = b) {
    for (b = a + 1; b < nB && out[b] === out[a];) b++;
    if (out[a]?.type !== 'sus4') continue;
    const { root } = out[a];
    if (out[a - 1]?.root !== root && out[b]?.root !== root) out.fill(CHORDS.find((c) => c.root === root && c.type === ''), a, b);
  }
  return out;
}

// ------------------------------------------------------------------ the guitar chord library
// Shapes list one fret per string, low string first; null = not played.

const OPEN = {
  C: [null, 3, 2, 0, 1, 0], D: [null, null, 0, 2, 3, 2], E: [0, 2, 2, 1, 0, 0], G: [3, 2, 0, 0, 0, 3], A: [null, 0, 2, 2, 2, 0],
  Am: [null, 0, 2, 2, 1, 0], Dm: [null, null, 0, 2, 3, 1], Em: [0, 2, 2, 0, 0, 0],
  A7: [null, 0, 2, 0, 2, 0], B7: [null, 2, 1, 2, 0, 2], C7: [null, 3, 2, 3, 1, 0], D7: [null, null, 0, 2, 1, 2], E7: [0, 2, 0, 1, 0, 0], G7: [3, 2, 0, 0, 0, 1],
  Am7: [null, 0, 2, 0, 1, 0], Dm7: [null, null, 0, 2, 1, 1], Em7: [0, 2, 0, 0, 0, 0],
  Cmaj7: [null, 3, 2, 0, 0, 0], Dmaj7: [null, null, 0, 2, 2, 2], Fmaj7: [null, null, 3, 2, 1, 0], Gmaj7: [3, 2, 0, 0, 0, 2], Amaj7: [null, 0, 2, 1, 2, 0],
  Asus4: [null, 0, 2, 2, 3, 0], Dsus4: [null, null, 0, 2, 3, 3], Esus4: [0, 2, 2, 2, 0, 0],
  Cadd9: [null, 3, 2, 0, 3, 0], Gadd9: [3, 0, 0, 2, 0, 3], G6: [3, 2, 0, 0, 0, 0], Em9: [0, 2, 0, 0, 0, 2],
  'D/F#': [2, 0, 0, 2, 3, 2], 'G/B': [null, 2, 0, 0, 0, 3], 'C/G': [3, 3, 2, 0, 1, 0], 'C/E': [0, 3, 2, 0, 1, 0], 'C/B': [null, 2, 2, 0, 1, 0],
  'Am/G': [3, 0, 2, 2, 1, 0], 'Am/E': [0, 0, 2, 2, 1, 0], 'D/A': [null, 0, 0, 2, 3, 2], 'A/E': [0, 0, 2, 2, 2, 0], 'A/C#': [null, 4, 2, 2, 2, 0],
  'E/Ab': [4, 2, 2, 1, 0, 0], 'F/C': [null, 3, 3, 2, 1, 1], 'G/D': [null, null, 0, 0, 0, 3], 'Em/D': [null, null, 0, 0, 0, 0],
};
/** Other well-known ways to hold a chord, offered after the usual one. */
const ALSO = {
  G: [[3, 2, 0, 0, 3, 3]], F: [[null, null, 3, 2, 1, 1]], 'D/F#': [[2, null, 0, 2, 3, 2]], Cadd9: [[null, 3, 2, 0, 3, 3]], Em7: [[0, 2, 2, 0, 3, 3]],
};
const x = null;
/** Shapes that slide along the neck, written as if the root were the open low E, A or D string. */
const E_SHAPE = {
  '': [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0], maj7: [0, x, 1, 1, 0, x], sus4: [0, 2, 2, 2, 0, 0],
  6: [0, x, -1, 1, 0, x], m6: [0, x, -1, 0, 0, x], 9: [0, 2, 0, 1, 0, 2], m9: [0, 2, 0, 0, 0, 2], maj9: [0, x, 1, 1, 0, 2], add9: [0, 2, 4, 1, 0, 0],
  '7sus4': [0, 2, 0, 2, 0, 0], dim: [0, 1, 2, 0, x, x], dim7: [0, x, -1, 0, -1, x], m7b5: [0, x, 0, 0, -1, x], aug: [0, 3, 2, 1, 1, 0], 5: [0, 2, 2, x, x, x],
};
const A_SHAPE = {
  '': [x, 0, 2, 2, 2, 0], m: [x, 0, 2, 2, 1, 0], 7: [x, 0, 2, 0, 2, 0], m7: [x, 0, 2, 0, 1, 0], maj7: [x, 0, 2, 1, 2, 0], sus4: [x, 0, 2, 2, 3, 0],
  sus2: [x, 0, 2, 2, 0, 0], 6: [x, 0, 2, 2, 2, 2], m6: [x, 0, 2, 2, 1, 2], 9: [x, 0, -1, 0, 0, 0], m9: [x, 0, -2, 0, 0, x], maj9: [x, 0, -1, 1, 0, x],
  add9: [x, 0, 2, 4, 2, 0], '7sus4': [x, 0, 2, 0, 3, 0], dim: [x, 0, 1, 2, 1, x], dim7: [x, 0, 1, -1, 1, x], m7b5: [x, 0, 1, 0, 1, x], aug: [x, 0, 3, 2, 2, 1], 5: [x, 0, 2, 2, x, x],
};
const D_SHAPE = {
  '': [x, x, 0, 2, 3, 2], m: [x, x, 0, 2, 3, 1], 7: [x, x, 0, 2, 1, 2], m7: [x, x, 0, 2, 1, 1], maj7: [x, x, 0, 2, 2, 2], sus4: [x, x, 0, 2, 3, 3],
  sus2: [x, x, 0, 2, 3, 0], 6: [x, x, 0, 2, 0, 2], m6: [x, x, 0, 2, 0, 1], '7sus4': [x, x, 0, 2, 1, 3], dim: [x, x, 0, 1, 3, 1], dim7: [x, x, 0, 1, 0, 1],
  m7b5: [x, x, 0, 1, 1, 1], aug: [x, x, 0, 3, 3, 2], 5: [x, x, 0, 2, 3, x],
};
const STRINGS = [4, 9, 14, 19, 23, 28]; // the open strings, in steps above a low C

/** The library's chord types: what to call them and which notes they have (steps above the root). */
export const LIBRARY = {
  '': ['major', [0, 4, 7]], m: ['minor', [0, 3, 7]], 7: ['7', [0, 4, 7, 10]], m7: ['m7', [0, 3, 7, 10]], maj7: ['maj7', [0, 4, 7, 11]],
  sus2: ['sus2', [0, 2, 7]], sus4: ['sus4', [0, 5, 7]], add9: ['add9', [0, 2, 4, 7]], 5: ['5 (power)', [0, 7]], 6: ['6', [0, 4, 7, 9]], m6: ['m6', [0, 3, 7, 9]],
  9: ['9', [0, 2, 4, 7, 10]], m9: ['m9', [0, 2, 3, 7, 10]], maj9: ['maj9', [0, 2, 4, 7, 11]], '7sus4': ['7sus4', [0, 5, 7, 10]],
  dim: ['dim', [0, 3, 6]], dim7: ['dim7', [0, 3, 6, 9]], m7b5: ['m7b5', [0, 3, 6, 10]], aug: ['aug', [0, 4, 8]],
};
const span = (f) => { const on = f.filter((v) => v > 0); return on.length ? Math.max(...on) - Math.min(...on) : 0; };

/** Slides a shape so its root lands on r. null when it would run off the end of the neck. */
function slide(shape, string, r) {
  if (!shape) return null;
  let up = (r - STRINGS[string] + 36) % 12;
  if (shape.some((v) => v !== null && v + up < 0)) up += 12;
  const f = shape.map((v) => (v === null ? null : v + up));
  return Math.max(...f) > 15 ? null : f;
}

/** Puts another note under a chord: on the lowest string that reaches it, with the strings below left out. */
function overBass(f, bass) {
  for (const s of [2, 1, 0]) for (const v of [0, 12].map((up) => ((bass - STRINGS[s] + 36) % 12) + up)) {
    const out = f.map((w, i) => (i < s ? null : i === s ? v : w));
    const lowest = out.every((w, i) => w === null || STRINGS[i] + w >= STRINGS[s] + v);
    if (lowest && out.filter((w) => w !== null).length >= 4 && span(out) <= 3) return out;
  }
  return null;
}

/** Every way the library knows to hold a chord, the usual one first. shift: semitones the whole guitar is tuned down. */
export function chordShapes({ root, type, bass = null }, { shift = 0, dropD = false } = {}, capo = 0) {
  const at = (n) => (n + shift - capo + 24) % 12, r = at(root), low = bass === null ? '' : `/${NAMES[at(bass)]}`, name = NAMES[r] + type;
  const e = (r - 4 + 12) % 12, a = (r - 9 + 12) % 12;
  const barre = [slide(E_SHAPE[type], 0, r), slide(A_SHAPE[type], 1, r)];
  let list = [OPEN[name], ...(e <= a ? barre : barre.reverse()), slide(D_SHAPE[type], 2, r)].filter(Boolean);
  if (!low) list.splice(1, 0, ...(ALSO[name] ?? []));
  if (low) list = [OPEN[name + low], ...(ALSO[name + low] ?? []), ...list.map((f) => overBass(f, at(bass)))].filter(Boolean);
  if (dropD) list = list.map((f) => (f[0] === null ? f : [f[0] + 2, ...f.slice(1)]));
  return [...new Map(list.map((f) => [f.join(), f])).values()];
}

/** The usual frets for a chord, or null when the library has none. */
export const chordFrets = (chord, tuning, capo) => chordShapes(chord, tuning, capo)[0] ?? null;

/** The capo position (0-7) that turns these chords into the easiest shapes. weights: chord -> beats played. */
export function bestCapo(chords, tuning) {
  let best = { capo: 0, cost: Infinity };
  for (let capo = 0; capo <= 7; capo++) {
    let cost = capo * 0.02, total = 0;
    for (const { chord, beats } of chords) {
      const r = (chord.root + (tuning.shift ?? 0) - capo + 24) % 12;
      cost += OPEN[NAMES[r] + chord.type] ? 0 : beats;
      total += beats;
    }
    cost = (cost - capo * 0.02) / (total || 1) + capo * 0.02;
    if (cost < best.cost - 1e-9) best = { capo, cost };
  }
  return best.capo;
}

const ALIAS = { maj: '', M: '', min: 'm', '-': 'm', M7: 'maj7', min7: 'm7', '-7': 'm7', sus: 'sus4', add2: 'add9', 2: 'sus2', M9: 'maj9', min9: 'm9', 'ø': 'm7b5', 'ø7': 'm7b5', '°': 'dim', o: 'dim', '°7': 'dim7', o7: 'dim7', '+': 'aug', '7sus': '7sus4' };
const rootOf = (letter, sign) => (NAMES.indexOf(letter) + (sign === '#' ? 1 : sign === 'b' ? 11 : 0)) % 12;
/** "F#m7/E" -> {root, type, bass}, or null for a name the library doesn't know. bass only for a different lowest note. */
export function parseChord(name) {
  const m = /^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/.exec(name ?? '');
  const type = m && (Object.hasOwn(ALIAS, m[3]) ? ALIAS[m[3]] : m[3]);
  if (!m || !Object.hasOwn(LIBRARY, type)) return null;
  const root = rootOf(m[1], m[2]), bass = m[4] ? rootOf(m[4], m[5]) : root;
  return { root, type, ...(bass !== root && { bass }) };
}
export const chordSteps = (type) => LIBRARY[type][1];

/** What these frets sound like, as { root, type, bass? }, or null when the library has no name for it. pitches: MIDI, any order. */
export function nameChord(pitches) {
  if (!pitches.length) return null;
  const heard = new Set(pitches.map((p) => p % 12)), low = Math.min(...pitches) % 12;
  const fits = [];
  for (const root of heard) for (const [type, [, steps]] of Object.entries(LIBRARY)) {
    const want = steps.map((s) => (root + s) % 12);
    if (![...heard].every((p) => want.includes(p))) continue;
    if (want.every((p, i) => heard.has(p) || (steps[i] === 7 && steps.length > 3))) fits.push({ root, type, missing: want.length - heard.size });
  }
  const best = fits.sort((a, b) => (a.root !== low) - (b.root !== low) || a.missing - b.missing)[0];
  return best ? { root: best.root, type: best.type, ...(best.root !== low && { bass: low }) } : null;
}
