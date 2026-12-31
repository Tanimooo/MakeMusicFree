// The lyrics strip above the score: finds the words on request, follows the playback, and takes corrections.
import { handmade } from './score.js';
import { loudness } from './listen.js';
import { addLine, lineText, placeLyrics, setLine, sungAt } from './lyrics.js';

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };

/** at(): where a new line goes, or null for the playhead. getSheet(), getSong(): the sheet, and { voice, mix } or null. change(fn): edit the sheet with undo. seek(t): move the player. */
export class LyricsView {
  #worker = null; #drawn = ''; #at = { line: -1, word: -1 }; #tick = 0; #failed = '';

  constructor({ getSheet, getSong, change, seek, at }) {
    Object.assign(this, { getSheet, getSong, change, seek, at });
    $('find-lyrics').addEventListener('click', () => (this.#worker ? this.stop() : this.#find()));
    $('lyrics-lines').addEventListener('click', (e) => { const t = e.target.closest('button')?.dataset.t; if (t !== undefined) this.seek(Math.max(0, +t)); });
    $('lyrics-lines').addEventListener('change', (e) => {
      const { line } = e.target.dataset, text = e.target.value;
      if (line === 'new') { if (text.trim()) this.change((s) => addLine(s, this.at() ?? this.#tick, text)); } else this.change((s) => setLine(s, +line, text));
    });
    $('lyrics-lines').addEventListener('input', () => this.#fit());
    $('lyrics-lines').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.target.matches('textarea')) { e.preventDefault(); e.target.blur(); } });
    let width = 0;
    new ResizeObserver(([{ contentRect: r }]) => { if (r.width !== width) { width = r.width; this.#fit(); } }).observe($('lyrics-lines'));
  }

  /** Boxes as tall as their text, so a long line wraps instead of being cut off. */
  #fit() {
    const boxes = [...$('lyrics-lines').querySelectorAll('textarea')];
    for (const b of boxes) b.style.height = 'auto';
    const tall = boxes.map((b) => b.scrollHeight + b.offsetHeight - b.clientHeight);
    boxes.forEach((b, i) => { b.style.height = `${tall[i]}px`; });
  }

  attach(api) { api.playerPositionChanged.on((e) => { this.#tick = Math.round(e.currentTick / 80); this.#follow(); }); }

  /** Give up on a search, for example because another song was opened. */
  stop() { this.#worker?.terminate(); this.#worker = null; this.#failed = ''; this.show(); }

  #find() {
    const { voice = null, mix } = this.getSong();
    this.#failed = '';
    this.#worker = new Worker(new URL('./lyrics-worker.js', import.meta.url), { type: 'module' });
    const fail = (text) => { this.stop(); this.#failed = text; this.show(); };
    this.#worker.onerror = () => fail('That didn\'t start. Reload the page and try again.');
    this.#worker.onmessage = ({ data: m }) => {
      if (m.type === 'progress') this.#progress(m.stage, m.value);
      else if (m.type === 'error') fail(m.message);
      else {
        this.stop();
        this.change((s) => { s.lyrics = placeLyrics(m.lines, s); });
      }
    };
    this.show();
    this.#progress('Starting up', null);
    this.#worker.postMessage({ voice, mix: voice ? null : mix, song: voice ? loudness(mix, 8) : 0, ears: $('ears').value });
  }

  #progress(text, value) {
    $('lyrics-info').textContent = text;
    if (value === null) $('lyrics-bar').removeAttribute('value'); else $('lyrics-bar').value = value;
  }

  /** Bring the strip in line with the sheet. */
  show() {
    if (!this.getSheet()) return;
    const { lyrics } = this.getSheet(), song = this.getSong(), busy = !!this.#worker, editing = document.body.classList.contains('editing');
    const own = handmade(this.getSheet());
    $('lyrics').hidden = !song && !lyrics?.length && !(own && editing);
    $('find-lyrics').hidden = $('ears-label').hidden = !song;
    $('ears-label').hidden ||= busy;
    $('find-lyrics').textContent = busy ? 'Cancel' : lyrics?.length ? 'Listen again' : 'Find the lyrics';
    $('lyrics-bar').hidden = !busy;
    if (!busy) {
      $('lyrics-info').textContent = this.#failed || (!lyrics ? '' : !lyrics.length ? (own ? 'Got words? Pick the spot where a line starts, then type it here.' : 'No singing heard in this one.')
        : editing ? 'Fix a line by typing over it. Empty it to remove it.' : document.body.classList.contains('chords-view') ? 'The words are under the chords. Press Edit to fix them.' : 'Tap a line to jump there. Press Edit to fix the words.');
    }
    $('lyrics-lines').hidden = !lyrics?.length && !(editing && lyrics);
    const wanted = JSON.stringify([lyrics, editing]);
    if (wanted === this.#drawn) return;
    this.#drawn = wanted;
    this.#at = { line: -1, word: -1 };
    $('singing').hidden = true;
    $('lyrics-lines').replaceChildren(...(lyrics ?? []).map((l, i) => {
      if (!editing) {
        const line = make('button', { type: 'button' }, ...l.words.flatMap((w) => [make('span', { textContent: w.text }), ' ']));
        line.dataset.t = l.words[0].t;
        return line;
      }
      const box = make('textarea', { value: lineText(l), maxLength: 300, rows: 1, enterKeyHint: 'done' });
      box.dataset.line = i;
      box.setAttribute('aria-label', `Lyrics, line ${i + 1}`);
      return box;
    }));
    if (editing) {
      const box = make('textarea', { placeholder: 'Add a line at the spot you picked', maxLength: 300, rows: 1, enterKeyHint: 'done' });
      box.dataset.line = 'new';
      box.setAttribute('aria-label', box.placeholder);
      $('lyrics-lines').append(box);
      this.#fit();
    }
    this.#follow();
  }

  #follow() {
    const { lyrics } = this.getSheet() ?? {}, box = $('lyrics-lines');
    if (!lyrics?.length || document.body.classList.contains('editing')) return;
    const now = sungAt(lyrics, this.#tick), was = this.#at;
    if (now.line === was.line && now.word === was.word) return;
    this.#at = now;
    for (const el of box.querySelectorAll('.now')) el.classList.remove('now');
    const line = box.children[now.line];
    line?.classList.add('now');
    line?.children[now.word]?.classList.add('now');
    $('singing').hidden = !line;
    $('singing').replaceChildren(...(line ? line.cloneNode(true).childNodes : []));
    if (line && now.line !== was.line) box.scrollTo({ top: line.offsetTop - (box.clientHeight - line.offsetHeight) / 2, behavior: 'smooth' });
  }
}
