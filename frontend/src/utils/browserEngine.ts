import {
  BpmPoint,
  CanonicalDrumId,
  DifficultyName,
  DrumHit,
  MidiTrackInfo,
  ProjectData,
  SongMetadata,
  TranscriptionOptions,
} from '../types/paradiddle';
import {
  DEFAULT_TRANSCRIPTION_OPTIONS,
  DRUM_PIECE_MAP,
  MIDI_NOTE_TO_DRUM,
} from './drumKitConfig';
import { drumSynth } from '../audio/DrumSynthEngine';

// Official Paradiddle VR Default 10-Piece Kit (v0.7)
const DEFAULT_PARADIDDLE_KIT = [
  { name: 'BP_HiHat_C_1', class: 'BP_HiHat_C', location: [17.22353, -34.08699, 94.211975], rotation: [15.416171, 19.771341, 6.125736], scale: [1, 1, 1] },
  { name: 'BP_Kick_C_1', class: 'BP_Kick_C', location: [-69.758492, 60.319191, 34.294422], rotation: [-96.766594, 2.265444, 38.000126], scale: [1, 1, 1] },
  { name: 'BP_Crash15_C_1', class: 'BP_Crash15_C', location: [27.7938, -37.487892, 132.343323], rotation: [17.085356, 39.032425, -19.564053], scale: [1.000001, 1.000001, 1] },
  { name: 'BP_Crash17_C_1', class: 'BP_Crash17_C', location: [26.813931, 52.215088, 135.513931], rotation: [-10.405132, 44.075054, 25.513369], scale: [1, 1, 1] },
  { name: 'BP_FloorTom_C_1', class: 'BP_FloorTom_C', location: [-1.75137, 42.720551, 61.630424], rotation: [1.261108, 28.997799, 73.703827], scale: [1, 1, 1] },
  { name: 'BP_Ride17_C_1', class: 'BP_Ride17_C', location: [-14.226593, 61.129753, 105.472443], rotation: [-27.074295, 19.200071, 15.730481], scale: [1, 1, 1] },
  { name: 'BP_Ride20_C_1', class: 'BP_Ride20_C', location: [-13.356556, 77.818153, 138.67569], rotation: [18.895599, 42.784584, 101.073982], scale: [1, 1, 1] },
  { name: 'BP_Snare_C_1', class: 'BP_Snare_C', location: [17.106194, -1.370838, 68.553436], rotation: [3.194685, 15.114579, 1.082093], scale: [1, 1, 1] },
  { name: 'BP_Tom1_C_1', class: 'BP_Tom1_C', location: [40.340771, -2.559204, 95.154297], rotation: [-40.931034, 37.27087, -55.179005], scale: [1, 1, 1] },
  { name: 'BP_Tom2_C_2', class: 'BP_Tom2_C', location: [30.543972, 33.849445, 93.909325], rotation: [14.762558, 52.847816, 50.355915], scale: [1, 1, 1] },
];

export function filterDifficultyShared(events: DrumHit[], difficulty: DifficultyName): DrumHit[] {
  if (difficulty === 'Expert') return events;
  const sorted = [...events].sort((a, b) => a.time - b.time);
  const lastTime: Record<string, number> = {};
  let lastHand = -1;
  const out: DrumHit[] = [];

  for (const ev of sorted) {
    if (difficulty === 'Hard') {
      if (
        ev.velocity < 56 &&
        (ev.instrument === 'snare' || ev.instrument === 'hihat' || ev.instrument === 'hihat_open')
      ) {
        continue;
      }
      const gap = ev.instrument === 'kick' ? 0.12 : 0.1;
      if (ev.time - (lastTime[ev.instrument] ?? -1) < gap) continue;
      lastTime[ev.instrument] = ev.time;
      out.push(ev);
    } else if (difficulty === 'Medium') {
      if (
        ev.velocity < 66 &&
        (ev.instrument === 'snare' || ev.instrument === 'hihat' || ev.instrument === 'hihat_open')
      ) {
        continue;
      }
      const gap = ev.instrument.startsWith('crash')
        ? 0.35
        : ev.instrument === 'snare'
          ? 0.2
          : ev.instrument === 'kick'
            ? 0.24
            : 0.26;
      if (ev.time - (lastTime[ev.instrument] ?? -1) < gap) continue;
      if (ev.instrument !== 'kick') {
        if (ev.time - lastHand < 0.14 && ev.instrument !== 'snare' && !ev.instrument.startsWith('crash')) {
          continue;
        }
        lastHand = ev.time;
      }
      lastTime[ev.instrument] = ev.time;
      out.push(ev);
    } else {
      if (ev.instrument === 'tom1' || ev.instrument === 'tom2' || ev.instrument === 'floortom') {
        if (ev.velocity < 96) continue;
      }
      const gap = ev.instrument.startsWith('crash')
        ? 0.85
        : ev.instrument === 'kick'
          ? 0.44
          : ev.instrument === 'snare'
            ? 0.4
            : 0.52;
      if (ev.time - (lastTime[ev.instrument] ?? -1) < gap) continue;
      if (ev.instrument !== 'kick') {
        if (ev.time - lastHand < 0.26 && ev.instrument !== 'snare' && ev.instrument !== 'crash15') {
          continue;
        }
        lastHand = ev.time;
      }
      lastTime[ev.instrument] = ev.time;
      out.push(ev);
    }
  }
  return out;
}

function paradiddleNameToCanonical(name: string, cls = '', loc = 0): CanonicalDrumId | null {
  const t = (cls || name).toLowerCase();
  if (t.includes('kick') || t.includes('bass')) return 'kick';
  if (t.includes('snare')) return 'snare';
  if (t.includes('hihat') || t.includes('hi_hat')) return loc === 1 ? 'hihat_open' : 'hihat';
  if (t.includes('floortom') || t.includes('floor_tom') || t.includes('tom3')) return 'floortom';
  if (t.includes('tom2') || t.includes('midtom')) return 'tom2';
  if (t.includes('tom1') || t.includes('hitom') || t.includes('tom')) return 'tom1';
  if (t.includes('crash17') || t.includes('china')) return 'crash17';
  if (t.includes('crash')) return 'crash15';
  if (t.includes('ride20')) return 'ride20';
  if (t.includes('ride')) return 'ride17';
  return null;
}

export function buildRlrrJsonClient(
  metadata: SongMetadata,
  events: DrumHit[],
  bpmEvents: BpmPoint[],
  difficulty: DifficultyName,
  audioOptions:
    | boolean
    | {
        songTrack?: string;
        drumTrack?: string;
        previewTrack?: string;
        coverImagePath?: string;
      } = false,
): string {
  const filtered = filterDifficultyShared(events, difficulty);
  const allLastTime = events.length ? events[events.length - 1].time : 0;
  const length = Number(Math.max(metadata.length || 0, allLastTime + 1).toFixed(4));

  let songTracks: string[] = [];
  let drumTracks: string[] = [];
  let songPreview = '';
  let coverImagePath = '';
  if (audioOptions === true) {
    songTracks = ['song.ogg'];
    drumTracks = ['drums.ogg'];
    songPreview = 'preview.ogg';
    coverImagePath = 'cover.png';
  } else if (audioOptions && typeof audioOptions === 'object') {
    if (audioOptions.songTrack) songTracks = [audioOptions.songTrack];
    if (audioOptions.drumTrack) drumTracks = [audioOptions.drumTrack];
    if (audioOptions.previewTrack) songPreview = audioOptions.previewTrack;
    if (audioOptions.coverImagePath !== undefined) coverImagePath = audioOptions.coverImagePath;
  }

  const obj = {
    version: 0.7,
    authoringTool: 'Paradiddle Studio',
    recordingMetadata: {
      title: metadata.title || 'Untitled Song',
      description: metadata.description || 'Generated with Paradiddle Studio',
      coverImagePath,
      artist: metadata.artist || 'Unknown Artist',
      creator: metadata.creator || 'Paradiddle Studio',
      length,
      complexity: Math.max(1, Math.min(5, Math.round(metadata.complexity || 3))),
    },
    audioFileData: {
      songTracks,
      drumTracks,
      songPreview,
      calibrationOffset: Math.round(metadata.calibration_offset_ms || 0),
    },
    instruments: DEFAULT_PARADIDDLE_KIT,
    events: filtered.map((ev) => ({
      name: DRUM_PIECE_MAP[ev.instrument]?.paradiddleName || 'BP_Snare_C_1',
      vel: Math.max(1, Math.min(127, Math.round(ev.velocity))),
      loc: ev.loc || 0,
      time: Math.max(0, ev.time).toFixed(4),
    })),
    bpmEvents:
      bpmEvents.length > 0
        ? bpmEvents.map((b) => ({ bpm: Number(b.bpm.toFixed(2)), time: Number(b.time.toFixed(4)) }))
        : [{ bpm: Number((metadata.bpm || 120).toFixed(2)), time: 0 }],
  };
  return JSON.stringify(obj, null, 4);
}

export function parseRlrrClient(jsonText: string, fallbackTitle: string): ProjectData {
  const data = JSON.parse(jsonText);
  const rec = data.recordingMetadata || {};
  const audioData = data.audioFileData || {};
  const instClassMap: Record<string, string> = {};
  for (const inst of data.instruments || []) {
    if (inst?.name) instClassMap[inst.name] = inst.class || '';
  }

  const bpmEvents: BpmPoint[] = [];
  for (const bp of data.bpmEvents || []) {
    if (typeof bp?.bpm === 'number') {
      bpmEvents.push({ time: Number(bp.time || 0), bpm: Number(bp.bpm) });
    }
  }

  const hits: DrumHit[] = [];
  for (const ev of data.events || []) {
    if ('bpm' in ev && !('name' in ev)) {
      bpmEvents.push({ time: Number(ev.time || 0), bpm: Number(ev.bpm) });
      continue;
    }
    const inst = paradiddleNameToCanonical(String(ev.name || ''), instClassMap[ev.name] || '', Number(ev.loc || 0));
    if (!inst) continue;
    hits.push({
      id: `rlrr_${hits.length}_${Math.random().toString(36).slice(2, 6)}`,
      time: Number(Math.max(0, parseFloat(String(ev.time || 0))).toFixed(4)),
      instrument: inst,
      velocity: Math.max(1, Math.min(127, Math.round(Number(ev.vel || 100)))),
      loc: Number(ev.loc || 0),
      confidence: 1,
    });
  }
  hits.sort((a, b) => a.time - b.time);
  if (bpmEvents.length === 0) bpmEvents.push({ time: 0, bpm: 120 });

  const length = Number(rec.length || (hits.length ? hits[hits.length - 1].time + 2 : 16));
  return {
    project_id: `local_rlrr_${Date.now()}`,
    source_type: 'rlrr',
    metadata: {
      title: String(rec.title || fallbackTitle),
      artist: String(rec.artist || 'Unknown Artist'),
      creator: String(rec.creator || 'Paradiddle'),
      description: String(rec.description || 'Imported .rlrr'),
      length,
      complexity: Number(rec.complexity || 3),
      bpm: bpmEvents[0].bpm,
      calibration_offset_ms: Number(audioData.calibrationOffset || 0),
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events: hits,
    bpm_events: bpmEvents,
    stems: {},
    waveform: { drums: [], song: [], duration: length, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: { total: hits.length },
  };
}

interface ParsedMidiTracks {
  format: number;
  tpq: number;
  tempoMap: Array<{ tick: number; sec: number; tempoUs: number }>;
  tracks: Array<{
    index: number;
    name: string;
    notes: Array<{ tick: number; channel: number; note: number; velocity: number }>;
    drumNotes: number;
    isCh10: boolean;
  }>;
}

function parseRawMidiBuffer(buffer: ArrayBuffer): ParsedMidiTracks {
  const view = new DataView(buffer);
  let pos = 0;

  const readUint32 = () => {
    const v = view.getUint32(pos);
    pos += 4;
    return v;
  };
  const readUint16 = () => {
    const v = view.getUint16(pos);
    pos += 2;
    return v;
  };
  const readVLQ = () => {
    let val = 0;
    while (pos < view.byteLength) {
      const b = view.getUint8(pos++);
      val = (val << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return val;
  };

  if (buffer.byteLength < 14 || readUint32() !== 0x4d546864) {
    throw new Error('Arquivo MIDI inválido (header MThd ausente).');
  }
  const hdrLen = readUint32();
  const format = readUint16();
  const numTracks = readUint16();
  const division = readUint16();
  pos = 8 + hdrLen;
  const tpq = Math.max(1, division & 0x7fff);

  const tempoChanges: Array<{ tick: number; tempoUs: number }> = [];
  const tracks: ParsedMidiTracks['tracks'] = [];
  const textDecoder = new TextDecoder('utf-8', { fatal: false });

  for (let tr = 0; tr < numTracks && pos + 8 <= view.byteLength; tr++) {
    const id = readUint32();
    const len = readUint32();
    const end = Math.min(view.byteLength, pos + len);
    if (id !== 0x4d54726b) {
      pos = end;
      continue;
    }

    let absTick = 0;
    let runningStatus = 0;
    let trackName = '';
    const notes: Array<{ tick: number; channel: number; note: number; velocity: number }> = [];

    while (pos < end) {
      absTick += readVLQ();
      if (pos >= end) break;
      let status = view.getUint8(pos);
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        if (pos >= end) break;
        const metaType = view.getUint8(pos++);
        const metaLen = readVLQ();
        if (metaType === 0x51 && metaLen === 3 && pos + 3 <= end) {
          const tempoUs = (view.getUint8(pos) << 16) | (view.getUint8(pos + 1) << 8) | view.getUint8(pos + 2);
          tempoChanges.push({ tick: absTick, tempoUs });
        } else if (metaType === 0x03 && metaLen > 0 && pos + metaLen <= end && !trackName) {
          trackName = textDecoder.decode(new Uint8Array(buffer, pos, metaLen)).trim();
        }
        pos += metaLen;
      } else if (status === 0xf0 || status === 0xf7) {
        const syxLen = readVLQ();
        pos += syxLen;
      } else {
        const type = status & 0xf0;
        const channel = status & 0x0f;
        if (pos >= end) break;
        const d1 = view.getUint8(pos++);
        const d2 = type === 0xc0 || type === 0xd0 ? 0 : pos < end ? view.getUint8(pos++) : 0;
        if (type === 0x90 && d2 > 0) {
          notes.push({ tick: absTick, channel, note: d1, velocity: d2 });
        }
      }
    }

    const ch9Count = notes.filter((n) => n.channel === 9).length;
    const gmCount = notes.filter((n) => n.note in MIDI_NOTE_TO_DRUM).length;
    tracks.push({
      index: tracks.length,
      name: trackName || (ch9Count > 0 ? 'Bateria (Canal 10)' : `Trilha ${tracks.length + 1}`),
      notes,
      drumNotes: ch9Count > 0 ? notes.filter((n) => n.channel === 9 && n.note in MIDI_NOTE_TO_DRUM).length : gmCount,
      isCh10: ch9Count > 0,
    });
    pos = end;
  }

  tempoChanges.sort((a, b) => a.tick - b.tick);
  const tempoMap: Array<{ tick: number; sec: number; tempoUs: number }> = [];
  let curTick = 0;
  let curSec = 0;
  let curTempo = 500000;
  if (!tempoChanges.length || tempoChanges[0].tick > 0) {
    tempoMap.push({ tick: 0, sec: 0, tempoUs: 500000 });
  }
  for (const tc of tempoChanges) {
    curSec += ((tc.tick - curTick) / tpq) * (curTempo / 1e6);
    curTick = tc.tick;
    curTempo = tc.tempoUs;
    tempoMap.push({ tick: curTick, sec: curSec, tempoUs: curTempo });
  }

  return { format, tpq, tempoMap, tracks };
}

export function inspectMidiTracksClient(buffer: ArrayBuffer): MidiTrackInfo[] {
  const parsed = parseRawMidiBuffer(buffer);
  return parsed.tracks
    .filter((t) => t.notes.length > 0)
    .map((t) => ({
      index: t.index,
      name: t.name,
      total_notes: t.notes.length,
      drum_notes: t.drumNotes,
      is_channel_10: t.isCh10,
    }));
}

/** Pure TypeScript Standard MIDI File (Type 0 & Type 1) parser for static GitHub Pages */
export function parseMidiClient(
  buffer: ArrayBuffer,
  fallbackTitle: string,
  preferredTrackIndex?: number,
  customArtist?: string,
): ProjectData {
  const { format, tpq, tempoMap, tracks } = parseRawMidiBuffer(buffer);

  const tickToSec = (t: number) => {
    let idx = 0;
    for (let i = 0; i < tempoMap.length - 1; i++) {
      if (t >= tempoMap[i + 1].tick) idx = i + 1;
      else break;
    }
    const base = tempoMap[idx];
    return base.sec + ((t - base.tick) / tpq) * (base.tempoUs / 1e6);
  };

  let chosen =
    typeof preferredTrackIndex === 'number'
      ? tracks.find((t) => t.index === preferredTrackIndex)
      : undefined;

  if (!chosen) {
    let bestScore = -1;
    for (const tr of tracks) {
      const score = (tr.isCh10 ? 1000 : 0) + tr.drumNotes * 4 + tr.notes.length * 0.01;
      if (score > bestScore) {
        bestScore = score;
        chosen = tr;
      }
    }
  }

  const bestNotes = chosen?.notes || [];
  const hasCh9 = bestNotes.some((n) => n.channel === 9);
  const hits: DrumHit[] = [];
  for (const n of bestNotes) {
    if (format === 0 && hasCh9 && n.channel !== 9) continue;
    const inst = MIDI_NOTE_TO_DRUM[n.note];
    if (!inst) continue;
    hits.push({
      id: `mid_${hits.length}_${Math.random().toString(36).slice(2, 6)}`,
      time: Number(tickToSec(n.tick).toFixed(4)),
      instrument: inst,
      velocity: n.velocity,
      loc: 0,
      confidence: 1,
    });
  }
  hits.sort((a, b) => a.time - b.time);

  const bpmEvents: BpmPoint[] = tempoMap.map((m) => ({
    time: Number(m.sec.toFixed(4)),
    bpm: Number((60e6 / m.tempoUs).toFixed(2)),
  }));
  const length = hits.length ? Number((hits[hits.length - 1].time + 2).toFixed(2)) : 16;

  return {
    project_id: `local_midi_${Date.now()}`,
    source_type: 'midi',
    metadata: {
      title: fallbackTitle,
      artist: customArtist?.trim() || 'MIDI Import',
      creator: 'Paradiddle Studio',
      description: 'Imported MIDI in browser',
      length,
      complexity: 3,
      bpm: bpmEvents[0]?.bpm || 120,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events: hits,
    bpm_events: bpmEvents,
    stems: {},
    waveform: { drums: [], song: [], duration: length, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: { total: hits.length },
  };
}

/** Pure TypeScript MIDI Channel 10 writer */
export function buildMidiBytesClient(
  metadata: SongMetadata,
  events: DrumHit[],
  bpmEvents: BpmPoint[],
  difficulty: DifficultyName,
): Uint8Array {
  const filtered = filterDifficultyShared(events, difficulty);
  const tpq = 480;
  const bpm = Math.max(40, Math.min(280, bpmEvents[0]?.bpm || metadata.bpm || 120));
  const tempoUs = Math.round(60e6 / bpm);

  const writeVLQ = (arr: number[], val: number) => {
    let v = Math.max(0, Math.floor(val));
    const bytes = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      bytes.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    arr.push(...bytes);
  };

  const rawMsgs: Array<{ tick: number; prio: number; data: number[] }> = [];
  for (const ev of filtered) {
    const note = DRUM_PIECE_MAP[ev.instrument]?.midiNote ?? 38;
    const startTick = Math.round((Math.max(0, ev.time) / (tempoUs / 1e6)) * tpq);
    const endTick = startTick + 60;
    const vel = Math.max(1, Math.min(127, Math.round(ev.velocity)));
    rawMsgs.push({ tick: startTick, prio: 1, data: [0x99, note, vel] });
    rawMsgs.push({ tick: endTick, prio: 0, data: [0x89, note, 0] });
  }
  rawMsgs.sort((a, b) => a.tick - b.tick || a.prio - b.prio);

  const track: number[] = [];
  // Tempo meta event
  track.push(0x00, 0xff, 0x51, 0x03, (tempoUs >> 16) & 0xff, (tempoUs >> 8) & 0xff, tempoUs & 0xff);
  let prevTick = 0;
  for (const m of rawMsgs) {
    writeVLQ(track, m.tick - prevTick);
    track.push(...m.data);
    prevTick = m.tick;
  }
  track.push(0x00, 0xff, 0x2f, 0x00);

  const out = new Uint8Array(14 + 8 + track.length);
  const dv = new DataView(out.buffer);
  // MThd
  dv.setUint32(0, 0x4d546864);
  dv.setUint32(4, 6);
  dv.setUint16(8, 0);
  dv.setUint16(10, 1);
  dv.setUint16(12, tpq);
  // MTrk
  dv.setUint32(14, 0x4d54726b);
  dv.setUint32(18, track.length);
  out.set(track, 22);
  return out;
}

/** Tiny pure-TS uncompressed ZIP builder (CRC32 + STORE) for Paradiddle folder download on github.io */
export function buildZipBytesClient(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (bytes: Uint8Array) => {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };

  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = crc32(f.data);
    const size = f.data.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, size, true);
    ldv.setUint32(22, size, true);
    ldv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    locals.push(lh, f.data);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centrals.push(ch);

    offset += lh.length + size;
  }

  const centralSize = centrals.reduce((acc, a) => acc + a.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

/**
 * In-Browser Multi-Band WebAudio Drum Onset Detector (fallback when hosted statically on github.io)
 * Decodes any MP3/WAV/OGG in the browser, extracts waveform, detects Kick / Snare / Hi-Hat / Crash onsets,
 * and returns a fully playable ProjectData synced to the local ObjectURL audio!
 */
export async function analyzeAudioClient(
  file: File,
  title: string,
  artist: string,
  options: TranscriptionOptions,
  onProgress?: (pct: number, msg: string) => void,
): Promise<ProjectData> {
  onProgress?.(15, 'Decodificando áudio no navegador (Web Audio)...');
  const ctx = drumSynth.ensureContext();
  const ab = await file.arrayBuffer();
  const audioBuf = await ctx.decodeAudioData(ab.slice(0));
  const sr = audioBuf.sampleRate;
  const duration = audioBuf.duration;

  // Mix to mono Float32Array
  const n = audioBuf.length;
  const mono = new Float32Array(n);
  const ch0 = audioBuf.getChannelData(0);
  const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (ch0[i] + ch1[i]);

  onProgress?.(40, 'Extraindo waveform e filtrando bandas (Bumbo, Caixa, Chimbal)...');

  // Lightweight waveform peaks (20/sec)
  const peaksPerSec = 20;
  const totalBins = Math.max(1, Math.min(10000, Math.round(duration * peaksPerSec)));
  const binLen = Math.max(1, Math.floor(n / totalBins));
  const wavePeaks: number[] = [];
  let maxPeak = 1e-5;
  for (let b = 0; b < totalBins; b++) {
    let m = 0;
    const start = b * binLen;
    for (let i = start; i < start + binLen && i < n; i += 4) {
      const v = Math.abs(mono[i]);
      if (v > m) m = v;
    }
    wavePeaks.push(m);
    if (m > maxPeak) maxPeak = m;
  }
  for (let i = 0; i < wavePeaks.length; i++) wavePeaks[i] = Number((wavePeaks[i] / maxPeak).toFixed(3));

  // Simple 3-band 1st-order IIR envelope followers at 100fps (10ms hop)
  const hop = Math.round(sr / 100);
  const frames = Math.floor(n / hop);
  const lowEnv = new Float32Array(frames);
  const midEnv = new Float32Array(frames);
  const highEnv = new Float32Array(frames);

  const aLow = 1 - Math.exp((-2 * Math.PI * 135) / sr);
  const aMid = 1 - Math.exp((-2 * Math.PI * 2400) / sr);
  let lpLow = 0;
  let lpMid = 0;

  for (let f = 0; f < frames; f++) {
    let eL = 0;
    let eM = 0;
    let eH = 0;
    const s0 = f * hop;
    for (let i = s0; i < s0 + hop && i < n; i++) {
      const x = mono[i];
      lpLow += aLow * (x - lpLow);
      lpMid += aMid * (x - lpMid);
      const mid = lpMid - lpLow;
      const high = x - lpMid;
      eL += lpLow * lpLow;
      eM += mid * mid;
      eH += high * high;
    }
    lowEnv[f] = Math.sqrt(eL / hop);
    midEnv[f] = Math.sqrt(eM / hop);
    highEnv[f] = Math.sqrt(eH / hop);
  }

  onProgress?.(72, 'Detectando batidas e estimando BPM no navegador...');

  const pickBand = (env: Float32Array, mult: number, minGapFrames: number) => {
    const flux = new Float32Array(env.length);
    for (let i = 1; i < env.length; i++) flux[i] = Math.max(0, env[i] - env[i - 1]);
    const peaks: Array<{ time: number; strength: number }> = [];
    let lastF = -minGapFrames;
    const win = 35; // 350ms local adaptive mean
    for (let i = 2; i < flux.length - 2; i++) {
      if (flux[i] <= flux[i - 1] || flux[i] < flux[i + 1]) continue;
      let sum = 0;
      const w0 = Math.max(0, i - win);
      const w1 = Math.min(flux.length, i + win);
      for (let j = w0; j < w1; j++) sum += flux[j];
      const localMean = sum / Math.max(1, w1 - w0);
      if (flux[i] > localMean * mult && flux[i] > 0.008 && i - lastF >= minGapFrames) {
        lastF = i;
        peaks.push({ time: Number((i / 100).toFixed(4)), strength: flux[i] });
      }
    }
    return peaks;
  };

  const kickPeaks = pickBand(lowEnv, 2.35, 11);
  const snarePeaks = pickBand(midEnv, 2.45, 12);
  const hatPeaks = pickBand(highEnv, 2.15, 8);

  // Estimate BPM from kick+snare IOI histogram
  const allPulse = [...kickPeaks, ...snarePeaks].map((p) => p.time).sort((a, b) => a - b);
  const bpmBins = new Float32Array(121); // 70..190 BPM
  for (let i = 0; i < allPulse.length; i++) {
    for (let j = i + 1; j < Math.min(allPulse.length, i + 6); j++) {
      const dt = allPulse[j] - allPulse[i];
      if (dt < 0.25 || dt > 1.0) continue;
      let b = 60 / dt;
      while (b < 70) b *= 2;
      while (b > 190) b /= 2;
      const bi = Math.round(b) - 70;
      if (bi >= 0 && bi < bpmBins.length) bpmBins[bi] += 1;
    }
  }
  let bestBpm = 120;
  let bestBinVal = 0;
  for (let i = 0; i < bpmBins.length; i++) {
    if (bpmBins[i] > bestBinVal) {
      bestBinVal = bpmBins[i];
      bestBpm = i + 70;
    }
  }

  const hits: DrumHit[] = [];
  const normVel = (arr: Array<{ strength: number }>, s: number) => {
    const mx = arr.reduce((a, b) => Math.max(a, b.strength), 0.01);
    return Math.max(52, Math.min(124, Math.round(58 + (s / mx) * 64)));
  };

  for (const p of kickPeaks) {
    hits.push({ id: `bk_${hits.length}`, time: p.time, instrument: 'kick', velocity: normVel(kickPeaks, p.strength), loc: 0, confidence: 0.8 });
  }
  for (const p of snarePeaks) {
    hits.push({ id: `bs_${hits.length}`, time: p.time, instrument: 'snare', velocity: normVel(snarePeaks, p.strength), loc: 0, confidence: 0.8 });
  }
  let crashToggle = 0;
  for (const p of hatPeaks) {
    const vel = normVel(hatPeaks, p.strength);
    const isBigCrash = vel > 116 && p.time > 0.3;
    const inst: CanonicalDrumId = isBigCrash
      ? crashToggle++ % 2 === 0
        ? 'crash15'
        : 'crash17'
      : 'hihat';
    hits.push({ id: `bh_${hits.length}`, time: p.time, instrument: inst, velocity: vel, loc: 0, confidence: 0.75 });
  }

  hits.sort((a, b) => a.time - b.time);
  const objectUrl = URL.createObjectURL(file);
  onProgress?.(100, `Concluído no navegador: ${hits.length} notas (${bestBpm} BPM)`);

  return {
    project_id: `browser_${Date.now()}`,
    source_type: 'audio',
    metadata: {
      title: title.trim() || file.name.replace(/\.[^.]+$/, ''),
      artist: artist.trim() || 'Local Audio',
      creator: 'ParadidleCreator Browser DSP',
      description: 'Transcrito no navegador via Web Audio DSP (para separação neural Demucs+ADTOF rode localmente)',
      length: Number(duration.toFixed(4)),
      complexity: 3,
      bpm: bestBpm,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events: hits,
    bpm_events: [{ time: 0, bpm: bestBpm }],
    stems: { song: objectUrl },
    waveform: { drums: wavePeaks, song: wavePeaks, duration: Number(duration.toFixed(4)), peaks_per_second: peaksPerSec },
    options,
    has_activations: false,
    stats: { total: hits.length },
  };
}
