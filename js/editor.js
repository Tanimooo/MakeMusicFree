// Editing: pure functions that change a sheet, and the panel that calls them.
import { chordSteps, parseChord } from './chords.js';
import { BEAT, BENDS, leadsTo, shapeOf, stepAt } from './score.js';
import { closeGap, openGap } from './lyrics.js';
import { button, drumPads, hasButton, keyboard, lengthRow, make, neck, slide } from './pads.js';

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

/**
 * The length a note at t can really have when someone asks for `want`: up to the next note, and on the grid. A beat
 * changes between straight and triplets when that is what the length needs and nothing else in the beat is in the way.
 */
export function fitLength(sheet, voice, t, want) {
  const beat = Math.floor(t / BEAT), threes = want === 4 || want === 8, was = sheet.triplets.includes(beat);
  if (threes !== was && want % BEAT) {
    const own = eventAt(sheet, voice, t), size = threes ? 4 : 3;
    const edges = [t, ...sheet.voices.flat().filter((e) => e !== own).flatMap((e) => [e.t, e.t + e.d]), ...sheet.chords.map((c) => c.t)];
    if (edges.every((x) => Math.floor(x / BEAT) !== beat || (x % BEAT) % size === 0)) sheet.triplets = threes ? [...sheet.triplets, beat] : sheet.triplets.filter((b) => b !== beat);
  }
  const next = nextStart(sheet, voice, t), end = snap(sheet, Math.min(next, t + want));
  return Math.min(next, end > t ? end : t + stepAt(sheet, t)) - t;
}

/** Where the next (dir 1) or previous (-1) place is: note by note, and through silence in steps of `pen`. Null past either end. */
export function stepFrom(sheet, voice, t, dir, pen) {
  const ev = eventAt(sheet, voice, t), stop = sheet.bars * sheet.perBar * BEAT;
  if (dir > 0) {
    const end = snap(sheet, Math.min(t + pen, stop)), to = ev ? ev.t + ev.d : Math.min(nextStart(sheet, voice, t), end > t ? end : t + stepAt(sheet, t));
    return to < stop ? to : null;
  }
  const from = ev?.t ?? t, prev = sheet.voices[voice].findLast((e) => e.t < from);
  if (from <= 0) return null;
  return prev && prev.t + prev.d >= from ? prev.t : Math.max(prev ? prev.t + prev.d : 0, snap(sheet, Math.max(0, from - pen)));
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
  const second = structuredClone(ev.n);
  for (const n of ev.n) if (n.x === 'h' || n.x === 's') delete n.x; // only the second half leads into the next note
  sheet.voices[voice].push({ t: ev.t + first, d: ev.d - first, n: second });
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

/** Write a bar once more: into the next bar when that is empty, otherwise into a new one after it. */
export function repeatBar(sheet, bar) {
  const len = sheet.perBar * BEAT, from = bar * len, to = from + len, inside = (x) => x.t >= from && x.t < to;
  const free = bar + 1 < sheet.bars && !sheet.voices.flat().some((e) => e.t < to + len && e.t + e.d > to) && !sheet.chords.some((c) => c.t >= to && c.t < to + len);
  if (!free) insertBar(sheet, bar + 1);
  sheet.voices = sheet.voices.map((list) => [...list, ...list.filter(inside).map((e) => ({ ...structuredClone(e), t: e.t + len, d: Math.min(e.d, to - e.t) }))].sort((a, b) => a.t - b.t));
  sheet.chords = [...sheet.chords, ...sheet.chords.filter(inside).map((c) => ({ ...c, t: c.t + len }))].sort((a, b) => a.t - b.t);
  const first = bar * sheet.perBar, beats = sheet.triplets.filter((b) => b >= first && b < first + sheet.perBar).map((b) => b + sheet.perBar);
  sheet.triplets = [...sheet.triplets.filter((b) => b < first + sheet.perBar || b >= first + 2 * sheet.perBar), ...beats];
}

/** The notes of a chord name, to write into a sheet. Null when nobody knows them. */
export function chordNotes(sheet, name) {
  if (sheet.instrument === 'guitar') return shapeOf(sheet, name)?.map((f, s) => ({ s, f })).filter((n) => n.f !== null) ?? null;
  const c = parseChord(name);
  return c && chordSteps(c.type).map((s) => ({ p: 60 + ((c.root + s) % 12) })).sort((a, b) => a.p - b.p);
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
/** Write these notes at the selected place. On a rest they get the length someone picked (sel.pen). */
export function putNotes(sheet, sel, notes) {
  const ev = eventAt(sheet, sel.voice, sel.t), fresh = !ev && notes.length;
  setNotes(sheet, sel.voice, ev?.t ?? sel.t, notes, fresh ? fitLength(sheet, sel.voice, sel.t, sel.pen ?? Math.min(sel.rest, BEAT)) : BEAT);
}
const pick = (n, f) => (n?.x && (f || !(n.x in BENDS)) ? { x: n.x } : {}); // open strings don't bend
/** Switch a hammer-on ('h'), slide ('s') or bend (see BENDS) of the note on this string on or off. */
export function lead(sheet, sel, line, x) {
  const n = notesAt(sheet, sel).find((o) => o.s === line);
  if (!n || (x in BENDS && !n.f)) return;
  if (n.x === x || !x) delete n.x; else n.x = x;
  delete n.c;
}
/** Put `notes` in place of the one on `line` (null for none), at the selected place. */
function swap(sheet, sel, line, notes) {
  const lines = notes.map((n) => lineOf(sheet, n));
  const was = notesAt(sheet, sel);
  if (sheet.instrument === 'guitar') notes = notes.map((n) => ({ ...n, ...pick(was.find((o) => o.s === n.s), n.f) })); // another fret, still a slide or a bend
  const rest = was.filter((n) => lineOf(sheet, n) !== line && !lines.includes(lineOf(sheet, n)));
  putNotes(sheet, sel, inOrder([...rest, ...notes]));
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
    if ((key === 'h' || key === 's') && note) return { line, edit: (s) => lead(s, sel, line, key) };
    if (key === 'b' && note?.f) return { line, edit: (s) => lead(s, sel, line, note.x in BENDS ? note.x : 'b2') };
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
  const p = KIT[+key - 1]?.[0];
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
export function hit(sheet, lookup, x, y, pen = BEAT) {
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
  // a rest can hold several places to write in, so go by how far along it the point is
  if (drawn.beat.isRest && !eventAt(sheet, sel.voice, sel.t)) {
    const { left, right } = span(drawn), part = Math.max(0, Math.min(0.999, (x - left) / (right - left)));
    sel.t = snap(sheet, sel.t + Math.floor((part * sel.rest) / pen) * pen);
  }
  return { ...sel, line: pickLine(sheet, sel, line) };
}
/** From where to where a drawn beat reaches, up to the next one. */
const span = (b) => ({ left: b.realBounds.x, right: b.realBounds.x + b.realBounds.w });

/** Where to draw the highlight: { place, note } boxes {x, y, w, h}; note is null when no single line is selected. */
export function boxes(sheet, sel, all) {
  let x = Math.min(...all.map((b) => b.visualBounds.x)), right = Math.max(...all.map((b) => b.visualBounds.x + b.visualBounds.w));
  const first = all[0].beat, start = tickOf(sheet, first), long = Math.round(first.playbackDuration / 80), rest = first.isRest && (sel.t > start || (sel.pen ?? long) < long);
  if (rest) { // only the part of the rest that would be written in
    const { left, right: end } = span(all[0]), at = (t) => left + (Math.min(long, t - start) / long) * (end - left);
    x = at(sel.t); right = at(sel.t + (sel.pen ?? BEAT));
  }
  const heads = all.flatMap((b) => b.notes ?? []), tops = [...all.map((b) => b.barBounds.visualBounds), ...heads.map((n) => n.noteHeadBounds)];
  const y = Math.min(...tops.map((b) => b.y)), bottom = Math.max(...tops.map((b) => b.y + b.h));
  const tab = all.find((b) => b.barBounds.staffId === 'tab');
  let note = null;
  if (tab && sel.line !== null) {
    const h = tab.barBounds.lineSpacing;
    note = { x: rest ? x : tab.visualBounds.x, w: rest ? right - x : tab.visualBounds.w, y: tab.barBounds.getLineY(5 - sel.line) - h / 2, h };
  } else note = heads.find((n) => lineOfDrawn(sheet, n.note) === sel.line)?.noteHeadBounds ?? null;
  return { place: { x, y, w: right - x, h: bottom - y }, note };
}

// ------------------------------------------------------------------ the panel

/** The drums someone can write, in the order of the number keys. */
export const KIT = [[35, 'Kick'], [38, 'Snare'], [42, 'Hi-hat'], [47, 'Tom'], [49, 'Crash'], [46, 'Open hat'], [51, 'Ride'], [48, 'High tom'], [43, 'Floor tom']];

const HELP = {
  guitar: 'Tap the neck, or type a fret number. ↑ ↓ change string, ← → move along, + − raise or lower the fret, [ ] shorten or lengthen, H hammer-on or pull-off, S slide, B bend, Delete removes the note.',
  piano: 'Tap the keys to add or remove notes. Or type A to G to swap the note (with Shift, add one), ↑ ↓ to move it (with Shift, a whole octave), ← → to move along, [ ] to shorten or lengthen, Delete to remove it.',
  drums: 'Tap the pads, or use 1 to 9. ← → move along, Delete removes the selected drum.',
};
const slid = {}; // how far each pad was slid sideways, so drawing the panel again doesn't move it

/**
 * Fills the panel for the selected place. sel: {voice, t, pen, line, from} or null. pen: the length for new notes.
 * pickChord(t, from) opens the chord library, write(s, t, name, from) writes a typed chord name.
 * change(fn, line, moveOn): runs fn on the sheet, records undo and redraws. fn may return a new t to select. moveOn: a note went into a rest.
 * move(dir) selects the next place, pick(line) another line of this one, length(d) sets the length, hand(voice) the other hand.
 * auto: whether to move on after each note, setAuto(on) switches it.
 */
export function showPanel(panel, sheet, sel, { change, move, pick, length, hand, auto, setAuto, pickChord, write = setChord }) {
  const old = panel.querySelector('.pad');
  if (old) slid[old.dataset.kind] = old.scrollLeft;
  const far = panel.querySelector('.more')?.scrollLeft ?? 0;
  panel.replaceChildren();
  if (!sel) {
    panel.append(make('p', { textContent: 'Tap any note or rest to write there.' }));
    return;
  }
  const { voice, t, line } = sel, ev = eventAt(sheet, voice, t), notes = ev?.n ?? [], bar = Math.floor(t / (sheet.perBar * BEAT)), { instrument } = sheet;

  const steps = make('div', { className: 'steps' },
    button('← Back', () => move(-1)), button('Next →', () => move(1)),
    button('Auto-next', () => setAuto(!auto), { on: auto, label: 'Move on by itself after each note' }),
    button(ev ? 'Clear' : 'Rest', () => (ev ? change((s) => setNotes(s, voice, t, [])) : move(1)), { keep: 'clear', label: ev ? 'Clear the notes here' : 'Leave a rest and move on' }));

  const on = { pick, toggle: (note, at, adding) => change((s) => swap(s, sel, at, adding ? [note] : []), at, adding && !ev) };
  const pad = instrument === 'guitar' ? neck(sheet, notes, line, on) : instrument === 'piano' ? keyboard(notes, line, on) : drumPads(KIT, notes, on);
  pad.dataset.kind = `${instrument}${voice}`;

  const row = make('div', { className: 'row more' });
  if (instrument === 'piano') {
    row.append(button(voice ? 'Go to right hand' : 'Go to left hand', () => hand(1 - voice), { keep: 'hand' }));
    if (notes.some((n) => n.p === line)) for (const [text, key] of [['Note up', 'ArrowUp'], ['Note down', 'ArrowDown']]) {
      row.append(button(text, () => { const a = keyAction(sheet, sel, { key }); if (a) change(a.edit, a.line); }));
    }
  }
  const note = instrument === 'guitar' && notes.find((n) => n.s === line);
  if (note) {
    for (const [text, x, label] of [['Hammer to next', 'h', 'Hammer-on or pull-off into the next note'], ['Slide to next', 's', 'Slide into the next note']]) {
      row.append(button(text, () => change((s) => lead(s, sel, line, x)), { keep: `lead-${x}`, label, on: note.x === x }));
    }
    const bend = make('select', { disabled: !note.f, onchange: () => change((s) => lead(s, sel, line, bend.value)) });
    for (const [x, text] of [['', note.f ? 'None' : 'Not on an open string'], ...Object.entries(BENDS)]) bend.add(new Option(text, x, false, x === (note.x in BENDS ? note.x : '')));
    bend.dataset.keep = 'bend';
    row.append(make('label', {}, 'Bend ', bend));
    const list = sheet.voices[voice];
    if ((note.x === 'h' || note.x === 's') && !leadsTo(list, list.indexOf(ev), note)) row.append(make('span', { textContent: 'Shows up once the next note is on the same string, on another fret.' }));
  }
  if (instrument !== 'drums' && voice === 0) {
    const name = chordAt(sheet, t, sel.from)?.name ?? '', box = make('input', { className: 'chord', value: name, placeholder: 'none', maxLength: 24, autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
    box.dataset.keep = 'chord';
    box.onchange = () => change((s) => write(s, t, box.value.trim(), sel.from));
    row.append(make('label', {}, 'Chord ', box));
    if (pickChord) row.append(button('Chord library', () => pickChord(t, sel.from)));
    if (name && chordNotes(sheet, name)) row.append(button(`Write out ${name}`, () => change((s) => putNotes(s, sel, chordNotes(s, name)), undefined, !ev), { keep: 'chord-notes' }));
  }
  row.append(button('Repeat this bar', () => change((s) => { repeatBar(s, bar); return t + s.perBar * BEAT; })));
  if (ev) {
    const edit = (fn) => change((s) => fn(s, eventAt(s, voice, t)));
    row.append(
      button('Earlier', () => edit((s, e) => nudge(s, voice, e, -1))), button('Later', () => edit((s, e) => nudge(s, voice, e, 1))),
      button('Split in two', () => edit((s, e) => { split(s, voice, e); }), { disabled: !split(structuredClone(sheet), voice, structuredClone(ev)) }),
    );
  }
  row.append(button('Add a bar after', () => change((s) => insertBar(s, bar + 1))), button('Delete this bar', () => change((s) => { deleteBar(s, bar); return Math.min(t, s.bars * s.perBar * BEAT - BEAT); }), { disabled: sheet.bars < 2 }));
  panel.append(steps, lengthRow(ev && hasButton(ev.d) ? ev.d : ev ? 0 : sel.pen, length), pad, row, make('p', { className: 'keys-help', textContent: HELP[instrument] }));
  slide(pad, slid[pad.dataset.kind] ?? null, voice ? 'p48' : 'p60');
  row.scrollLeft = far;
}
