// Tells real guitar notes from ringing strings, overtones and noise, with a small network trained on recordings with known notes.
import * as saved from './guitarweights.js';
import { decodeNotes } from './pitch.js';
import { TAB_SEES, tabView } from './guitab.js';

const KEYS = 88, LOW = 21;
const AROUND = [-24, -19, -12, -7, -5, -4, -3, -1, 1, 3, 4, 5, 7, 12, 19, 24];
const VIEW = 6 + 7 + 2 * AROUND.length + 9;
export const SEES = 2 * VIEW + 3 + TAB_SEES;

/** What the network looks at for a note that starts in frame n.from: the note itself, the notes around it, and the whole strum. */
export function noteView({ note, onset, T }, n, strums, x, at) {
  const k = n.pitch - LOW, t = n.from;
  const get = (a, f, key) => (f < 0 || f >= T || key < 0 || key >= KEYS ? 0 : a[f * KEYS + key]);
  for (let i = -2; i < 4; i++) x[at++] = get(onset, t + i, k);
  for (const i of [-6, -3, -1, 1, 3, 6, 10]) x[at++] = get(note, t + i, k);
  for (const d of AROUND) {
    let o = 0, v = 0;
    for (let i = -1; i < 4; i++) { o = Math.max(o, get(onset, t + i, k + d)); v = Math.max(v, get(note, t + i, k + d)); }
    x[at++] = o; x[at++] = v;
  }
  let sum = 0, top = 0;
  for (let i = -2; i < 3; i++) { const s = strums[t + i]; if (s) { sum += s.sum / 5; top = Math.max(top, s.top); } }
  const last = n.last === null ? 1 : Math.min(1, (t - n.last) / 86);
  for (const v of [sum / 3, top, n.amp, n.attack ?? 0, n.attack === null ? 1 : 0, Math.min(1, n.long / 60), Math.min(1, n.long / 12), k / 60, last]) x[at++] = v;
}

function look(act, notes, x, at) {
  const { onset, T } = act, strums = [], last = new Map();
  for (let t = 0; t < T; t++) {
    let sum = 0, top = 0;
    for (let k = 17; k < 68; k++) { const v = onset[t * KEYS + k]; sum += v; if (v > top) top = v; }
    strums.push({ sum, top });
  }
  notes.forEach((n, i) => {
    noteView(act, { ...n, last: last.get(n.pitch) ?? null }, strums, x, i * SEES + at);
    last.set(n.pitch, n.from);
  });
}
/** All the network sees of each note: in the guitar alone, in all the instruments together, where it was found, and what js/guitab.js heard. */
export function views(act, all, tab, notes) {
  const x = new Float32Array(notes.length * SEES);
  look(act, notes, x, 0);
  look(all, notes, x, VIEW);
  notes.forEach((n, i) => { x[i * SEES + 2 * VIEW + n.found] = 1; tabView(tab, n, x, i * SEES + 2 * VIEW + 3); });
  return x;
}

let net = null;
function weights({ HIDDEN: H, SCALE, WEIGHTS }) {
  const raw = atob(WEIGHTS), v = new Float32Array(raw.length / 2);
  for (let i = 0; i < v.length; i++) v[i] = (((raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8)) << 16) >> 16) * SCALE;
  let at = 0;
  const take = (n) => v.subarray(at, (at += n));
  return { H, a: take(SEES * H), b: take(H), c: take(H), d: take(1)[0] };
}
/** Adds sure (0 to 1) to each note: how likely it was really played. */
export function judge(act, all, tab, notes) {
  const { H, a, b, c, d } = (net ??= weights(saved)), x = views(act, all, tab, notes), h = new Float64Array(H);
  return notes.map((n, i) => {
    h.set(b);
    for (let f = 0; f < SEES; f++) { const v = x[i * SEES + f]; if (v) for (let j = 0; j < H; j++) h[j] += v * a[f * H + j]; }
    let s = d;
    for (let j = 0; j < H; j++) if (h[j] > 0) s += h[j] * c[j];
    return { ...n, sure: 1 / (1 + Math.exp(-s)) };
  });
}

/** Every note that might be there: two readings of the same recording, one strict and one eager, put together. */
function readings(act) {
  const range = { low: 38, high: 88 }, list = decodeNotes(act, { ...range, onsetT: 0.3, frameT: 0.2, minLen: 5 });
  for (const more of [{ onsetT: 0.5, frameT: 0.3 }, { onsetT: 0.2, frameT: 0.3, minLen: 4 }]) join(list, decodeNotes(act, { ...range, ...more }), () => {});
  return list;
}
/** Adds the notes of more that are not in list yet. */
function join(list, more, both) {
  const at = new Map();
  const put = (n) => (at.get(n.pitch) ?? at.set(n.pitch, []).get(n.pitch)).push(n);
  list.forEach(put);
  for (const n of more) {
    const same = at.get(n.pitch)?.find((m) => Math.abs(m.from - n.from) < 5);
    if (same) both(same); else { list.push(n); put(n); }
  }
}
/**
 * act: the guitar alone. all: bass, guitar, keys and the rest together, because the splitter puts some of the guitar in
 * the other tracks. found: 0 for a note in the guitar track only, 1 in both, 2 only in the rest.
 */
export function candidates(act, all = act) {
  const list = readings(act).map((n) => ({ ...n, found: all === act ? 1 : 0 }));
  if (all !== act) join(list, readings(all).map((n) => ({ ...n, found: 2 })), (n) => { n.found = 1; });
  return list.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/** tab: what js/guitab.js heard in the guitar alone. The guitar notes in a recording, each with sure, 0 to 1. Even doubtful ones are here: tidyNotes() picks. */
export const guitarNotes = (act, tab, all = act) => judge(act, all, tab, candidates(act, all)).filter((n) => n.sure > 0.2);
