// The mixer: plays the original recording and the separated stem in step with the score's own playback.
// The score player leads. Its tempo is bent to follow the recording's beats, so the recording can run at its natural
// speed, and small drifts are pulled back in without a jump.

const RATE = 44100, TICKS = 960; // alphaTab's ticks to a beat
/**
 * How late the recording comes out if it is lined up with the player's reported position, in seconds of the recording.
 * Measured in Chromium by recording both outputs, at speeds from 50% to 130%.
 */
const lag = (rate) => rate * (0.062 - 0.08 * (1 - rate));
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

/** One WAV file with every channel side by side, so the tracks can never slip against each other. */
export function toWav(channels) {
  const n = channels[0].length, c = channels.length, head = new DataView(new ArrayBuffer(68)), data = new Int16Array(n * c);
  const text = (at, s) => [...s].forEach((ch, i) => head.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); head.setUint32(4, 60 + data.byteLength, true); text(8, 'WAVEfmt ');
  head.setUint32(16, 40, true); head.setUint16(20, 0xfffe, true); head.setUint16(22, c, true);
  head.setUint32(24, RATE, true); head.setUint32(28, RATE * c * 2, true); head.setUint16(32, c * 2, true); head.setUint16(34, 16, true);
  head.setUint16(36, 22, true); head.setUint16(38, 16, true); head.setUint32(40, c === 4 ? 0x33 : 3, true);
  [1, 0x100000, 0xaa000080, 0x719b3800].forEach((v, i) => head.setUint32(44 + i * 4, v, true)); // "plain samples"
  text(60, 'data'); head.setUint32(64, data.byteLength, true);
  channels.forEach((ch, k) => { for (let i = 0, o = k; i < n; i++, o += c) data[o] = Math.max(-1, Math.min(1, ch[i])) * 32767; });
  return new Blob([head, data], { type: 'audio/wav' });
}

/** api: alphaTab. getSheet(): the sheet being played. */
export class Mixer {
  tracks = { original: { on: false, solo: false }, stem: { on: false, solo: false }, synth: { on: true, solo: false } };
  source = null; // { mix, stem }
  playing = false;
  #media = null; #ctx = null; #gains = {}; #moved = 0;

  constructor(getSheet) { this.getSheet = getSheet; }

  attach(api) {
    this.api = api;
    api.midiLoad.on((midi) => this.#bend(midi));
    api.playerPositionChanged.on((e) => this.#follow(e));
    api.playerStateChanged.on((e) => { this.playing = e.state === 1; if (!this.playing) this.#media?.pause(); this.apply(); });
  }

  /** source: { mix: [left, right], stem: [left, right] or null }, or null when there is only a sheet. */
  load(source) {
    if (source?.mix === this.source?.mix && source?.stem === this.source?.stem) return;
    if (this.#media) { this.#media.pause(); URL.revokeObjectURL(this.#media.src); this.#media.removeAttribute('src'); this.#media = null; }
    this.#ctx?.close();
    this.#ctx = null; this.#gains = {};
    this.source = source;
    this.apply();
  }

  get available() { return { original: !!this.source, stem: !!this.source?.stem, synth: true }; }
  get sounding() { return audible(this.tracks, this.available); }

  /** Call from a click just before playback starts, because browsers only allow sound after one. */
  start() { this.playing = true; this.apply(); }

  /** Bring the volumes in line with the switches. */
  apply() {
    const now = this.sounding, song = now.some((k) => k !== 'synth');
    // a muted synth still has to sound the notes you click on while nothing is playing
    if (this.api) this.api.masterVolume = now.includes('synth') || !this.playing ? 1 : 0;
    if (song && this.playing && !this.#media) this.#open();
    if (this.playing) this.#ctx?.resume();
    for (const [k, gain] of Object.entries(this.#gains)) gain.gain.setTargetAtTime(now.includes(k) ? 1 : 0, this.#ctx.currentTime, 0.01);
    if (!song) this.#media?.pause();
  }

  #open() {
    const { mix, stem } = this.source, ctx = new AudioContext();
    const media = new Audio(URL.createObjectURL(toWav(stem ? [...mix, ...stem] : mix)));
    media.preservesPitch = true;
    const split = ctx.createChannelSplitter(4);
    ctx.createMediaElementSource(media).connect(split);
    (stem ? ['original', 'stem'] : ['original']).forEach((k, i) => {
      const gain = ctx.createGain(), pair = ctx.createChannelMerger(2);
      gain.gain.value = 0;
      split.connect(pair, i * 2, 0); split.connect(pair, i * 2 + 1, 1);
      pair.connect(gain).connect(ctx.destination);
      this.#gains[k] = gain;
    });
    this.#media = media; this.#ctx = ctx;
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

  #follow({ currentTick }) {
    const media = this.#media;
    if (!media || !this.playing || !this.sounding.some((k) => k !== 'synth')) return;
    const want = timeAt(this.getSheet(), currentTick), rate = this.api.playbackSpeed * pace(this.getSheet());
    if (want === null || want < 0 || want >= this.source.mix[0].length / RATE) { media.pause(); return; }
    const aim = want + lag(rate), off = media.currentTime - aim, now = performance.now();
    if (media.paused || (Math.abs(off) > 0.12 && now - this.#moved > 400)) {
      this.#moved = now;
      media.currentTime = aim;
      media.playbackRate = rate;
      media.play().catch(() => {});
    } else media.playbackRate = rate * (Math.abs(off) < 0.015 ? 1 : 1 - Math.max(-0.04, Math.min(0.04, off * 0.8)));
  }
}
