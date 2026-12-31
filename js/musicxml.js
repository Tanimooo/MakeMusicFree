// Writes a sheet as MusicXML, which MuseScore, Sibelius, Finale and Dorico can open.
import { parseChord } from './chords.js';
import { BEAT, TUNINGS, bendOf, firstFret, leadsTo, pieces, restPieces, shapeOf, shownVoices } from './score.js';

const VALUE = { 48: ['whole'], 36: ['half', 1], 24: ['half'], 12: ['quarter'], 9: ['eighth', 1], 6: ['eighth'], 3: ['16th'], 8: ['quarter', 0, 1], 4: ['eighth', 0, 1] };
const FIFTHS = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1 };
const KIND = {
  '': 'major', m: 'minor', 7: 'dominant', m7: 'minor-seventh', maj7: 'major-seventh', sus4: 'suspended-fourth', sus2: 'suspended-second', 6: 'major-sixth', m6: 'minor-sixth',
  9: 'dominant-ninth', m9: 'minor-ninth', maj9: 'major-ninth', add9: 'major', '7sus4': 'suspended-fourth', dim: 'diminished', dim7: 'diminished-seventh', m7b5: 'half-diminished', aug: 'augmented', 5: 'power',
};
const ADDED = { add9: 9, '7sus4': 7 }; // notes on top of what KIND says
const KIT = { 35: ['Kick', 'F', 4], 38: ['Snare', 'C', 5], 47: ['Tom', 'D', 5], 42: ['Hi-hat', 'G', 5, 'x'], 49: ['Crash', 'A', 5, 'x'], 46: ['Open hi-hat', 'G', 5, 'circle-x'], 51: ['Ride', 'F', 5, 'x'], 48: ['High tom', 'E', 5], 43: ['Floor tom', 'A', 4] };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function pitchXml(p, fifths) {
  const name = (fifths < 0 ? ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] : ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'])[p % 12];
  const alter = name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0;
  return `<pitch><step>${name[0]}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${Math.floor(p / 12) - 1}</octave></pitch>`;
}

/** view: the same as for writeSheet */
export function toMusicXml(sheet, view = 'full') {
  const { instrument, bars, perBar } = sheet, barTicks = perBar * BEAT;
  const fifths = FIFTHS[sheet.key?.signature] ?? 0;
  const tune = TUNINGS[sheet.tuning], strings = tune.strings.map((p) => p + sheet.capo);
  const voices = shownVoices(sheet, view);
  // guitar gets notation and tab, piano gets two hands, drums one staff
  const staves = instrument === 'guitar' ? [voices[0], voices[0]] : voices;
  const measures = Array.from({ length: bars }, () => staves.map(() => []));

  staves.forEach((events, staff) => {
    const tab = instrument === 'guitar' && staff === 1;
    const chords = staff ? [] : sheet.chords.filter((c) => c.name);
    let at = 0;
    const put = (t, len, ev, at = -1) => {
      const list = ev ? pieces(t, len, sheet) : restPieces(t, len, sheet, chords);
      list.forEach((p, i) => {
        const out = measures[Math.floor(p.t / barTicks)][staff], [type, dot, triplet] = VALUE[p.take];
        while (chords.length && chords[0].t <= p.t) {
          const c = chords.shift(), q = parseChord(c.name);
          if (!q) { out.push(`<direction placement="above"><direction-type><words>${esc(c.name)}</words></direction-type></direction>`); continue; }
          const f = instrument === 'guitar' ? shapeOf(sheet, c.name) : null;
          const base = f ? firstFret(f) : 1;
          const frame = f ? `<frame><frame-strings>6</frame-strings><frame-frets>${Math.max(4, Math.max(...f) - base + 1)}</frame-frets>${base > 1 ? `<first-fret>${base}</first-fret>` : ''}${f.map((v, s) => (v === null ? '' : `<frame-note><string>${6 - s}</string><fret>${v}</fret></frame-note>`)).join('')}</frame>` : '';
          const [, root, text, low] = /^(.[#b]?)(.*?)(?:\/(.*))?$/.exec(c.name);
          const step = (tag, n) => `<${tag}><${tag}-step>${n[0]}</${tag}-step>${n[1] ? `<${tag}-alter>${n[1] === '#' ? 1 : -1}</${tag}-alter>` : ''}</${tag}>`;
          const added = ADDED[q.type] ? `<degree><degree-value>${ADDED[q.type]}</degree-value><degree-alter>0</degree-alter><degree-type>add</degree-type></degree>` : '';
          out.push(`<harmony>${step('root', root)}<kind text="${esc(text)}">${KIND[q.type]}</kind>${low ? step('bass', low) : ''}${added}${frame}</harmony>`);
        }
        const beatAt = p.t % BEAT; // a triplet always fills one beat
        const bracket = triplet ? `${beatAt === 0 ? '<tuplet type="start"/>' : ''}${beatAt + p.take === BEAT ? '<tuplet type="stop"/>' : ''}` : '';
        const tail = (extra) => `<voice>${staff + 1}</voice><type>${type}</type>${dot ? '<dot/>' : ''}${triplet ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : ''}${extra}${staves.length > 1 ? `<staff>${staff + 1}</staff>` : ''}`;
        if (!ev) { out.push(`<note><rest/><duration>${p.take}</duration>${tail('')}${bracket ? `<notations>${bracket}</notations>` : ''}</note>`); return; }
        const stop = i > 0 && instrument !== 'drums', start = i < list.length - 1 && instrument !== 'drums';
        ev.n.forEach((n, k) => {
          const kit = KIT[n.p], midi = n.p ?? strings[n.s] + n.f;
          const what = instrument === 'drums' ? `<unpitched><display-step>${kit[1]}</display-step><display-octave>${kit[2]}</display-octave></unpitched>` : pitchXml(midi, fifths);
          // hammer-ons, pull-offs and slides, from the end of one note to the start of the next on its string
          const joined = (type, x, up) => {
            const num = `type="${type}" number="${6 - n.s}"`, name = up ? 'hammer-on' : 'pull-off';
            return x === 's' ? { mark: `<slide ${num} line-type="solid"/>`, how: '' } : { mark: `<slur ${num}/>`, how: `<${name} ${num}>${type === 'start' ? (up ? 'H' : 'P') : ''}</${name}>` };
          };
          const before = !i && at > 0 && events[at - 1].n.find((o) => leadsTo(events, at - 1, o) === n), after = i === list.length - 1 && at >= 0 && leadsTo(events, at, n);
          const joins = [before && joined('stop', before.x, n.f > before.f), after && joined('start', n.x, after.f > n.f)].filter(Boolean);
          const bent = !i && instrument === 'guitar' && bendOf(n);
          const bends = bent ? `<bend><bend-alter>${bent[0]}</bend-alter></bend>${bent[1] ? `<bend><bend-alter>-${bent[0]}</bend-alter><release/></bend>` : ''}` : '';
          const marks = [stop && '<tied type="stop"/>', start && '<tied type="start"/>', !k && bracket, ...joins.map((j) => j.mark), tab && `<technical><string>${6 - n.s}</string><fret>${n.f}</fret>${joins.map((j) => j.how).join('')}${bends}</technical>`].filter(Boolean).join('');
          out.push(`<note>${k ? '<chord/>' : ''}${what}<duration>${p.take}</duration>${stop ? '<tie type="stop"/>' : ''}${start ? '<tie type="start"/>' : ''}${instrument === 'drums' ? `<instrument id="P1-I${n.p}"/>` : ''}${tail(kit?.[3] ? `<notehead>${kit[3]}</notehead>` : '')}${marks ? `<notations>${marks}</notations>` : ''}</note>`);
        });
      });
    };
    for (const ev of events) {
      if (!ev.n.length || ev.t >= bars * barTicks) continue;
      if (ev.t > at) put(at, ev.t - at, null);
      const end = Math.min(ev.t + ev.d, bars * barTicks);
      put(ev.t, end - ev.t, ev, events.indexOf(ev));
      at = end;
    }
    if (at < bars * barTicks) put(at, bars * barTicks - at, null);
  });

  const clefs = {
    guitar: '<clef number="1"><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef><clef number="2"><sign>TAB</sign><line>5</line></clef>'
      + `<staff-details number="2"><staff-lines>6</staff-lines>${tune.strings.map((p, i) => `<staff-tuning line="${i + 1}">${pitchXml(p, 0).replace(/<\/?pitch>/g, '').replace(/<(\/?)(step|alter|octave)>/g, '<$1tuning-$2>')}</staff-tuning>`).join('')}${sheet.capo ? `<capo>${sheet.capo}</capo>` : ''}</staff-details>`,
    piano: '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>',
    drums: '<clef><sign>percussion</sign></clef>',
  }[instrument];
  const name = { guitar: 'Guitar', piano: 'Piano', drums: 'Drums' }[instrument];
  const parts = instrument === 'drums'
    ? Object.entries(KIT).map(([p, k]) => `<score-instrument id="P1-I${p}"><instrument-name>${k[0]}</instrument-name></score-instrument>`).join('')
      + Object.keys(KIT).map((p) => `<midi-instrument id="P1-I${p}"><midi-channel>10</midi-channel><midi-unpitched>${+p + 1}</midi-unpitched></midi-instrument>`).join('') : '';
  const body = measures.map((m, i) => `<measure number="${i + 1}">${i ? '' : `<attributes><divisions>${BEAT}</divisions><key><fifths>${fifths}</fifths></key><time><beats>${perBar}</beats><beat-type>4</beat-type></time>${staves.length > 1 ? `<staves>${staves.length}</staves>` : ''}${clefs}</attributes><direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${sheet.tempo}</per-minute></metronome></direction-type><sound tempo="${sheet.tempo}"/></direction>`}${m.map((s) => s.join('')).join(`<backup><duration>${barTicks}</duration></backup>`)}</measure>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0"><work><work-title>${esc(sheet.title)}</work-title></work><identification><encoding><software>TrainTanmay Music</software></encoding></identification>
<part-list><score-part id="P1"><part-name>${name}</part-name>${parts}</score-part></part-list>
<part id="P1">
${body}
</part></score-partwise>
`;
}
