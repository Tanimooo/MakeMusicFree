// Hears the words in a vocal track with Whisper: audio in, timed lines of words out. Runs in js/lyrics-worker.js.
import { hann, melBank } from './dsp.js';

export const VOICE_RATE = 16000;
const WINDOW = 30 * VOICE_RATE, HOP = 160, NFFT = 400, FRAMES = 3000, BANDS = 80;

/** One channel of 44.1 kHz audio (or several, mixed) to the 16 kHz Whisper listens to. */
export function toVoice(channels) {
  const from = 44100, n = channels[0].length, out = new Float32Array(Math.floor((n * VOICE_RATE) / from));
  const ratio = from / VOICE_RATE, R = 24, PHASES = 160, taps = 2 * R + 1; // 44100 / 16000 repeats every 160 samples
  const filters = Array.from({ length: PHASES }, (_, p) => {
    const at = (p * ratio) % 1, w = Array.from({ length: taps }, (_, i) => {
      const x = i - R - at, cut = 0.92 / ratio;
      return (Math.abs(x) < 1e-9 ? cut : Math.sin(Math.PI * cut * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / (R + 1)));
    }), sum = w.reduce((a, b) => a + b, 0) * channels.length;
    return Float32Array.from(w, (v) => v / sum);
  });
  for (let i = 0; i < out.length; i++) {
    const s = Math.floor(i * ratio + 1e-9) - R, w = filters[i % PHASES];
    let v = 0;
    for (let c = 0; c < channels.length; c++) { // not for...of: throwaway objects for every sample fill a phone's memory
      const x = channels[c];
      for (let k = Math.max(0, -s); k < taps && s + k < n; k++) v += x[s + k] * w[k];
    }
    out[i] = v;
  }
  return out;
}

// ------------------------------------------------------------------ where the singing is

const TICK = VOICE_RATE / 20; // 50 ms

/** How loud (power) the loud parts of a recording are. every: how many samples to skip between looks. */
export function loudness(channels, every = 1) {
  const size = 4000, sums = [];
  for (let i = 0; i + size * every <= channels[0].length; i += size * every) {
    let sum = 0;
    for (let c = 0; c < channels.length; c++) for (let k = 0; k < size; k++) sum += channels[c][i + k * every] ** 2;
    sums.push(sum / size / channels.length);
  }
  return sums.sort((a, b) => a - b)[Math.floor(sums.length * 0.95)] ?? 0;
}

/**
 * Stretches with singing in them, [start, end] in 50 ms steps. song: loudness() of the whole recording, if voice was split
 * from it. What the splitter leaves in the voice track when nobody sings is 50 dB or more below the song, and Whisper makes
 * up words for it ("Thank you."). Even whispered singing is well above that.
 */
export function sungParts(voice, song = 0) {
  const level = Array.from({ length: Math.ceil(voice.length / TICK) }, (_, i) => {
    let sum = 0;
    for (let k = i * TICK; k < Math.min(voice.length, (i + 1) * TICK); k++) sum += voice[k] * voice[k];
    return sum / TICK;
  });
  const loud = [...level].sort((a, b) => a - b)[Math.floor(level.length * 0.95)] ?? 0;
  if (loud < 1e-7) return [];
  const least = Math.max(loud * 2e-4, song * 1e-4); // 37 dB below the loud singing, 40 dB below the song
  const parts = [];
  level.forEach((v, i) => {
    if (v < least) return;
    if (parts.length && i - parts.at(-1)[1] <= 6) parts.at(-1)[1] = i + 1; else parts.push([i, i + 1]);
  });
  return parts.filter(([a, b]) => b - a >= 4);
}

/** Groups the sung parts into pieces of at most 29 seconds, cut where the singer breathes the longest. In samples. */
export function pieces(parts, length) {
  const MOST = 29 * 20, out = [];
  let i = 0;
  while (i < parts.length) {
    const from = parts[i][0];
    let j = i;
    while (j + 1 < parts.length && parts[j + 1][1] - from <= MOST && parts[j + 1][0] - parts[j][1] < 80) j++;
    const more = parts[j + 1] && parts[j + 1][0] - parts[j][1] < 80;
    if (more) { // full: cut at the longest breath in its second half
      let best = j, gap = -1;
      for (let k = i; k <= j; k++) {
        const g = parts[k + 1][0] - parts[k][1];
        if (parts[k][1] - from > MOST / 2 && g >= gap) { best = k; gap = g; }
      }
      j = best;
    }
    let end = parts[j][1];
    for (let a = from; a < end; a += MOST) { // one unbroken stretch can be longer than a piece
      out.push([Math.max(0, (a - (a === from ? 4 : 0)) * TICK), Math.min(length, (Math.min(end + 4, a + MOST)) * TICK)]);
    }
    i = j + 1;
  }
  return out;
}

// ------------------------------------------------------------------ what Whisper sees

let tables = null;
export function whisperMel(audio) {
  if (!tables) {
    const window = hann(NFFT), bins = NFFT / 2 + 1, cos = new Float32Array(NFFT), sin = new Float32Array(NFFT);
    for (let i = 0; i < NFFT; i++) { cos[i] = Math.cos((2 * Math.PI * i) / NFFT); sin[i] = Math.sin((2 * Math.PI * i) / NFFT); }
    tables = { window, bins, cos, sin, bank: melBank({ sr: VOICE_RATE, nfft: NFFT, bands: BANDS, fmin: 0, fmax: 8000, scale: 'slaney', even: true }) };
  }
  const { window, bins, cos, sin, bank } = tables, half = NFFT / 2, n = audio.length;
  const out = new Float32Array(BANDS * FRAMES).fill(-10), x = new Float64Array(NFFT), power = new Float64Array(bins);
  let top = -10;
  for (let t = 0; t < Math.min(FRAMES, Math.ceil((n + half) / HOP)); t++) {
    for (let i = 0; i < NFFT; i++) x[i] = (audio[Math.abs(t * HOP - half + i)] ?? 0) * window[i];
    for (let k = 0; k < bins; k++) { // 400 is not a power of two, so fold the mirrored halves and add up directly
      let re = x[0] + (k % 2 ? -x[half] : x[half]), im = 0;
      for (let i = 1, p = k; i < half; i++, p = (p + k) % NFFT) { re += (x[i] + x[NFFT - i]) * cos[p]; im += (x[i] - x[NFFT - i]) * sin[p]; }
      power[k] = re * re + im * im;
    }
    for (let b = 0; b < BANDS; b++) {
      const { start, weights } = bank[b];
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += power[start + i] * weights[i];
      const v = Math.log10(Math.max(1e-10, sum));
      out[b * FRAMES + t] = v;
      if (v > top) top = v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], top - 8) + 4) / 4;
  return out;
}

// ------------------------------------------------------------------ writing down the words

const END = 50257, START = 50258, WRITE = 50359, SILENT = 50362, NO_TIMES = 50363, TIME = 50364, LANGS = [50259, 50358]; // Whisper's special tokens

/** The text of tokens. words: the model's word list, in its byte-by-byte alphabet. */
function speller(words) {
  const byte = new Map(), plain = [[33, 126], [161, 172], [174, 255]].flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
  let extra = 256;
  for (let b = 0; b < 256; b++) byte.set(String.fromCodePoint(plain.includes(b) ? b : extra++), b);
  return (tokens) => new TextDecoder().decode(Uint8Array.from(tokens.flatMap((t) => [...words[t]].map((c) => byte.get(c)))));
}

const logSum = (a, from, to) => {
  let top = -Infinity, sum = 0;
  for (let i = from; i < to; i++) if (a[i] > top) top = a[i];
  if (top === -Infinity) return top;
  for (let i = from; i < to; i++) sum += Math.exp(a[i] - top);
  return top + Math.log(sum);
};
/** Whisper's own guess, 0 to 1, that nobody is saying anything. */
const noVoice = (scores) => Math.exp(scores[SILENT] - logSum(scores, 0, scores.length));
const best = (a, from, to) => { let m = from; for (let i = from; i < to; i++) if (a[i] > a[m]) m = i; return m; };

/** Tokens and how likely they were. model.start(tokens) and model.next(token) give the scores for the token after. */
async function write(model, lang, seconds, quiet) {
  let looped = 0;
  const tokens = [], odds = [], most = Math.min(220, Math.round(20 + seconds * 9)), last = TIME + Math.round(seconds / 0.02);
  let scores = await model.start([START, lang, WRITE]), total = 0;
  while (tokens.length < most) {
    for (const t of quiet) scores[t] = -Infinity;
    for (let t = END + 1; t < TIME; t++) scores[t] = -Infinity;
    // times come in pairs round a line, and never go back
    const timed = tokens.at(-1) >= TIME, pair = timed && (tokens.length < 2 || tokens.at(-2) >= TIME);
    if (timed) scores.fill(-Infinity, pair ? TIME : 0, pair ? scores.length : END);
    const before = tokens.findLast((t) => t >= TIME);
    if (before !== undefined) scores.fill(-Infinity, TIME, timed && !pair ? before : before + 1);
    scores.fill(-Infinity, Math.min(scores.length, last + 1));
    if (!tokens.length) { scores.fill(-Infinity, 0, TIME); scores.fill(-Infinity, TIME + 51); }
    const all = logSum(scores, 0, scores.length), when = logSum(scores, TIME, scores.length);
    const next = when > scores[best(scores, 0, TIME)] ? best(scores, TIME, scores.length) : best(scores, 0, TIME);
    total += scores[next] - all;
    odds.push(scores[next] - all);
    if (next === END) break;
    tokens.push(next);
    looped = looping(tokens);
    if (looped) break;
    scores = await model.next(next);
  }
  const sure = total / (tokens.length + 1);
  if (looped && sure < -0.4) { // stuck on something made up: leave the whole loop out
    let from = tokens.length;
    for (let left = looped; left && from; from--) if (tokens[from - 1] < TIME) left--;
    tokens.length = odds.length = from;
  }
  return { tokens, odds, sure };
}

/** Whisper can get stuck repeating itself. Songs repeat too, so only a line heard more than six times running counts. Gives how many tokens the loop has. */
function looping(tokens) {
  const text = tokens.filter((t) => t < TIME), n = text.length;
  for (let size = 1; size <= 12; size++) {
    const times = Math.max(6, Math.ceil(14 / size));
    if (n < size * times) continue;
    let same = 0;
    while (same < size * (times - 1) && text[n - 1 - same] === text[n - 1 - same - size]) same++;
    if (same >= size * (times - 1)) return same + size;
  }
  return 0;
}

/** When each token is sung, in 20 ms steps, from where the model was looking when it wrote it. looks: rows x frames */
export function align(looks, rows, frames) {
  const cost = new Float32Array((rows + 1) * (frames + 1)).fill(Infinity), step = new Uint8Array(cost.length), w = frames + 1;
  cost[0] = 0;
  for (let i = 1; i <= rows; i++) for (let j = 1; j <= frames; j++) {
    const c = [cost[(i - 1) * w + j - 1], cost[(i - 1) * w + j], cost[i * w + j - 1]];
    const s = c[0] < c[1] && c[0] < c[2] ? 0 : c[1] < c[0] && c[1] < c[2] ? 1 : 2;
    cost[i * w + j] = c[s] - looks[(i - 1) * frames + j - 1]; step[i * w + j] = s;
  }
  const at = new Array(rows).fill(0);
  for (let i = rows, j = frames; i > 0 && j > 0;) {
    at[i - 1] = j - 1;
    const s = step[i * w + j];
    if (s !== 2) i--;
    if (s !== 1) j--;
  }
  return at;
}

/** Tokens to words: a new one starts at every space, or at every sign in languages that have no spaces. */
function toWords(tokens, spell) {
  const out = [];
  let held = [];
  tokens.forEach((t, i) => {
    held.push(t);
    const text = spell(held);
    if (text.includes('\ufffd')) return; // half a character
    const alone = /^[\u3040-\u30ff\u3400-\u9fff\u0e00-\u0e7f]/.test(text);
    if (!out.length || text.startsWith(' ') || alone) out.push({ text, i: i + 1 - held.length }); else out.at(-1).text += text;
    held = [];
  });
  return out.map((w) => ({ ...w, text: w.text.trim() })).filter((w) => w.text);
}

/**
 * voice: 16 kHz. model: { hear(mel), start(tokens), next(token), looks(tokens, frames) }, words and quiet: see lyrics-worker.js.
 * Gives { lang, lines: [[{ start, end, text }]] }, in seconds.
 */
export async function hearWords(voice, model, { words, quiet, song = 0, report = () => {} }) {
  const parts = sungParts(voice, song), list = pieces(parts, voice.length), spell = speller(words), lines = [];
  let lang = null;
  if (list.length) { // the language comes from the piece with the most singing in it
    const strength = ([a, b]) => { let sum = 0; for (let i = a; i < b; i += 4) sum += voice[i] * voice[i]; return sum; };
    const [a, b] = list.reduce((m, p) => (strength(p) > strength(m) ? p : m));
    await model.hear(whisperMel(voice.subarray(a, b)));
    lang = best(await model.start([START]), ...LANGS);
  }
  for (const [k, [a, b]] of list.entries()) {
    const seconds = (b - a) / VOICE_RATE, offset = a / VOICE_RATE;
    await model.hear(whisperMel(voice.subarray(a, b)));
    const empty = noVoice(await model.start([START]));
    const { tokens, odds, sure } = await write(model, lang, seconds, quiet);
    if (globalThis.DEBUG) console.log(offset.toFixed(1), seconds.toFixed(1), sure.toFixed(2), empty.toFixed(2), spell(tokens.filter((t) => t < END)));
    const text = tokens.filter((t) => t < END), textOdds = odds.filter((_, i) => tokens[i] < END);
    // a word or two on their own, and not a sure one ("Bye!"), is what Whisper writes when it hears nobody
    const stray = text.length < 5 && textOdds.reduce((x, y) => x + y, 0) / text.length < -0.8;
    if (text.length && !stray && sure > (empty > 0.6 ? -0.6 : -1.2)) {
      const frames = Math.min(1500, Math.floor(seconds / 0.02)), before = [START, lang, WRITE, NO_TIMES];
      const at = align(await model.looks([...before, ...text, END], before.length - 1, text.length + 1, frames), text.length + 1, frames);
      const breaks = new Set(); // where Whisper starts a new line
      let n = 0;
      for (const t of tokens) if (t >= TIME) breaks.add(n); else n++;
      const heard = toWords(text, spell);
      let line = null;
      heard.forEach((w, i) => {
        let start = offset + at[w.i] * 0.02;
        const stop = offset + at[heard[i + 1]?.i ?? text.length] * 0.02;
        // the first word after a breath is often placed at the end of the note before the breath
        const next = parts.find(([s]) => s / 20 > start), rest = parts.findLast(([s]) => s / 20 <= start)?.[1] / 20;
        if (next && next[0] / 20 < stop && !(rest - start > 0.4)) start = next[0] / 20;
        const part = parts.findLast(([s]) => s / 20 <= start + 0.1); // hold the word no longer than the voice does
        const end = Math.max(start + 0.1, Math.min(stop, Math.max(start + 0.2, (part?.[1] ?? 0) / 20)));
        const last = line?.at(-1), capital = /^\p{Lu}(?!$|['’])/u.test(w.text); // Whisper often starts a line with a capital
        if (!line || breaks.has(w.i) || start - last.end > (line.length > 2 ? 0.8 : 3) || (line.length > 2 && /[.?!]$/.test(last.text)) || (line.length > 5 && capital)) lines.push(line = []);
        line.push({ start, end, text: w.text });
      });
    }
    report((k + 1) / list.length);
  }
  return { lang, lines };
}
