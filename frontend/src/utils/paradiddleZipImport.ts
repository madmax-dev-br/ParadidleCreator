/**
 * 100% In-Browser Paradiddle VR `.zip` Song Package Importer.
 *
 * Parses standard ZIP archives (STORE + DEFLATE via Web Streams `DecompressionStream('deflate-raw')`)
 * with strict Zip-Slip and Zip-Bomb guards, extracts `.rlrr` charts (with difficulty selection),
 * audio stems (`song.ogg`, `drums.ogg`, `preview.ogg`, `.mp3`, `.wav`), `.mid`, and album cover,
 * computes real timeline waveforms, and opens the song directly in Paradiddle Studio 3D.
 */

import { DifficultyName, ProjectData } from '../types/paradiddle';
import { drumSynth } from '../audio/DrumSynthEngine';
import { DEFAULT_TRANSCRIPTION_OPTIONS } from './drumKitConfig';
import { parseRlrrClient } from './browserEngine';
import {
  MAX_SONG_DURATION_SEC,
  MAX_STORAGE_AUDIO_BYTES,
  MAX_ZIP_IMPORT_BYTES,
  setProjectMedia,
} from './localMediaStore';

const MAX_ZIP_ENTRIES = 60;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 80 * 1024 * 1024; // 80 MB anti zip-bomb ceiling
const MAX_RLRR_BYTES = 5 * 1024 * 1024;

interface ZipCentralEntry {
  name: string;
  method: number; // 0 = STORE, 8 = DEFLATE
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface InspectedZipRlrr {
  path: string;
  fileName: string;
  difficultyLabel: DifficultyName | 'Padrão';
  uncompressedSize: number;
}

export interface InspectedParadiddleZip {
  rlrrFiles: InspectedZipRlrr[];
  audioFiles: string[];
  midiFile: string | null;
  coverFile: string | null;
}

function sanitizeZipPath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.endsWith('/')) return null;
  if (normalized.includes('..') || normalized.includes('\0')) return null;
  if (normalized.startsWith('__MACOSX/') || normalized.endsWith('/.DS_Store') || normalized === '.DS_Store') {
    return null;
  }
  return normalized;
}

function parseZipCentralDirectory(bytes: Uint8Array): ZipCentralEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from tail
  const minPos = Math.max(0, bytes.byteLength - 65557);
  let eocdPos = -1;
  for (let i = bytes.byteLength - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('Arquivo .zip inválido ou corrompido (assinatura EOCD ausente).');
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`O .zip contém arquivos demais (${totalEntries} > limite de ${MAX_ZIP_ENTRIES}).`);
  }
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error('Estrutura do .zip inválida.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipCentralEntry[] = [];
  let pos = cdOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < totalEntries && pos + 46 <= bytes.byteLength; idx++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    const cleanName = sanitizeZipPath(rawName);
    if (!cleanName) continue;

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('O conteúdo descompactado do .zip excede o limite de segurança (80 MB).');
    }

    entries.push({
      name: cleanName,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  return entries;
}

async function extractZipEntryBytes(
  zipBytes: Uint8Array,
  entry: ZipCentralEntry,
  maxBytes: number,
): Promise<Uint8Array> {
  if (entry.uncompressedSize > maxBytes) {
    throw new Error(`Arquivo "${entry.name}" excede o limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const lho = entry.localHeaderOffset;
  if (lho + 30 > zipBytes.byteLength || view.getUint32(lho, true) !== 0x04034b50) {
    throw new Error(`Entrada corrompida no .zip: ${entry.name}`);
  }
  const nameLen = view.getUint16(lho + 26, true);
  const extraLen = view.getUint16(lho + 28, true);
  const dataStart = lho + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > zipBytes.byteLength) {
    throw new Error(`Dados truncados no .zip: ${entry.name}`);
  }
  const compressed = zipBytes.subarray(dataStart, dataEnd);

  if (entry.method === 0) {
    return new Uint8Array(compressed);
  }
  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Seu navegador não suporta DecompressionStream para arquivos .zip compactados.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([new Uint8Array(compressed)]).stream().pipeThrough(ds);
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`Arquivo "${entry.name}" ultrapassou o limite máximo permitido.`);
        }
        chunks.push(value);
      }
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }
  throw new Error(`Método de compressão ZIP não suportado (${entry.method}) em "${entry.name}".`);
}

function inferDifficultyFromFileName(name: string): DifficultyName | 'Padrão' {
  const lower = name.toLowerCase();
  if (lower.includes('expert')) return 'Expert';
  if (lower.includes('hard')) return 'Hard';
  if (lower.includes('medium')) return 'Medium';
  if (lower.includes('easy')) return 'Easy';
  return 'Padrão';
}

function difficultyRank(diff: DifficultyName | 'Padrão'): number {
  switch (diff) {
    case 'Expert':
      return 4;
    case 'Hard':
      return 3;
    case 'Medium':
      return 2;
    case 'Easy':
      return 1;
    default:
      return 0;
  }
}

export async function inspectParadiddleZip(file: File): Promise<InspectedParadiddleZip> {
  if (file.size > MAX_ZIP_IMPORT_BYTES) {
    throw new Error('O arquivo .zip excede o limite máximo de 50 MB.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = parseZipCentralDirectory(bytes);

  const rlrrFiles: InspectedZipRlrr[] = [];
  const audioFiles: string[] = [];
  let midiFile: string | null = null;
  let coverFile: string | null = null;

  for (const e of entries) {
    const lower = e.name.toLowerCase();
    const base = e.name.split('/').pop() || e.name;
    if (lower.endsWith('.rlrr')) {
      rlrrFiles.push({
        path: e.name,
        fileName: base,
        difficultyLabel: inferDifficultyFromFileName(base),
        uncompressedSize: e.uncompressedSize,
      });
    } else if (/\.(ogg|mp3|wav|m4a|flac)$/.test(lower)) {
      audioFiles.push(e.name);
    } else if (!midiFile && /\.(mid|midi)$/.test(lower)) {
      midiFile = e.name;
    } else if (!coverFile && /\.(jpg|jpeg|png|webp)$/.test(lower)) {
      coverFile = e.name;
    }
  }

  rlrrFiles.sort((a, b) => difficultyRank(b.difficultyLabel) - difficultyRank(a.difficultyLabel));

  if (rlrrFiles.length === 0) {
    throw new Error('Nenhum arquivo .rlrr foi encontrado dentro deste .zip de Paradiddle.');
  }

  return { rlrrFiles, audioFiles, midiFile, coverFile };
}

function guessAudioMime(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.flac')) return 'audio/flac';
  return 'audio/mpeg';
}

async function computeBlobWaveformPeaks(blob: Blob, peaksPerSec = 20): Promise<{ peaks: number[]; duration: number }> {
  try {
    const ctx = drumSynth.ensureContext();
    const ab = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(ab.slice(0));
    const duration = decoded.duration;
    const ch0 = decoded.getChannelData(0);
    const totalBins = Math.max(1, Math.min(12000, Math.round(duration * peaksPerSec)));
    const binLen = Math.max(1, Math.floor(ch0.length / totalBins));
    const peaks = new Array<number>(totalBins);
    let maxP = 1e-5;
    for (let b = 0; b < totalBins; b++) {
      let m = 0;
      const start = b * binLen;
      for (let i = start; i < start + binLen && i < ch0.length; i += 8) {
        const v = Math.abs(ch0[i]);
        if (v > m) m = v;
      }
      peaks[b] = m;
      if (m > maxP) maxP = m;
    }
    for (let i = 0; i < totalBins; i++) peaks[i] = Number((peaks[i] / maxP).toFixed(3));
    return { peaks, duration };
  } catch {
    return { peaks: [], duration: 0 };
  }
}

async function compressCoverBytesToWebpDataUrl(bytes: Uint8Array, mime: string): Promise<string> {
  try {
    const blob = new Blob([new Uint8Array(bytes)], { type: mime });
    const imgUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('invalid cover'));
        el.src = imgUrl;
      });
      const size = 400;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
      return canvas.toDataURL('image/webp', 0.8);
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  } catch {
    return '';
  }
}

/**
 * Extracts and loads a complete Paradiddle VR `.zip` song package directly in the browser.
 */
export async function loadParadiddleZipProject(
  file: File,
  chosenRlrrPath?: string,
  onProgress?: (pct: number, msg: string) => void,
): Promise<ProjectData> {
  if (file.size > MAX_ZIP_IMPORT_BYTES) {
    throw new Error('O arquivo .zip excede o limite máximo de 50 MB.');
  }
  onProgress?.(10, 'Lendo conteúdo do pacote .zip do Paradiddle...');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = parseZipCentralDirectory(bytes);
  const entryMap = new Map(entries.map((e) => [e.name, e]));

  const rlrrEntries = entries
    .filter((e) => e.name.toLowerCase().endsWith('.rlrr'))
    .sort(
      (a, b) =>
        difficultyRank(inferDifficultyFromFileName(b.name)) -
        difficultyRank(inferDifficultyFromFileName(a.name)),
    );

  if (rlrrEntries.length === 0) {
    throw new Error('Nenhum arquivo .rlrr encontrado dentro do .zip.');
  }

  const targetRlrr = (chosenRlrrPath ? entryMap.get(chosenRlrrPath) : null) || rlrrEntries[0];
  onProgress?.(25, `Lendo partitura ${targetRlrr.name.split('/').pop()}...`);

  const rlrrBytes = await extractZipEntryBytes(bytes, targetRlrr, MAX_RLRR_BYTES);
  const rlrrText = new TextDecoder('utf-8').decode(rlrrBytes);
  const fallbackName = file.name.replace(/\.zip$/i, '').replace(/[_-]+/g, ' ');
  const project = parseRlrrClient(rlrrText, fallbackName);
  project.project_id = `zip_${Date.now()}`;

  // Inspect audioFileData inside the .rlrr to match exact song/drum/preview filenames
  let declaredSong: string[] = [];
  let declaredDrums: string[] = [];
  let declaredPreview = '';
  let declaredCover = '';
  try {
    const rawJson = JSON.parse(rlrrText);
    declaredSong = Array.isArray(rawJson?.audioFileData?.songTracks) ? rawJson.audioFileData.songTracks : [];
    declaredDrums = Array.isArray(rawJson?.audioFileData?.drumTracks) ? rawJson.audioFileData.drumTracks : [];
    declaredPreview = String(rawJson?.audioFileData?.songPreview || '');
    declaredCover = String(rawJson?.recordingMetadata?.coverImagePath || '');
  } catch {
    // ignore
  }

  const findEntryByName = (wanted: string): ZipCentralEntry | undefined => {
    if (!wanted) return undefined;
    const lowerWanted = wanted.toLowerCase().split('/').pop() || wanted.toLowerCase();
    return entries.find((e) => (e.name.split('/').pop() || e.name).toLowerCase() === lowerWanted);
  };

  const audioEntries = entries.filter((e) => /\.(ogg|mp3|wav|m4a|flac)$/i.test(e.name));
  const songEntry =
    declaredSong.map(findEntryByName).find(Boolean) ||
    audioEntries.find((e) => /^song\./i.test(e.name.split('/').pop() || '')) ||
    audioEntries.find((e) => !/^(drums|preview)\./i.test(e.name.split('/').pop() || ''));

  const drumsEntry =
    declaredDrums.map(findEntryByName).find(Boolean) ||
    audioEntries.find((e) => /^drums\./i.test(e.name.split('/').pop() || ''));

  const previewEntry =
    findEntryByName(declaredPreview) ||
    audioEntries.find((e) => /^preview\./i.test(e.name.split('/').pop() || ''));

  const midiEntry = entries.find((e) => /\.(mid|midi)$/i.test(e.name));
  const coverEntry =
    findEntryByName(declaredCover) ||
    entries.find((e) => /\.(jpg|jpeg|png|webp)$/i.test(e.name));

  let songBlob: Blob | undefined;
  let drumsBlob: Blob | undefined;
  let previewBlob: Blob | undefined;
  let midiBlob: Blob | undefined;
  let coverDataUrl: string | undefined;

  if (songEntry) {
    onProgress?.(45, `Extraindo áudio principal (${songEntry.name.split('/').pop()})...`);
    const sBytes = await extractZipEntryBytes(bytes, songEntry, MAX_STORAGE_AUDIO_BYTES);
    const sName = songEntry.name.split('/').pop() || 'song.ogg';
    songBlob = new Blob([new Uint8Array(sBytes)], { type: guessAudioMime(sName) });
    project.stems.song = URL.createObjectURL(songBlob);
    project.stems.songFileName = sName;
  }

  if (drumsEntry && drumsEntry.name !== songEntry?.name) {
    onProgress?.(60, `Extraindo stem de bateria (${drumsEntry.name.split('/').pop()})...`);
    const dBytes = await extractZipEntryBytes(bytes, drumsEntry, MAX_STORAGE_AUDIO_BYTES);
    const dName = drumsEntry.name.split('/').pop() || 'drums.ogg';
    drumsBlob = new Blob([new Uint8Array(dBytes)], { type: guessAudioMime(dName) });
    project.stems.drums = URL.createObjectURL(drumsBlob);
    project.stems.drumsFileName = dName;
  }

  if (previewEntry && previewEntry.name !== songEntry?.name) {
    const pBytes = await extractZipEntryBytes(bytes, previewEntry, 5 * 1024 * 1024);
    previewBlob = new Blob([new Uint8Array(pBytes)], { type: guessAudioMime(previewEntry.name) });
    project.stems.preview = URL.createObjectURL(previewBlob);
  }

  if (midiEntry) {
    const mBytes = await extractZipEntryBytes(bytes, midiEntry, 2 * 1024 * 1024);
    const mName = midiEntry.name.split('/').pop() || 'original.mid';
    midiBlob = new Blob([new Uint8Array(mBytes)], { type: 'audio/midi' });
    project.stems.midi = URL.createObjectURL(midiBlob);
    project.stems.midiFileName = mName;
  }

  if (coverEntry) {
    onProgress?.(72, 'Extraindo capa do álbum...');
    const cBytes = await extractZipEntryBytes(bytes, coverEntry, 10 * 1024 * 1024);
    const ext = coverEntry.name.toLowerCase();
    const cMime = ext.endsWith('.png') ? 'image/png' : ext.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    coverDataUrl = await compressCoverBytesToWebpDataUrl(cBytes, cMime);
  }

  // Compute waveform peaks from extracted audio
  onProgress?.(82, 'Gerando forma de onda para o editor...');
  let songPeaks: number[] = [];
  let drumsPeaks: number[] = [];
  let audioDuration = 0;

  if (songBlob) {
    const w = await computeBlobWaveformPeaks(songBlob);
    songPeaks = w.peaks;
    audioDuration = Math.max(audioDuration, w.duration);
  }
  if (drumsBlob) {
    const w = await computeBlobWaveformPeaks(drumsBlob);
    drumsPeaks = w.peaks;
    audioDuration = Math.max(audioDuration, w.duration);
  }
  if (audioDuration > MAX_SONG_DURATION_SEC) {
    throw new Error(`A música excede o limite máximo de ${Math.round(MAX_SONG_DURATION_SEC / 60)} minutos.`);
  }

  const finalDur = Math.max(project.metadata.length || 0, audioDuration);
  project.metadata.length = Number(finalDur.toFixed(4));
  project.waveform = {
    drums: drumsPeaks.length ? drumsPeaks : songPeaks,
    song: songPeaks.length ? songPeaks : drumsPeaks,
    duration: project.metadata.length,
    peaks_per_second: 20,
  };

  setProjectMedia(project.project_id, {
    songBlob,
    songFileName: project.stems.songFileName,
    drumsBlob,
    drumsFileName: project.stems.drumsFileName,
    previewBlob,
    midiBlob,
    midiFileName: project.stems.midiFileName,
    coverDataUrl: coverDataUrl || undefined,
  });

  onProgress?.(100, `Pacote Paradiddle carregado (${project.events.length} notas)!`);
  return project;
}

/**
 * Creates a clean recording session (blank metronome session OR over a user-uploaded MP3/WAV/OGG backing track)
 * so the drummer can record their own drum chart live via Keyboard, Pads, or Electronic Drum Kit (Web MIDI).
 */
export async function createLiveRecordingProject(params: {
  title: string;
  artist: string;
  bpm: number;
  lengthSec: number;
  backingFile?: File | null;
}): Promise<ProjectData> {
  const safeBpm = Math.max(40, Math.min(260, Math.round(params.bpm || 120)));
  let length = Math.max(8, Math.min(MAX_SONG_DURATION_SEC, Math.round(params.lengthSec || 60)));
  const projectId = `recorded_${Date.now()}`;

  const stems: ProjectData['stems'] = {};
  let songPeaks: number[] = [];

  if (params.backingFile) {
    if (params.backingFile.size > MAX_STORAGE_AUDIO_BYTES) {
      throw new Error('O áudio de acompanhamento excede o limite máximo de 20 MB.');
    }
    const w = await computeBlobWaveformPeaks(params.backingFile);
    if (w.duration > MAX_SONG_DURATION_SEC) {
      throw new Error(`O áudio excede o limite máximo de ${Math.round(MAX_SONG_DURATION_SEC / 60)} minutos.`);
    }
    if (w.duration > 1) {
      length = Number(w.duration.toFixed(3));
      songPeaks = w.peaks;
    }
    stems.song = URL.createObjectURL(params.backingFile);
    stems.songFileName = params.backingFile.name;
    setProjectMedia(projectId, {
      songBlob: params.backingFile,
      songFileName: params.backingFile.name,
    });
  }

  return {
    project_id: projectId,
    source_type: 'audio',
    metadata: {
      title: params.title.trim().slice(0, 80) || 'Minha Gravação',
      artist: params.artist.trim().slice(0, 80) || 'Baterista',
      creator: 'Paradiddle Studio (Gravação ao Vivo)',
      description: 'Gravada ao vivo no Paradiddle Studio',
      length,
      complexity: 3,
      bpm: safeBpm,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events: [],
    bpm_events: [{ time: 0, bpm: safeBpm }],
    stems,
    waveform: {
      drums: songPeaks,
      song: songPeaks,
      duration: length,
      peaks_per_second: 20,
    },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: { total: 0 },
  };
}
