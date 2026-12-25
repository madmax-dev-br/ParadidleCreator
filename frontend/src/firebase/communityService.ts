import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import { getDownloadURL, ref as storageRef, uploadBytesResumable } from 'firebase/storage';
import { db, functions, httpsCallable, storage, User } from './config';
import {
  BpmPoint,
  CanonicalDrumId,
  DifficultyName,
  DrumHit,
  ProjectData,
} from '../types/paradiddle';
import { DEFAULT_TRANSCRIPTION_OPTIONS } from '../utils/drumKitConfig';
import {
  MAX_STORAGE_AUDIO_BYTES,
  MAX_STORAGE_MIDI_BYTES,
} from '../utils/localMediaStore';
import {
  convertAudioToParadiddleOgg,
  ensureOggVorbisBlob,
  isOggVorbisBlob,
} from '../utils/oggEncoder';
import {
  buildMidiBytesClient,
  buildRlrrJsonClient,
  buildZipBytesClient,
} from '../utils/browserEngine';

export const SONG_GENRES = [
  'Rock',
  'Metal',
  'Pop',
  'Funk',
  'Jazz',
  'Eletrônica',
  'Indie',
  'MPB / BR',
  'Outros',
] as const;

export type SongGenre = (typeof SONG_GENRES)[number];

export const ALL_DIFFICULTIES: DifficultyName[] = ['Easy', 'Medium', 'Hard', 'Expert'];

export const DIFFICULTY_BADGE_CLASS: Record<DifficultyName, string> = {
  Easy: 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25',
  Medium: 'bg-sky-500/12 text-sky-300 border-sky-500/25',
  Hard: 'bg-amber-500/12 text-amber-300 border-amber-500/25',
  Expert: 'bg-[#ff4d2e]/15 text-[#ff836b] border-[#ff4d2e]/30',
};

function parseDifficultiesField(raw: unknown): DifficultyName[] {
  if (Array.isArray(raw) && raw.length > 0) {
    const validSet = new Set(ALL_DIFFICULTIES);
    const picked = new Set<DifficultyName>();
    for (const item of raw) {
      if (typeof item === 'string' && validSet.has(item as DifficultyName)) {
        picked.add(item as DifficultyName);
      }
    }
    const ordered = ALL_DIFFICULTIES.filter((d) => picked.has(d));
    if (ordered.length > 0) return ordered;
  }
  return [...ALL_DIFFICULTIES];
}

export interface CommunitySongMedia {
  songUrl?: string;
  songFileName?: string;
  songSizeBytes?: number;
  drumsUrl?: string;
  drumsFileName?: string;
  drumsSizeBytes?: number;
  previewUrl?: string;
  previewFileName?: string;
  previewSizeBytes?: number;
  midiUrl?: string;
  midiFileName?: string;
  midiSizeBytes?: number;
}

export interface CommunitySongMeta {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  description: string;
  coverDataUrl: string;
  bpm: number;
  duration: number;
  noteCount: number;
  difficulty: DifficultyName;
  difficulties: DifficultyName[];
  complexity: number;
  youtubeUrl: string;
  youtubeOffsetMs: number;
  authorUid: string;
  authorName: string;
  authorPhoto: string;
  pieceStats: Record<string, number>;
  downloads: number;
  version: number;
  ratingAvg: number;
  ratingCount: number;
  commentCount: number;
  media: CommunitySongMedia;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SongVersionSnapshot {
  id: string;
  version: number;
  changelog: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  description: string;
  coverDataUrl: string;
  bpm: number;
  duration: number;
  noteCount: number;
  difficulty: DifficultyName;
  difficulties: DifficultyName[];
  complexity: number;
  youtubeUrl: string;
  youtubeOffsetMs: number;
  calibrationOffsetMs: number;
  pieceStats: Record<string, number>;
  events: DrumHit[];
  bpmEvents: BpmPoint[];
  createdAtMs: number;
}

export interface SongComment {
  id: string;
  authorUid: string;
  authorName: string;
  authorPhoto: string;
  text: string;
  createdAtMs: number;
}

export interface PublishMediaFiles {
  songBlob?: Blob | null;
  songFileName?: string;
  drumsBlob?: Blob | null;
  drumsFileName?: string;
  previewBlob?: Blob | null;
  midiBlob?: Blob | null;
  midiFileName?: string;
}

export interface PublishSongInput {
  title: string;
  artist: string;
  album: string;
  genre: string;
  description: string;
  coverDataUrl: string;
  bpm: number;
  duration: number;
  difficulty: DifficultyName;
  difficulties?: DifficultyName[];
  complexity: number;
  youtubeUrl: string;
  youtubeOffsetMs: number;
  calibrationOffsetMs: number;
  events: DrumHit[];
  bpmEvents: BpmPoint[];
  mediaFiles?: PublishMediaFiles;
}

export interface UpdateSongInput extends Partial<Omit<PublishSongInput, 'mediaFiles'>> {
  changelog?: string;
}

export interface UserPublishQuota {
  songsPublished: number;
  maxSongs: number;
  hourlyUsed: number;
  hourlyLimit: number;
  hourlyRemaining: number;
  dailyUsed: number;
  dailyLimit: number;
  dailyRemaining: number;
  nextPublishInSec: number;
}

export interface RecordDownloadResult {
  counted: boolean;
  downloads: number;
}

export interface RateSongResult {
  ok: boolean;
  ratingAvg: number;
  ratingCount: number;
  userRating: number;
}

export type SongReportReason =
  | 'inappropriate_content'
  | 'copyright'
  | 'spam_or_fake'
  | 'wrong_audio'
  | 'harassment'
  | 'other';

export const SONG_REPORT_REASONS: Array<{
  id: SongReportReason;
  label: string;
  description: string;
}> = [
  {
    id: 'inappropriate_content',
    label: 'Conteúdo impróprio ou ofensivo',
    description: 'Capa sexual, violenta, ilegal ou texto com palavrões/conteúdo inadequado.',
  },
  {
    id: 'copyright',
    label: 'Violação de direitos autorais (DMCA)',
    description: 'Uso indevido de material protegido ou solicitação de remoção.',
  },
  {
    id: 'spam_or_fake',
    label: 'Spam, faixa vazia ou partitura falsa',
    description: 'Música duplicada, notas aleatórias ou envio apenas para spam.',
  },
  {
    id: 'wrong_audio',
    label: 'Áudio errado, corrompido ou dessincronizado',
    description: 'O áudio não corresponde à música anunciada ou está quebrado.',
  },
  {
    id: 'harassment',
    label: 'Assédio, discurso de ódio ou links maliciosos',
    description: 'Ataques pessoais, golpes ou tentativas de redirecionar para sites externos.',
  },
  {
    id: 'other',
    label: 'Outro motivo',
    description: 'Descreva abaixo o problema encontrado nesta publicação.',
  },
];

export interface McpApiKeySummary {
  id: string;
  label: string;
  keyPrefix: string;
  scopes: string[];
  usageCount: number;
  createdAtMs: number;
  lastUsedAtMs: number | null;
}

export const MCP_ENDPOINT_URL = 'https://southamerica-east1-paradiddle-studio.cloudfunctions.net/mcp';

interface FirebaseFunctionsErrorShape {
  code?: string;
  message?: string;
  details?: {
    code?: string;
    retryAfterSec?: number;
  };
}

function parseMediaField(raw: unknown): CommunitySongMedia {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const m = raw as Record<string, unknown>;
  const out: CommunitySongMedia = {};
  if (typeof m.songUrl === 'string' && m.songUrl) out.songUrl = m.songUrl;
  if (typeof m.songFileName === 'string' && m.songFileName) out.songFileName = m.songFileName;
  if (typeof m.songSizeBytes === 'number') out.songSizeBytes = m.songSizeBytes;
  if (typeof m.drumsUrl === 'string' && m.drumsUrl) out.drumsUrl = m.drumsUrl;
  if (typeof m.drumsFileName === 'string' && m.drumsFileName) out.drumsFileName = m.drumsFileName;
  if (typeof m.drumsSizeBytes === 'number') out.drumsSizeBytes = m.drumsSizeBytes;
  if (typeof m.previewUrl === 'string' && m.previewUrl) out.previewUrl = m.previewUrl;
  if (typeof m.previewFileName === 'string' && m.previewFileName) out.previewFileName = m.previewFileName;
  if (typeof m.previewSizeBytes === 'number') out.previewSizeBytes = m.previewSizeBytes;
  if (typeof m.midiUrl === 'string' && m.midiUrl) out.midiUrl = m.midiUrl;
  if (typeof m.midiFileName === 'string' && m.midiFileName) out.midiFileName = m.midiFileName;
  if (typeof m.midiSizeBytes === 'number') out.midiSizeBytes = m.midiSizeBytes;
  return out;
}

function decodeSongMetaDoc(id: string, d: Record<string, unknown>): CommunitySongMeta {
  const createdTs = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
  const updatedTs = d.updatedAt instanceof Timestamp ? d.updatedAt.toMillis() : createdTs;
  return {
    id,
    title: String(d.title || 'Untitled'),
    artist: String(d.artist || 'Unknown Artist'),
    album: String(d.album || ''),
    genre: String(d.genre || 'Rock'),
    description: String(d.description || ''),
    coverDataUrl: String(d.coverDataUrl || ''),
    bpm: Number(d.bpm || 120),
    duration: Number(d.duration || 0),
    noteCount: Number(d.noteCount || 0),
    difficulty: (d.difficulty as DifficultyName) || 'Expert',
    difficulties: parseDifficultiesField(d.difficulties),
    complexity: Number(d.complexity || 3),
    youtubeUrl: String(d.youtubeUrl || ''),
    youtubeOffsetMs: Number(d.youtubeOffsetMs || 0),
    authorUid: String(d.authorUid || ''),
    authorName: String(d.authorName || 'Charter'),
    authorPhoto: String(d.authorPhoto || ''),
    pieceStats: (d.pieceStats as Record<string, number>) || {},
    downloads: Number(d.downloads || 0),
    version: Math.max(1, Math.round(Number(d.version || 1))),
    ratingAvg: Number(d.ratingAvg || 0),
    ratingCount: Number(d.ratingCount || 0),
    commentCount: Number(d.commentCount || 0),
    media: parseMediaField(d.media),
    createdAtMs: createdTs,
    updatedAtMs: updatedTs,
  };
}

function decodeStoredEvents(rawEvents: unknown): DrumHit[] {
  if (!Array.isArray(rawEvents)) return [];
  const events: DrumHit[] = rawEvents.map((raw: unknown, idx: number) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      return {
        id: `c_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        time: Number(obj.t ?? obj.time ?? 0),
        instrument: String(obj.i ?? obj.instrument ?? 'snare') as CanonicalDrumId,
        velocity: Math.max(1, Math.min(127, Math.round(Number(obj.v ?? obj.velocity ?? 100)))),
        loc: Number(obj.l ?? obj.loc ?? 0),
        confidence: 1.0,
      };
    }
    return {
      id: `c_${idx}`,
      time: 0,
      instrument: 'snare' as CanonicalDrumId,
      velocity: 100,
      loc: 0,
      confidence: 1.0,
    };
  });
  events.sort((a, b) => a.time - b.time);
  return events;
}

function decodeStoredBpmEvents(rawBpms: unknown, fallbackBpm: number): BpmPoint[] {
  if (Array.isArray(rawBpms) && rawBpms.length > 0) {
    return rawBpms.map((b: Record<string, unknown>) => ({
      time: Number(b.time ?? 0),
      bpm: Number(b.bpm ?? fallbackBpm),
    }));
  }
  return [{ time: 0, bpm: fallbackBpm }];
}

/** Extract clean PT-BR messages (including rate-limit, quota & moderation rejections) from Callable Functions errors */
export function extractFunctionError(err: unknown, fallback = 'Erro ao comunicar com o servidor.'): {
  message: string;
  retryAfterSec: number;
  isRateLimited: boolean;
} {
  const e = (err ?? {}) as FirebaseFunctionsErrorShape;
  const code = String(e.code || '');
  const retryAfterSec =
    typeof e.details?.retryAfterSec === 'number' && Number.isFinite(e.details.retryAfterSec)
      ? Math.max(0, Math.ceil(e.details.retryAfterSec))
      : 0;
  const isRateLimited = code === 'functions/resource-exhausted';

  const rawMsg = typeof e.message === 'string' ? e.message.trim() : '';
  if (rawMsg && !/^FirebaseError:\s*internal$/i.test(rawMsg) && rawMsg !== 'internal') {
    return {
      message: rawMsg.replace(/^FirebaseError:\s*/i, ''),
      retryAfterSec,
      isRateLimited,
    };
  }

  if (code === 'functions/unauthenticated') {
    return { message: 'Faça login para executar esta ação.', retryAfterSec: 0, isRateLimited: false };
  }
  if (code === 'functions/permission-denied' || code === 'storage/unauthorized') {
    return { message: 'Sem permissão para alterar ou enviar este arquivo.', retryAfterSec: 0, isRateLimited: false };
  }
  if (isRateLimited) {
    return {
      message: 'Muitas solicitações em sequência. Aguarde alguns instantes e tente novamente.',
      retryAfterSec,
      isRateLimited: true,
    };
  }
  if (code === 'functions/unavailable') {
    return { message: 'Servidor temporariamente indisponível. Tente novamente em instantes.', retryAfterSec: 0, isRateLimited: false };
  }

  return { message: fallback, retryAfterSec, isRateLimited };
}

/** Resize & square-crop uploaded album cover into a Paradiddle-compatible JPEG data URL (< 90 KB) */
export function compressCoverImage(file: File, maxSize = 400): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Falha ao ler imagem.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagem inválido.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = maxSize;
        canvas.height = maxSize;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas indisponível.'));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.fillStyle = '#09090b';
        ctx.fillRect(0, 0, maxSize, maxSize);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, maxSize, maxSize);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/** Generate a clean centered matte-vinyl album disc (no text, no clipping) when no photo is uploaded */
export function generateCoverDataUrl(title: string, _artist = '', _bpm = 120): string {
  const size = 400;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) | 0;
  const accents = ['#ff4d2e', '#f59e0b', '#10b981', '#38bdf8', '#a855f7', '#ec4899'];
  const accent = accents[Math.abs(hash) % accents.length];

  // Matte dark sleeve background
  ctx.fillStyle = '#0d0d10';
  ctx.fillRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;
  const outerR = 144; // 56px margin on all 4 sides — never clips!

  // Vinyl disc body
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.fillStyle = '#151519';
  ctx.fill();

  // Concentric matte vinyl grooves
  for (let r = outerR - 14; r >= 54; r -= 14) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Outer accent rim
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.stroke();

  // Center vinyl label
  ctx.beginPath();
  ctx.arc(cx, cy, 40, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, 33, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(0,0,0,0.22)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Spindle hole
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fillStyle = '#0d0d10';
  ctx.fill();

  const webp = canvas.toDataURL('image/webp', 0.8);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.8);
}

/** Convert dataURL to raw bytes */
export function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  if (!dataUrl || !dataUrl.includes(',')) return null;
  try {
    const b64 = dataUrl.split(',')[1];
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  } catch {
    return null;
  }
}

/**
 * Convert cover dataURL into genuine PNG or JPEG bytes with matching Paradiddle-safe filename
 * (`cover.jpg` or `cover.png`). Automatically transcodes legacy WebP data URLs to JPEG so
 * Unreal Engine 4 / Paradiddle VR on Quest 3 always renders the album cover cleanly!
 */
export async function extractParadiddleCover(
  dataUrl: string,
): Promise<{ fileName: string; data: Uint8Array } | null> {
  if (!dataUrl || !dataUrl.includes(',')) return null;
  if (dataUrl.startsWith('data:image/webp')) {
    try {
      const converted = await new Promise<string>((resolve, reject) => {
        const img = new Image();
        img.onerror = () => reject(new Error('invalid cover'));
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = img.width || 400;
          c.height = img.height || 400;
          const ctx = c.getContext('2d');
          if (!ctx) return reject(new Error('no canvas'));
          ctx.drawImage(img, 0, 0);
          resolve(c.toDataURL('image/jpeg', 0.88));
        };
        img.src = dataUrl;
      });
      const bytes = dataUrlToBytes(converted);
      return bytes ? { fileName: 'cover.jpg', data: bytes } : null;
    } catch {
      return null;
    }
  }
  const bytes = dataUrlToBytes(dataUrl);
  if (!bytes) return null;
  const fileName = dataUrl.startsWith('data:image/png') ? 'cover.png' : 'cover.jpg';
  return { fileName, data: bytes };
}

export async function listCommunitySongs(maxItems = 80): Promise<CommunitySongMeta[]> {
  const q = query(collection(db, 'songs'), orderBy('createdAt', 'desc'), limit(maxItems));
  const snap = await getDocs(q);
  const items: CommunitySongMeta[] = [];
  snap.forEach((docSnap) => {
    items.push(decodeSongMetaDoc(docSnap.id, docSnap.data() as Record<string, unknown>));
  });
  return items;
}

export async function listMyCommunitySongs(uid: string): Promise<CommunitySongMeta[]> {
  const q = query(
    collection(db, 'songs'),
    where('authorUid', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(50),
  );
  const snap = await getDocs(q);
  const items: CommunitySongMeta[] = [];
  snap.forEach((docSnap) => {
    items.push(decodeSongMetaDoc(docSnap.id, docSnap.data() as Record<string, unknown>));
  });
  return items;
}

export async function loadCommunitySongFull(
  songId: string,
): Promise<{ project: ProjectData; meta: CommunitySongMeta }> {
  const [songSnap, chartSnap] = await Promise.all([
    getDoc(doc(db, 'songs', songId)),
    getDoc(doc(db, 'songs', songId, 'chart', 'main')),
  ]);

  if (!songSnap.exists()) {
    throw new Error('Música não encontrada na comunidade.');
  }

  const meta = decodeSongMetaDoc(songSnap.id, songSnap.data() as Record<string, unknown>);
  const c = chartSnap.exists() ? chartSnap.data() : { events: [], bpmEvents: [], calibrationOffsetMs: 0 };

  const events = decodeStoredEvents(c.events);
  const bpmEvents = decodeStoredBpmEvents(c.bpmEvents, meta.bpm);
  const length = Math.max(meta.duration, events.length ? events[events.length - 1].time + 2 : 16);

  const project: ProjectData = {
    project_id: `community_${songSnap.id}`,
    source_type: meta.media.songUrl ? 'audio' : meta.media.midiUrl ? 'midi' : 'rlrr',
    metadata: {
      title: meta.title,
      artist: meta.artist,
      creator: meta.authorName,
      description: meta.description,
      length,
      complexity: meta.complexity,
      bpm: meta.bpm,
      calibration_offset_ms: Number(c.calibrationOffsetMs || 0),
      youtube_url: meta.youtubeUrl,
      youtube_offset_ms: meta.youtubeOffsetMs,
    },
    events,
    bpm_events: bpmEvents,
    stems: {
      song: meta.media.songUrl || null,
      drums: meta.media.drumsUrl || null,
      preview: meta.media.previewUrl || null,
      midi: meta.media.midiUrl || null,
      songFileName: meta.media.songFileName,
      drumsFileName: meta.media.drumsFileName,
      midiFileName: meta.media.midiFileName,
    },
    waveform: { drums: [], song: [], duration: length, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: meta.pieceStats,
  };

  return { project, meta };
}

export async function listSongVersions(songId: string): Promise<SongVersionSnapshot[]> {
  const q = query(
    collection(db, 'songs', songId, 'versions'),
    orderBy('version', 'desc'),
    limit(50),
  );
  const snap = await getDocs(q);
  const out: SongVersionSnapshot[] = [];
  snap.forEach((docSnap) => {
    const d = docSnap.data() as Record<string, unknown>;
    const bpm = Number(d.bpm || 120);
    out.push({
      id: docSnap.id,
      version: Math.max(1, Math.round(Number(d.version || 1))),
      changelog: String(d.changelog || 'Atualização'),
      title: String(d.title || 'Untitled'),
      artist: String(d.artist || 'Unknown Artist'),
      album: String(d.album || ''),
      genre: String(d.genre || 'Rock'),
      description: String(d.description || ''),
      coverDataUrl: String(d.coverDataUrl || ''),
      bpm,
      duration: Number(d.duration || 0),
      noteCount: Number(d.noteCount || 0),
      difficulty: (d.difficulty as DifficultyName) || 'Expert',
      difficulties: parseDifficultiesField(d.difficulties),
      complexity: Number(d.complexity || 3),
      youtubeUrl: String(d.youtubeUrl || ''),
      youtubeOffsetMs: Number(d.youtubeOffsetMs || 0),
      calibrationOffsetMs: Number(d.calibrationOffsetMs || 0),
      pieceStats: (d.pieceStats as Record<string, number>) || {},
      events: decodeStoredEvents(d.events),
      bpmEvents: decodeStoredBpmEvents(d.bpmEvents, bpm),
      createdAtMs: d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now(),
    });
  });
  return out;
}

export function versionSnapshotToProject(
  meta: CommunitySongMeta,
  ver: SongVersionSnapshot,
): ProjectData {
  const length = Math.max(ver.duration, ver.events.length ? ver.events[ver.events.length - 1].time + 2 : 16);
  return {
    project_id: `community_${meta.id}_v${ver.version}`,
    source_type: meta.media.songUrl ? 'audio' : 'rlrr',
    metadata: {
      title: `${ver.title} (v${ver.version})`,
      artist: ver.artist,
      creator: meta.authorName,
      description: ver.description,
      length,
      complexity: ver.complexity,
      bpm: ver.bpm,
      calibration_offset_ms: ver.calibrationOffsetMs,
      youtube_url: ver.youtubeUrl,
      youtube_offset_ms: ver.youtubeOffsetMs,
    },
    events: ver.events,
    bpm_events: ver.bpmEvents,
    stems: {
      song: meta.media.songUrl || null,
      drums: meta.media.drumsUrl || null,
      preview: meta.media.previewUrl || null,
      midi: meta.media.midiUrl || null,
      songFileName: meta.media.songFileName,
      drumsFileName: meta.media.drumsFileName,
      midiFileName: meta.media.midiFileName,
    },
    waveform: { drums: [], song: [], duration: length, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: ver.pieceStats,
  };
}

export async function listSongComments(songId: string): Promise<SongComment[]> {
  const q = query(
    collection(db, 'songs', songId, 'comments'),
    orderBy('createdAt', 'desc'),
    limit(80),
  );
  const snap = await getDocs(q);
  const out: SongComment[] = [];
  snap.forEach((docSnap) => {
    const d = docSnap.data() as Record<string, unknown>;
    out.push({
      id: docSnap.id,
      authorUid: String(d.authorUid || ''),
      authorName: String(d.authorName || 'Baterista'),
      authorPhoto: String(d.authorPhoto || ''),
      text: String(d.text || ''),
      createdAtMs: d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now(),
    });
  });
  return out;
}

export async function getMySongRating(songId: string, uid: string): Promise<number> {
  try {
    const snap = await getDoc(doc(db, 'songs', songId, 'ratings', uid));
    if (!snap.exists()) return 0;
    return Math.max(0, Math.min(5, Math.round(Number(snap.data()?.rating || 0))));
  } catch {
    return 0;
  }
}

// ---- Cloud Functions v2 Callables (rate-limited, moderated & server-validated) ----

const publishSongFn = httpsCallable<Record<string, unknown>, { songId: string; version: number }>(
  functions,
  'publishSong',
);
const finalizeSongMediaFn = httpsCallable<
  Record<string, unknown>,
  { ok: boolean; media: CommunitySongMedia }
>(functions, 'finalizeSongMedia');
const updateSongFn = httpsCallable<
  Record<string, unknown>,
  { ok: boolean; songId: string; version: number }
>(functions, 'updateSong');
const restoreSongVersionFn = httpsCallable<
  { songId: string; targetVersion: number },
  { ok: boolean; songId: string; version: number }
>(functions, 'restoreSongVersion');
const deleteSongFn = httpsCallable<{ songId: string }, { ok: boolean; songId: string }>(
  functions,
  'deleteSong',
);
const rateSongFn = httpsCallable<{ songId: string; rating: number }, RateSongResult>(
  functions,
  'rateSong',
);
const addCommentFn = httpsCallable<
  { songId: string; text: string },
  { ok: boolean; comment: SongComment }
>(functions, 'addComment');
const deleteCommentFn = httpsCallable<
  { songId: string; commentId: string },
  { ok: boolean; commentId: string }
>(functions, 'deleteComment');
const reportSongFn = httpsCallable<
  { songId: string; reason: SongReportReason; details: string },
  { ok: boolean; reportId: string }
>(functions, 'reportSong');
const recordDownloadFn = httpsCallable<{ songId: string }, RecordDownloadResult>(
  functions,
  'recordDownload',
);
const getUserQuotaFn = httpsCallable<Record<string, never>, UserPublishQuota>(
  functions,
  'getUserQuota',
);
const createApiKeyFn = httpsCallable<
  { label?: string },
  { rawKey: string; key: McpApiKeySummary }
>(functions, 'createApiKey');
const listApiKeysFn = httpsCallable<Record<string, never>, { keys: McpApiKeySummary[] }>(
  functions,
  'listApiKeys',
);
const revokeApiKeyFn = httpsCallable<{ keyId: string }, { ok: boolean }>(
  functions,
  'revokeApiKey',
);
const updateUserProfileFn = httpsCallable<
  { displayName?: string; avatarBase64?: string; removePhoto?: boolean },
  { ok: boolean; displayName: string; photoURL: string; songsUpdated: number }
>(functions, 'updateUserProfile');

export async function updateMyProfile(input: {
  displayName?: string;
  avatarBase64?: string;
  removePhoto?: boolean;
}): Promise<{ displayName: string; photoURL: string; songsUpdated: number }> {
  const res = await updateUserProfileFn(input);
  return {
    displayName: res.data.displayName,
    photoURL: res.data.photoURL,
    songsUpdated: res.data.songsUpdated,
  };
}

export async function createMcpApiKey(
  label: string,
): Promise<{ rawKey: string; key: McpApiKeySummary }> {
  const res = await createApiKeyFn({ label });
  return res.data;
}

export async function listMcpApiKeys(): Promise<McpApiKeySummary[]> {
  const res = await listApiKeysFn({});
  return res.data.keys || [];
}

export async function revokeMcpApiKey(keyId: string): Promise<void> {
  await revokeApiKeyFn({ keyId });
}

export async function fetchUserPublishQuota(): Promise<UserPublishQuota | null> {
  try {
    const res = await getUserQuotaFn({});
    return res.data;
  } catch {
    return null;
  }
}

function uploadBlobWithProgress(
  path: string,
  blob: Blob,
  contentType: string,
  onPct: (pct: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const fileRef = storageRef(storage, path);
    const task = uploadBytesResumable(fileRef, blob, {
      contentType,
      cacheControl: 'public, max-age=31536000, immutable',
    });
    task.on(
      'state_changed',
      (snap) => {
        if (snap.totalBytes > 0) {
          onPct((snap.bytesTransferred / snap.totalBytes) * 100);
        }
      },
      (err) => reject(err),
      async () => {
        try {
          const url = await getDownloadURL(task.snapshot.ref);
          resolve(url);
        } catch (err) {
          reject(err);
        }
      },
    );
  });
}

export async function publishCommunitySong(
  _user: User,
  input: PublishSongInput,
  onProgress?: (pct: number, label: string) => void,
): Promise<string> {
  if (!input.events.length) {
    throw new Error('A partitura precisa ter pelo menos 1 nota de bateria.');
  }

  const mf = input.mediaFiles;
  if (mf?.midiBlob && mf.midiBlob.size > MAX_STORAGE_MIDI_BYTES) {
    throw new Error('O arquivo MIDI excede o limite de 2 MB.');
  }

  let readySongOgg: Blob | null = null;
  let readyPreviewOgg: Blob | null = null;
  let readyDrumsOgg: Blob | null = null;

  if (mf?.songBlob) {
    const converted = await convertAudioToParadiddleOgg(
      mf.songBlob,
      (pct, label) => onProgress?.(Math.round(pct * 0.35), label),
      mf.previewBlob,
    );
    readySongOgg = converted.songOgg;
    readyPreviewOgg = converted.previewOgg;
    if (readySongOgg.size > MAX_STORAGE_AUDIO_BYTES) {
      throw new Error('O arquivo song.ogg convertido excede o limite máximo de 25 MB.');
    }
  }
  if (mf?.drumsBlob) {
    onProgress?.(36, 'Verificando stem de bateria em Ogg Vorbis (drums.ogg)...');
    readyDrumsOgg = await ensureOggVorbisBlob(mf.drumsBlob);
    if (readyDrumsOgg.size > MAX_STORAGE_AUDIO_BYTES) {
      throw new Error('O stem drums.ogg excede o limite máximo de 25 MB.');
    }
  }

  const hasAnyMedia = Boolean(readySongOgg || readyDrumsOgg || readyPreviewOgg || mf?.midiBlob);

  const cappedEvents = input.events.slice(0, 18000);
  const compactEvents = cappedEvents.map((e) => ({
    t: Number(Math.max(0, e.time).toFixed(4)),
    i: e.instrument,
    v: Math.max(1, Math.min(127, Math.round(e.velocity))),
    l: Math.max(0, Math.round(e.loc || 0)),
  }));

  const bpmEvents =
    input.bpmEvents.length > 0
      ? input.bpmEvents.slice(0, 400).map((b) => ({
          time: Number(Math.max(0, b.time).toFixed(4)),
          bpm: Number(Math.max(30, Math.min(320, b.bpm)).toFixed(2)),
        }))
      : [{ time: 0, bpm: Number(Math.max(30, Math.min(320, input.bpm || 120)).toFixed(2)) }];

  const safeTitle = input.title.trim().slice(0, 120);
  const safeArtist = input.artist.trim().slice(0, 120);
  const safeAlbum = input.album.trim().slice(0, 120);
  const safeDesc = input.description.trim().slice(0, 1000);
  const cover =
    input.coverDataUrl && input.coverDataUrl.length <= 340000
      ? input.coverDataUrl
      : generateCoverDataUrl(safeTitle, safeArtist, input.bpm);

  const lastNoteTime = cappedEvents[cappedEvents.length - 1]?.time || 10;
  const duration = Math.max(
    1,
    Math.min(3600, Number(Math.max(input.duration || 0, lastNoteTime + 1).toFixed(2))),
  );

  onProgress?.(40, 'Analisando texto, capa (SafeSearch IA) e partitura...');

  const res = await publishSongFn({
    title: safeTitle,
    artist: safeArtist,
    album: safeAlbum,
    genre: input.genre || 'Rock',
    description: safeDesc,
    coverDataUrl: cover,
    bpm: Number(Math.max(30, Math.min(320, input.bpm || 120)).toFixed(2)),
    duration,
    difficulty: input.difficulty || 'Expert',
    difficulties:
      input.difficulties && input.difficulties.length > 0
        ? input.difficulties
        : [...ALL_DIFFICULTIES],
    complexity: Math.max(1, Math.min(5, Math.round(input.complexity || 3))),
    youtubeUrl: (input.youtubeUrl || '').trim().slice(0, 240),
    youtubeOffsetMs: Math.max(-30000, Math.min(30000, Math.round(input.youtubeOffsetMs || 0))),
    calibrationOffsetMs: Math.max(-5000, Math.min(5000, Math.round(input.calibrationOffsetMs || 0))),
    events: compactEvents,
    bpmEvents,
    expectMediaUpload: hasAnyMedia,
  });

  const songId = res.data.songId;

  if (hasAnyMedia) {
    const tasks: Array<{
      slot: 'song' | 'drums' | 'preview' | 'midi';
      fileName: string;
      contentType: string;
      blob: Blob;
    }> = [];

    if (readySongOgg) {
      tasks.push({ slot: 'song', fileName: 'song.ogg', contentType: 'audio/ogg', blob: readySongOgg });
    }
    if (readyDrumsOgg) {
      tasks.push({ slot: 'drums', fileName: 'drums.ogg', contentType: 'audio/ogg', blob: readyDrumsOgg });
    }
    if (readyPreviewOgg) {
      tasks.push({ slot: 'preview', fileName: 'preview.ogg', contentType: 'audio/ogg', blob: readyPreviewOgg });
    }
    if (mf?.midiBlob) {
      tasks.push({
        slot: 'midi',
        fileName: 'original.mid',
        contentType: 'audio/midi',
        blob: mf.midiBlob,
      });
    }

    const finalizePayload: Record<string, unknown> = { songId };
    const totalBytes = tasks.reduce((acc, t) => acc + t.blob.size, 0) || 1;
    let completedBytes = 0;

    for (const t of tasks) {
      const url = await uploadBlobWithProgress(
        `songs/${songId}/${t.fileName}`,
        t.blob,
        t.contentType,
        (filePct) => {
          const uploadedSoFar = completedBytes + (filePct / 100) * t.blob.size;
          const overall = Math.round(45 + (uploadedSoFar / totalBytes) * 47);
          onProgress?.(overall, `Enviando ${t.fileName} para o Firebase Storage (${Math.round(filePct)}%)...`);
        },
      );
      completedBytes += t.blob.size;
      if (t.slot === 'song') finalizePayload.songFile = { fileName: t.fileName, downloadUrl: url };
      if (t.slot === 'drums') finalizePayload.drumsFile = { fileName: t.fileName, downloadUrl: url };
      if (t.slot === 'preview') finalizePayload.previewFile = { fileName: t.fileName, downloadUrl: url };
      if (t.slot === 'midi') finalizePayload.midiFile = { fileName: t.fileName, downloadUrl: url };
    }

    onProgress?.(95, 'Verificando arquivos no servidor...');
    await finalizeSongMediaFn(finalizePayload);
  }

  onProgress?.(100, 'Publicada com sucesso!');
  return songId;
}

export async function updateCommunitySong(
  songId: string,
  updates: UpdateSongInput,
): Promise<{ version: number }> {
  const payload: Record<string, unknown> = { songId };
  if (updates.changelog !== undefined) payload.changelog = updates.changelog.trim().slice(0, 240);
  if (updates.title !== undefined) payload.title = updates.title.trim().slice(0, 120);
  if (updates.artist !== undefined) payload.artist = updates.artist.trim().slice(0, 120);
  if (updates.album !== undefined) payload.album = updates.album.trim().slice(0, 120);
  if (updates.genre !== undefined) payload.genre = updates.genre;
  if (updates.description !== undefined) payload.description = updates.description.trim().slice(0, 1000);
  if (updates.coverDataUrl !== undefined) payload.coverDataUrl = updates.coverDataUrl;
  if (updates.bpm !== undefined) payload.bpm = updates.bpm;
  if (updates.duration !== undefined) payload.duration = updates.duration;
  if (updates.difficulty !== undefined) payload.difficulty = updates.difficulty;
  if (updates.difficulties !== undefined) payload.difficulties = updates.difficulties;
  if (updates.complexity !== undefined) payload.complexity = updates.complexity;
  if (updates.youtubeUrl !== undefined) payload.youtubeUrl = updates.youtubeUrl.trim().slice(0, 240);
  if (updates.youtubeOffsetMs !== undefined) payload.youtubeOffsetMs = updates.youtubeOffsetMs;
  if (updates.calibrationOffsetMs !== undefined) payload.calibrationOffsetMs = updates.calibrationOffsetMs;
  if (updates.events) {
    payload.events = updates.events.slice(0, 18000).map((e) => ({
      t: Number(Math.max(0, e.time).toFixed(4)),
      i: e.instrument,
      v: Math.max(1, Math.min(127, Math.round(e.velocity))),
      l: Math.max(0, Math.round(e.loc || 0)),
    }));
  }
  if (updates.bpmEvents) {
    payload.bpmEvents = updates.bpmEvents.slice(0, 400);
  }
  const res = await updateSongFn(payload);
  return { version: res.data.version };
}

export async function restoreCommunitySongVersion(
  songId: string,
  targetVersion: number,
): Promise<{ version: number }> {
  const res = await restoreSongVersionFn({ songId, targetVersion });
  return { version: res.data.version };
}

export async function deleteCommunitySong(songId: string): Promise<void> {
  await deleteSongFn({ songId });
}

export async function rateCommunitySong(songId: string, rating: number): Promise<RateSongResult> {
  const res = await rateSongFn({ songId, rating });
  return res.data;
}

export async function addSongComment(songId: string, text: string): Promise<SongComment> {
  const res = await addCommentFn({ songId, text });
  return res.data.comment;
}

export async function deleteSongComment(songId: string, commentId: string): Promise<void> {
  await deleteCommentFn({ songId, commentId });
}

export async function reportCommunitySong(
  songId: string,
  reason: SongReportReason,
  details: string,
): Promise<{ ok: boolean; reportId: string }> {
  const res = await reportSongFn({ songId, reason, details });
  return res.data;
}

export async function incrementSongDownloads(songId: string): Promise<RecordDownloadResult | null> {
  try {
    const res = await recordDownloadFn({ songId });
    return res.data;
  } catch {
    return null;
  }
}

/**
 * Download a full Paradiddle VR ready `.zip` bundle for any community song
 * (guarantees 44.1 kHz stereo `song.ogg` + `preview.ogg`, optional `drums.ogg`,
 * real `cover.jpg`/`cover.png`, `.mid`, and all 4 `.rlrr` difficulties).
 */
export async function downloadCommunitySongZip(
  song: CommunitySongMeta,
): Promise<RecordDownloadResult | null> {
  const { project, meta } = await loadCommunitySongFull(song.id);
  const safeTitle = (song.title || 'Paradiddle_Song').replace(/[^\w\-]+/g, '_');
  const enc = new TextEncoder();

  const extraFiles: Array<{ name: string; data: Uint8Array }> = [];
  let bundledSongFile: string | undefined;
  let bundledDrumsFile: string | undefined;
  let bundledPreviewFile: string | undefined;

  let fetchedPreviewBlob: Blob | null = null;
  if (meta.media.previewUrl) {
    try {
      const pr = await fetch(meta.media.previewUrl);
      if (pr.ok) fetchedPreviewBlob = await pr.blob();
    } catch {
      // synthesize preview.ogg below if song exists
    }
  }

  if (meta.media.songUrl) {
    try {
      const resp = await fetch(meta.media.songUrl);
      if (resp.ok) {
        const rawSongBlob = await resp.blob();
        if (
          (await isOggVorbisBlob(rawSongBlob)) &&
          fetchedPreviewBlob &&
          (await isOggVorbisBlob(fetchedPreviewBlob))
        ) {
          bundledSongFile = 'song.ogg';
          bundledPreviewFile = 'preview.ogg';
          extraFiles.push({
            name: `${safeTitle}/song.ogg`,
            data: new Uint8Array(await rawSongBlob.arrayBuffer()),
          });
          extraFiles.push({
            name: `${safeTitle}/preview.ogg`,
            data: new Uint8Array(await fetchedPreviewBlob.arrayBuffer()),
          });
        } else {
          const { songOgg, previewOgg } = await convertAudioToParadiddleOgg(
            rawSongBlob,
            undefined,
            fetchedPreviewBlob,
          );
          bundledSongFile = 'song.ogg';
          bundledPreviewFile = 'preview.ogg';
          extraFiles.push({
            name: `${safeTitle}/song.ogg`,
            data: new Uint8Array(await songOgg.arrayBuffer()),
          });
          extraFiles.push({
            name: `${safeTitle}/preview.ogg`,
            data: new Uint8Array(await previewOgg.arrayBuffer()),
          });
        }
      }
    } catch {
      // fall back to chart-only if storage fetch fails
    }
  }

  if (meta.media.drumsUrl) {
    try {
      const resp = await fetch(meta.media.drumsUrl);
      if (resp.ok) {
        const drumsOgg = await ensureOggVorbisBlob(await resp.blob());
        bundledDrumsFile = 'drums.ogg';
        extraFiles.push({
          name: `${safeTitle}/drums.ogg`,
          data: new Uint8Array(await drumsOgg.arrayBuffer()),
        });
      }
    } catch {
      // non-fatal
    }
  }

  const coverEntry = await extractParadiddleCover(song.coverDataUrl);
  if (coverEntry) {
    extraFiles.push({ name: `${safeTitle}/${coverEntry.fileName}`, data: coverEntry.data });
  }

  const audioOpts = {
    songTrack: bundledSongFile,
    drumTrack: bundledDrumsFile,
    previewTrack: bundledPreviewFile,
    coverImagePath: coverEntry ? coverEntry.fileName : '',
  };

  const diffs: DifficultyName[] =
    meta.difficulties && meta.difficulties.length > 0
      ? meta.difficulties
      : [...ALL_DIFFICULTIES];
  const entries: Array<{ name: string; data: Uint8Array }> = diffs.map((d) => ({
    name: `${safeTitle}/${safeTitle}_${d}.rlrr`,
    data: enc.encode(buildRlrrJsonClient(project.metadata, project.events, project.bpm_events, d, audioOpts)),
  }));

  let bundledOrigMidi = false;
  if (meta.media.midiUrl) {
    try {
      const resp = await fetch(meta.media.midiUrl);
      if (resp.ok) {
        extraFiles.push({
          name: `${safeTitle}/${safeTitle}_original.mid`,
          data: new Uint8Array(await resp.arrayBuffer()),
        });
        bundledOrigMidi = true;
      }
    } catch {
      // non-fatal
    }
  }
  if (!bundledOrigMidi) {
    entries.push({
      name: `${safeTitle}/${safeTitle}_drums.mid`,
      data: buildMidiBytesClient(project.metadata, project.events, project.bpm_events, 'Expert'),
    });
  }

  entries.push(...extraFiles);

  const zipBytes = buildZipBytesClient(entries);
  const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeTitle}_Paradiddle.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  return incrementSongDownloads(song.id);
}
