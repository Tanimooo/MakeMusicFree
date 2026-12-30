// The chord library people pick from, and the chords they make themselves, which stay in this browser.
import { LIBRARY, chordShapes, chordSteps, nameChord, parseChord, spell } from './chords.js';
import { chordCard, diagram, make } from './chordsheet.js';
import { KEYS, TUNINGS, shapeOf } from './score.js';
import { setChord } from './editor.js';

// ------------------------------------------------------------------ changes to a sheet

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Write a chord at t. frets: the shape to use for every chord with this name (guitar). all: also rename every `old`. from: see setChord. */
export function useChord(sheet, t, { name, frets = null, all = false, old = null, from }) {
  if (all && old) { for (const c of sheet.chords) if (c.name === old) c.name = name; } else setChord(sheet, t, name, from);
  if (!frets || !name) return;
  const shapes = { ...sheet.shapes };
  delete shapes[name];
  if (!same(shapeOf({ ...sheet, shapes }, name), frets)) shapes[name] = frets;
  sheet.shapes = shapes;
}

// ------------------------------------------------------------------ chords people made

const KEY = 'my-chords';
const fine = (c) => c && typeof c.name === 'string' && c.name && Array.isArray(c.frets) && c.frets.length === 6 && c.frets.every((f) => f === null || (Number.isInteger(f) && f >= 0 && f <= 24)) && c.frets.some((f) => f !== null);
/** [{ name, frets, tuning }], oldest first */
export function myChords() {
  try { const list = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(list) ? list.filter(fine) : []; } catch { return []; }
}
const is = (name, tuning) => (c) => c.name === name && c.tuning === tuning;
/** Returns false when the browser won't keep it. */
function store(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; } }
export const saveChord = (chord) => store([...myChords().filter((c) => !is(chord.name, chord.tuning)(c)), chord]);
export const forgetChord = ({ name, tuning }) => store(myChords().filter((c) => !is(name, tuning)(c)));
/** The shape someone saved under a name the library doesn't know. */
export const savedShape = (sheet, name) => (parseChord(name) ? null : myChords().find(is(name, sheet.tuning))?.frets ?? null);

// ------------------------------------------------------------------ hearing a chord

let ctx = null;
/** A quick strum, made from scratch: a burst of noise going round a loop the length of the string. */
export function strum(pitches) {
  ctx ??= new AudioContext();
  ctx.resume();
  const rate = ctx.sampleRate, out = ctx.createGain();
  out.gain.value = 0.35;
  out.connect(ctx.destination);
  [...pitches].sort((a, b) => a - b).forEach((p, i) => {
    const loop = Math.round(rate / (440 * 2 ** ((p - 69) / 12))), buffer = ctx.createBuffer(1, rate * 1.6, rate), d = buffer.getChannelData(0);
    for (let k = 0; k < d.length; k++) d[k] = k < loop ? Math.random() - 0.5 : 0.498 * (d[k - loop] + d[k - loop + 1]);
    for (let k = 0; k < 2000; k++) d[d.length - 1 - k] *= k / 2000;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(out);
    src.start(ctx.currentTime + i * 0.025);
  });
}
/** The pitches of a chord on this sheet's instrument. */
export function sounding(sheet, name, frets = null) {
  if (sheet.instrument === 'guitar') return (frets ?? shapeOf(sheet, name) ?? []).flatMap((f, s) => (f === null ? [] : [TUNINGS[sheet.tuning].strings[s] + sheet.capo + f]));
  const c = parseChord(name);
  return c ? [36 + (c.bass ?? c.root), ...chordSteps(c.type).map((s) => 60 + ((c.root + s) % 12))] : [];
}

// ------------------------------------------------------------------ the window

const ORDER = ['', 'm', '7', 'm7', 'maj7', 'sus2', 'sus4', 'add9', '5', '6', 'm6', '9', 'm9', 'maj9', '7sus4', 'dim', 'dim7', 'm7b5', 'aug'];
let box = null;
const key = (text, onclick, props = {}) => make('button', { type: 'button', className: 'key', textContent: text, onclick, ...props });

/**
 * Opens the library. name: the chord there now, or null. count: how often it is in the song.
 * done({ name, frets, all }) is called with the choice; name '' takes the chord out.
 */
export function openPicker(sheet, { name: old, count = 0, all = false, done }) {
  if (!box) {
    box = make('dialog', { id: 'chord-book' });
    box.setAttribute('aria-labelledby', 'chord-book-title');
    box.addEventListener('keydown', (e) => e.stopPropagation()); // keep the score's own keys out of it
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
    document.body.append(box);
  }
  const guitar = sheet.instrument === 'guitar', tune = TUNINGS[sheet.tuning];
  const sig = (Math.max(0, KEYS.indexOf(sheet.key?.signature)) - sheet.capo + 12) % 12, open = tune.strings;
  const known = parseChord(old);
  let root = known?.root ?? 0, type = known?.type ?? '', bass = known?.bass;
  let pick = old ? { name: old, frets: guitar ? shapeOf(sheet, old) : null } : null, gone = null, said = '';

  const choose = (name, frets) => { pick = { name, frets }; strum(sounding(sheet, name, frets)); library(); };
  const finish = (choice) => { box.close(); done(choice); };
  /** Redraw without losing the place of the keyboard or the scroll. */
  const fill = (...kids) => {
    const keep = document.activeElement?.dataset?.keep, top = box.scrollTop;
    box.replaceChildren(...kids.filter(Boolean));
    box.scrollTop = top;
    if (keep) box.querySelector(`[data-keep="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
  };
  const head = (title) => make('div', { className: 'book-head' }, make('h2', { id: 'chord-book-title', textContent: title }), key('Close', () => box.close()));
  const card = (name, frets, id) => {
    const c = chordCard(name, frets, () => choose(name, frets));
    c.dataset.keep = id;
    c.setAttribute('aria-pressed', pick?.name === name && same(pick.frets, frets));
    return c;
  };

  function library() {
    const wanted = { root, type, ...(bass !== undefined && { bass }) }, name = spell(wanted, sig);
    const find = make('input', { value: pick?.name ?? '', placeholder: 'Type one, like F#m7 or D/F#', maxLength: 24 });
    find.dataset.keep = 'find';
    find.setAttribute('aria-label', 'Chord name');
    find.onchange = () => {
      const text = find.value.trim(), c = parseChord(text), mine = guitar && myChords().find(is(text, sheet.tuning));
      if (c) { ({ root, type, bass } = c); choose(text, guitar ? shapeOf({ ...sheet, shapes: {} }, text) : null); }
      else if (mine) choose(mine.name, mine.frets);
      else if (text) { said = `We don't know "${text}" yet.${guitar ? ' You can make it yourself below.' : ''}`; library(); said = ''; }
    };
    const pressed = (text, on, act, id) => { const b = key(text, act); b.setAttribute('aria-pressed', on); b.dataset.keep = id; return b; };
    const roots = make('div', { className: 'keys-row' }, ...Array.from({ length: 12 }, (_, r) => pressed(spell({ root: r, type: '' }, sig), r === root, () => { root = r; bass = undefined; library(); }, `root${r}`)));
    const types = make('div', { className: 'keys-row small' }, ...ORDER.map((t) => pressed(LIBRARY[t][0], t === type, () => { type = t; bass = undefined; library(); }, `type${t}`)));
    const under = make('select', { onchange: () => { bass = under.value === '' ? undefined : +under.value; library(); } }, new Option('the root', ''));
    for (let b = 0; b < 12; b++) if (b !== root) under.add(new Option(spell({ root: b, type: '' }, sig), b, false, b === bass));
    under.dataset.keep = 'bass';
    const shapes = guitar ? chordShapes(wanted, tune).map((f, i) => card(name, f, `shape${i}`)) : [card(name, null, 'shape0')];
    const mine = guitar ? myChords() : [], here = mine.filter((c) => c.tuning === sheet.tuning), elsewhere = mine.length - here.length;
    const saved = guitar && make('section', {}, make('h3', { textContent: 'My chords' }),
      here.length ? make('div', { className: 'cards' }, ...here.map((c) => make('div', { className: 'mine' }, card(c.name, c.frets, `mine${c.name}`),
        make('button', { type: 'button', className: 'plain', textContent: 'Delete', ariaLabel: `Delete ${c.name}`, onclick: () => { gone = c; forgetChord(c); library(); } }))))
        : make('p', { textContent: 'Nothing here yet. Make a chord, name it, and it shows up here next time too.' }),
      elsewhere ? make('p', { textContent: `${elsewhere} more saved for another tuning.` }) : '',
      gone ? make('p', {}, `Deleted ${gone.name}. `, make('button', { type: 'button', className: 'plain', textContent: 'Put it back', onclick: () => { saveChord(gone); gone = null; library(); } })) : '',
      key('Make your own chord', () => builder(pick?.frets ?? new Array(6).fill(0), pick && !parseChord(pick.name) ? pick.name : '')));
    const others = pick && old && count > 1 && pick.name !== old;
    const every = make('input', { type: 'checkbox', checked: all, onchange: () => { all = every.checked; } });
    every.dataset.keep = 'all';
    fill(head('Pick a chord'), make('label', { className: 'find' }, 'Name ', find), said && make('p', { textContent: said, role: 'status' }),
      make('section', {}, roots, types, make('label', { className: 'find' }, 'Lowest note ', under), make('div', { className: 'cards' }, ...shapes),
        shapes.length ? '' : make('p', { textContent: 'No comfy way to hold that one. Try it without the bass note, or make your own.' })),
      saved,
      make('div', { className: 'book-foot' },
        make('strong', { textContent: pick?.name ?? 'Nothing picked' }),
        others ? make('label', {}, every, ` Change all ${count} ${old} chords`) : '',
        guitar && pick && pick.name === old && count > 1 && !same(pick.frets, shapeOf(sheet, old)) ? make('span', { textContent: `All ${count} ${old} chords get this shape.` }) : '',
        old ? key('Take it out', () => finish({ name: '' })) : '',
        key('Use it', () => finish({ ...pick, all: !!others && all }), { className: 'key primary', disabled: !pick })));
  }

  function builder(start, startName) {
    const frets = [...start], high = Math.max(...frets);
    let base = high > 5 ? Math.max(1, Math.min(...frets.filter((f) => f > 0))) : 1, name = startName;
    const LAST = 15, ROWS = 5;
    const draw = () => {
      const pitches = open.flatMap((p, s) => (frets[s] === null ? [] : [p + frets[s]])), guess = nameChord(pitches);
      // like the detected names: the shape you hold, counted from the capo
      const heard = guess && spell(guess, sig), exists = myChords().some(is(name.trim(), sheet.tuning));
      const neck = make('div', { className: 'fretboard' });
      neck.append(make('span'), ...open.map((p, s) => {
        const b = make('button', { type: 'button', className: 'nut', textContent: frets[s] === null ? '✕' : frets[s] === 0 ? '○' : '', onclick: () => { frets[s] = frets[s] === 0 ? null : 0; draw(); } });
        b.dataset.keep = `nut${s}`;
        b.setAttribute('aria-label', `${6 - s === 1 ? 'High' : 6 - s === 6 ? 'Low' : `String ${6 - s},`} ${KEYS[p % 12]} string: ${frets[s] === null ? 'not played' : frets[s] ? `fret ${frets[s]}` : 'open'}`);
        return b;
      }));
      for (let f = base; f < base + ROWS; f++) neck.append(make('span', { className: 'mono', textContent: f }), ...open.map((p, s) => {
        const b = make('button', { type: 'button', className: `cell${f === 1 ? ' first' : ''}`, onclick: () => { frets[s] = frets[s] === f ? 0 : f; draw(); } });
        b.dataset.keep = `f${f - base}s${s}`;
        b.setAttribute('aria-pressed', frets[s] === f);
        b.setAttribute('aria-label', `${KEYS[p % 12]} string ${6 - s}, fret ${f}`);
        return b;
      }));
      const field = make('input', { value: name, maxLength: 24, placeholder: heard ?? 'Bedroom chord' });
      field.dataset.keep = 'name';
      const button = key('', save, { className: 'key primary' });
      const ready = () => { const n = name.trim() || heard; button.textContent = myChords().some(is(n, sheet.tuning)) ? `Replace my ${n}` : 'Save it'; button.disabled = !n || !pitches.length; };
      field.oninput = () => { name = field.value; ready(); };
      function save() {
        const chord = { name: (name.trim() || heard).replace(/["\\]/g, "'"), frets: [...frets], tuning: sheet.tuning };
        const kept = saveChord(chord);
        said = kept ? `Saved ${chord.name} in this browser.` : "This browser won't let us save it, but you can still use it in this song.";
        pick = { name: chord.name, frets: chord.frets };
        library(); said = '';
        box.scrollTop = 0;
      }
      ready();
      fill(head('Make your own chord'),
        make('p', { textContent: 'Tap the neck where your fingers go. Tap the top of a string to leave it open or mute it.' }),
        make('div', { className: 'builder' }, make('div', {}, neck,
          make('div', { className: 'keys-row' }, key('Up the neck', () => { base++; draw(); }, { disabled: base + ROWS > LAST + 1 }), key('Back down', () => { base--; draw(); }, { disabled: base < 2 }))),
        make('div', { className: 'about' },
          make('div', { innerHTML: diagram(frets) }),
          make('p', { textContent: !pitches.length ? 'Nothing is ringing yet.' : heard ? `Sounds like ${heard}.` : 'No textbook name for this one. Nice.' }),
          make('label', { className: 'find' }, 'Name it ', field),
          exists ? make('p', { textContent: 'You already have one with that name.' }) : '',
          make('div', { className: 'keys-row' }, key('Hear it', () => strum(pitches.map((p) => p + sheet.capo)), { disabled: !pitches.length }), key('Back', library), button))));
    };
    draw();
  }

  library();
  box.showModal();
  box.scrollTop = 0;
}
