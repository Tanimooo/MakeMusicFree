// Editing: pure functions that change a sheet, and the panel that calls them.
import { BEAT, TUNINGS, pitchName, stepAt } from './score.js';
import { closeGap, openGap } from './lyrics.js';

// ------------------------------------------------------------------ changes to a sheet

export const eventAt = (sheet, voice, t) => sheet.voices[voice].find((e) => t >= e.t && t < e.t + e.d) ?? null;
const nextStart = (sheet, voice, t) => Math.min(sheet.bars * sheet.perBar * BEAT, ...sheet.voices[voice].filter((e) => e.t > t).map((e) => e.t));

/** The nearest place on the grid at or before t. */
const snap = (sheet, t) => t - ((t % BEAT) % stepAt(sheet, t));

/** Mark an event as checked by a person: notes without `c` (how sure the detection was) are never hidden. */
const checked = (ev) => { for (const n of ev.n) delete n.c; };

/** Replace the notes sounding at t. An empty list leaves a rest; on a rest, this adds notes. */
export function setNotes(sheet, voice, t, notes, restLength = BEAT) {
  const list = sheet.voices[voice], ev = eventAt(sheet, voice, t);
  notes = notes.map(({ c, ...n }) => n);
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
  return [...new Set([...all.filter((d) => d <= room && snap(sheet, ev.t + d) === ev.t + d), ev.d])].sort((a, b) => a - b);
}

/** Move one grid step earlier (-1) or later (+1). Returns the new start, or null if there is no room. */
export function nudge(sheet, voice, ev, dir) {
  const list = sheet.voices[voice], i = list.indexOf(ev), prev = list[i - 1];
  const t = dir > 0 ? ev.t + stepAt(sheet, ev.t) : ev.t - stepAt(sheet, ev.t - 1);
  if (t < 0 || (prev && t <= prev.t) || t >= nextStart(sheet, voice, ev.t)) return null;
  if (prev && prev.t + prev.d > t) prev.d = t - prev.t;
  ev.t = t;
  checked(ev);
  ev.d = Math.max(stepAt(sheet, t), snap(sheet, t + Math.min(ev.d, nextStart(sheet, voice, t) - t)) - t);
  return t;
}

export function setLength(ev, d) {
  if (ev.d === d) return;
  ev.d = d;
  checked(ev);
}

/** Turn one note into two of half the length. */
export function split(sheet, voice, ev) {
  const first = snap(sheet, ev.t + Math.floor(ev.d / 2)) - ev.t;
  if (first <= 0) return false;
  checked(ev);
  sheet.voices[voice].push({ t: ev.t + first, d: ev.d - first, n: structuredClone(ev.n) });
  sheet.voices[voice].sort((a, b) => a.t - b.t);
  ev.d = first;
  return true;
}

/** Name the chord written over the place at t. from: where the place before it starts, or -1. */
export const chordAt = (sheet, t, from = t - 1) => sheet.chords.findLast((c) => c.name && c.t <= t && c.t > from) ?? null;
export function setChord(sheet, t, name, from = t - 1) {
  sheet.chords = sheet.chords.filter((c) => c.t > t || c.t <= from);
  if (name) sheet.chords.push({ t, name });
  sheet.chords.sort((a, b) => a.t - b.t);
}

export function insertBar(sheet, bar) {
  const len = sheet.perBar * BEAT, at = bar * len;
  for (const list of sheet.voices) for (const e of [...list]) {
    if (e.t >= at) e.t += len;
    else if (e.t + e.d > at) e.d = at - e.t;
  }
  for (const c of sheet.chords) if (c.t >= at) c.t += len;
  openGap(sheet, at, len);
  sheet.triplets = sheet.triplets.map((b) => (b >= bar * sheet.perBar ? b + sheet.perBar : b));
  sheet.sync?.splice(bar * sheet.perBar, 0, ...new Array(sheet.perBar).fill(null)); // no such place in the recording
  sheet.bars++;
}

export function deleteBar(sheet, bar) {
  if (sheet.bars < 2) return;
  const len = sheet.perBar * BEAT, from = bar * len, to = from + len;
  sheet.voices = sheet.voices.map((list) => list.filter((e) => e.t < from || e.t >= to).map((e) => (
    e.t >= to ? { ...e, t: e.t - len } : { ...e, d: Math.min(e.d, from - e.t) })));
  closeGap(sheet, from, to);
  const kept = sheet.chords.filter((c) => c.t < from || c.t >= to).map((c) => (c.t >= to ? { ...c, t: c.t - len } : c));
  const inside = sheet.chords.filter((c) => c.t >= from && c.t < to).at(-1); // still sounding after the cut
  if (inside && !kept.some((c) => c.t === from)) kept.push({ ...inside, t: from });
  sheet.chords = kept.sort((a, b) => a.t - b.t);
  sheet.triplets = sheet.triplets.filter((b) => Math.floor(b / sheet.perBar) !== bar).map((b) => (b >= (bar + 1) * sheet.perBar ? b - sheet.perBar : b));
  sheet.sync?.splice(bar * sheet.perBar, sheet.perBar);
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

// ------------------------------------------------------------------ one note at a time

/** What tells the notes of a chord apart: the string for guitar, the pitch for piano and drums. */
export const lineOf = (sheet, n) => (sheet.instrument === 'guitar' ? n.s : n.p);
const inOrder = (list) => list.sort((a, b) => (a.s ?? a.p) - (b.s ?? b.p));
const notesAt = (sheet, sel) => eventAt(sheet, sel.voice, sel.t)?.n ?? [];
/** Put `notes` in place of the one on `line` (null for none), at the selected place. */
function swap(sheet, sel, line, notes) {
  const lines = notes.map((n) => lineOf(sheet, n));
  const rest = notesAt(sheet, sel).filter((n) => lineOf(sheet, n) !== line && !lines.includes(lineOf(sheet, n)));
  setNotes(sheet, sel.voice, eventAt(sheet, sel.voice, sel.t)?.t ?? sel.t, inOrder([...rest, ...notes]), Math.min(sel.rest, BEAT));
}

/** The line to select when the place changes: the same one if it makes sense there. */
export function pickLine(sheet, sel, wanted) {
  const lines = notesAt(sheet, sel).map((n) => lineOf(sheet, n));
  if (sheet.instrument === 'guitar') return wanted ?? lines.at(-1) ?? 5;
  return lines.includes(wanted) ? wanted : lines.at(-1) ?? null;
}

/** Another length for the selected note: dir -1 is shorter, +1 longer. */
export function resize(sheet, sel, dir) {
  const ev = eventAt(sheet, sel.voice, sel.t);
  if (!ev) return;
  const all = lengthChoices(sheet, sel.voice, ev);
  setLength(ev, all[all.indexOf(ev.d) + dir] ?? ev.d);
}

/**
 * What a key does to the selected note: null for nothing, or { line, edit }. line is the line to select next,
 * edit changes the sheet. typed: the fret typed just before, so 1 then 2 makes 12 (`again` is true then).
 */
export function keyAction(sheet, sel, { key, shift = false, typed = null }) {
  const { line } = sel, notes = notesAt(sheet, sel), note = notes.find((n) => lineOf(sheet, n) === line);
  const arrow = { ArrowUp: 1, ArrowDown: -1 }[key];
  if (key === 'Delete' || key === 'Backspace') {
    if (!note) return line === null && notes.length ? { line, edit: (s) => setNotes(s, sel.voice, sel.t, []) } : null;
    return { line, edit: (s) => swap(s, sel, line, []) };
  }
  if (sheet.instrument !== 'drums' && (key === '[' || key === ']')) return notes.length ? { line, edit: (s) => resize(s, sel, key === ']' ? 1 : -1) } : null;

  if (sheet.instrument === 'guitar') {
    if (arrow) return { line: Math.max(0, Math.min(5, line + arrow)) };
    let f = null, again = false;
    if (/^\d$/.test(key)) {
      again = typed !== null && typed * 10 + +key <= 24 && typed > 0;
      f = again ? typed * 10 + +key : +key;
    } else if (note && '+=-_'.includes(key)) f = note.f + ('+='.includes(key) ? 1 : -1);
    return f === null || f < 0 || f > 24 ? null : { line, again, typed: /^\d$/.test(key) ? f : null, edit: (s) => swap(s, sel, line, [{ s: line, f }]) };
  }
  if (sheet.instrument === 'piano') {
    let p = null, from = line;
    if (arrow && note) {
      p = line + arrow * (shift ? 12 : 1);
      while (!shift && notes.some((n) => n.p === p)) p += arrow; // step over the chord's other notes
    } else if (/^[a-g]$/i.test(key)) {
      const near = line ?? (sel.voice ? 48 : 67);
      p = parsePitch(`${key}4`) % 12;
      p += 12 * Math.round((near - p) / 12);
      if (shift) from = null;
    }
    return p === null || p < 21 || p > 108 || (p !== from && notes.some((n) => n.p === p)) ? null : { line: p, edit: (s) => swap(s, sel, from, [{ p }]) };
  }
  const p = +Object.keys(KIT)[+key - 1];
  return p ? { line: p, edit: (s) => swap(s, sel, p, notes.some((n) => n.p === p) ? [] : [{ p }]) } : null;
}

// ------------------------------------------------------------------ finding places on the drawn score

// alphaTab counts 960 ticks to a beat, a sheet counts 12
export const tickOf = (sheet, beat) => beat.voice.bar.index * sheet.perBar * BEAT + Math.round(beat.playbackStart / 80);
export const placeOf = (sheet, beat) => ({ voice: sheet.voices[beat.voice.bar.staff.index] ? beat.voice.bar.staff.index : 0, t: tickOf(sheet, beat), rest: Math.round(beat.playbackDuration / 80) });

const lineOfDrawn = (sheet, note) => (sheet.instrument === 'guitar' ? note.string - 1 : note.realValue);
const away = (v, from, size) => Math.max(from - v, v - from - size, 0);
const nearest = (list, distance) => list.reduce((best, x) => { const d = distance(x); return !best || d < best.d ? { x, d } : best; }, null)?.x;

/** The place and line under a point of the drawn score, or null. */
export function hit(sheet, lookup, x, y) {
  const system = nearest(lookup.staffSystems, (s) => away(y, s.visualBounds.y, s.visualBounds.h));
  const column = system && nearest(system.bars, (b) => away(x, b.visualBounds.x, b.visualBounds.w));
  const bar = column && nearest(column.bars, (b) => away(y, b.visualBounds.y, b.visualBounds.h));
  if (!bar || away(y, bar.visualBounds.y, bar.visualBounds.h) > 60 || away(x, column.visualBounds.x, column.visualBounds.w) > 20) return null;
  const drawn = bar.findBeatAtPos(x) ?? bar.beats[0];
  if (!drawn) return null;
  const sel = placeOf(sheet, drawn.beat);
  let line;
  if (bar.staffId === 'tab') line = 5 - Math.max(0, Math.min(5, Math.round((y - bar.firstLineY) / bar.lineSpacing)));
  else {
    const n = nearest(drawn.notes ?? [], ({ noteHeadBounds: b }) => away(y, b.y, b.h));
    if (n) line = lineOfDrawn(sheet, n.note);
  }
  return { ...sel, line: pickLine(sheet, sel, line) };
}

/** Where to draw the highlight: { place, note } boxes {x, y, w, h}; note is null when no single line is selected. */
export function boxes(sheet, sel, all) {
  const x = Math.min(...all.map((b) => b.visualBounds.x)), right = Math.max(...all.map((b) => b.visualBounds.x + b.visualBounds.w));
  const heads = all.flatMap((b) => b.notes ?? []), tops = [...all.map((b) => b.barBounds.visualBounds), ...heads.map((n) => n.noteHeadBounds)];
  const y = Math.min(...tops.map((b) => b.y)), bottom = Math.max(...tops.map((b) => b.y + b.h));
  const tab = all.find((b) => b.barBounds.staffId === 'tab');
  let note = null;
  if (tab && sel.line !== null) {
    const h = tab.barBounds.lineSpacing;
    note = { x: tab.visualBounds.x, w: tab.visualBounds.w, y: tab.barBounds.getLineY(5 - sel.line) - h / 2, h };
  } else note = heads.find((n) => lineOfDrawn(sheet, n.note) === sel.line)?.noteHeadBounds ?? null;
  return { place: { x, y, w: right - x, h: bottom - y }, note };
}

// ------------------------------------------------------------------ the panel

const LENGTHS = { 3: 'Sixteenth', 4: 'Triplet eighth', 6: 'Eighth', 8: 'Triplet quarter', 9: 'Dotted eighth', 12: 'Quarter', 18: 'Dotted quarter', 24: 'Half', 36: 'Dotted half', 48: 'Whole' };
const KIT = { 35: 'Kick', 38: 'Snare', 42: 'Hi-hat', 47: 'Tom', 49: 'Crash' };

function make(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}

const HELP = {
  guitar: 'Type a fret number. ↑ ↓ change string, ← → move along, + − raise or lower the fret, [ ] shorten or lengthen, Delete removes the note.',
  piano: '↑ ↓ move the note (with Shift, a whole octave). A to G swap it for that note (with Shift, add one). ← → move along, [ ] shorten or lengthen, Delete removes the note.',
  drums: '1 to 5 switch each drum on or off. ← → move along, Delete removes the selected drum.',
};

/**
 * Fills the panel for the selected place. sel: {voice, t, rest, line, from} or null.
 * pickChord(t, from) opens the chord library, write(s, t, name, from) writes a typed chord name.
 * change(fn, line): runs fn on the sheet, records undo and redraws. fn may return a new t to select.
 * move(dir) selects the next place, pick(line) another line of this one.
 */
export function showPanel(panel, sheet, sel, { change, move, pick, pickChord, write = setChord }) {
  panel.replaceChildren();
  if (!sel) {
    panel.append(make('p', { textContent: 'Click any note or rest to change it.' }));
    return;
  }
  const { voice, t } = sel, ev = eventAt(sheet, voice, t), notes = ev?.n ?? [], bar = Math.floor(t / (sheet.perBar * BEAT));
  const button = (text, onclick, disabled = false, keep = text) => {
    const b = make('button', { type: 'button', textContent: text, onclick, disabled });
    b.dataset.keep = keep;
    return b;
  };
  const what = make('div', { className: 'neck' });

  if (sheet.instrument === 'guitar') {
    const open = TUNINGS[sheet.tuning].strings;
    for (let s = 5; s >= 0; s--) {
      const box = make('input', { type: 'number', min: 0, max: 24, value: notes.find((n) => n.s === s)?.f ?? '' });
      box.dataset.keep = `s${s}`;
      box.setAttribute('aria-label', `Fret on the ${pitchName(open[s])} string`);
      box.onchange = () => {
        const f = box.value === '' ? null : Math.max(0, Math.min(24, Math.round(+box.value)));
        change((now) => swap(now, sel, s, f === null ? [] : [{ s, f }]), s);
      };
      what.append(make('label', { className: s === sel.line ? 'on' : '' }, pitchName(open[s]).replace(/\d/, ''), box));
    }
  } else if (sheet.instrument === 'piano') {
    notes.forEach(({ p }, i) => {
      const name = button(pitchName(p), () => pick(p), false, `${i}name`);
      name.setAttribute('aria-pressed', p === sel.line);
      const chip = make('span', { className: 'chip' }, name);
      for (const [text, label, key] of [['▲', 'up', 'ArrowUp'], ['▼', 'down', 'ArrowDown'], ['✕', 'remove', 'Delete']]) {
        const act = () => { const a = keyAction(sheet, { ...sel, line: p }, { key }); if (a) change(a.edit, a.line); };
        const b = button(text, act, false, `${i}${label}`);
        b.setAttribute('aria-label', `${pitchName(p)} ${label}`);
        chip.append(b);
      }
      what.append(chip);
    });
    const add = make('input', { className: 'add', placeholder: 'Add C4' });
    add.dataset.keep = 'add';
    add.setAttribute('aria-label', 'Add a note, for example C4 or F#5');
    add.onchange = () => { const p = parsePitch(add.value); if (p === null) { add.value = ''; add.placeholder = 'like F#4'; } else change((s) => swap(s, sel, null, [{ p }]), p); };
    what.append(add);
  } else {
    Object.keys(KIT).map(Number).forEach((p, i) => {
      const box = make('input', { type: 'checkbox', checked: notes.some((n) => n.p === p) });
      box.dataset.keep = `d${p}`;
      box.onchange = () => change((s) => swap(s, sel, p, box.checked ? [{ p }] : []), p);
      what.append(make('label', { className: 'drum' }, box, ` ${i + 1} ${KIT[p]}`));
    });
  }

  const row = make('div', { className: 'row' }, button('← Previous', () => move(-1)), button('Next →', () => move(1)));
  if (ev) {
    const edit = (fn) => change((s) => fn(s, eventAt(s, voice, t)));
    if (sheet.instrument !== 'drums') {
      const len = make('select');
      for (const d of lengthChoices(sheet, voice, ev)) len.add(new Option(LENGTHS[d] ?? `${+(d / BEAT).toFixed(2)} beats`, d, false, d === ev.d));
      len.dataset.keep = 'len';
      len.onchange = () => edit((s, e) => { setLength(e, +len.value); return e.t; });
      row.append(make('label', {}, 'Length ', len));
    }
    row.append(
      button('Earlier', () => edit((s, e) => nudge(s, voice, e, -1))), button('Later', () => edit((s, e) => nudge(s, voice, e, 1))),
      button('Split in two', () => edit((s, e) => { split(s, voice, e); }), !split(structuredClone(sheet), voice, structuredClone(ev))),
      button('Make it a rest', () => change((s) => setNotes(s, voice, t, []))),
    );
  } else row.append(make('span', { textContent: 'This is a rest.' }));
  if (sheet.instrument !== 'drums' && voice === 0) {
    const chord = make('input', { className: 'chord', value: chordAt(sheet, t, sel.from)?.name ?? '', placeholder: 'none', maxLength: 24 });
    chord.dataset.keep = 'chord';
    chord.onchange = () => change((s) => write(s, t, chord.value.trim(), sel.from));
    row.append(make('label', {}, 'Chord name ', chord));
    if (pickChord) row.append(button('Chord library', () => pickChord(t, sel.from)));
  }
  row.append(button('Add a bar after', () => change((s) => insertBar(s, bar + 1))), button('Delete this bar', () => change((s) => { deleteBar(s, bar); return Math.min(t, s.bars * s.perBar * BEAT - BEAT); }), sheet.bars < 2));
  panel.append(what, row, make('p', { className: 'keys', textContent: HELP[sheet.instrument] }));
}
