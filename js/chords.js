// Chord names, worked out from which notes sound during each beat.
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Name a chord the way the key signature would. sig: the major key with the same signature, 0-11. */
export function spell({ root, type }, sig) {
  const table = [5, 10, 3, 8, 1].includes(sig) ? FLATS : [7, 2, 9, 4, 11, 6].includes(sig) ? SHARPS : NAMES;
  return table[((root % 12) + 12) % 12] + type;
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
    const change = isDown.has(b) ? 0.15 : 0.5;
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

const OPEN = { // low string to high string, null = not played
  C: [null, 3, 2, 0, 1, 0], D: [null, null, 0, 2, 3, 2], E: [0, 2, 2, 1, 0, 0], G: [3, 2, 0, 0, 0, 3], A: [null, 0, 2, 2, 2, 0],
  Am: [null, 0, 2, 2, 1, 0], Dm: [null, null, 0, 2, 3, 1], Em: [0, 2, 2, 0, 0, 0],
  A7: [null, 0, 2, 0, 2, 0], B7: [null, 2, 1, 2, 0, 2], C7: [null, 3, 2, 3, 1, 0], D7: [null, null, 0, 2, 1, 2], E7: [0, 2, 0, 1, 0, 0], G7: [3, 2, 0, 0, 0, 1],
  Am7: [null, 0, 2, 0, 1, 0], Dm7: [null, null, 0, 2, 1, 1], Em7: [0, 2, 0, 0, 0, 0],
  Cmaj7: [null, 3, 2, 0, 0, 0], Dmaj7: [null, null, 0, 2, 2, 2], Fmaj7: [null, null, 3, 2, 1, 0], Gmaj7: [3, 2, 0, 0, 0, 2], Amaj7: [null, 0, 2, 1, 2, 0],
  Asus4: [null, 0, 2, 2, 3, 0], Dsus4: [null, null, 0, 2, 3, 3], Esus4: [0, 2, 2, 2, 0, 0],
};
const E_SHAPE = { '': [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0], maj7: [0, null, 1, 1, 0, null], sus4: [0, 2, 2, 2, 0, 0] };
const A_SHAPE = { '': [null, 0, 2, 2, 2, 0], m: [null, 0, 2, 2, 1, 0], 7: [null, 0, 2, 0, 2, 0], m7: [null, 0, 2, 0, 1, 0], maj7: [null, 0, 2, 1, 2, 0], sus4: [null, 0, 2, 2, 3, 0] };

/** Frets (low string first) for a chord. shift: semitones the whole guitar is tuned down. */
export function chordFrets({ root, type }, { shift = 0, dropD = false } = {}, capo = 0) {
  const r = (root + shift - capo + 24) % 12;
  let f = OPEN[NAMES[r] + type];
  if (!f) {
    const e = (r - 4 + 12) % 12, a = (r - 9 + 12) % 12;
    f = (e <= a ? E_SHAPE : A_SHAPE)[type].map((v) => (v === null ? null : v + Math.min(e, a)));
  }
  return dropD && f[0] !== null ? [f[0] + 2, ...f.slice(1)] : f;
}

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

/** "F#m7" -> {root, type}, or null for a name we have no shape for. */
export function parseChord(name) {
  const m = /^([A-G])([#b]?)(.*)$/.exec(name);
  if (!m || !(m[3] in TYPES)) return null;
  const root = (NAMES.indexOf(m[1]) + (m[2] === '#' ? 1 : m[2] === 'b' ? 11 : 0)) % 12;
  return { root, type: m[3] };
}
export const chordSteps = (type) => TYPES[type];
