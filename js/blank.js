// Sheets written by hand: starting one from nothing, and changing its key, beats, tuning and so on afterwards.
import { BEAT, KEYS, TUNINGS } from './score.js';

const BARS = 4; // to start with; more appear as someone writes past the end
const USUAL = { 'Db minor': 'C# minor', 'Ab minor': 'G# minor' }; // what people call these
/** Every key a sheet can be in: { name, signature } */
export const ALL_KEYS = ['major', 'minor'].flatMap((mode) => KEYS.map((k, i) => ({ name: USUAL[`${k} ${mode}`] ?? `${k} ${mode}`, signature: KEYS[(i + (mode === 'minor' ? 3 : 0)) % 12] })));

const within = (v, low, high, usual) => (Number.isFinite(+v) && +v ? Math.max(low, Math.min(high, Math.round(+v))) : usual);

/** settings: { title, tempo, perBar, key (its name), tuning, capo }, as they come out of a form. */
function settle(instrument, { title = '', tempo, perBar, key, tuning, capo }) {
  const guitar = instrument === 'guitar';
  return {
    title: title.replace(/\s+/g, ' ').trim().slice(0, 120), tempo: within(tempo, 30, 300, 100), perBar: within(perBar, 2, 7, 4),
    key: instrument === 'drums' ? null : ALL_KEYS.find((k) => k.name === key) ?? ALL_KEYS[0],
    tuning: guitar && Object.hasOwn(TUNINGS, tuning) ? tuning : 'standard', capo: guitar ? within(capo, 0, 12, 0) : 0,
  };
}

export function blankSheet(instrument, settings = {}) {
  return {
    instrument, ...settle(instrument, settings), bars: BARS, guessedBeats: false, triplets: [], sync: null, loud: null,
    chords: [], shapes: {}, strum: null, lyrics: [], voices: instrument === 'piano' ? [[], []] : [[]],
  };
}

/** Change the page someone is writing on. The notes stay where they are in time, so other bar lines only fall in other places. */
export function setUp(sheet, settings) {
  const next = settle(sheet.instrument, settings);
  if (next.perBar !== sheet.perBar) {
    sheet.bars = Math.ceil((sheet.bars * sheet.perBar) / next.perBar);
    sheet.strum = null; // made for the old bars
  }
  Object.assign(sheet, next);
}

