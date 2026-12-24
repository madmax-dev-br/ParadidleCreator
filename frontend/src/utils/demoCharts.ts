import { CanonicalDrumId, DrumHit, ProjectData } from '../types/paradiddle';
import { DEFAULT_TRANSCRIPTION_OPTIONS } from './drumKitConfig';

function makeHit(time: number, instrument: CanonicalDrumId, velocity = 104): DrumHit {
  return {
    id: `demo_${instrument}_${Math.round(time * 10000)}_${Math.random().toString(36).slice(2, 6)}`,
    time: Number(time.toFixed(4)),
    instrument,
    velocity,
    loc: 0,
    confidence: 1.0,
  };
}

function buildRockAnthem(): ProjectData {
  const bpm = 122;
  const step = 60 / bpm / 4; // 16th note
  const events: DrumHit[] = [];

  for (let bar = 0; bar < 8; bar++) {
    const barStart = 1.0 + bar * 16 * step;
    // Crash on bar 0, 4, 6
    if (bar === 0 || bar === 4) {
      events.push(makeHit(barStart, 'crash15', 120));
    } else if (bar === 6) {
      events.push(makeHit(barStart, 'crash17', 118));
    }

    // Bar 3 & 7 end with descending tom fill!
    const isFillBar = bar === 3 || bar === 7;
    const isRideSection = bar >= 4 && bar < 7;

    for (let s = 0; s < 16; s++) {
      const t = barStart + s * step;
      if (isFillBar && s >= 10) {
        const fillMap: Record<number, [CanonicalDrumId, number]> = {
          10: ['snare', 112],
          11: ['snare', 100],
          12: ['tom1', 114],
          13: ['tom2', 110],
          14: ['floortom', 118],
          15: ['floortom', 122],
        };
        const [inst, vel] = fillMap[s];
        events.push(makeHit(t, inst, vel));
        if (s === 12 || s === 14) events.push(makeHit(t, 'kick', 95));
        continue;
      }

      // Groove cymbal / hi-hat on 8ths
      if (s % 2 === 0 && !(s === 0 && (bar === 0 || bar === 4 || bar === 6))) {
        if (isRideSection) {
          events.push(makeHit(t, s % 4 === 0 ? 'ride20' : 'ride17', s % 4 === 0 ? 105 : 86));
        } else if (s === 14 && bar % 2 === 1) {
          events.push(makeHit(t, 'hihat_open', 102));
        } else {
          events.push(makeHit(t, 'hihat', s % 4 === 0 ? 96 : 74));
        }
      }

      // Kick pattern
      if (s === 0 || s === 7 || s === 8 || (bar % 2 === 1 && s === 10)) {
        events.push(makeHit(t, 'kick', s === 0 || s === 8 ? 118 : 102));
      }

      // Snare backbeat + ghost note
      if (s === 4 || s === 12) {
        events.push(makeHit(t, 'snare', 120));
      } else if (s === 15 && !isFillBar) {
        events.push(makeHit(t, 'snare', 56));
      }
    }
  }

  // Final big crash + kick
  const endTime = 1.0 + 8 * 16 * step;
  events.push(makeHit(endTime, 'kick', 124));
  events.push(makeHit(endTime, 'crash15', 124));
  events.push(makeHit(endTime, 'crash17', 122));

  events.sort((a, b) => a.time - b.time);

  return {
    project_id: 'demo_rock_anthem',
    source_type: 'demo',
    metadata: {
      title: 'Studio Rock Showcase',
      artist: 'ParadidleCreator Demo Kit',
      creator: 'ParadidleCreator AI',
      description: 'Groove de demonstração com viradas nos 3 tons, ride, crash duplo e chimbal aberto/fechado.',
      length: Number((endTime + 2.0).toFixed(2)),
      complexity: 3,
      bpm,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events,
    bpm_events: [{ time: 0, bpm }],
    stems: {},
    waveform: { drums: [], song: [], duration: endTime + 2.0, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: { total: events.length },
  };
}

function buildParadiddleTrainer(): ProjectData {
  const bpm = 108;
  const step = 60 / bpm / 4; // 16th note
  const events: DrumHit[] = [];

  // R L R R | L R L L across Hi-Hat / Snare / Toms!
  for (let bar = 0; bar < 6; bar++) {
    const barStart = 1.0 + bar * 16 * step;
    if (bar === 0 || bar === 4) events.push(makeHit(barStart, 'crash15', 112));
    const useToms = bar >= 4;

    const pattern: Array<[CanonicalDrumId, number]> = [
      // R L R R
      [useToms ? 'tom2' : 'hihat', 114],
      ['snare', 82],
      [useToms ? 'tom1' : 'hihat', 74],
      [useToms ? 'tom1' : 'hihat', 70],
      // L R L L
      ['snare', 120],
      [useToms ? 'floortom' : 'hihat', 84],
      ['snare', 68],
      ['snare', 64],
      // R L R R
      [useToms ? 'ride17' : 'hihat', 112],
      ['snare', 80],
      [useToms ? 'ride17' : 'hihat', 72],
      [useToms ? 'ride17' : 'hihat', 68],
      // L R L L
      ['snare', 122],
      [useToms ? 'floortom' : 'hihat_open', 96],
      ['snare', 72],
      ['snare', 66],
    ];

    pattern.forEach(([inst, vel], s) => {
      const t = barStart + s * step;
      events.push(makeHit(t, inst, vel));
      if (s === 0 || s === 8 || s === 10) {
        events.push(makeHit(t, 'kick', 114));
      }
    });
  }

  const endTime = 1.0 + 6 * 16 * step;
  events.push(makeHit(endTime, 'kick', 120));
  events.push(makeHit(endTime, 'crash17', 120));
  events.sort((a, b) => a.time - b.time);

  return {
    project_id: 'demo_paradiddle_rudiment',
    source_type: 'demo',
    metadata: {
      title: 'Single Paradiddle (R-L-R-R L-R-L-L)',
      artist: 'Rudiment Lab',
      creator: 'ParadidleCreator AI',
      description: 'Treino clássico de Paradiddle groove com acentos em caixa, chimbal e distribuição pelos tons.',
      length: Number((endTime + 2.0).toFixed(2)),
      complexity: 4,
      bpm,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events,
    bpm_events: [{ time: 0, bpm }],
    stems: {},
    waveform: { drums: [], song: [], duration: endTime + 2.0, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: { total: events.length },
  };
}

function buildFunkPocket(): ProjectData {
  const bpm = 98;
  const step = 60 / bpm / 4;
  const events: DrumHit[] = [];

  for (let bar = 0; bar < 6; bar++) {
    const barStart = 1.0 + bar * 16 * step;
    if (bar === 0) events.push(makeHit(barStart, 'crash15', 110));
    for (let s = 0; s < 16; s++) {
      const t = barStart + s * step;
      if (s === 14) {
        events.push(makeHit(t, 'hihat_open', 102));
      } else if (s % 2 === 0 || s === 11) {
        events.push(makeHit(t, 'hihat', s % 4 === 0 ? 94 : 68));
      }
      if (s === 0 || s === 2 || s === 7 || s === 10) {
        events.push(makeHit(t, 'kick', s === 0 ? 120 : 104));
      }
      if (s === 4 || s === 12) {
        events.push(makeHit(t, 'snare', 118));
      } else if (s === 6 || s === 9 || s === 15) {
        events.push(makeHit(t, 'snare', 50)); // Funk ghost notes
      }
    }
  }

  const endTime = 1.0 + 6 * 16 * step;
  events.push(makeHit(endTime, 'kick', 118));
  events.push(makeHit(endTime, 'crash15', 114));
  events.sort((a, b) => a.time - b.time);

  return {
    project_id: 'demo_funk_pocket',
    source_type: 'demo',
    metadata: {
      title: 'Ghost-Note Funk Pocket',
      artist: 'Groove Lab',
      creator: 'ParadidleCreator AI',
      description: 'Groove funk com ghost notes na caixa, bumbos sincopados e chimbal aberto no contratempo.',
      length: Number((endTime + 2.0).toFixed(2)),
      complexity: 4,
      bpm,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events,
    bpm_events: [{ time: 0, bpm }],
    stems: {},
    waveform: { drums: [], song: [], duration: endTime + 2.0, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: { total: events.length },
  };
}

export const DEMO_PROJECTS: ProjectData[] = [
  buildRockAnthem(),
  buildParadiddleTrainer(),
  buildFunkPocket(),
];
