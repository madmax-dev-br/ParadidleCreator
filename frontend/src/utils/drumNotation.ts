import { CanonicalDrumId, DifficultyName, DrumHit, SongMetadata } from '../types/paradiddle';
import { filterDifficultyShared } from './browserEngine';

export type DrumNoteheadType = 'normal' | 'x' | 'x-open' | 'x-circle' | 'diamond';
export type DrumVoice = 'hands' | 'feet';

export interface DrumStaffSpec {
  id: CanonicalDrumId;
  label: string;
  shortLabel: string;
  /**
   * Vertical position in half-spaces on a 5-line percussion staff:
   *  -3 = space above ledger (B5)
   *  -2 = first ledger line above staff (A5)
   *  -1 = space above top line (G5)
   *   0 = top line (F5)
   *   1 = 4th space (E5)
   *   2 = 4th line (D5)
   *   3 = 3rd space (C5)
   *   4 = 3rd line (B4)
   *   5 = 2nd space (A4)
   *   6 = 2nd line (G4)
   *   7 = 1st space (F4)
   *   8 = bottom line (E4)
   */
  staffPos: number;
  notehead: DrumNoteheadType;
  voice: DrumVoice;
  ledgerAbove?: boolean;
  /** MusicXML unpitched display-step / display-octave + GM percussion MIDI note */
  xmlStep: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
  xmlOctave: number;
  midiNote: number;
  color: string;
}

/**
 * Percussive Arts Society (PAS) / Modern Drummer standard 5-line drum notation mapping.
 */
export const DRUM_STAFF_SPEC: Record<CanonicalDrumId, DrumStaffSpec> = {
  crash17: {
    id: 'crash17',
    label: 'Crash 17" (Dir)',
    shortLabel: 'CR2',
    staffPos: -3,
    notehead: 'x-circle',
    voice: 'hands',
    ledgerAbove: true,
    xmlStep: 'B',
    xmlOctave: 5,
    midiNote: 57,
    color: '#f59e0b',
  },
  crash15: {
    id: 'crash15',
    label: 'Crash 15" (Esq)',
    shortLabel: 'CR1',
    staffPos: -2,
    notehead: 'x-circle',
    voice: 'hands',
    ledgerAbove: true,
    xmlStep: 'A',
    xmlOctave: 5,
    midiNote: 49,
    color: '#eab308',
  },
  hihat_open: {
    id: 'hihat_open',
    label: 'Chimbal Aberto',
    shortLabel: 'HHO',
    staffPos: -1,
    notehead: 'x-open',
    voice: 'hands',
    xmlStep: 'G',
    xmlOctave: 5,
    midiNote: 46,
    color: '#22d3ee',
  },
  hihat: {
    id: 'hihat',
    label: 'Chimbal Fechado',
    shortLabel: 'HH',
    staffPos: -1,
    notehead: 'x',
    voice: 'hands',
    xmlStep: 'G',
    xmlOctave: 5,
    midiNote: 42,
    color: '#38bdf8',
  },
  ride20: {
    id: 'ride20',
    label: 'Ride 20" (Cúpula)',
    shortLabel: 'RD2',
    staffPos: 0,
    notehead: 'diamond',
    voice: 'hands',
    xmlStep: 'F',
    xmlOctave: 5,
    midiNote: 59,
    color: '#ec4899',
  },
  ride17: {
    id: 'ride17',
    label: 'Ride 17" (Condução)',
    shortLabel: 'RD1',
    staffPos: 0,
    notehead: 'x',
    voice: 'hands',
    xmlStep: 'F',
    xmlOctave: 5,
    midiNote: 51,
    color: '#14b8a6',
  },
  tom1: {
    id: 'tom1',
    label: 'Tom 1 (Agudo)',
    shortLabel: 'TM1',
    staffPos: 1,
    notehead: 'normal',
    voice: 'hands',
    xmlStep: 'E',
    xmlOctave: 5,
    midiNote: 48,
    color: '#a855f7',
  },
  tom2: {
    id: 'tom2',
    label: 'Tom 2 (Médio)',
    shortLabel: 'TM2',
    staffPos: 2,
    notehead: 'normal',
    voice: 'hands',
    xmlStep: 'D',
    xmlOctave: 5,
    midiNote: 47,
    color: '#3b82f6',
  },
  snare: {
    id: 'snare',
    label: 'Caixa (Snare)',
    shortLabel: 'SNR',
    staffPos: 3,
    notehead: 'normal',
    voice: 'hands',
    xmlStep: 'C',
    xmlOctave: 5,
    midiNote: 38,
    color: '#ef4444',
  },
  floortom: {
    id: 'floortom',
    label: 'Surdo (Floor Tom)',
    shortLabel: 'FLT',
    staffPos: 5,
    notehead: 'normal',
    voice: 'hands',
    xmlStep: 'A',
    xmlOctave: 4,
    midiNote: 43,
    color: '#10b981',
  },
  kick: {
    id: 'kick',
    label: 'Bumbo (Kick)',
    shortLabel: 'KCK',
    staffPos: 7,
    notehead: 'normal',
    voice: 'feet',
    xmlStep: 'F',
    xmlOctave: 4,
    midiNote: 36,
    color: '#f97316',
  },
};

export const LEGEND_ORDER: CanonicalDrumId[] = [
  'crash15',
  'hihat',
  'hihat_open',
  'ride17',
  'ride20',
  'tom1',
  'tom2',
  'snare',
  'floortom',
  'kick',
];

export interface SheetNoteItem {
  id: string;
  time: number;
  instrument: CanonicalDrumId;
  velocity: number;
  spec: DrumStaffSpec;
  isGhost: boolean;
  isAccent: boolean;
}

export interface SheetChordSlot {
  /** 0..15 within measure */
  slot: number;
  /** 0..3 within beat */
  subSlot: number;
  /** Quantized duration in 16th-note ticks (1, 2, 3, or 4) */
  durationSlots: number;
  notes: SheetNoteItem[];
}

export interface SheetRestSlot {
  /** 0..3 within beat */
  subSlot: number;
  /** 1 = 16th rest, 2 = 8th rest, 4 = quarter rest */
  durationSlots: 1 | 2 | 4;
}

export interface SheetBeat {
  beatIndex: number; // 0..3
  hands: SheetChordSlot[];
  handsRests: SheetRestSlot[];
  feet: SheetChordSlot[];
}

export interface SheetMeasure {
  index: number; // 0-based
  number: number; // 1-based display bar number
  startTime: number;
  endTime: number;
  beats: [SheetBeat, SheetBeat, SheetBeat, SheetBeat];
  noteCount: number;
}

export interface DrumSheetData {
  bpm: number;
  barDuration: number;
  slotDuration: number;
  totalDuration: number;
  measures: SheetMeasure[];
  totalNotes: number;
}

function splitBeatSlots(
  voiceMap: Map<number, SheetNoteItem[]>,
  beatStartSlot: number,
): { chords: SheetChordSlot[]; rests: SheetRestSlot[] } {
  const activeSubSlots: number[] = [];
  for (let sub = 0; sub < 4; sub++) {
    const items = voiceMap.get(beatStartSlot + sub);
    if (items && items.length > 0) activeSubSlots.push(sub);
  }

  if (activeSubSlots.length === 0) {
    return {
      chords: [],
      rests: [{ subSlot: 0, durationSlots: 4 }],
    };
  }

  const rests: SheetRestSlot[] = [];
  const firstSub = activeSubSlots[0];
  if (firstSub === 1) {
    rests.push({ subSlot: 0, durationSlots: 1 });
  } else if (firstSub === 2) {
    rests.push({ subSlot: 0, durationSlots: 2 });
  } else if (firstSub === 3) {
    rests.push({ subSlot: 0, durationSlots: 2 });
    rests.push({ subSlot: 2, durationSlots: 1 });
  }

  const chords: SheetChordSlot[] = [];
  for (let i = 0; i < activeSubSlots.length; i++) {
    const sub = activeSubSlots[i];
    const nextSub = i + 1 < activeSubSlots.length ? activeSubSlots[i + 1] : 4;
    const durationSlots = Math.max(1, nextSub - sub);
    const notes = [...(voiceMap.get(beatStartSlot + sub) || [])].sort(
      (a, b) => a.spec.staffPos - b.spec.staffPos,
    );
    chords.push({
      slot: beatStartSlot + sub,
      subSlot: sub,
      durationSlots,
      notes,
    });
  }

  return { chords, rests };
}

/**
 * Quantizes drum events onto standard 4/4 measures (16 sixteenth-note slots per measure)
 * with separated Hands (stems up) and Feet/Kick (stems down) voices.
 */
export function buildDrumSheet(
  events: DrumHit[],
  bpm: number,
  duration: number,
): DrumSheetData {
  const safeBpm = Math.max(40, Math.min(260, Number(bpm) || 120));
  const beatDuration = 60 / safeBpm;
  const barDuration = beatDuration * 4;
  const slotDuration = beatDuration / 4;

  const maxEventTime = events.reduce((acc, ev) => Math.max(acc, ev.time || 0), 0);
  const effectiveDur = Math.max(barDuration * 2, duration || 0, maxEventTime + beatDuration);
  const measureCount = Math.max(2, Math.min(400, Math.ceil(effectiveDur / barDuration)));

  // Group events into measures -> slot (0..15) -> deduplicated by instrument
  const measureBuckets: Array<{
    hands: Map<number, Map<CanonicalDrumId, SheetNoteItem>>;
    feet: Map<number, Map<CanonicalDrumId, SheetNoteItem>>;
  }> = Array.from({ length: measureCount }, () => ({
    hands: new Map(),
    feet: new Map(),
  }));

  let totalNotes = 0;

  for (const ev of events) {
    const spec = DRUM_STAFF_SPEC[ev.instrument];
    if (!spec) continue;
    const globalSlot = Math.max(0, Math.round((ev.time || 0) / slotDuration));
    const mIdx = Math.floor(globalSlot / 16);
    if (mIdx >= measureCount) continue;
    const slot = globalSlot % 16;

    const bucket = measureBuckets[mIdx];
    const targetMap = spec.voice === 'feet' ? bucket.feet : bucket.hands;
    let slotInstMap = targetMap.get(slot);
    if (!slotInstMap) {
      slotInstMap = new Map();
      targetMap.set(slot, slotInstMap);
    }

    const existing = slotInstMap.get(ev.instrument);
    const vel = Math.max(1, Math.min(127, Math.round(ev.velocity || 100)));
    if (!existing || vel > existing.velocity) {
      if (!existing) totalNotes++;
      slotInstMap.set(ev.instrument, {
        id: ev.id,
        time: ev.time,
        instrument: ev.instrument,
        velocity: vel,
        spec,
        isGhost: ev.instrument === 'snare' && vel <= 58,
        isAccent: vel >= 116 && (ev.instrument === 'snare' || ev.instrument === 'crash15' || ev.instrument === 'crash17'),
      });
    }
  }

  const measures: SheetMeasure[] = [];

  for (let m = 0; m < measureCount; m++) {
    const bucket = measureBuckets[m];
    const handsFlat = new Map<number, SheetNoteItem[]>();
    const feetFlat = new Map<number, SheetNoteItem[]>();

    let mNoteCount = 0;
    bucket.hands.forEach((instMap, slot) => {
      const arr = Array.from(instMap.values());
      mNoteCount += arr.length;
      handsFlat.set(slot, arr);
    });
    bucket.feet.forEach((instMap, slot) => {
      const arr = Array.from(instMap.values());
      mNoteCount += arr.length;
      feetFlat.set(slot, arr);
    });

    const beats: SheetBeat[] = [];
    for (let b = 0; b < 4; b++) {
      const beatStart = b * 4;
      const h = splitBeatSlots(handsFlat, beatStart);
      const f = splitBeatSlots(feetFlat, beatStart);
      beats.push({
        beatIndex: b,
        hands: h.chords,
        handsRests: h.rests,
        feet: f.chords,
      });
    }

    measures.push({
      index: m,
      number: m + 1,
      startTime: m * barDuration,
      endTime: (m + 1) * barDuration,
      beats: beats as [SheetBeat, SheetBeat, SheetBeat, SheetBeat],
      noteCount: mNoteCount,
    });
  }

  return {
    bpm: safeBpm,
    barDuration,
    slotDuration,
    totalDuration: measureCount * barDuration,
    measures,
    totalNotes,
  };
}

/**
 * Maps a click's vertical staffPos back to the nearest canonical drum piece for quick note placement.
 */
export function staffPosToInstrument(staffPos: number): CanonicalDrumId {
  if (staffPos <= -2) return 'crash15';
  if (staffPos === -1) return 'hihat';
  if (staffPos === 0) return 'ride17';
  if (staffPos === 1) return 'tom1';
  if (staffPos === 2) return 'tom2';
  if (staffPos === 3 || staffPos === 4) return 'snare';
  if (staffPos === 5 || staffPos === 6) return 'floortom';
  return 'kick';
}

function escapeXml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlNoteType(dur: number): { type: string; dot: boolean } {
  if (dur >= 4) return { type: 'quarter', dot: false };
  if (dur === 3) return { type: 'eighth', dot: true };
  if (dur === 2) return { type: 'eighth', dot: false };
  return { type: '16th', dot: false };
}

/**
 * Generates an official MusicXML 4.0 unpitched percussion score (.musicxml)
 * compatible with MuseScore, Guitar Pro, Finale, Sibelius, and Soundslice.
 */
export function buildDrumMusicXml(
  metadata: SongMetadata,
  events: DrumHit[],
  difficulty: DifficultyName,
): string {
  const filtered = filterDifficultyShared(events, difficulty);
  const sheet = buildDrumSheet(filtered, metadata.bpm, metadata.length);

  const instList = Object.values(DRUM_STAFF_SPEC);
  const scoreInstrumentsXml = instList
    .map(
      (s) =>
        `      <score-instrument id="P1-${s.id}"><instrument-name>${escapeXml(s.label)}</instrument-name></score-instrument>`,
    )
    .join('\n');
  const midiInstrumentsXml = instList
    .map(
      (s) =>
        `      <midi-instrument id="P1-${s.id}"><midi-channel>10</midi-channel><midi-program>1</midi-program><midi-unpitched>${s.midiNote}</midi-unpitched></midi-instrument>`,
    )
    .join('\n');

  const renderVoiceBeatXml = (
    chords: SheetChordSlot[],
    rests: SheetRestSlot[],
    voiceNum: 1 | 2,
    stemDir: 'up' | 'down',
  ): string => {
    const out: string[] = [];

    for (const r of rests) {
      const { type } = xmlNoteType(r.durationSlots);
      out.push(
        `        <note><rest/><duration>${r.durationSlots}</duration><voice>${voiceNum}</voice><type>${type}</type></note>`,
      );
    }

    const beamableCount = chords.filter((c) => c.durationSlots < 4).length;

    chords.forEach((chord, idx) => {
      const { type, dot } = xmlNoteType(chord.durationSlots);
      const isBeamed = beamableCount >= 2 && chord.durationSlots < 4;
      const beam1 = isBeamed
        ? idx === 0
          ? 'begin'
          : idx === chords.length - 1
            ? 'end'
            : 'continue'
        : null;

      chord.notes.forEach((note, nIdx) => {
        const isChordTone = nIdx > 0;
        const nhTag =
          note.spec.notehead === 'x' || note.spec.notehead === 'x-open'
            ? '<notehead>x</notehead>'
            : note.spec.notehead === 'x-circle'
              ? '<notehead>circle-x</notehead>'
              : note.spec.notehead === 'diamond'
                ? '<notehead>diamond</notehead>'
                : note.isGhost
                  ? '<notehead parentheses="yes">normal</notehead>'
                  : '';

        const notations: string[] = [];
        if (note.spec.notehead === 'x-open') {
          notations.push('<technical><open-string/></technical>');
        }
        if (note.isAccent) {
          notations.push('<articulations><accent/></articulations>');
        }

        out.push(
          `        <note>${isChordTone ? '<chord/>' : ''}` +
            `<unpitched><display-step>${note.spec.xmlStep}</display-step><display-octave>${note.spec.xmlOctave}</display-octave></unpitched>` +
            `<duration>${chord.durationSlots}</duration>` +
            `<instrument id="P1-${note.instrument}"/>` +
            `<voice>${voiceNum}</voice>` +
            `<type>${type}</type>${dot ? '<dot/>' : ''}` +
            `<stem>${stemDir}</stem>${nhTag}` +
            `${!isChordTone && beam1 ? `<beam number="1">${beam1}</beam>` : ''}` +
            `${notations.length > 0 ? `<notations>${notations.join('')}</notations>` : ''}` +
            `</note>`,
        );
      });
    });

    return out.join('\n');
  };

  const measuresXml = sheet.measures
    .map((m, idx) => {
      const attrs =
        idx === 0
          ? `      <attributes>
        <divisions>4</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>percussion</sign><line>2</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(sheet.bpm)}</per-minute></metronome></direction-type>
        <sound tempo="${Math.round(sheet.bpm)}"/>
      </direction>\n`
          : '';

      const handsXml = m.beats
        .map((b) => renderVoiceBeatXml(b.hands, b.handsRests, 1, 'up'))
        .join('\n');

      const hasFeet = m.beats.some((b) => b.feet.length > 0);
      const feetXml = hasFeet
        ? `      <backup><duration>16</duration></backup>\n` +
          m.beats
            .map((b) => {
              const fRests: SheetRestSlot[] =
                b.feet.length === 0
                  ? [{ subSlot: 0, durationSlots: 4 }]
                  : b.feet[0].subSlot === 1
                    ? [{ subSlot: 0, durationSlots: 1 }]
                    : b.feet[0].subSlot === 2
                      ? [{ subSlot: 0, durationSlots: 2 }]
                      : b.feet[0].subSlot === 3
                        ? [
                            { subSlot: 0, durationSlots: 2 },
                            { subSlot: 2, durationSlots: 1 },
                          ]
                        : [];
              return renderVoiceBeatXml(b.feet, fRests, 2, 'down');
            })
            .join('\n')
        : '';

      const barline =
        idx === sheet.measures.length - 1
          ? `\n      <barline location="right"><bar-style>light-heavy</bar-style></barline>`
          : '';

      return `    <measure number="${m.number}">\n${attrs}${handsXml}${feetXml ? '\n' + feetXml : ''}${barline}\n    </measure>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work>
    <work-title>${escapeXml(metadata.title || 'Paradiddle Song')} (${difficulty})</work-title>
  </work>
  <identification>
    <creator type="composer">${escapeXml(metadata.artist || 'Unknown Artist')}</creator>
    <encoding>
      <software>Paradiddle Studio</software>
    </encoding>
  </identification>
  <part-list>
    <score-part id="P1">
      <part-name>Bateria</part-name>
      <part-abbreviation>Bat.</part-abbreviation>
${scoreInstrumentsXml}
${midiInstrumentsXml}
    </score-part>
  </part-list>
  <part id="P1">
${measuresXml}
  </part>
</score-partwise>
`;
}
