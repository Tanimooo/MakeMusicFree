// The mixer: plays the original recording and the separated stem in step with the score's own playback.
// The score player leads. Its tempo is bent to follow the recording's beats, so the recording can run at its natural
// speed, and small drifts are pulled back in without a jump.

import { stretch } from './stretch.js';

const RATE = 44100, TICKS = 960; // alphaTab's ticks to a beat
/**
 * How far the recording runs ahead of the player's reported position to be heard with it, in seconds. Measured by
 * recording both: Chromium needs 0.04 and WebKitGTK (Safari's engine) 0, so in between neither is off by more than 0.02.
 */
const LAG = 0.02;
export const TRACKS = ['original', 'stem', 'synth'];

/** Which tracks sound: the soloed ones if there are any, otherwise the ones switched on. */
export function audible(tracks, available) {
  const can = TRACKS.filter((k) => available[k]), solo = can.filter((k) => tracks[k].solo);
  return solo.length ? solo : can.filter((k) => tracks[k].on);
}

/** Where in the recording (seconds) a playback tick falls. null: nowhere, the bar was added by hand. */
export function timeAt(sheet, tick) {
  const beat = Math.floor(tick / TICKS), span = sheet.sync?.[beat];
  return span ? span[0] + (tick / TICKS - beat) * (span[1] - span[0]) : null;
}

/** How much faster than the recording the sheet plays, because someone changed its tempo. */
export const pace = (sheet) => (sheet.heard ? sheet.tempo / sheet.heard : 1);

/** The tempo for each beat that keeps the score in step with the recording: [{ tick, bpm }] */
export function tempoMap(sheet) {
  return (sheet.sync ?? []).map((span, i) => ({ tick: i * TICKS, bpm: span && span[1] > span[0] ? (60 / (span[1] - span[0])) * pace(sheet) : sheet.tempo }));
}

/** api: alphaTab. getSheet(): the sheet being played. */
export class Mixer {
  tracks = { original: { on: false, solo: false }, stem: { on: false, solo: false }, synth: { on: true, solo: false } };
  source = null; // { mix, stem }
  playing = false;
  #ctx = null; #run = null; #buffers = {}; // #run: the recording as it is playing now

  constructor(getSheet) { this.getSheet = getSheet; }

  attach(api) {
    this.api = api;
    api.midiLoad.on((midi) => this.#bend(midi));
    api.playerPositionChanged.on((e) => this.#follow(e));
    api.playerStateChanged.on((e) => { this.playing = e.state === 1; this.apply(); });
  }

  /** source: { mix: [left, right], stem: [left, right] or null }, or null when there is only a sheet. */
  load(source) {
    if (source?.mix === this.source?.mix && source?.stem === this.source?.stem) return;
    this.#stop();
    this.#buffers = {};
    this.source = source;
    this.apply();
  }

  get available() { return { original: !!this.source, stem: !!this.source?.stem, synth: true }; }
  get sounding() { return audible(this.tracks, this.available); }

  get #song() { return this.sounding.filter((k) => k !== 'synth'); }

  /** Call from a click just before playback starts, because browsers only allow sound after one. */
  start() {
    if (navigator.audioSession) navigator.audioSession.type = 'playback'; // or an iPhone on silent plays nothing
    this.#ctx ??= new AudioContext();
    this.#ctx.resume().catch(() => {}); // also with the recording off: it may be switched on, or added, while this plays
    this.playing = true;
    this.apply();
  }

  /** Bring what sounds in line with the switches. */
  apply() {
    // a muted synth still has to sound the notes you click on while nothing is playing
    if (this.api) this.api.masterVolume = this.sounding.includes('synth') || !this.playing ? 1 : 0;
    if (!this.playing || !this.#song.length) this.#stop();
  }

  #stop() {
    if (!this.#run) return;
    const { gain, sources } = this.#run, now = this.#ctx.currentTime;
    gain.gain.setTargetAtTime(0, now, 0.005);
    for (const s of sources) s.stop(now + 0.04);
    this.#run = null;
  }

  /** The track as the browser plays it, at this speed. Only what is switched on is made, and only the last speed is kept. */
  #buffer(track, rate) {
    const have = this.#buffers[track];
    if (have?.rate === rate) return have.buffer;
    const { mix } = this.source, own = track === 'original' ? mix : this.source.stem, channels = rate === 1 ? own : stretch(own, rate, mix);
    const buffer = this.#ctx.createBuffer(channels.length, channels[0].length, RATE);
    // not copyToChannel, which refuses the memory shared with the worker
    channels.forEach((c, i) => buffer.getChannelData(i).set(c));
    this.#buffers[track] = { rate, buffer };
    return buffer;
  }

  /** Start the switched-on tracks together, from a place in the recording (seconds). */
  #play(tracks, rate, from) {
    this.#stop();
    const ctx = this.#ctx, asked = ctx.currentTime, buffers = tracks.map((k) => this.#buffer(k, rate));
    const at = ctx.currentTime + 0.03, pos = from + (at - asked) * rate, gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(1, at + 0.01);
    gain.connect(ctx.destination);
    const sources = buffers.map((buffer) => {
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.connect(gain);
      s.start(at, Math.max(0, pos / rate));
      return s;
    });
    this.#run = { key: `${tracks} ${rate}`, gain, sources, at, pos, bend: 1, off: 0, seen: 0, lost: null };
  }

  /** Give the player the recording's own timing. */
  #bend(midi) {
    const map = tempoMap(this.getSheet()), { TempoChangeEvent } = alphaTab.midi;
    if (!map.length) return;
    const tempos = map.map(({ tick, bpm }) => { const e = new TempoChangeEvent(tick, 0); e.beatsPerMinute = bpm; return e; });
    const track = midi.tracks[0], others = track.events.filter((e) => !(e instanceof TempoChangeEvent));
    track.events.length = 0;
    for (const e of [...tempos, ...others].sort((a, b) => a.tick - b.tick)) track.events.push(e);
  }

  #follow({ currentTick, isSeek }) {
    const ctx = this.#ctx, tracks = this.#song;
    if (!ctx || !this.playing || !tracks.length) return;
    if (ctx.state !== 'running') { ctx.resume().catch(() => {}); return; } // its clock stands still, so there is nothing to line up with
    const want = timeAt(this.getSheet(), currentTick), rate = +(this.api.playbackSpeed * pace(this.getSheet())).toFixed(4);
    if (want === null || want < 0 || want >= this.source.mix[0].length / RATE) { this.#stop(); return; }
    const aim = want + LAG * rate, run = this.#run, now = ctx.currentTime;
    if (isSeek || run?.key !== `${tracks} ${rate}`) { this.#play(tracks, rate, aim); return; }
    if (now < run.at) return;
    run.pos += (now - run.at) * rate * run.bend;
    run.at = now;
    const off = run.pos - aim;
    if (Math.abs(off) > 0.25) { // far off for a moment is only a late report from a busy page
      run.lost ??= now;
      if (now - run.lost > 0.4) this.#play(tracks, rate, aim);
      return;
    }
    run.lost = null;
    // the reported position comes in steps, so only its average says how far off the recording is
    run.off += (off - run.off) / Math.min(++run.seen, 12);
    if (run.seen >= 6 && Math.abs(run.off) > 0.08) { this.#play(tracks, rate, aim); return; }
    // too small a change of speed to hear as a change of pitch
    run.bend = run.seen < 6 || Math.abs(run.off) < 0.004 ? 1 : 1 - Math.max(-0.006, Math.min(0.006, run.off * 0.3));
    for (const s of run.sources) s.playbackRate.value = run.bend;
  }
}
