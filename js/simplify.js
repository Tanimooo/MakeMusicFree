// The Simplifier: hides notes the detection was unsure about. It only ever hides, so the sheet keeps every note,
// and notes without `c` (entered or changed by a person) always stay.
import { BEAT } from './score.js';

/** Slider position (0 to 100) to the confidence a note needs to be shown. */
export const needed = (simplify) => ((simplify ?? 0) / 100) * 0.8;

function thin(list, need, sheet) {
  const out = [], barTicks = sheet.perBar * BEAT;
  for (const ev of list) {
    const n = ev.n.filter((x) => x.c === undefined || x.c >= need);
    if (n.length) { out.push({ ...ev, n }); continue; }
    // let the note before ring on instead of leaving a scrap of rest, unless a person set its length
    const prev = out.at(-1);
    if (!prev || prev.t + prev.d !== ev.t || prev.n.some((x) => x.c === undefined)) continue;
    const most = sheet.instrument === 'drums' ? BEAT : barTicks;
    prev.d = Math.min(ev.t + ev.d, (Math.floor(prev.t / most) + 1) * most) - prev.t;
  }
  return out;
}

/** The sheet as it is shown at its Simplifier setting. */
export function simplified(sheet) {
  const need = needed(sheet.simplify);
  return need ? { ...sheet, voices: sheet.voices.map((v) => thin(v, need, sheet)) } : sheet;
}

const count = (sheet) => sheet.voices.flat().reduce((sum, ev) => sum + ev.n.length, 0);
export const hiddenNotes = (sheet) => count(sheet) - count(simplified(sheet));

/** Make the bars around t hold only what is shown, so that an edit there never runs into a note nobody can see. */
export function dropHidden(sheet, voice, t) {
  if (!needed(sheet.simplify)) return;
  const barTicks = sheet.perBar * BEAT, bar = (x) => Math.floor(x / barTicks) * barTicks;
  let from = Math.max(0, bar(t) - barTicks), to = bar(t + 48) + barTicks; // edits reach one step back and 48 ticks on
  const keep = simplified(sheet).voices[voice].filter((ev) => ev.t < to && ev.t + ev.d > from);
  if (keep.length) { from = Math.min(from, keep[0].t); to = Math.max(to, keep.at(-1).t + keep.at(-1).d); }
  sheet.voices[voice] = [...sheet.voices[voice].filter((ev) => ev.t < from), ...keep, ...sheet.voices[voice].filter((ev) => ev.t >= to)];
}
