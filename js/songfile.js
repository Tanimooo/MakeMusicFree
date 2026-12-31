// The song file: a whole sheet as Markdown text that people can read, change, copy, and open again later.
// writeSong() makes it and readSong() reads it back. The text may come from anyone, so readSong() builds a new sheet
// from values it has checked, and never passes anything else on.
import { BEAT, KEYS, TUNINGS, keyName, pitchName } from './score.js';
import { parsePitch } from './editor.js';

const FORMAT = 1, LONGEST = 3e6; // characters; a long, busy song is about 0.1 million
const END = 'End of song';
const DRUM_NAMES = { 35: 'Kick', 38: 'Snare', 42: 'HiHat', 47: 'Tom', 49: 'Crash', 46: 'OpenHat', 51: 'Ride', 48: 'HighTom', 43: 'FloorTom' };
const DRUM_PITCHES = Object.fromEntries(Object.entries(DRUM_NAMES).map(([p, name]) => [name.toLowerCase(), +p]));
const NOTE_HELP = {
  guitar: '5/3 is string 5 (1 is the thinnest), fret 3. An h after the fret is a hammer-on or pull-off into the next note, an s is a slide, and b1, b2 or b3 bends it up that many semitones (b2r comes back down)',
  piano: 'C4 is middle C',
  drums: 'the drums are Kick, Snare, HiHat, OpenHat, Ride, Crash, HighTom, Tom and FloorTom',
};
/** One line of text without anything that could be taken for the next line. */
const flat = (s) => String(s ?? '').replace(/[\s\p{Cc}\u2028\u2029]+/gu, ' ').trim();

// ------------------------------------------------------------------ writing

export function writeSong(sheet) {
  const len = sheet.perBar * BEAT, guitar = sheet.instrument === 'guitar', out = [];
  const place = (t) => { const bar = Math.floor(t / len); return `${bar + 1}:${t - bar * len}`; };
  const section = (title, lines) => out.push('', `## ${title}`, '```', ...lines, '```');
  const setting = (name, value) => { if (value !== null && value !== undefined && value !== '') out.push(`- ${name}: ${value}`); };

  out.push(`# ${flat(sheet.title)}`, '',
    'A song saved from TrainTanmay Music. Copy all of this text, or keep the file, and open it at https://tanimooo.github.io/MakeMusicFree/ to play it and keep editing.', '',
    `You can change it here too. Each line under Notes is a bar. Every note has its start and length, with ${BEAT} steps to a beat, so 0+${BEAT} is one beat long at the start of the bar. After that come the notes: ${NOTE_HELP[sheet.instrument]}.${sheet.sync ? ' The number after ~ is how sure the app was, out of 100. Leave it off for notes you know are right.' : ''}${sheet.voices[0].some((e) => e.stroke) ? ' A D or U after the length is a down or up strum, small when it is soft.' : ''}`, '');
  setting('format', FORMAT);
  setting('instrument', sheet.instrument);
  setting('tempo', sheet.tempo);
  setting('beats per bar', sheet.perBar);
  setting('bars', sheet.bars);
  setting('key', sheet.key?.name);
  if (guitar) { setting('tuning', sheet.tuning); setting('capo', sheet.capo); setting('guitar part', sheet.part); }
  setting('chords pasted', sheet.pasted ? 'yes' : null);
  setting('strum', sheet.strum?.map((s) => s || '.').join(' '));
  setting('triplet beats', sheet.triplets.map((b) => b + 1).join(' '));
  setting('simplifier', sheet.simplify || null);
  setting('beats guessed', sheet.guessedBeats ? 'yes' : null);
  setting('recording', sheet.recording && flat(sheet.recording.name));
  setting('recording seconds', sheet.recording?.seconds);
  setting('recording tempo', sheet.heard);
  setting('recording loudness', sheet.loud?.join(' '));
  setting('recording rhythm', sheet.groove?.join(' '));

  if (sheet.chords.length) section('Chords', sheet.chords.map((c) => `${place(c.t)} ${flat(c.name) || 'N.C.'}`));
  const shapes = Object.entries(sheet.shapes ?? {});
  if (shapes.length) section('Chord shapes', shapes.map(([name, frets]) => `${frets.map((f) => f ?? 'x').join(' ')} ${flat(name)}`));
  if (sheet.lyrics) {
    section('Lyrics', sheet.lyrics.map((l) => l.words.map((w) => ({ ...w, text: String(w.text).replace(/[\s\p{Cc}]+/gu, '') })).filter((w) => w.text)
      .map((w) => `${place(Math.round(w.t))}+${Math.round(w.d)} ${w.text}`).join(' ')).filter(Boolean));
  }
  const write = guitar ? (n) => `${6 - n.s}/${n.f}${n.x ?? ''}` : sheet.instrument === 'piano' ? (n) => pitchName(n.p) : (n) => DRUM_NAMES[n.p];
  sheet.voices.forEach((voice, i) => {
    const bars = Array.from({ length: sheet.bars }, (_, b) => [`${b + 1}`]);
    for (const ev of voice) if (ev.n.length) bars[Math.floor(ev.t / len)]?.push(`${ev.t % len}+${ev.d}${ev.stroke ?? ''} ${ev.n.map((n) => write(n) + (n.c === undefined ? '' : `~${Math.round(n.c * 100)}`)).join(' ')}`);
    section(i ? 'Left hand' : 'Notes', bars.map((b) => b.join(' | ')));
  });
  if (sheet.sync) {
    // seconds into the recording for every beat; a beat that ends where the next one starts shares the number
    section('Timing', Array.from({ length: Math.ceil(sheet.sync.length / sheet.perBar) }, (_, b) => {
      let line = '', at = null;
      for (const span of sheet.sync.slice(b * sheet.perBar, (b + 1) * sheet.perBar)) {
        line += !span ? ' -' : at === span[0] ? `>${span[1]}` : ` ${span[0]}>${span[1]}`;
        at = span?.[1] ?? null;
      }
      return `${b + 1} |${line}`;
    }));
  }
  return `${out.join('\n')}\n\n${END}\n`;
}

// ------------------------------------------------------------------ reading

/** Something wrong with the text, in words for the person who opened it. */
export class SongError extends Error {}
const TITLES = { notes: 'notes', 'left hand': 'left', chords: 'chords', 'chord shapes': 'shapes', lyrics: 'lyrics', timing: 'timing' };
const SETTINGS = ['format', 'instrument', 'tempo', 'beats per bar', 'bars', 'key', 'tuning', 'capo', 'guitar part', 'chords pasted', 'strum', 'triplet beats', 'simplifier', 'beats guessed', 'recording', 'recording seconds', 'recording tempo', 'recording loudness', 'recording rhythm'];

/** Returns { sheet, whole }. whole is false when the end of the text is missing. Throws a SongError. */
export function readSong(text) {
  const strange = () => new SongError("That doesn't look like a saved song. Copy the whole text, from the title down to \"End of song\".");
  if (typeof text !== 'string' || !text.trim()) throw new SongError('There is nothing in there yet. Paste the whole text of a saved song.');
  if (text.length > LONGEST) throw new SongError('That is too big to be a saved song.');

  // Chat apps like to drop the # and ``` marks when a message is copied, so nothing here depends on them.
  const set = {}, parts = {}, head = [];
  let part = null, whole = false;
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = flat(raw);
    if (!line || line.startsWith('```') || whole) return;
    if (line === END) { whole = true; return; }
    const bare = line.replace(/^#+ ?/, ''), title = 'format' in set && Object.hasOwn(TITLES, bare.toLowerCase()) && TITLES[bare.toLowerCase()];
    if (title) { part = parts[title] ??= []; return; }
    if (part) { part.push({ line, at: i + 1 }); return; }
    const m = /^[-*•]? ?([a-z ]+): ?(.*)$/i.exec(line), name = m?.[1].toLowerCase();
    if (SETTINGS.includes(name)) set[name] = m[2]; else if (!('format' in set)) head.push(line);
  });
  if (!set.format || !set.instrument || !parts.notes) throw strange();
  if (+set.format > FORMAT) throw new SongError('This song was saved by a newer version of the app. Reload this page and try again.');

  const wrong = ({ line, at }, why) => new SongError(`Line ${at} ${why}: "${line.length > 60 ? `${line.slice(0, 60)}...` : line}"`);
  const number = (name, low, high, otherwise) => {
    if (set[name] === undefined && otherwise !== undefined) return otherwise;
    const v = /^\d+$/.test(set[name] ?? '') ? +set[name] : NaN;
    if (!(v >= low && v <= high)) throw new SongError(`"${name}" has to be a whole number from ${low} to ${high}.`);
    return v;
  };
  const oneOf = (name, choices) => {
    if (!choices.includes(set[name])) throw new SongError(`"${name}" has to be one of these: ${choices.join(', ')}.`);
    return set[name];
  };
  const decimals = (name) => { const v = (set[name] ?? '').split(' ').map((x) => (/^\d+(\.\d+)?$/.test(x) ? +x : NaN)); return v.every(Number.isFinite) ? v : null; };

  const instrument = oneOf('instrument', ['guitar', 'piano', 'drums']), guitar = instrument === 'guitar', piano = instrument === 'piano';
  const perBar = number('beats per bar', 1, 12), bars = number('bars', 1, 2000), len = perBar * BEAT, stop = bars * len;
  const triplets = (set['triplet beats'] ?? '').split(' ').filter((x) => /^\d+$/.test(x)).map((x) => x - 1).filter((b) => b >= 0 && b < bars * perBar);
  const inThrees = new Set(triplets), step = (t) => (inThrees.has(Math.floor(t / BEAT)) ? 4 : 3);
  const minor = /^(\S+) (major|minor)$/.exec(set.key ?? ''), tonic = KEYS.indexOf({ 'C#': 'Db', 'D#': 'Eb', 'G#': 'Ab' }[minor?.[1]] ?? minor?.[1]);

  /** "3:24" to ticks from the start of the song */
  const place = (bar, tick) => (bar - 1) * len + +tick;
  const from = (entry, re, why) => { const m = re.exec(entry.line); if (!m) throw wrong(entry, why); return m; };

  function readNote(text, entry) {
    const [, name, sure] = /^([^~]+)(?:~(\d{1,3}))?$/.exec(text) ?? [];
    let note = null;
    if (guitar) {
      const m = /^([1-6])\/(\d{1,2})(h|s|b[123]r?)?$/.exec(name);
      if (m && +m[2] <= 24) note = { s: 6 - m[1], f: +m[2], ...(m[3] && (+m[2] || m[3][0] !== 'b') && { x: m[3] }) };
    } else {
      const p = piano ? parsePitch(name ?? '') : Object.hasOwn(DRUM_PITCHES, name?.toLowerCase() ?? '') ? DRUM_PITCHES[name.toLowerCase()] : null;
      if (p !== null) note = { p };
    }
    if (!note) throw wrong(entry, `has a note we can't read, "${text.slice(0, 20)}" (${NOTE_HELP[instrument]})`);
    return sure === undefined ? note : { ...note, c: Math.min(100, +sure) / 100 };
  }

  function readVoice(entries = []) {
    const found = [];
    for (const entry of entries) {
      const [number, ...events] = entry.line.split('|').map((s) => s.trim());
      if (!/^\d+$/.test(number) || +number < 1) throw wrong(entry, 'should start with a bar number and a |');
      if (+number > bars) throw wrong(entry, `is past the last bar. Raise "bars" at the top if the song got longer`);
      for (const text of events.filter(Boolean)) {
        const [when, ...names] = text.split(' '), m = /^(\d{1,3})\+(\d{1,6})([DdUu])?$/.exec(when);
        if (!m || +m[1] >= len || !+m[2] || !names.length) throw wrong(entry, `has a note without a proper start and length, like 0+${BEAT}. This bar runs from 0 to ${len - 1}`);
        const t = place(number, m[1]), n = [];
        for (const note of names.map((x) => readNote(x, entry))) if (!n.some((o) => (guitar ? o.s === note.s : o.p === note.p))) n.push(note);
        const near = (x) => x - ((x % BEAT) % step(x)); // what the score can write
        const end = Math.min(stop, t + +m[2]), start = near(t);
        found.push({ t: start, d: Math.max(start + step(start), near(end) === end ? end : near(end) + step(end)) - start, n, ...(guitar && m[3] && { stroke: m[3] }) });
      }
    }
    found.sort((a, b) => a.t - b.t);
    const list = [];
    for (const ev of found) {
      const prev = list.at(-1);
      if (prev?.t === ev.t) { prev.n.push(...ev.n.filter((n) => !prev.n.some((o) => (guitar ? o.s === n.s : o.p === n.p)))); continue; }
      if (prev) prev.d = Math.min(prev.d, ev.t - prev.t);
      list.push(ev);
    }
    return list;
  }

  const chords = new Map(), drums = instrument === 'drums';
  for (const entry of (!drums && parts.chords) || []) {
    const [, bar, tick, name] = from(entry, /^(\d{1,4}):(\d{1,3}) (.+)$/, 'should be a place and a chord, like 1:0 Am');
    const t = place(bar, tick);
    if (t >= 0 && t < stop) chords.set(t, name === 'N.C.' ? null : name.slice(0, 40));
  }
  const shapes = ((guitar && parts.shapes) || []).map((entry) => {
    const m = from(entry, /^((?:(?:x|\d{1,2}) ){6})(.+)$/i, 'should be six frets and a chord name, like x 0 2 2 1 0 Am');
    const frets = m[1].trim().split(' ').map((f) => (/x/i.test(f) ? null : +f));
    if (frets.some((f) => f > 24) || frets.every((f) => f === null)) throw wrong(entry, 'has frets that are not on the neck');
    return [m[2].slice(0, 40), frets];
  });
  const lyrics = parts.lyrics?.map((entry) => {
    const words = [];
    const rest = entry.line.replace(/(\d{1,4}):(\d{1,3})\+(\d{1,5}) (\S+)(?: |$)/gy, (_, bar, tick, d, word) => { words.push({ t: place(bar, tick), d: Math.max(1, +d), text: word.slice(0, 80) }); return ''; });
    if (rest) throw wrong(entry, 'should be places and words, like 1:0+6 hello');
    return { words: words.sort((x, y) => x.t - y.t) };
  }).sort((x, y) => x.words[0].t - y.words[0].t);
  let sync = null;
  if (parts.timing) {
    sync = new Array(bars * perBar).fill(null);
    for (const entry of parts.timing) {
      const [, bar, all] = from(entry, /^(\d{1,4}) \| ?(.*)$/, 'should be a bar number, a | and times in seconds');
      if (bar < 1 || bar > bars) continue;
      let beat = (bar - 1) * perBar;
      for (const run of all.split(' ').filter(Boolean)) {
        if (run === '-') { beat++; continue; }
        const times = run.split('>').map((x) => (/^-?\d{1,5}(\.\d+)?$/.test(x) ? +x : NaN));
        if (times.length < 2 || times.some((v, i) => !(i ? v >= times[i - 1] : Number.isFinite(v)))) throw wrong(entry, 'has times that make no sense');
        for (let i = 1; i < times.length; i++, beat++) if (beat < bar * perBar) sync[beat] = [times[i - 1], times[i]];
      }
    }
  }
  const strum = set.strum?.split(' ').map((s) => (s === '.' ? '' : s));
  const loud = decimals('recording loudness'), groove = decimals('recording rhythm'), [seconds] = decimals('recording seconds') ?? [], [heard] = decimals('recording tempo') ?? [];
  const named = head.findIndex((l) => /^#( |$)/.test(l)); // without the #, the title is the first line
  const title = named >= 0 ? head[named].slice(2) : head[0]?.startsWith('A song saved from TrainTanmay') ? '' : head[0] ?? '';
  const sheet = {
    instrument, title: title.slice(0, 120), bars, perBar,
    tuning: guitar ? oneOf('tuning', Object.keys(TUNINGS)) : 'standard', capo: guitar ? number('capo', 0, 12, 0) : 0,
    tempo: number('tempo', 20, 400), guessedBeats: set['beats guessed'] === 'yes',
    key: tonic < 0 ? null : { name: keyName(minor[0]), signature: KEYS[(tonic + (minor[2] === 'minor' ? 3 : 0)) % 12] },
    triplets: [...inThrees], heard: heard > 0 ? heard : undefined, sync,
    loud: loud?.length === perBar * 2 ? loud : null, ...(groove?.length === perBar * 2 && { groove }),
    chords: [...chords].sort((a, b) => a[0] - b[0]).map(([t, name]) => ({ t, name })), shapes: Object.fromEntries(shapes),
    strum: strum?.length === perBar * 2 && strum.every((s) => ['', 'D', 'd', 'U', 'u'].includes(s)) ? strum : null,
    voices: piano ? [readVoice(parts.notes), readVoice(parts.left)] : [readVoice(parts.notes)],
    ...(guitar && ['recorded', 'tune', 'strum', 'piano'].includes(set['guitar part']) && { part: set['guitar part'] }),
    ...(set['chords pasted'] === 'yes' && { pasted: true }),
    ...(set.simplifier && { simplify: number('simplifier', 0, 100) }),
    ...(lyrics && { lyrics }),
    ...(set.recording && { recording: { name: set.recording.slice(0, 200), seconds: seconds ?? null } }),
  };
  return { sheet, whole };
}

/** Whether a recording is the one a sheet was made from, as far as its length can tell. Null when the sheet doesn't say. */
export const sameLength = (sheet, seconds) => (sheet.recording?.seconds ? Math.abs(sheet.recording.seconds - seconds) < 1 : null);
