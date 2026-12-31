import { SCRAPS, guitarShare, handmade, makeSheet, usualPart, writeSheet, BEAT, TUNINGS } from './score.js';
import { boxes, chordAt, eventAt, fitLength, hit, insertBar, keyAction, pickLine, setLength, showPanel, stepFrom, tickOf } from './editor.js';
import { button, hasButton } from './pads.js';
import { ALL_KEYS, blankSheet, setUp } from './blank.js';
import { toMusicXml } from './musicxml.js';
import { showStep } from './steps.js';
import { Mixer } from './mixer.js';
import { LyricsView } from './lyrics-view.js';
import { moveLyrics } from './lyrics.js';
import { dropHidden, hiddenNotes, simplified } from './simplify.js';
import { chartPages, followChart, hasWords, showChart } from './chordsheet.js';
import { openPicker, savedShape, sounding, strum, useChord } from './chordpicker.js';
import { SongError, readSong, sameLength, writeSong } from './songfile.js';
import { spell } from './chords.js';
import { placeChart, readChart, suits } from './chart.js';
import { drawPages, printPages, save, toPdf, toPhotos } from './export.js';

const $ = (id) => document.getElementById(id);
const RATE = 44100, VENDOR = new URL('../vendor/alphatab/', import.meta.url).href;
let song = null, worker = null, api = null;
let result = null; // what was heard; null when an earlier sheet was reopened
let sheet = null, undo = [], redo = [], selected = null, edited = false;
const mixer = new Mixer(() => sheet);
let unsaved = false; // whether the sheet has something that is in no saved song file
const words = new LyricsView({
  at: () => (editing() ? selected?.t ?? null : null),
  getSheet: () => sheet, getSong: () => (result?.mix ? result : mixer.source), change: changeLyrics,
  seek: (t) => { if (api) api.tickPosition = Math.min(t, sheet.bars * sheet.perBar * BEAT - 1) * 80; },
});
let pen = BEAT, auto = false; // the length of the next note, and whether to move on after each one
let playing = false, follow = false, typed = null, holding = false, stale = false;

// Multi-core processing needs a service worker on GitHub Pages; the page reloads once to pick it up.
if ('serviceWorker' in navigator && !window.crossOriginIsolated && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').then(async () => {
    await navigator.serviceWorker.ready;
    // a forced refresh (Ctrl+Shift+R) skips the service worker, so this can be needed again later in the same tab
    const last = +sessionStorage.getItem('reloaded');
    if (Date.now() - last <= 10000) return;
    // not while something is open or on its way, or it would vanish
    while (document.querySelector('dialog[open]') || $('sample').disabled || $('file').files.length) {
      if (song || sheet) return;
      await new Promise((r) => { setTimeout(r, 300); });
    }
    if (!song && !sheet) { sessionStorage.setItem('reloaded', Date.now()); location.reload(); }
  }).catch(() => {});
}

for (const [key, t] of Object.entries(TUNINGS)) $('tuning').add(new Option(t.label, key));
$('capo').add(new Option('Easiest', 'auto'));
for (let c = 0; c <= 7; c++) $('capo').add(new Option(c ? `Fret ${c}` : 'None', c));

function showError(text) { $('error').textContent = text ?? ''; $('error').hidden = !text; }

// ------------------------------------------------------------------ choosing a song and listening to it

// js/home.js draws the waveform and plays the recording
const announce = (detail) => document.dispatchEvent(new CustomEvent('song', { detail }));

/** Reads an audio file. Throws an Error that says what is wrong with it. */
async function readAudio(file) {
  if (!file.size) throw new Error('That file is empty, so the download probably failed. Try getting it again.');
  let audio;
  try { audio = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await file.arrayBuffer()); } catch { throw new Error('That file could not be read as audio. Try an MP3 or WAV.'); }
  if (audio.duration < 3) throw new Error('That file is shorter than 3 seconds. Pick a longer one.');
  // memory the page and its worker can both use, so a phone doesn't need room for the song twice
  const keep = (side) => { if (typeof SharedArrayBuffer === 'undefined') return side; const own = new Float32Array(new SharedArrayBuffer(side.byteLength)); own.set(side); return own; };
  const left = keep(audio.getChannelData(0)), right = audio.numberOfChannels > 1 ? keep(audio.getChannelData(1)) : left;
  return { name: file.name.replace(/\.[^.]+$/, ''), mix: [left, right], seconds: +audio.duration.toFixed(2) };
}
const isText = (file) => /\.(md|markdown|txt)$/i.test(file.name) || file.type.startsWith('text/');

async function choose(file) {
  if (!file) return;
  if (isText(file)) return openFile(file);
  showError();
  $('go').disabled = true;
  $('file-name').textContent = file.name;
  $('file-info').textContent = 'Reading the file';
  const failed = (text) => { song = null; announce(null); $('file-info').textContent = 'MP3, WAV, M4A, FLAC or OGG'; showError(text); };
  try {
    song = await readAudio(file);
    announce({ file, samples: song.mix[0] });
    const s = Math.round(song.seconds);
    $('file-info').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} long. Tap to swap it.`;
    $('go').disabled = false;
    if (isTheirs(song)) { // the song of the saved sheet that is open: no need to write it out again
      addRecording(song);
      $('file-info').textContent += ' Your saved sheet plays along with it now.';
    }
  } catch (e) { failed(e.message); }
}
$('file').addEventListener('change', () => choose($('file').files[0]));
for (const type of ['dragover', 'dragleave', 'drop']) $('drop').addEventListener(type, (e) => {
  e.preventDefault();
  $('drop').classList.toggle('over', type === 'dragover');
  if (type === 'drop') choose(e.dataTransfer.files[0]);
});

// The sample is already written out (by the same listeners), so it opens straight away.
$('sample').addEventListener('click', async () => {
  $('sample').disabled = true;
  try {
    const [audio, heard] = await Promise.all(['indie-riff.mp3', 'indie-riff.json'].map(async (f) => {
      const res = await fetch(`samples/${f}`);
      if (!res.ok) throw new Error(res.status);
      return f.endsWith('json') ? res.json() : res.blob();
    }));
    await choose(new File([audio], 'Sample indie riff.mp3', { type: 'audio/mpeg' }));
    document.querySelector('[name=instrument][value=guitar]').checked = true;
    document.querySelector('[name=full][value=""]').checked = true;
    api?.stop();
    result = { ...heard, name: 'Sample indie riff', mix: song.mix, stem: null, seconds: song.seconds };
    $('tuning').value = 'standard'; $('detail').value = 'normal'; $('capo').value = 'auto'; $('part').value = usualPart(result);
    open(fromRecording());
  } catch (e) { console.error(e); showError("The sample didn't load. Check your connection and try again."); }
  $('sample').disabled = false;
});

// iPads say they are Macs, but no Mac has a touch screen
const apple = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const small = apple || /Android/.test(navigator.userAgent); // phones and tablets: little memory
/** A phone that locks itself stops the work, so keep the screen on until the song is written out. */
let awake = null;
async function stayAwake() {
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (worker) awake = lock; else lock.release();
  } catch { /* not possible here, or the battery is low */ }
}
document.addEventListener('visibilitychange', () => { if (worker && !document.hidden) stayAwake(); });

let writing = false; // step 4: from the worker being done until the score is on the page
// When a phone runs out of memory it closes the page and loads it again, without a word. Leaving in the normal way clears this.
const remember = (on) => { try { if (on) sessionStorage.setItem('writing', 1); else sessionStorage.removeItem('writing'); } catch { /* storage off */ } };
addEventListener('pagehide', () => remember(false));
try {
  if (sessionStorage.getItem('writing')) showError("Your browser ran out of memory and had to start this page again. Close your other tabs and apps, then try once more. If it keeps happening, use a computer: you can save the song there and open it here.");
} catch { /* storage off */ }
remember(false);

function finish() { remember(false); awake?.release(); awake = null; writing = false; worker?.terminate(); worker = null; $('busy').hidden = true; $('form').hidden = false; }
$('cancel').addEventListener('click', finish);

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const data = new FormData($('form')), { name, mix, seconds } = song;
  showError();
  words.stop(); // two sets of models at once is too much memory
  api?.stop();
  $('result').hidden = true;
  $('form').hidden = true;
  $('busy').hidden = false;
  $('stage').textContent = 'Starting up';
  showStep(data.get('full') ? 1 : 2, { instrument: data.get('instrument'), split: !!data.get('full') });
  $('bar').removeAttribute('value');
  if (!window.crossOriginIsolated) showError('Your browser is only letting this page use one processor core, so this will be very slow. Cancel, refresh the page with F5 and try again.');
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onerror = () => { finish(); showError('Something went wrong while starting. Try the latest Chrome, Edge or Firefox.'); };
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'progress') {
      $('stage').textContent = m.stage;
      if (m.step) showStep(m.step);
      if (m.value === null) $('bar').removeAttribute('value'); else $('bar').value = m.value;
    } else if (m.type === 'error') { finish(); showError(m.message); } else {
      writing = true;
      showStep(4);
      $('stage').textContent = 'Writing it out';
      $('bar').removeAttribute('value');
      setTimeout(() => { // let step 4 show first
        if (!writing) return;
        result = { ...m.result, name, mix, seconds, stem: m.stem, voice: m.voice };
        $('tuning').value = 'standard'; $('detail').value = 'normal'; $('capo').value = 'auto'; $('part').value = usualPart(result);
        const made = fromRecording();
        if (made) open(made); else { finish(); nothingFound(); }
      }, 60);
    }
  };
  worker.postMessage({ mix, instrument: data.get('instrument'), full: !!data.get('full'), patient: !!data.get('patient'), apple, small });
  stayAwake();
  remember(true);
});

/** Writes the sheet from what was heard. chart: the pasted chords to build it around, if any. */
function fromRecording(chart = sheet?.pasted ? result.chart : null) {
  const made = makeSheet(result, { title: sheet && result.name === result.shown ? sheet.title : result.name, tuning: $('tuning').value, detail: $('detail').value, capo: $('capo').value, ...(result.instrument === 'guitar' && { part: $('part').value }), given: chart?.chords });
  if (made) made.recording = { name: result.name, seconds: result.seconds };
  return made;
}

function nothingFound() {
  const what = { guitar: 'guitar', piano: 'piano', drums: 'drum part' }[result.instrument];
  showError(`No ${what} was found in this recording. Try another instrument, or choose "Just that instrument" if nothing else is playing.`);
}

// ------------------------------------------------------------------ showing the sheet

function open(next) {
  sheet = next; undo = []; redo = []; selected = null; edited = false; unsaved = true;
  words.stop();
  if (result) result.shown = result.name;
  mixer.load(result?.mix ? { mix: result.mix, stem: result.stem ?? null } : null);
  showMixer();
  $('view').value = 'full';
  setEditing(false);
  $('result').hidden = false;
  document.querySelectorAll('[data-for]').forEach((el) => {
    el.hidden = !el.dataset.for.split(' ').includes(sheet.instrument) || ('raw' in el.dataset && !result) || ('own' in el.dataset && !handmade(sheet));
  });
  $('note').textContent = about();
  draw();
  $('result').scrollIntoView();
}

/** Where the notes come from, in words. */
function about() {
  const guitar = result && sheet.instrument === 'guitar' ? guitarShare(result) : 1;
  const sung = result?.tune?.length, few = result?.arranged || guitar < SCRAPS ? `There is hardly any ${sheet.instrument} in this recording, so ` : '';
  const from = {
    tune: `${few ? `${few}this` : 'This'} is an arrangement, not what the band plays: ${sung ? 'the sung tune' : 'the clearest tune we heard'} on top of the song's chords. Too busy? Slide the Simplifier up, or pick "Strum and sing".`,
    strum: `${few ? `${few}this` : 'This'} is an arrangement, not what the band plays: the song's chords, picked where it is quiet and strummed where it is loud.`,
    piano: `${few ? `${few}this` : 'This'} is what the piano and the band play, moved onto guitar: bass on the low strings, the tune on top. Want the singing in it? Pick "Tune and chords".`,
    recorded: sheet.instrument === 'guitar' ? guitar < 0.6 && `The guitar only plays in about ${Math.round(guitar * 10) * 10}% of this song, so there are gaps. "Tune and chords" fills the whole song.` : few && `${few}this is what the other instruments play, written for ${sheet.instrument}.`,
  }[result ? sheet.part ?? 'recorded' : ''];
  const pasted = sheet.pasted && 'The chords are the ones you pasted in.';
  const more = result?.rushed && `Missing something? Choose "Take your time" before writing it out, and it listens again for just the ${sheet.instrument}.`;
  return [from, pasted, more, sheet.guessedBeats && 'No steady beat was found, so the bar lines are a guess.'].filter(Boolean).join(' ');
}

function draw() {
  const chords = [...new Set(sheet.chords.map((c) => c.name).filter(Boolean))];
  $('title').value = sheet.title;
  fitTitle();
  $('tempo').value = sheet.tempo;
  $('facts').textContent = [`${sheet.bars} bars, ${sheet.perBar} beats in each`, sheet.key && `${handmade(sheet) ? '' : 'probably '}${sheet.key.name}`, sheet.capo && `capo on fret ${sheet.capo}`, chords.length && `chords: ${chords.join(', ')}`].filter(Boolean).join('. ').replace(/\. ([a-z])/g, (_, c) => `. ${c.toUpperCase()}`);
  // scraps of other instruments are not worth offering as a guitar part
  if (result && sheet.instrument === 'guitar') { const [real] = [...$('part').options].filter((o) => o.value === 'recorded'); real.hidden = real.disabled = guitarShare(result) < SCRAPS; }
  if (result && sheet.part) $('part').value = sheet.part;
  $('detail-label').hidden = sheet.instrument !== 'guitar' || !result || (sheet.part ?? 'recorded') !== 'recorded';
  $('undo').disabled = !undo.length;
  $('redo').disabled = !redo.length;
  if (!api) createApi();
  $('selected').hidden = true;
  try {
    // keeping the old drawing in place until the new one is ready stops the page from jumping
    api.renderScore(alphaTab.importer.ScoreLoader.loadAlphaTex(writeSheet(sheet, written()), api.settings), [0], { reuseViewport: true });
  } catch (err) { drawingFailed(err); }
  drawChart(); refreshPanel(); showSimplifier(); words.show();
  try { localStorage.setItem('sheet', JSON.stringify(sheet)); } catch { /* storage off or full */ }
}

// ------------------------------------------------------------------ the chords-only page

let layout = 'words';
const onChords = () => $('view').value === 'chords';
/** What the player and the note exports get: see shownVoices in score.js. */
const written = () => ({ full: 'full', held: 'chords', chords: 'strum' })[$('view').value];

function drawChart() {
  const on = onChords(), { ScrollMode } = alphaTab;
  document.body.classList.toggle('chords-view', on);
  $('chart').hidden = !on;
  if ((api.settings.player.scrollMode === ScrollMode.Off) !== on) { // the chart scrolls itself
    api.settings.player.scrollMode = on ? ScrollMode.Off : ScrollMode.Continuous;
    api.updateSettings();
  }
  if (!on) return;
  const keep = $('chart').contains(document.activeElement) && document.activeElement.dataset.keep;
  showChart($('chart'), sheet, { layout, editing: editing(), on: {
    chord(t, name) {
      if (editing()) return pickChord(t);
      api.tickPosition = t * 80;
      if (!playing) { followChart($('chart'), sheet, t * 80); if (name) strum(sounding(sheet, name)); }
    },
    shape(name) { if (editing()) pickChord(sheet.chords.find((c) => c.name === name).t, undefined, true); else strum(sounding(sheet, name)); },
    strum(slots) { change((s) => { s.strum = slots; }); },
    layout(next) { layout = next; drawChart(); },
  } });
  if (keep) $('chart').querySelector(`[data-keep="${keep}"]`)?.focus({ preventScroll: true });
}

/** Let someone choose the chord at t from the library. from: where the place before it starts, when the score skips over rests. all: whether to start on changing every chord with that name. */
function pickChord(t, from, all) {
  const now = chordAt(sheet, t, from)?.name ?? null;
  openPicker(sheet, {
    name: now, all, count: sheet.chords.filter((c) => c.name === now).length,
    done: (choice) => change((s) => useChord(s, t, { ...choice, old: now, from })),
  });
}

function drawingFailed(err) {
  if (writing) finish();
  console.error(err);
  showError('The score could not be drawn. Undo the last change and try again.');
}

function createApi() {
  api = new alphaTab.AlphaTabApi($('score'), {
    core: { fontDirectory: `${VENDOR}font/`, scriptFile: `${VENDOR}alphaTab.min.js`, includeNoteBounds: true },
    // a phone is too narrow for the title in one line, and it is at the top of the page already
    notation: { elements: { scoreTitle: innerWidth > 700 } },
    player: { enablePlayer: true, soundFont: `${VENDOR}soundfont/default.sf3`, scrollOffsetY: -170 },
    display: { scale: 0.95, resources: { staffLineColor: '#18181b', barSeparatorColor: '#18181b', barNumberColor: '#18181b', mainGlyphColor: '#18181b', scoreInfoColor: '#18181b' } },
  });
  api.playerReady.on(() => { $('play').disabled = false; });
  api.playerStateChanged.on((e) => {
    playing = e.state === 1;
    $('play').textContent = playing ? 'Pause' : 'Play';
    document.body.classList.toggle('playing', playing);
  });
  api.error.on(drawingFailed);
  api.postRenderFinished.on(() => { mark(); if (writing) { finish(); $('result').scrollIntoView(); } });
  mixer.attach(api);
  words.attach(api);
  api.playerPositionChanged.on((e) => { if (onChords() && playing) followChart($('chart'), sheet, e.currentTick, true); });
  api.midiLoaded.on(() => pickUp());
  window.api = api;
}

const beatsOf = (voice) => api.score.tracks[0].staves[voice]?.bars.flatMap((b) => b.voices[0].beats) ?? [];
const indexOf = (list, t) => list.findLastIndex((b) => tickOf(sheet, b) <= t);

/** Put the highlight over the selected place, and over the one note or string in it. */
function mark() {
  const list = editing() && selected && api.score ? beatsOf(selected.voice) : [];
  const all = list.length ? api.boundsLookup?.findBeats(list[indexOf(list, selected.t)]) : null;
  $('selected').hidden = $('selected-note').hidden = !all?.length;
  if (!all?.length) return;
  const { place, note } = boxes(shown(), selected, all);
  const put = (el, b, by) => Object.assign(el.style, { left: `${b.x - by}px`, top: `${b.y - by}px`, width: `${b.w + 2 * by}px`, height: `${b.h + 2 * by}px` });
  put($('selected'), place, 4);
  $('selected-note').hidden = !note;
  if (note) put($('selected-note'), note, 2);
  if (!follow) return;
  follow = false;
  const box = $('selected').getBoundingClientRect(), tools = document.querySelector('.tools');
  const top = getComputedStyle(tools).position === 'sticky' ? tools.offsetHeight + 24 : 16;
  const bottom = getComputedStyle($('editor')).position === 'fixed' ? $('editor').offsetHeight + 16 : 16;
  if (box.top < top || box.bottom > innerHeight - bottom) scrollBy({ top: box.top - Math.max(top, (innerHeight - bottom - box.height) / 2) });
}

// ------------------------------------------------------------------ editing

const editing = () => $('edit').getAttribute('aria-pressed') === 'true';
function setEditing(on) {
  $('edit').setAttribute('aria-pressed', on);
  $('edit').textContent = on ? 'Done' : 'Edit';
  $('editor').hidden = !on;
  document.body.classList.toggle('editing', on);
  words.show();
  if (!api) return;
  api.settings.player.enableUserInteraction = !on; // clicks select notes while editing, and move the playhead otherwise
  api.updateSettings();
}
$('edit').addEventListener('click', () => {
  setEditing(!editing());
  if (editing() && $('view').value === 'held') { $('view').value = 'full'; draw(); } else drawChart();
  refreshPanel(); mark();
});

function refreshPanel() {
  if (!editing()) return;
  if (onChords()) {
    const p = document.createElement('p');
    p.textContent = `Tap a chord to swap it, or ${hasWords(sheet) && layout === 'words' ? 'a plus' : 'a slash'} to add one.${sheet.instrument === 'guitar' ? ' Tap the strokes to change the strum.' : ''}`;
    $('editor').replaceChildren(p);
    if (handmade(sheet)) $('editor').append(button('Add 4 bars', () => change((s) => { for (let i = 0; i < 4; i++) insertBar(s, s.bars); })));
    return;
  }
  if (holding) { stale = true; return; }
  const keep = document.activeElement?.dataset?.keep, was = $('paper').getBoundingClientRect().top;
  if (selected) {
    const list = beatsOf(selected.voice), before = list[indexOf(list, selected.t) - 1];
    const start = list.length ? tickOf(sheet, list[indexOf(list, selected.t)]) : 0;
    selected.from = start < selected.t && !eventAt(shown(), selected.voice, selected.t) ? start : before ? tickOf(sheet, before) : -1;
  }
  showPanel($('editor'), shown(), selected, {
    change(fn, line, moveOn) { changeNotes(fn, line); if (moveOn && auto) move(1); },
    move, pick: (line) => select({ ...selected, line }), length: setPen, auto, setAuto(on) { auto = on; refreshPanel(); },
    hand: (voice) => select({ voice, t: selected.t, line: pickLine(shown(), { voice, t: selected.t }) }), pickChord, write: (s, t, name, from) => useChord(s, t, { name, from, frets: savedShape(s, name) }) });
  if (keep) $('editor').querySelector(`[data-keep="${keep}"]`)?.focus({ preventScroll: true });
  // a taller or shorter panel would push the score away from under the mouse
  scrollBy({ top: $('paper').getBoundingClientRect().top - was, behavior: 'instant' });
}

// A click on a button first commits the box being typed in. Rebuilding the panel then would remove the button mid-click.
$('editor').addEventListener('pointerdown', () => { holding = true; });
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => setTimeout(() => {
  holding = false;
  if (stale) { stale = false; refreshPanel(); }
}));

/** Let the player sound the selected notes. */
function hear() {
  if (!$('hear').checked || playing || !selected || !api.isReadyForPlayback) return;
  const list = beatsOf(selected.voice), beat = list[indexOf(list, selected.t)];
  if (beat && !beat.isRest) api.playBeat(beat);
}

function select(next) {
  selected = next; typed = null; follow = true;
  const ev = next && eventAt(shown(), next.voice, next.t);
  if (ev && hasButton(ev.d)) pen = ev.d; // carry on in the length of the note someone picked
  if (next) selected.pen = pen;
  refreshPanel(); mark(); hear();
}

/** Another length for the selected note, and for the next ones. */
function setPen(d) {
  pen = selected.pen = d;
  const { voice, t } = selected;
  const now = eventAt(shown(), voice, t);
  if (now) {
    changeNotes((s) => { const ev = eventAt(s, voice, t); setLength(ev, fitLength(s, voice, ev.t, d)); });
    if (d > eventAt(shown(), voice, t)?.d) $('note').textContent = "That's as long as this note can get here.";
  } else { refreshPanel(); mark(); }
}

/** What the Simplifier leaves on the page. Edits work from this, never from notes nobody can see. */
const shown = () => simplified(sheet);

/** line: the string or pitch to select afterwards. again: part of the same edit as the last one, for undo. */
const changeNotes = (fn, line, again) => change(fn, line, again, () => dropHidden(sheet, selected.voice, selected.t));

/** prepare: runs before fn, and is taken back if fn changes nothing. */
function change(fn, line, again = false, prepare = () => {}) {
  const before = JSON.stringify(sheet);
  prepare();
  const ready = JSON.stringify(sheet), t = fn(sheet);
  if (JSON.stringify(sheet) === ready) { sheet = JSON.parse(before); return refreshPanel(); }
  if (!again) undo.push(before);
  redo = []; edited = unsaved = true; typed = null; showError();
  if (undo.length > 200) undo.shift();
  if (selected) {
    if (typeof t === 'number') selected.t = t;
    selected.line = pickLine(shown(), selected, line === undefined ? selected.line : line);
    selected.pen = pen;
  }
  $('note').textContent = '';
  draw(); hear();
}

/** Lyrics survive writing the sheet out again, so they don't count as edits to it. They must not stop the music either. */
function changeLyrics(fn) {
  const was = edited, before = undo.length;
  if (playing || api.tickPosition) keepPlaying();
  change(fn);
  edited = was;
  if (undo.length === before) resume = null;
}

function step(from, to) {
  if (!from.length) return;
  const { simplify } = sheet;
  unsaved = true;
  to.push(JSON.stringify(sheet));
  sheet = { ...JSON.parse(from.pop()), simplify }; // undo is for edits, not for the Simplifier
  typed = null; showError();
  if (selected && selected.t >= sheet.bars * sheet.perBar * BEAT) selected = null;
  if (selected) selected.line = pickLine(shown(), selected, selected.line);
  $('note').textContent = '';
  if (result) { $('tuning').value = sheet.tuning; if ($('capo').value !== 'auto') $('capo').value = sheet.capo; }
  draw();
}
$('undo').addEventListener('click', () => step(undo, redo));
$('redo').addEventListener('click', () => step(redo, undo));

function move(dir) {
  const { voice, line } = selected, t = stepFrom(shown(), voice, selected.t, dir, pen);
  if (t !== null) select({ voice, t, line: pickLine(shown(), { voice, t }, line) });
  else if (dir > 0 && handmade(sheet)) { // writing past the end adds a bar
    follow = true;
    change((s) => { insertBar(s, s.bars); return (s.bars - 1) * s.perBar * BEAT; });
  }
}

// The place is looked up on the way down, because letting go of a text box can redraw the score before the click arrives.
let pressed = null;
$('score').addEventListener('pointerdown', (e) => {
  const at = $('score').getBoundingClientRect();
  pressed = editing() && api.boundsLookup ? hit(shown(), api.boundsLookup, e.clientX - at.left, e.clientY - at.top, pen) : null;
}, true);
$('score').addEventListener('click', () => { if (pressed) select(pressed); pressed = null; });

addEventListener('keydown', (e) => {
  if ($('result').hidden) return;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox';
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !typing && (key === 'z' || key === 'y')) {
    e.preventDefault();
    if (key === 'y' || e.shiftKey) step(redo, undo); else step(undo, redo);
  } else if (editing() && selected && !typing) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowLeft') move(-1);
    else if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'Escape') select(null);
    else {
      const recent = typed && Date.now() - typed.at < 1200 ? typed.fret : null;
      const act = keyAction(shown(), selected, { key: e.key, shift: e.shiftKey, typed: recent });
      if (!act) return;
      if (act.edit) changeNotes(act.edit, act.line, act.again); else select({ ...selected, line: act.line });
      if (act.typed != null) typed = { fret: act.typed, at: Date.now() };
    }
    e.preventDefault();
  }
});

$('title').addEventListener('change', () => change((s) => { s.title = $('title').value.replace(/\s+/g, ' ').trim(); }));
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('title').blur(); } });
$('title').addEventListener('input', fitTitle);
/** The title box is as tall as its text, so a long title wraps instead of being cut off. */
function fitTitle() {
  const box = $('title');
  box.style.height = 'auto';
  box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
}
let titleWidth = 0;
new ResizeObserver(([{ contentRect: { width } }]) => { if (width !== titleWidth) { titleWidth = width; fitTitle(); } }).observe($('title'));
document.fonts.addEventListener('loadingdone', fitTitle);
$('tempo').addEventListener('change', () => change((s) => { s.tempo = Math.max(30, Math.min(300, Math.round(+$('tempo').value) || s.tempo)); }));
$('view').addEventListener('change', () => { selected = null; if ($('view').value === 'held') setEditing(false); draw(); });
/** Writes the song out again from the recording. False when that leaves nothing. */
function rewrite(chart) {
  const next = fromRecording(chart);
  if (!next) return false;
  const had = edited;
  selected = null;
  change((s) => { delete s.pasted; Object.assign(s, next, s.lyrics && { lyrics: moveLyrics(s, next) }); });
  $('note').textContent = had ? 'This was written out again from the recording, without your edits. Undo brings them back.' : about();
  edited = false;
  return true;
}
for (const id of ['part', 'detail', 'tuning', 'capo']) $(id).addEventListener('change', () => {
  if (!rewrite()) { $('note').textContent = 'No notes are left with that setting. Try another.'; if (sheet.part) $('part').value = sheet.part; }
});

// ------------------------------------------------------------------ chords someone trusts more than ours

const POOR = 0.65; // share of the beats where the pasted chord fits what was heard
const sayChart = (text) => { $('chart-error').textContent = text; $('chart-error').hidden = !text; };
const chordNames = (list) => [...new Set(list.map((c) => spell(c, 0)))].join(', ');
/** Says what was understood while someone types or pastes. */
function readPasted() {
  const chart = readChart($('chart-text').value), all = chart.lines.flatMap((l) => l.chords);
  $('chart-found').textContent = all.length ? `Got ${all.length} chord${all.length > 1 ? 's' : ''}: ${chordNames(all)}${chart.capo ? `. Capo on fret ${chart.capo}` : ''}` : '';
  sayChart('');
  return all.length ? chart : null;
}
$('own-chords').addEventListener('click', () => {
  $('chart-text').value = result.chart?.text ?? '';
  readPasted();
  $('chart-drop').hidden = !sheet.pasted;
  $('chart-warning').hidden = !edited;
  $('chord-paste').showModal();
});
$('chart-text').addEventListener('input', readPasted);
$('chart-use').addEventListener('click', () => {
  const chart = readPasted(), capo = $('capo').value;
  if (!chart) return sayChart($('chart-text').value.trim() ? "We couldn't spot any chords in that. Put them on their own lines, like G  D  Em  C." : 'Paste some chords first.');
  const placed = placeChart(chart, suits(result.chords, result.fits), result.downbeats);
  if (!placed) return sayChart("We couldn't find a beat to put these on.");
  // with the capo there, the names on the page are the ones that were pasted
  if (result.instrument === 'guitar') $('capo').value = placed.up <= 7 ? placed.up : 'auto';
  if (!rewrite({ ...placed, text: $('chart-text').value })) { $('capo').value = capo; return sayChart('Nothing is left to play with those chords.'); }
  result.chart = { ...placed, text: $('chart-text').value };
  $('chord-paste').close();
  if (placed.match < POOR) $('note').textContent = "Heads up: these don't match the recording very well. Check it's the right song and version. Undo brings the old chords back.";
});
$('chart-drop').addEventListener('click', () => {
  $('capo').value = 'auto';
  if (rewrite(null)) $('chord-paste').close();
});
$('chord-paste').addEventListener('keydown', (e) => e.stopPropagation()); // keep the score's own keys out of it

// ------------------------------------------------------------------ playing and exporting

$('play').addEventListener('click', () => {
  if (!playing && editing() && selected) api.tickPosition = selected.t * 80;
  if (!playing) mixer.start();
  api.playPause();
});
$('speed').addEventListener('change', () => { api.playbackSpeed = +$('speed').value; });
document.addEventListener('click', (e) => { for (const id of ['save', 'export']) if (!e.target.closest(`#${id}`)) $(id).open = false; });

for (const track of document.querySelectorAll('[data-track]')) track.addEventListener('click', (e) => {
  const what = e.target.dataset.do, state = mixer.tracks[track.dataset.track];
  if (!what) return;
  state[what] = !state[what];
  mixer.apply();
  showMixer();
});

function showMixer() {
  $('mixer').hidden = handmade(sheet); // nothing to mix, and nothing to be unsure about
  const heard = mixer.sounding, can = mixer.available;
  for (const track of document.querySelectorAll('[data-track]')) {
    const k = track.dataset.track;
    track.classList.toggle('heard', heard.includes(k));
    for (const b of track.children) { b.disabled = !can[k]; b.setAttribute('aria-pressed', can[k] && mixer.tracks[k][b.dataset.do]); }
  }
  $('add-song').hidden = can.original;
  $('mixer-info').textContent = !can.original ? `Saved songs keep the notes, not the sound. To hear the original next to the tab, add ${sheet.recording ? `"${sheet.recording.name}"` : 'the MP3'} back. It won't get written out again, so there's no wait.`
    : !can.stem && !result ? "The separated stem isn't saved. To get it back, write the song out again."
    : !can.stem ? 'This recording wasn\'t split, so there\'s no separate stem.'
      : result.arranged ? `There's barely any ${sheet.instrument === 'drums' ? 'drumming' : sheet.instrument} in this song, so the stem is close to silent. ${sheet.instrument === 'guitar' ? 'The tab is made from the rest of the song.' : 'The notes come from the other instruments.'}` : '';
}

function showSimplifier() {
  const off = $('view').value !== 'full', n = hiddenNotes(sheet), extra = ['tune', 'strum', 'piano'].includes(sheet.part) ? 'extra' : 'shaky';
  $('simplify').value = sheet.simplify ?? 0;
  $('simplify').disabled = off;
  $('simplify-info').textContent = off ? 'chords only' : n ? `${n} ${extra} note${n > 1 ? 's' : ''} hidden` : sheet.simplify ? `nothing ${extra} here` : 'every note';
  $('simplify').setAttribute('aria-valuetext', $('simplify-info').textContent);
}
let sliding = 0, resume = null;
/** A new drawing sends the player back to the start, so pick up at the same spot once it is ready. */
function keepPlaying() {
  resume ??= { tick: api.tickPosition, playing };
}
function pickUp() {
  if (!resume) return;
  const { tick, playing: was } = resume;
  resume = null;
  api.tickPosition = tick;
  if (was) { mixer.start(); api.play(); }
}
$('simplify').addEventListener('input', () => {
  sheet.simplify = +$('simplify').value;
  unsaved = true;
  showSimplifier();
  clearTimeout(sliding);
  sliding = setTimeout(() => { if (selected) selected.line = pickLine(shown(), selected, selected.line); keepPlaying(); draw(); }, 150);
});

$('export').addEventListener('click', async (e) => {
  const kind = e.target.dataset.export;
  if (!kind) return;
  $('export').open = false;
  $('note').textContent = '';
  const name = sheet.title || 'Untitled';
  try {
    if (kind === 'print' && !onChords()) api.print();
    else if (kind === 'musicxml') save(new Blob([toMusicXml(sheet, written())], { type: 'application/vnd.recordare.musicxml+xml' }), `${name}.musicxml`);
    else if (kind === 'gp') save(new Blob([new alphaTab.exporter.Gp7Exporter().export(api.score, api.settings)]), `${name}.gp`);
    else if (kind === 'midi') {
      const midi = new alphaTab.midi.MidiFile();
      new alphaTab.midi.MidiFileGenerator(api.score, api.settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midi, true)).generate();
      save(new Blob([midi.toBinary()], { type: 'audio/midi' }), `${name}.mid`);
    } else {
      $('note').textContent = 'Drawing the pages';
      const pages = onChords() ? await chartPages(sheet, layout) : await drawPages(api.score, api.settings);
      if (kind === 'print') printPages(pages);
      else if (kind === 'pdf') save(await toPdf(pages, name), `${name}.pdf`);
      else { const { file, ext } = await toPhotos(pages, name); save(file, `${name}.${ext}`); }
      $('note').textContent = kind === 'photo' && pages.length > 1 ? `Saved ${pages.length} photos, one per page, in a zip file.` : '';
    }
  } catch (err) {
    console.error(err);
    $('note').textContent = 'That export did not work. Please try again.';
  }
});

// ------------------------------------------------------------------ saving a song and opening it again

$('save').addEventListener('click', async (e) => {
  const how = e.target.dataset.save;
  if (!how) return;
  $('save').open = false;
  const text = writeSong(sheet);
  if (how === 'file') {
    save(new Blob([text], { type: 'text/markdown' }), `${sheet.title || 'Untitled'} (${sheet.instrument}).md`);
    $('note').textContent = 'Downloaded. Hit "Open a saved song" up top, or drop the file on the cassette, to get it back.';
  } else {
    try { await navigator.clipboard.writeText(text); } catch {
      $('note').textContent = "Your browser won't let us copy. Download it instead.";
      return;
    }
    $('note').textContent = 'Copied. Paste it into a note or send it to a friend, and "Open a saved song" turns it back into this.';
  }
  unsaved = false;
});

/** Show a saved song. Throws a SongError when the text isn't one. */
function openText(text) {
  const { sheet: saved, whole } = readSong(text);
  showError();
  api?.stop();
  result = null;
  open(saved);
  unsaved = false;
  if (song && isTheirs(song)) addRecording(song);
  if (!whole) $('note').textContent = 'The end of that text was missing, so some of the song might be too. Check the last bars.';
}

function savedWindow(text = '', problem = '') {
  const box = $('saved-song');
  $('saved-text').value = text;
  sayProblem(problem);
  $('saved-warning').hidden = !(sheet && unsaved);
  $('saved-warning').textContent = `${sheet?.title || 'The song you have open'} isn't saved yet, and this will replace it. Save it first if you want to keep it.`;
  if (!box.open) box.showModal();
}
function sayProblem(text) { $('saved-error').textContent = text; $('saved-error').hidden = !text; }

function openFromWindow() {
  try { openText($('saved-text').value); $('saved-song').close(); $('result').scrollIntoView(); } catch (e) {
    if (!(e instanceof SongError)) console.error(e);
    sayProblem(e instanceof SongError ? e.message : 'That song could not be opened.');
  }
}

/** Open a song file. When something is in the way, the window shows the text and what is up with it. */
async function openFile(file) {
  if (file.size > 1e7) return savedWindow('', 'That file is too big to be a saved song.');
  const text = await file.text();
  savedWindow(text);
  if ($('saved-warning').hidden) openFromWindow();
}

$('open-saved').addEventListener('click', () => savedWindow());
$('saved-open').addEventListener('click', openFromWindow);
$('saved-pick').addEventListener('click', () => $('saved-file').click());
$('saved-file').addEventListener('change', () => { const [file] = $('saved-file').files; $('saved-file').value = ''; if (file) openFile(file); });
$('saved-song').addEventListener('keydown', (e) => e.stopPropagation()); // keep the score's own keys out of it
for (const type of ['dragover', 'dragleave', 'drop']) $('saved-song').addEventListener(type, (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault(); e.stopPropagation();
  $('saved-text').classList.toggle('over', type === 'dragover');
  if (type === 'drop' && e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]);
});

/** Whether audio is what the open sheet was made from, while the sheet is without its sound. */
const isTheirs = (audio) => !!sheet && !$('result').hidden && !mixer.available.original && sheet.recording?.name === audio.name && sameLength(sheet, audio.seconds) === true;

/** Play a recording next to a reopened sheet. The sheet knows where its beats are, so nothing has to be detected. */
function addRecording(audio) {
  mixer.load({ mix: audio.mix, stem: null });
  mixer.tracks.original.on = true;
  mixer.apply();
  showMixer(); words.show();
  $('note').textContent = sameLength(sheet, audio.seconds) === false
    ? "That recording is a different length from the one this was made from, so they might not line up." : "Got it. Hit Play and the original runs along with the tab.";
}
const addSong = $('add-song').querySelector('input');
$('add-song').querySelector('button').addEventListener('click', () => addSong.click());
addSong.addEventListener('change', async () => {
  const [file] = addSong.files;
  addSong.value = '';
  if (!file) return;
  $('note').textContent = 'Reading the file';
  try {
    const audio = await readAudio(file);
    if (!mixer.available.original) addRecording(audio); // unless another song was opened meanwhile
  } catch (e) { $('note').textContent = e.message; }
});

// ------------------------------------------------------------------ writing from a blank page

const page = $('blank-page'), field = page.querySelector('form').elements;
for (const { name } of ALL_KEYS) field.key.add(new Option(name, name));
for (const [key, t] of Object.entries(TUNINGS)) field.tuning.add(new Option(t.label, key));
for (let c = 0; c <= 12; c++) field.capo.add(new Option(c ? `Fret ${c}` : 'None', c));
let changing = false; // whether the window is about the open page, not a new one

function pageWindow(on) {
  changing = on;
  const { instrument, title, tempo, perBar, key, tuning, capo } = on ? sheet : { instrument: new FormData($('form')).get('instrument'), title: '', tempo: 100, perBar: 4, key: ALL_KEYS[0], tuning: 'standard', capo: 0 };
  Object.entries({ play: instrument, title, tempo, perBar, key: key?.name ?? ALL_KEYS[0].name, tuning, capo }).forEach(([k, v]) => { field[k].value = v; });
  $('blank-title').textContent = on ? 'Page setup' : 'Start a blank page';
  $('blank-go').textContent = on ? 'Change it' : 'Start writing';
  $('blank-instrument').hidden = on;
  $('blank-keeps').hidden = !on;
  $('blank-warning').hidden = on || !(sheet && unsaved);
  $('blank-warning').textContent = `${sheet?.title || 'The song you have open'} isn't saved yet, and this will replace it. Save it first if you want to keep it.`;
  page.showModal();
}
$('blank').addEventListener('click', () => pageWindow(false));
$('menu').querySelector('[href="#blank"]').addEventListener('click', (e) => { e.preventDefault(); if (!worker) pageWindow(false); });
$('page-setup').addEventListener('click', () => pageWindow(true));
page.addEventListener('keydown', (e) => e.stopPropagation()); // keep the score's own keys out of it
page.querySelector('form').addEventListener('submit', (e) => {
  if (e.submitter?.value === 'close') return;
  const { play, ...settings } = Object.fromEntries(new FormData(e.target));
  if (changing) { change((s) => setUp(s, settings)); return; }
  showError();
  api?.stop();
  result = null; pen = BEAT; auto = false;
  open(blankSheet(play, settings));
  unsaved = false; // nothing on it yet
  setEditing(true);
  select({ voice: 0, t: 0, line: pickLine(sheet, { voice: 0, t: 0 }) });
  $('note').textContent = `${{ guitar: 'Tap the neck to put a note down', piano: 'Tap the keys to put a note down', drums: 'Tap the pads to put a hit down' }[play]}, then hit Next. New bars turn up when you reach the end.`;
});

// ------------------------------------------------------------------ picking up where you left off

try {
  const old = JSON.parse(localStorage.getItem('sheet'));
  if (old?.voices) {
    $('reopen').hidden = false;
    $('reopen').textContent = `Reopen ${old.title || 'your last sheet'} (${old.instrument})`;
    $('reopen').addEventListener('click', () => { result = null; open(old); });
  }
} catch { /* nothing usable saved */ }

if ($('file').files[0]) choose($('file').files[0]); // picked while the page was still loading
window.startApp(); // in index.html: does the clicks that came too early. Keep this last.
