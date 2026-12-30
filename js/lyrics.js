// Lyrics on a sheet: lyrics: [{ words: [{ t, d, text }] }], one entry per sung line. t and d are ticks, like the notes,
// but not snapped to the grid, and t is negative for a pickup. No field: nobody has looked yet. []: nothing was sung.
import { BEAT } from './score.js';

/** Seconds of the recording to ticks. Only beats that exist in the recording count. */
function clock(sheet) {
  const beats = (sheet.sync ?? []).map((span, i) => span && { t: i * BEAT, from: span[0], to: span[1] }).filter(Boolean);
  return (s) => {
    if (!beats.length) return (s * sheet.tempo * BEAT) / 60;
    const b = beats.findLast((x) => x.from <= s) ?? beats[0], ticks = ((s - b.from) / (b.to - b.from)) * BEAT;
    return b.t + (b === beats.at(-1) ? ticks : Math.min(BEAT, ticks));
  };
}
/** Ticks to seconds of the recording. */
function seconds(sheet, t) {
  const at = Math.floor(t / BEAT), list = sheet.sync ?? [], i = Math.max(0, Math.min(list.length - 1, at));
  const span = list[i] ?? list.slice(0, i).findLast(Boolean) ?? list.find(Boolean);
  return span ? span[0] + (t / BEAT - i) * (span[1] - span[0]) : (t * 60) / BEAT / sheet.tempo;
}

/** lines: what hearWords() gives, [[{ start, end, text }]] in seconds. */
export function placeLyrics(lines, sheet) {
  const tick = clock(sheet);
  return lines.map((line) => ({
    words: line.map(({ start, end, text }) => { const t = Math.round(tick(start)); return { t, d: Math.max(1, Math.round(tick(end)) - t), text }; }),
  }));
}
/** The lyrics of one sheet, for another sheet of the same recording whose bars start elsewhere. */
export const moveLyrics = (from, to) => placeLyrics(from.lyrics.map((l) => l.words.map((w) => ({ start: seconds(from, w.t), end: seconds(from, w.t + w.d), text: w.text }))), to);

export const lineText = (line) => line.words.map((w) => w.text).join(' ');

/** Change the words of line i. Words that stay keep their time, and new ones share the time of those they replace. */
export function setLine(sheet, i, text) {
  const old = sheet.lyrics[i].words, now = text.trim().split(/\s+/).filter(Boolean);
  if (!now.length) { sheet.lyrics.splice(i, 1); return; }
  let a = 0, b = 0;
  while (a < Math.min(old.length, now.length) && old[a].text === now[a]) a++;
  while (b < Math.min(old.length, now.length) - a && old.at(-1 - b).text === now.at(-1 - b)) b++;
  let gone = old.slice(a, old.length - b), fresh = now.slice(a, now.length - b);
  if (gone.length === fresh.length) gone = gone.map((w, k) => ({ ...w, text: fresh[k] }));
  else if (!fresh.length) gone = [];
  else {
    if (!gone.length) { // only new words: take room from the word before them, or after
      const k = a ? a - 1 : 0;
      gone = [old[k]];
      if (a) { a--; fresh = [old[k].text, ...fresh]; } else { b--; fresh = [...fresh, old[k].text]; }
    }
    const from = gone[0].t, size = (gone.at(-1).t + gone.at(-1).d - from) / fresh.length;
    gone = fresh.map((word, k) => ({ t: Math.round(from + k * size), d: Math.max(1, Math.round(size)), text: word }));
  }
  sheet.lyrics[i].words = [...old.slice(0, a), ...gone, ...old.slice(old.length - b)];
}

/** A new line that starts at t and lasts one bar, or until the next line. */
export function addLine(sheet, t, text) {
  const list = sheet.lyrics ??= [], next = list.find((l) => l.words[0].t > t)?.words[0].t ?? Infinity;
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  const size = Math.min(sheet.perBar * BEAT, next - t) / words.length;
  list.push({ words: words.map((w, k) => ({ t: Math.round(t + k * size), d: Math.max(1, Math.round(size)), text: w })) });
  list.sort((x, y) => x.words[0].t - y.words[0].t);
}

/** The line and word being sung at t: { line, word }, each -1 for none yet. A line stays until the next one starts. */
export function sungAt(lyrics, t) {
  const line = lyrics.findLastIndex((l) => l.words[0].t <= t);
  return { line, word: line < 0 ? -1 : lyrics[line].words.findLastIndex((w) => w.t <= t && t < w.t + Math.max(w.d, 6)) };
}

/** Make room for new bars at `at`, `len` ticks long. */
export function openGap(sheet, at, len) {
  for (const l of sheet.lyrics ?? []) for (const w of l.words) if (w.t >= at) w.t += len;
}
/** Take out what is sung in a deleted stretch, and move the rest up. */
export function closeGap(sheet, from, to) {
  if (!sheet.lyrics) return;
  sheet.lyrics = sheet.lyrics.map((l) => ({ ...l, words: l.words.filter((w) => w.t < from || w.t >= to).map((w) => (w.t >= to ? { ...w, t: w.t - (to - from) } : w)) }))
    .filter((l) => l.words.length);
}
