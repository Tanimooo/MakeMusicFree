// Editing: pure functions that change a sheet, and the panel that calls them.
import { BEAT, DRUMS, TUNINGS, pitchName, stepAt } from './score.js';

// ------------------------------------------------------------------ changes to a sheet

export const eventAt = (sheet, voice, t) => sheet.voices[voice].find((e) => t >= e.t && t < e.t + e.d) ?? null;
const nextStart = (sheet, voice, t) => Math.min(sheet.bars * sheet.perBar * BEAT, ...sheet.voices[voice].filter((e) => e.t > t).map((e) => e.t));

/** Replace the notes sounding at t. An empty list leaves a rest; on a rest, this adds notes. */
export function setNotes(sheet, voice, t, notes, restLength = BEAT) {
  const list = sheet.voices[voice], ev = eventAt(sheet, voice, t);
  if (ev) {
    if (notes.length) ev.n = notes; else list.splice(list.indexOf(ev), 1);
  } else if (notes.length) {
    list.push({ t, d: Math.min(restLength, nextStart(sheet, voice, t) - t), n: notes });
    list.sort((a, b) => a.t - b.t);
  }
}

/** Lengths this event could have, in ticks. */
export function lengthChoices(sheet, voice, ev) {
  const room = nextStart(sheet, voice, ev.t) - ev.t;
  const all = stepAt(sheet, ev.t) === 4 ? [4, 8, 12, 24, 36, 48] : [3, 6, 9, 12, 18, 24, 36, 48];
  return [...new Set([...all.filter((d) => d <= room), ev.d])].sort((a, b) => a - b);
}

/** Move one grid step earlier (-1) or later (+1). Returns the new start, or null if there is no room. */
export function nudge(sheet, voice, ev, dir) {
  const list = sheet.voices[voice], i = list.indexOf(ev), prev = list[i - 1];
  const t = dir > 0 ? ev.t + stepAt(sheet, ev.t) : ev.t - stepAt(sheet, ev.t - 1);
  if (t < 0 || (prev && t <= prev.t) || t >= nextStart(sheet, voice, ev.t)) return null;
  if (prev && prev.t + prev.d > t) prev.d = t - prev.t;
  ev.t = t;
  ev.d = Math.min(ev.d, nextStart(sheet, voice, t) - t);
  return t;
}

/** Turn one note into two of half the length. */
export function split(sheet, voice, ev) {
  const step = stepAt(sheet, ev.t), first = Math.floor(ev.d / 2 / step) * step;
  if (first < step) return false;
  sheet.voices[voice].push({ t: ev.t + first, d: ev.d - first, n: structuredClone(ev.n) });
  sheet.voices[voice].sort((a, b) => a.t - b.t);
  ev.d = first;
  return true;
}

export function setChord(sheet, t, name) {
  const at = sheet.chords.find((c) => c.t === t);
  if (at) { if (name) at.name = name; else sheet.chords.splice(sheet.chords.indexOf(at), 1); } else if (name) sheet.chords.push({ t, name });
  sheet.chords.sort((a, b) => a.t - b.t);
}

export function insertBar(sheet, bar) {
  const len = sheet.perBar * BEAT, at = bar * len;
  for (const list of sheet.voices) for (const e of [...list]) {
    if (e.t >= at) e.t += len;
    else if (e.t + e.d > at) e.d = at - e.t;
  }
  for (const c of sheet.chords) if (c.t >= at) c.t += len;
  sheet.triplets = sheet.triplets.map((b) => (b >= bar * sheet.perBar ? b + sheet.perBar : b));
  sheet.bars++;
}

export function deleteBar(sheet, bar) {
  if (sheet.bars < 2) return;
  const len = sheet.perBar * BEAT, from = bar * len, to = from + len;
  sheet.voices = sheet.voices.map((list) => list.filter((e) => e.t < from || e.t >= to).map((e) => (
    e.t >= to ? { ...e, t: e.t - len } : { ...e, d: Math.min(e.d, from - e.t) })));
  const kept = sheet.chords.filter((c) => c.t < from || c.t >= to).map((c) => (c.t >= to ? { ...c, t: c.t - len } : c));
  const inside = sheet.chords.filter((c) => c.t >= from && c.t < to).at(-1); // still sounding after the cut
  if (inside && !kept.some((c) => c.t === from)) kept.push({ ...inside, t: from });
  sheet.chords = kept.sort((a, b) => a.t - b.t);
  sheet.triplets = sheet.triplets.filter((b) => Math.floor(b / sheet.perBar) !== bar).map((b) => (b >= (bar + 1) * sheet.perBar ? b - sheet.perBar : b));
  sheet.bars--;
  sheet.chords = sheet.chords.filter((c) => c.t < sheet.bars * len);
}

/** "C#4" -> 61, "bb3" -> 58, anything else -> null */
export function parsePitch(text) {
  const m = /^\s*([a-g])([#b]?)(-?\d)\s*$/i.exec(text);
  if (!m) return null;
  const p = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1].toLowerCase()] + (m[2] === '#' ? 1 : m[2] ? -1 : 0) + (+m[3] + 1) * 12;
  return p >= 21 && p <= 108 ? p : null;
}

// ------------------------------------------------------------------ the panel

const LENGTHS = { 3: 'Sixteenth', 4: 'Triplet eighth', 6: 'Eighth', 8: 'Triplet quarter', 9: 'Dotted eighth', 12: 'Quarter', 18: 'Dotted quarter', 24: 'Half', 36: 'Dotted half', 48: 'Whole' };
const KIT = { 35: 'Kick', 38: 'Snare', 42: 'Hi-hat', 47: 'Tom', 49: 'Crash' };

function make(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}

/**
 * Fills the panel for the selected place. sel: {voice, t, rest} or null.
 * change(fn): runs fn on the sheet, records undo and redraws. fn may return a new t to select.
 */
export function showPanel(panel, sheet, sel, { change, move }) {
  panel.replaceChildren();
  if (!sel) {
    panel.append(make('p', { textContent: 'Click a note or a rest to change it. The arrow keys move along, and Delete removes a note.' }));
    return;
  }
  const { voice, t } = sel, ev = eventAt(sheet, voice, t), start = ev?.t ?? t;
  const notes = ev ? ev.n : [], bar = Math.floor(t / (sheet.perBar * BEAT));
  const button = (text, onclick, disabled = false) => make('button', { type: 'button', textContent: text, onclick, disabled });
  const put = (list) => change((s) => setNotes(s, voice, start, list, sel.rest));
  const what = make('div', { className: 'neck' });

  if (sheet.instrument === 'guitar') {
    const open = TUNINGS[sheet.tuning].strings;
    for (let s = 5; s >= 0; s--) {
      const box = make('input', { type: 'number', min: 0, max: 24, value: notes.find((n) => n.s === s)?.f ?? '' });
      box.dataset.keep = `s${s}`;
      box.setAttribute('aria-label', `Fret on the ${pitchName(open[s])} string`);
      box.onchange = () => {
        const f = box.value === '' ? null : Math.max(0, Math.min(24, Math.round(+box.value)));
        put([...notes.filter((n) => n.s !== s), ...(f === null ? [] : [{ s, f }])].sort((a, b) => a.s - b.s));
      };
      what.append(make('label', {}, pitchName(open[s]).replace(/\d/, ''), box));
    }
  } else if (sheet.instrument === 'piano') {
    const sorted = (list) => list.sort((a, b) => a.p - b.p).filter((n, i, all) => n.p >= 21 && n.p <= 108 && n.p !== all[i - 1]?.p);
    notes.forEach((n, i) => {
      const swap = (p) => put(sorted(notes.flatMap((x, j) => (j !== i ? [x] : p === null ? [] : [{ p }]))));
      const chip = make('span', { className: 'chip' }, pitchName(n.p));
      for (const [text, label, p] of [['▲', 'up', n.p + 1], ['▼', 'down', n.p - 1], ['✕', 'remove', null]]) {
        const b = button(text, () => swap(p));
        b.setAttribute('aria-label', `${pitchName(n.p)} ${label}`);
        b.dataset.keep = `${i}${label}`;
        chip.append(b);
      }
      what.append(chip);
    });
    const add = make('input', { className: 'add', placeholder: 'Add C4' });
    add.dataset.keep = 'add';
    add.setAttribute('aria-label', 'Add a note, for example C4 or F#5');
    add.onchange = () => { const p = parsePitch(add.value); if (p === null) { add.value = ''; add.placeholder = 'like F#4'; } else put(sorted([...notes, { p }])); };
    what.append(add);
  } else {
    for (const p of Object.keys(DRUMS).map(Number)) {
      const box = make('input', { type: 'checkbox', checked: notes.some((n) => n.p === p) });
      box.dataset.keep = `d${p}`;
      box.onchange = () => put([...notes.filter((n) => n.p !== p), ...(box.checked ? [{ p }] : [])].sort((a, b) => a.p - b.p));
      what.append(make('label', { style: 'display:inline-block;margin-right:10px' }, box, ` ${KIT[p]}`));
    }
  }

  const row = make('div', { className: 'row' }, button('← Previous', () => move(-1)), button('Next →', () => move(1)));
  if (ev) {
    const len = make('select');
    for (const d of lengthChoices(sheet, voice, ev)) len.add(new Option(LENGTHS[d] ?? `${+(d / BEAT).toFixed(2)} beats`, d, false, d === ev.d));
    len.dataset.keep = 'len';
    const edit = (fn) => change((s) => fn(s, eventAt(s, voice, start)));
    len.onchange = () => edit((s, e) => { e.d = +len.value; });
    if (sheet.instrument !== 'drums') row.append(make('label', {}, 'Length ', len));
    row.append(
      button('Earlier', () => edit((s, e) => nudge(s, voice, e, -1))), button('Later', () => edit((s, e) => nudge(s, voice, e, 1))),
      button('Split in two', () => edit((s, e) => { split(s, voice, e); }), ev.d / 2 < stepAt(sheet, ev.t)),
      button('Delete', () => put([])),
    );
  } else row.append(make('span', { textContent: 'This is a rest. Fill in a note above to replace it.' }));
  if (sheet.instrument !== 'drums' && voice === 0) {
    const chord = make('input', { className: 'chord', value: sheet.chords.find((c) => c.t === start)?.name ?? '', placeholder: 'none', maxLength: 12 });
    chord.dataset.keep = 'chord';
    chord.onchange = () => change((s) => setChord(s, start, chord.value.trim()));
    row.append(make('label', {}, 'Chord name ', chord));
  }
  row.append(button('Add a bar', () => change((s) => insertBar(s, bar))), button('Delete this bar', () => change((s) => { deleteBar(s, bar); return Math.min(t, s.bars * s.perBar * BEAT - BEAT); }), sheet.bars < 2));
  panel.append(what, row);
}
