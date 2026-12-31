// What people tap to write music: note lengths, a guitar neck, a piano keyboard and drum pads.
import { TUNINGS, pitchName } from './score.js';

export function make(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}
/** A button that stays focused when the panel is drawn again. on: pressed or not, for the ones that switch. */
export function button(text, onclick, { keep = text, label, on, disabled = false, className = '' } = {}) {
  const b = make('button', { type: 'button', onclick, disabled, className }, text);
  b.dataset.keep = keep;
  if (label) b.setAttribute('aria-label', label);
  if (on !== undefined) b.setAttribute('aria-pressed', on);
  return b;
}

// ------------------------------------------------------------------ note lengths

const NOTES = { 48: 'Whole', 24: 'Half', 12: 'Quarter', 6: 'Eighth', 3: 'Sixteenth' };
const DOTTED = { 36: 24, 18: 12, 9: 6 }, THREES = { 8: 12, 4: 6 };
/** Whether a length is one the buttons can show. */
export const hasButton = (d) => d in NOTES || d in DOTTED || d in THREES;

const picture = (d) => {
  const open = d >= 24, stem = d < 48, flags = { 6: 1, 3: 2 }[d] ?? 0;
  return `<svg viewBox="0 0 20 28" width="20" height="28" aria-hidden="true"><ellipse cx="8" cy="22" rx="5" ry="3.600" transform="rotate(-20 8 22)" fill="${open ? 'none' : 'currentColor'}" stroke="currentColor" stroke-width="2"/>${stem ? '<path d="M13 21V3" stroke="currentColor" stroke-width="2"/>' : ''}${Array.from({ length: flags }, (_, i) => `<path d="M13 ${3 + i * 6}q1 5 5 8" fill="none" stroke="currentColor" stroke-width="2.200"/>`).join('')}</svg>`;
};

/** now: the length in use, in ticks. pick(d) */
export function lengthRow(now, pick) {
  const base = DOTTED[now] ?? THREES[now] ?? now, row = make('div', { className: 'lengths', role: 'group', ariaLabel: 'Note length' });
  for (const d of [48, 24, 12, 6, 3]) {
    const b = button('', () => pick(d), { keep: `len${d}`, label: `${NOTES[d]} note`, on: base === d });
    b.title = `${NOTES[d]} note`;
    b.innerHTML = picture(d);
    row.append(b);
  }
  const dotted = now in DOTTED, threes = now in THREES;
  row.append(
    button('Dot', () => pick(dotted ? base : base * 1.5), { on: dotted, label: 'Dotted, half as long again', disabled: !(base * 1.5 in DOTTED) }),
    button('3', () => pick(threes ? base : base === 12 ? 8 : 4), { keep: 'threes', on: threes, label: 'Triplet, three in the time of two' }),
  );
  return row;
}

// ------------------------------------------------------------------ one pad for each instrument

/** on.toggle(note, line, adding): a note was tapped. on.pick(string): only the string. line: the selected string or pitch. */
export function neck(sheet, notes, line, on) {
  const open = TUNINGS[sheet.tuning].strings, pad = make('div', { className: 'pad frets' });
  for (let s = 5; s >= 0; s--) {
    const name = pitchName(open[s]).replace(/\d/, ''), now = notes.find((n) => n.s === s)?.f;
    const row = make('div', { className: s === line ? 'string on' : 'string' }, button(name, () => on.pick(s), { keep: `s${s}`, label: `${name} string, ${6 - s}`, className: 'name' }));
    for (let f = 0; f <= 24; f++) row.append(button(`${f}`, () => on.toggle({ s, f }, s, now !== f), { keep: `s${s}f${f}`, label: `String ${6 - s}, fret ${f}`, on: now === f }));
    pad.append(row);
  }
  return pad;
}

const LOW = 21, HIGH = 108;
const isBlack = (p) => [1, 3, 6, 8, 10].includes(p % 12);
export function keyboard(notes, line, on) {
  const pad = make('div', { className: 'pad keys' });
  let whites = 0;
  for (let p = LOW; p <= HIGH; p++) {
    const name = pitchName(p), down = notes.some((n) => n.p === p), black = isBlack(p);
    const key = button(black ? '' : p % 12 ? name[0] : name, () => on.toggle({ p }, p, !down), { keep: `p${p}`, label: name, on: down, className: `${black ? 'black' : 'white'}${p === line ? ' on' : ''}` });
    if (black) key.style.setProperty('--at', whites); else whites++;
    pad.append(key);
  }
  return pad;
}

/** names: [[pitch, name]] */
export function drumPads(names, notes, on) {
  return make('div', { className: 'pad kit' }, ...names.map(([p, name], i) => {
    const down = notes.some((n) => n.p === p);
    return button(make('span', {}, make('small', { textContent: `${i + 1} ` }), name), () => on.toggle({ p }, p, !down), { keep: `d${p}`, label: name, on: down });
  }));
}

/** Slide a pad to where the notes are, unless they can be seen already. was: how far it had been slid, or null for a fresh start. */
export function slide(pad, was, home) {
  if (was !== null) pad.scrollLeft = was;
  const side = pad.querySelector('.name')?.offsetWidth ?? 0, down = [...pad.querySelectorAll('[aria-pressed=true]')];
  const seen = (b) => b.offsetLeft >= pad.scrollLeft + side && b.offsetLeft + b.offsetWidth <= pad.scrollLeft + pad.clientWidth;
  if (down.length ? !down.some(seen) : was === null) {
    const to = down[0] ?? pad.querySelector(`[data-keep="${home}"]`);
    if (to) pad.scrollLeft = to.offsetLeft - side - (down.length ? pad.clientWidth / 3 : 0);
  }
}
