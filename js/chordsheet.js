// The chords-only page: how to strum, the shapes you need, and the chords bar by bar or over the words.
// chart() works out what goes where; showChart() puts it on the page and chartPages() on paper.
import { chordSteps, parseChord } from './chords.js';
import { BEAT, firstFret, handmade, shapeOf } from './score.js';
import { strumOf } from './strum.js';

const PITCHES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** "C E G", for people without a guitar. */
export function noteNames(name) {
  const c = parseChord(name);
  return c ? [c.bass, ...chordSteps(c.type).map((s) => (c.root + s) % 12)].filter((p, i, all) => p !== undefined && all.indexOf(p) === i).map((p) => PITCHES[p]).join(' ') : '';
}
export const hasWords = (sheet) => !!sheet.lyrics?.some((l) => l.words.length);

// ------------------------------------------------------------------ what goes where

/** The chord still sounding at t from an earlier change. */
const ringing = (sheet, t) => sheet.chords.findLast((c) => c.t < t)?.name ?? null;

/** Bars of beats: [{ beats: [{ t, chords: [{ t, name }], ghost }] }]. ghost: a chord carried over from the bar before. */
export function barChart(sheet) {
  return Array.from({ length: sheet.bars }, (_, bar) => ({
    beats: Array.from({ length: sheet.perBar }, (_b, i) => {
      const t = (bar * sheet.perBar + i) * BEAT, chords = sheet.chords.filter((c) => c.t >= t && c.t < t + BEAT);
      return { t, chords, ghost: !i && chords[0]?.t !== t ? ringing(sheet, t) : null };
    }),
  }));
}

/** Rows of words with their chords: [{ words: [{ t, text, chords, ghost }] }]. text is '' where nobody sings. */
export function wordChart(sheet) {
  const lines = sheet.lyrics.filter((l) => l.words.length), barTicks = sheet.perBar * BEAT, end = sheet.bars * barTicks, rows = [];
  const all = sheet.chords.filter((c) => c.t < end);
  const alone = (chords) => { if (chords.some((c) => c.name)) rows.push({ words: chords.map((c) => ({ t: c.t, text: '', chords: [c], ghost: null })) }); };
  const starts = lines.map((l) => l.words[0].t - BEAT); // a chord up to a beat early belongs to the line
  alone(all.filter((c) => c.t < starts[0]));
  lines.forEach((line, i) => {
    const next = starts[i + 1] ?? end, last = line.words.at(-1), over = last.t + last.d + barTicks;
    const mine = all.filter((c) => c.t >= starts[i] && c.t < next), words = line.words.map((w) => ({ t: Math.max(0, w.t), text: w.text, chords: [], ghost: null }));
    const before = [];
    for (const c of mine.filter((m) => m.t < over)) {
      const k = line.words.findLastIndex((w) => w.t <= c.t);
      if (k < 0) before.push(c); else words[k].chords.push(c);
    }
    if (before.length) words[0].chords.unshift(...before);
    if (!words[0].chords.length) words[0].ghost = ringing(sheet, words[0].t + 1);
    rows.push({ words });
    alone(mine.filter((c) => c.t >= over));
  });
  return rows;
}

const used = (sheet) => [...new Set(sheet.chords.map((c) => c.name).filter(Boolean))];

/** What to say about the strum. */
export function strumNote(sheet, { from, loud }) {
  if (from === 'yours') return 'Your own strum.';
  const start = { song: 'Our suggestion. It follows the rhythm of the drums and the band in this song.', heard: 'Our suggestion. It follows where the guitar lands in this song.', fits: 'Our suggestion. The guitar moves around a lot here, so this is the common strum that sits closest to it.', usual: `Our suggestion, a common strum for ${sheet.perBar} beats at ${sheet.tempo} BPM.` }[from];
  return `${start} ${loud ? 'The hard ones are where the recording hits harder.' : 'The hard ones are where people usually lean in.'}`;
}
const counts = (sheet) => Array.from({ length: sheet.perBar * 2 }, (_, i) => (i % 2 ? '&' : `${i / 2 + 1}`));

// ------------------------------------------------------------------ chord drawings

/** A chord box as SVG text. frets: low string first, null = not played. */
export function diagram(frets) {
  const base = firstFret(frets), rows = Math.max(4, Math.max(...frets) - base + 1), W = 14, H = 16, left = base > 9 ? 22 : 16, top = 18;
  const at = (s) => left + s * W, on = frets.map((f, s) => ({ f, s })).filter(({ f }) => f > 0), low = Math.min(...on.map(({ f }) => f));
  const flat = on.filter(({ f }) => f === low), y = (f) => top + (f - base + 0.5) * H, parts = [];
  for (let s = 0; s < 6; s++) parts.push(`<path d="M${at(s)} ${top}V${top + rows * H}"/>`);
  for (let r = 0; r <= rows; r++) parts.push(`<path d="M${at(0)} ${top + r * H}H${at(5)}"${!r && base === 1 ? ' stroke-width="4"' : ''}/>`);
  // more fretted strings than fingers: the first finger lies across
  if (on.length > 4 && flat.length > 1) parts.push(`<path d="M${at(flat[0].s)} ${y(low)}H${at(flat.at(-1).s)}" stroke-width="10" stroke-linecap="round"/>`);
  frets.forEach((f, s) => {
    if (f === null) parts.push(`<path d="M${at(s) - 3.500} 5l7 7m0 -7l-7 7"/>`);
    else if (f === 0) parts.push(`<circle cx="${at(s)}" cy="8.500" r="3.500" fill="none"/>`);
    else parts.push(`<circle cx="${at(s)}" cy="${y(f)}" r="5" fill="#18181b"/>`);
  });
  if (base > 1) parts.push(`<text x="${left - 7}" y="${y(base) + 4}" text-anchor="end" font-family="monospace" font-size="11" fill="#18181b" stroke="none">${base}</text>`);
  const h = top + rows * H + 4;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${left + 5 * W + 8} ${h}" width="${left + 5 * W + 8}" height="${h}" fill="none" stroke="#18181b" stroke-width="1.500" aria-hidden="true">${parts.join('')}</svg>`;
}
const sayFrets = (f) => `Frets from the low string: ${f.map((v) => v ?? 'x').join(' ')}`;

// ------------------------------------------------------------------ on the page

export function make(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}

/** A pressable drawing of a chord. */
export function chordCard(name, frets, onclick, label = name) {
  const card = make('button', { type: 'button', className: 'chord-card', onclick }, make('strong', { textContent: label }));
  if (frets) { card.insertAdjacentHTML('beforeend', diagram(frets)); card.title = sayFrets(frets); }
  else card.append(make('span', { className: 'mono', textContent: noteNames(name) || 'no shape yet' }));
  card.setAttribute('aria-label', `${name}. ${frets ? sayFrets(frets) : noteNames(name)}`);
  return card;
}

const ARROW = { D: '↓', d: '↓', U: '↑', u: '↑', '': '·' }, STROKE = { D: 'hard down', d: 'soft down', U: 'hard up', u: 'soft up', '': 'no stroke' }, NEXT = { D: 'd', d: 'U', U: 'u', u: '', '': 'D' };
const isHard = (s) => s === 'D' || s === 'U';

/**
 * layout: 'words' or 'bars'. editing: whether pressing things changes them.
 * on.chord(t, name): a chord or an empty beat was pressed. on.shape(name): a drawing was. on.strum(slots), on.layout(layout).
 */
export function showChart(el, sheet, { layout, editing, on }) {
  el.replaceChildren();
  el.classList.toggle('changing', editing);
  const names = used(sheet), guitar = sheet.instrument === 'guitar', words = layout === 'words' && hasWords(sheet);
  if (guitar && names.length) {
    const strum = strumOf(sheet), { slots } = strum, row = make('div', { className: 'strokes' }), count = counts(sheet);
    slots.forEach((s, i) => {
      const inner = [make('b', { textContent: ARROW[s] }), make('span', { className: 'mono', textContent: count[i] }), make('small', { textContent: s ? (isHard(s) ? 'hard' : 'soft') : '' })];
      const stroke = make(editing ? 'button' : 'div', { className: `stroke${s ? (isHard(s) ? ' hard' : '') : ' none'}` }, ...inner);
      if (editing) {
        const next = NEXT[s];
        stroke.type = 'button';
        stroke.dataset.keep = `stroke${i}`;
        stroke.setAttribute('aria-label', `${count[i] === '&' ? 'after beat' : 'beat'} ${(i >> 1) + 1}: ${STROKE[s]}. Press for ${STROKE[next]}.`);
        stroke.onclick = () => on.strum(slots.map((v, k) => (k === i ? next : v)));
      }
      row.append(stroke);
    });
    if (!editing) { row.setAttribute('role', 'img'); row.setAttribute('aria-label', slots.map((s, i) => s && `${STROKE[s]} on ${count[i] === '&' ? 'and' : count[i]}`).filter(Boolean).join(', ')); }
    const note = make('p', {}, strumNote(sheet, strum));
    if (editing && strum.from === 'yours') note.append(' ', make('button', { type: 'button', className: 'plain', textContent: 'Back to the suggestion', onclick: () => on.strum(null) }));
    el.append(make('section', { className: 'strum' }, make('h3', { textContent: 'How to strum it' }), row, note));
  }
  if (names.length) el.append(make('section', {}, make('h3', { textContent: guitar ? `Shapes${sheet.capo ? `, capo on fret ${sheet.capo}` : ''}` : 'Notes' }),
    make('div', { className: 'cards' }, ...names.map((n) => chordCard(n, guitar ? shapeOf(sheet, n) : null, () => on.shape(n))))));
  else el.append(make('p', { textContent: `${handmade(sheet) ? 'No chords yet.' : "We didn't catch any chords in this one."} ${editing ? 'Tap' : 'Hit Edit and tap'} a slash to write some in.` }));

  const chordButton = (t, name, className = '') => {
    const b = make('button', { type: 'button', className: `chord-name ${className}`, textContent: name ?? 'N.C.', onclick: () => on.chord(t, name) });
    b.dataset.t = t; b.dataset.keep = `chord${t}`;
    if (name === null) b.title = 'No chord';
    if (className === 'ghost') b.setAttribute('aria-label', `still ${name}`);
    return b;
  };
  const empty = (t, text) => {
    const b = make('button', { type: 'button', className: 'chord-name empty', textContent: text, onclick: () => on.chord(t, null) });
    b.dataset.t = t; b.dataset.keep = `chord${t}`;
    b.setAttribute('aria-label', editing ? 'Add a chord here' : 'Beat');
    return b;
  };
  const place = ({ t, chords, ghost }, text) => {
    const list = chords.map((c) => chordButton(c.t, c.name));
    if (ghost) list.unshift(chordButton(t, ghost, 'ghost'));
    return list.length ? list : [empty(t, text)];
  };

  const head = make('div', { className: 'chart-head' }, make('h3', { textContent: words ? 'Chords and words' : 'Bar by bar' }));
  if (hasWords(sheet)) head.append(make('button', { type: 'button', className: 'key', textContent: words ? 'Show it bar by bar' : 'Show the words', onclick: () => on.layout(words ? 'bars' : 'words') }));
  el.append(head);
  if (words) {
    el.append(make('div', { className: 'sung' }, ...wordChart(sheet).map((row) => make('div', { className: 'sung-line' }, ...row.words.map((w) =>
      make('span', { className: 'word' }, make('span', { className: 'over' }, ...(w.chords.length || w.ghost || editing ? place(w, '+') : [])), make('span', { textContent: w.text || '\u00a0' })))))));
    return;
  }
  el.append(make('div', { className: 'bars' }, ...barChart(sheet).map(({ beats }, i) => {
    const bar = make('div', { className: 'bar' }, make('span', { className: 'mono number', textContent: i + 1 }), ...beats.flatMap((b) => place(b, '/')));
    bar.dataset.bar = i;
    return bar;
  })));
}

/** Light up the beat being played. scroll: keep it on the screen. */
export function followChart(el, sheet, tick, scroll) {
  const t = tick / 80, list = [...el.querySelectorAll('[data-t]')];
  const now = tick < 0 ? null : list.findLast((b) => +b.dataset.t <= t + 0.01);
  if (now?.classList.contains('now') !== true) {
    el.querySelector('.chord-name.now')?.classList.remove('now');
    now?.classList.add('now');
    const box = scroll && now?.getBoundingClientRect(), tools = document.querySelector('.tools').getBoundingClientRect();
    if (box && (box.top < Math.max(0, tools.bottom) + 20 || box.bottom > innerHeight - 40)) scrollBy({ top: box.top - Math.max(0, tools.bottom) - 90, behavior: 'smooth' });
  }
  const slot = tick < 0 ? -1 : Math.floor((t % (sheet.perBar * BEAT)) / 6 + 0.01);
  [...el.querySelectorAll('.stroke')].forEach((s, i) => s.classList.toggle('now', i === slot));
}

// ------------------------------------------------------------------ on paper

const PAGE_W = 2480, PAGE_H = 3508, M = 150, INK = '#18181b'; // A4 at 300 dots per inch

const picture = (svg) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img); img.onerror = reject;
  img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
});

/** The same page drawn on A4 canvases, for PDF, photo and print. */
export async function chartPages(sheet, layout) {
  const font = { title: '800 96px Syne', head: '800 52px Syne', chord: '700 54px Syne', small: '34px "Space Mono"', text: '500 50px Jakarta' };
  await Promise.all(Object.values(font).map((f) => document.fonts.load(f)));
  const pages = [], right = PAGE_W - M, width = right - M, guitar = sheet.instrument === 'guitar';
  let g, y;
  const newPage = () => {
    const c = document.createElement('canvas');
    c.width = PAGE_W; c.height = PAGE_H;
    g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, PAGE_W, PAGE_H);
    g.fillStyle = g.strokeStyle = INK; g.lineWidth = 5;
    pages.push(c); y = M;
  };
  const room = (h) => { if (y + h > PAGE_H - M) newPage(); };
  const text = (s, x, at, f, color = INK) => { g.font = font[f]; g.fillStyle = color; g.fillText(s, x, at); g.fillStyle = INK; };
  const wide = (s, f) => { g.font = font[f]; return g.measureText(s).width; };
  /** Text that wraps at the margin; y ends up under it. */
  const para = (s, f, step) => {
    let line = '';
    for (const w of s.split(' ')) {
      if (line && wide(`${line} ${w}`, f) > width) { room(step); y += step; text(line, M, y, f); line = w; } else line = line ? `${line} ${w}` : w;
    }
    room(step); y += step; text(line, M, y, f);
  };
  newPage();
  if (sheet.title) para(sheet.title, 'title', 104);
  para([`${sheet.tempo} BPM`, `${sheet.perBar}/4`, sheet.key && `${handmade(sheet) ? '' : 'probably '}${sheet.key.name}`, sheet.capo && `capo on fret ${sheet.capo}`].filter(Boolean).join('   '), 'small', 70);
  y += 60;
  const names = used(sheet);
  if (guitar && names.length) {
    const strum = strumOf(sheet), { slots } = strum, count = counts(sheet);
    y += 40; text('How to strum it', M, y, 'head'); y += 40;
    slots.forEach((s, i) => {
      const x = M + 50 + i * 120;
      if (s) {
        const hard = isHard(s), down = s.toLowerCase() === 'd', [a, b] = down ? [y, y + 100] : [y + 100, y], k = down ? -26 : 26;
        g.lineWidth = hard ? 16 : 5; g.beginPath(); g.moveTo(x, a); g.lineTo(x, b); g.moveTo(x - 24, b + k); g.lineTo(x, b); g.lineTo(x + 24, b + k); g.stroke(); g.lineWidth = 5;
      } else g.fillRect(x - 6, y + 44, 12, 12);
      text(count[i], x - 10, y + 160, 'small');
      if (s) text(isHard(s) ? 'hard' : 'soft', x - 42, y + 205, 'small');
    });
    y += 215;
    para(strumNote(sheet, strum), 'small', 52); y += 60;
  }
  for (let i = 0; i < names.length; i += 8) {
    const row = await Promise.all(names.slice(i, i + 8).map(async (n) => {
      const f = guitar ? shapeOf(sheet, n) : null;
      return { n, img: f && await picture(diagram(f)) };
    }));
    room(guitar ? 380 : 150);
    row.forEach(({ n, img }, k) => {
      const x = M + k * (width / 8);
      g.font = font.chord;
      g.fillText(n, x + 10, y + 50, width / 8 - 20);
      if (img) g.drawImage(img, x, y + 66, img.width * 2.6, img.height * 2.6);
      else { g.font = font.small; g.fillText(noteNames(n), x + 10, y + 105, width / 8 - 20); }
    });
    y += guitar ? 380 : 150;
  }
  y += 30;
  if (layout === 'words' && hasWords(sheet)) {
    for (const { words } of wordChart(sheet)) {
      let x = M;
      room(150);
      for (const w of words) {
        const over = [w.ghost, ...w.chords.map((c) => c.name ?? 'N.C.')].filter(Boolean).join(' ');
        const size = Math.max(wide(w.text ? `${w.text} ` : '', 'text'), over ? wide(`${over} `, 'chord') : 0);
        if (x > M && x + size > right) { x = M; y += 145; room(150); }
        if (over) text(over, x, y + 50, 'chord', w.ghost && !w.chords.length ? '#77736a' : INK);
        text(w.text, x, y + 110, 'text');
        x += size;
      }
      y += 165;
    }
    return pages;
  }
  const barW = width / 4;
  barChart(sheet).forEach(({ beats }, i) => {
    if (i % 4 === 0) { if (i) y += 150; room(140); }
    const x = M + (i % 4) * barW, items = beats.flatMap((b) => {
      const list = b.chords.map((c) => [c.name ?? 'N.C.', INK]);
      if (b.ghost) list.unshift([b.ghost, '#77736a']);
      return list.length ? list : [['/', '#77736a']];
    });
    g.fillRect(x, y, 5, 100);
    if (i % 4 === 3 || i === sheet.bars - 1) g.fillRect(x + barW, y, 5, 100);
    const sizes = items.map(([s]) => wide(s, 'chord') + 14), sum = sizes.reduce((a, b) => a + b, 0), space = barW - 40, squeeze = Math.min(1, space / sum), gap = Math.max(0, space - sum) / items.length;
    let at = x + 24;
    items.forEach(([s, color], k) => { g.font = font.chord; g.fillStyle = color; g.fillText(s, at, y + 68, (sizes[k] - 14) * squeeze); at += sizes[k] * squeeze + gap; });
    g.fillStyle = INK;
  });
  return pages;
}
