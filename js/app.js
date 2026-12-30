import { makeSheet, writeSheet, BEAT, TUNINGS } from './score.js';
import { showPanel, setNotes, eventAt } from './editor.js';
import { toMusicXml } from './musicxml.js';
import { showStep } from './steps.js';
import { drawPages, save, toPdf, toPhotos } from './export.js';

const $ = (id) => document.getElementById(id);
const RATE = 44100, VENDOR = new URL('../vendor/alphatab/', import.meta.url).href;
let song = null, worker = null, api = null;
let result = null; // what was heard; null when an earlier sheet was reopened
let sheet = null, undo = [], redo = [], selected = null, edited = false;

// Multi-core processing needs a service worker on GitHub Pages; the page reloads once to pick it up.
if ('serviceWorker' in navigator && !window.crossOriginIsolated && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').then(async () => {
    await navigator.serviceWorker.ready;
    if (!sessionStorage.getItem('reloaded') && !song && !sheet) { sessionStorage.setItem('reloaded', '1'); location.reload(); }
  }).catch(() => {});
}

for (const [key, t] of Object.entries(TUNINGS)) $('tuning').add(new Option(t.label, key));
$('capo').add(new Option('Easiest', 'auto'));
for (let c = 0; c <= 7; c++) $('capo').add(new Option(c ? `Fret ${c}` : 'None', c));

function showError(text) { $('error').textContent = text ?? ''; $('error').hidden = !text; }

// ------------------------------------------------------------------ choosing a song and listening to it

// js/home.js draws the waveform and plays the recording
const announce = (detail) => document.dispatchEvent(new CustomEvent('song', { detail }));

async function choose(file) {
  if (!file) return;
  showError();
  $('go').disabled = true;
  $('file-name').textContent = file.name;
  $('file-info').textContent = 'Reading the file';
  const failed = (text) => { song = null; announce(null); $('file-info').textContent = 'MP3, WAV, M4A, FLAC or OGG'; showError(text); };
  if (!file.size) return failed('That file is empty, so the download probably failed. Try getting it again.');
  try {
    const audio = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await file.arrayBuffer());
    if (audio.duration < 3) return failed('That file is shorter than 3 seconds. Pick a longer one.');
    const left = audio.getChannelData(0), right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
    song = { name: file.name.replace(/\.[^.]+$/, ''), mix: [left, right] };
    announce({ file, samples: left });
    const s = Math.round(audio.duration);
    $('file-info').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} long. Tap to swap it.`;
    $('go').disabled = false;
  } catch { failed('That file could not be read as audio. Try an MP3 or WAV.'); }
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
    result = { ...heard, name: 'Sample indie riff' };
    $('tuning').value = 'standard'; $('detail').value = 'normal'; $('capo').value = 'auto';
    open(fromRecording());
  } catch (e) { console.error(e); showError("The sample didn't load. Check your connection and try again."); }
  $('sample').disabled = false;
});

function finish() { worker?.terminate(); worker = null; $('busy').hidden = true; $('form').hidden = false; }
$('cancel').addEventListener('click', finish);

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const data = new FormData($('form')), { name, mix } = song;
  showError();
  api?.stop();
  $('result').hidden = true;
  $('form').hidden = true;
  $('busy').hidden = false;
  $('stage').textContent = 'Starting up';
  showStep(data.get('full') ? 1 : 2, { instrument: data.get('instrument'), split: !!data.get('full') });
  $('bar').removeAttribute('value');
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onerror = () => { finish(); showError('Something went wrong while starting. Try the latest Chrome, Edge or Firefox.'); };
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'progress') {
      $('stage').textContent = m.stage;
      if (m.step) showStep(m.step);
      if (m.value === null) $('bar').removeAttribute('value'); else $('bar').value = m.value;
    } else if (m.type === 'error') { finish(); showError(m.message); } else {
      finish();
      result = { ...m.result, name };
      $('tuning').value = 'standard'; $('detail').value = 'normal'; $('capo').value = 'auto';
      const made = fromRecording();
      if (made) open(made); else nothingFound();
    }
  };
  worker.postMessage({ mix, instrument: data.get('instrument'), full: !!data.get('full') });
});

const fromRecording = () => makeSheet(result, { title: sheet && result.name === result.shown ? sheet.title : result.name, tuning: $('tuning').value, detail: $('detail').value, capo: $('capo').value });

function nothingFound() {
  const what = { guitar: 'guitar', piano: 'piano', drums: 'drum part' }[result.instrument];
  showError(`No ${what} was found in this recording. Try another instrument, or choose "Only that instrument" if nothing else is playing.`);
}

// ------------------------------------------------------------------ showing the sheet

function open(next) {
  sheet = next; undo = []; redo = []; selected = null; edited = false;
  if (result) result.shown = result.name;
  $('view').value = 'full';
  setEditing(false);
  $('result').hidden = false;
  document.querySelectorAll('[data-for]').forEach((el) => {
    el.hidden = !el.dataset.for.split(' ').includes(sheet.instrument) || ('raw' in el.dataset && !result);
  });
  $('note').textContent = sheet.guessedBeats ? 'No steady beat was found, so the bar lines are a guess.' : '';
  draw();
  $('result').scrollIntoView();
}

function draw() {
  const chords = [...new Set(sheet.chords.map((c) => c.name).filter(Boolean))];
  $('title').value = sheet.title;
  $('tempo').value = sheet.tempo;
  $('facts').textContent = [`${sheet.bars} bars, ${sheet.perBar} beats in each`, sheet.key && `probably ${sheet.key.name}`, sheet.capo && `capo on fret ${sheet.capo}`, chords.length && `chords: ${chords.join(', ')}`].filter(Boolean).join('. ').replace(/\. ([a-z])/g, (_, c) => `. ${c.toUpperCase()}`);
  $('undo').disabled = !undo.length;
  $('redo').disabled = !redo.length;
  if (!api) createApi();
  $('selected').hidden = true;
  api.tex(writeSheet(sheet, $('view').value));
  refreshPanel();
  try { localStorage.setItem('sheet', JSON.stringify(sheet)); } catch { /* storage off or full */ }
}

function createApi() {
  api = new alphaTab.AlphaTabApi($('score'), {
    core: { fontDirectory: `${VENDOR}font/`, scriptFile: `${VENDOR}alphaTab.min.js`, includeNoteBounds: true },
    player: { enablePlayer: true, soundFont: `${VENDOR}soundfont/default.sf3`, scrollOffsetY: -170 },
    display: { scale: 0.95, resources: { staffLineColor: '#18181b', barSeparatorColor: '#18181b', barNumberColor: '#18181b', mainGlyphColor: '#18181b', scoreInfoColor: '#18181b' } },
  });
  api.playerReady.on(() => { $('play').disabled = false; });
  api.playerStateChanged.on((e) => { $('play').textContent = e.state === 1 ? 'Pause' : 'Play'; });
  api.error.on((e) => { console.error(e); showError('The score could not be drawn. Undo the last change and try again.'); });
  api.beatMouseDown.on((beat) => {
    if (!editing()) return;
    selected = { voice: sheet.voices[beat.voice.bar.staff.index] ? beat.voice.bar.staff.index : 0, t: tickOf(beat), rest: lengthOf(beat) };
    refreshPanel(); mark();
  });
  api.postRenderFinished.on(mark);
  window.api = api;
}

// alphaTab counts 960 ticks to a beat
const tickOf = (beat) => beat.voice.bar.index * sheet.perBar * BEAT + Math.round(beat.playbackStart / 80);
const lengthOf = (beat) => Math.round(beat.playbackDuration / 80);
const beatsOf = (voice) => api.score.tracks[0].staves[voice].bars.flatMap((b) => b.voices[0].beats);

/** Put the highlight over the selected place. */
function mark() {
  const beat = editing() && selected && api.score && beatsOf(selected.voice).findLast((b) => tickOf(b) <= selected.t);
  const all = beat && api.boundsLookup?.findBeats(beat), box = $('selected');
  box.hidden = !all?.length;
  if (box.hidden) return;
  const x = all[0].visualBounds, bars = all.map((b) => b.barBounds.visualBounds);
  const top = Math.min(...bars.map((b) => b.y)), bottom = Math.max(...bars.map((b) => b.y + b.h));
  Object.assign(box.style, { left: `${x.x - 4}px`, top: `${top - 4}px`, width: `${x.w + 8}px`, height: `${bottom - top + 8}px` });
}

// ------------------------------------------------------------------ editing

const editing = () => $('edit').getAttribute('aria-pressed') === 'true';
function setEditing(on) {
  $('edit').setAttribute('aria-pressed', on);
  $('edit').textContent = on ? 'Done' : 'Edit';
  $('editor').hidden = !on;
  document.body.classList.toggle('editing', on);
}
$('edit').addEventListener('click', () => {
  setEditing(!editing());
  if (editing() && $('view').value !== 'full') { $('view').value = 'full'; draw(); }
  refreshPanel(); mark();
});

function refreshPanel() {
  if (!editing()) return;
  const keep = document.activeElement?.dataset?.keep;
  showPanel($('editor'), sheet, selected, { change, move });
  if (keep) $('editor').querySelector(`[data-keep="${keep}"]`)?.focus();
}

function change(fn) {
  const before = JSON.stringify(sheet), t = fn(sheet);
  if (JSON.stringify(sheet) === before) return refreshPanel();
  undo.push(before); redo = []; edited = true;
  if (undo.length > 200) undo.shift();
  if (typeof t === 'number') selected = { ...selected, t };
  $('note').textContent = '';
  draw();
}

function step(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(sheet));
  sheet = JSON.parse(from.pop());
  $('note').textContent = '';
  if (result) { $('tuning').value = sheet.tuning; if ($('capo').value !== 'auto') $('capo').value = sheet.capo; }
  draw();
}
$('undo').addEventListener('click', () => step(undo, redo));
$('redo').addEventListener('click', () => step(redo, undo));

function move(dir) {
  const list = beatsOf(selected.voice), i = list.findLastIndex((b) => tickOf(b) <= selected.t), next = list[i + dir];
  if (!next) return;
  selected = { ...selected, t: tickOf(next), rest: lengthOf(next) };
  refreshPanel(); mark();
}

addEventListener('keydown', (e) => {
  if ($('result').hidden) return;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox';
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !typing && (key === 'z' || key === 'y')) {
    e.preventDefault();
    if (key === 'y' || e.shiftKey) step(redo, undo); else step(undo, redo);
  } else if (editing() && selected && !typing) {
    if (e.key === 'ArrowLeft') move(-1);
    else if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'Delete' || e.key === 'Backspace') change((s) => { const ev = eventAt(s, selected.voice, selected.t); if (ev) setNotes(s, selected.voice, ev.t, []); });
    else return;
    e.preventDefault();
  }
});

$('title').addEventListener('change', () => change((s) => { s.title = $('title').value.trim(); }));
$('tempo').addEventListener('change', () => change((s) => { s.tempo = Math.max(30, Math.min(300, Math.round(+$('tempo').value) || s.tempo)); }));
$('view').addEventListener('change', () => { if ($('view').value === 'chords') setEditing(false); draw(); });
for (const id of ['detail', 'tuning', 'capo']) $(id).addEventListener('change', () => {
  const next = fromRecording();
  if (!next) { $('note').textContent = 'No notes are left with that setting. Try another.'; return; }
  const had = edited;
  selected = null;
  change((s) => { Object.assign(s, next); });
  if (had) $('note').textContent = 'This was written out again from the recording, without your edits. Undo brings them back.';
  edited = false;
});

// ------------------------------------------------------------------ playing and exporting

$('play').addEventListener('click', () => api.playPause());
$('speed').addEventListener('change', () => { api.playbackSpeed = +$('speed').value; });
document.addEventListener('click', (e) => { if (!e.target.closest('#export')) $('export').open = false; });

$('export').addEventListener('click', async (e) => {
  const kind = e.target.dataset.export;
  if (!kind) return;
  $('export').open = false;
  const name = sheet.title || 'Untitled';
  try {
    if (kind === 'print') api.print();
    else if (kind === 'musicxml') save(new Blob([toMusicXml(sheet)], { type: 'application/vnd.recordare.musicxml+xml' }), `${name}.musicxml`);
    else if (kind === 'gp') save(new Blob([new alphaTab.exporter.Gp7Exporter().export(api.score, api.settings)]), `${name}.gp`);
    else if (kind === 'midi') {
      const midi = new alphaTab.midi.MidiFile();
      new alphaTab.midi.MidiFileGenerator(api.score, api.settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midi, true)).generate();
      save(new Blob([midi.toBinary()], { type: 'audio/midi' }), `${name}.mid`);
    } else {
      $('note').textContent = 'Drawing the pages';
      const pages = await drawPages(api.score, `${VENDOR}font/`);
      if (kind === 'pdf') save(await toPdf(pages, name), `${name}.pdf`);
      else { const { file, ext } = await toPhotos(pages, name); save(file, `${name}.${ext}`); }
      $('note').textContent = kind === 'photo' && pages.length > 1 ? `Saved ${pages.length} photos, one per page, in a zip file.` : '';
    }
  } catch (err) {
    console.error(err);
    $('note').textContent = 'That export did not work. Please try again.';
  }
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
