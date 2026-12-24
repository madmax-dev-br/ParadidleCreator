import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  Timestamp,
} from 'firebase/firestore';
import { db, functions, httpsCallable, User } from './config';
import {
  BpmPoint,
  CanonicalDrumId,
  DifficultyName,
  DrumHit,
  ProjectData,
} from '../types/paradiddle';
import { DEFAULT_TRANSCRIPTION_OPTIONS } from '../utils/drumKitConfig';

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
  complexity: number;
  youtubeUrl: string;
  youtubeOffsetMs: number;
  authorUid: string;
  authorName: string;
  authorPhoto: string;
  pieceStats: Record<string, number>;
  downloads: number;
  createdAtMs: number;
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
  complexity: number;
  youtubeUrl: string;
  youtubeOffsetMs: number;
  calibrationOffsetMs: number;
  events: DrumHit[];
  bpmEvents: BpmPoint[];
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

interface FirebaseFunctionsErrorShape {
  code?: string;
  message?: string;
  details?: {
    code?: string;
    retryAfterSec?: number;
  };
}

/** Extract clean PT-BR messages (including rate-limit & quota info) from Callable Functions errors */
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
  // Firebase callable errors put the custom server message directly in err.message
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
  if (code === 'functions/permission-denied') {
    return { message: 'Sem permissão para alterar esta música.', retryAfterSec: 0, isRateLimited: false };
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

/** Resize & square-crop uploaded album cover into a crisp lightweight WebP/JPEG data URL (< 90 KB) */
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
        // Center square crop
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, maxSize, maxSize);
        let dataUrl = canvas.toDataURL('image/webp', 0.82);
        if (!dataUrl.startsWith('data:image/webp') || dataUrl.length > 260000) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/** Generate a clean modern matte-vinyl album cover when no image is uploaded */
export function generateCoverDataUrl(title: string, artist: string, bpm: number): string {
  const size = 400;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Deterministic subtle studio hue from title
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) | 0;
  const accents = ['#ff4d2e', '#f59e0b', '#10b981', '#38bdf8', '#a855f7', '#ec4899'];
  const accent = accents[Math.abs(hash) % accents.length];

  ctx.fillStyle = '#111114';
  ctx.fillRect(0, 0, size, size);

  // Subtle concentric vinyl grooves
  const cx = size / 2;
  const cy = size * 0.43;
  for (let r = 132; r >= 48; r -= 14) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = r === 132 ? accent : 'rgba(255,255,255,0.08)';
    ctx.lineWidth = r === 132 ? 3 : 1.5;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, 24, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, 7, 0, Math.PI * 2);
  ctx.fillStyle = '#111114';
  ctx.fill();

  // Bottom editorial band
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 290, size, 110);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 290, size, 2);

  ctx.fillStyle = '#f4f4f5';
  ctx.font = '700 22px Inter, system-ui, sans-serif';
  const shortTitle = title.length > 24 ? `${title.slice(0, 23)}…` : title || 'Untitled';
  ctx.fillText(shortTitle, 24, 330);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 15px Inter, system-ui, sans-serif';
  const shortArtist = artist.length > 30 ? `${artist.slice(0, 29)}…` : artist || 'Unknown Artist';
  ctx.fillText(shortArtist, 24, 358);

  ctx.fillStyle = '#71717a';
  ctx.font = '600 12px monospace';
  ctx.fillText(`PARADIDDLE STUDIO · ${Math.round(bpm || 120)} BPM`, 24, 384);

  return canvas.toDataURL('image/jpeg', 0.85);
}

/** Convert dataURL to PNG/JPEG Uint8Array for bundling inside Paradiddle ZIP exports */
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

export async function listCommunitySongs(maxItems = 80): Promise<CommunitySongMeta[]> {
  const q = query(collection(db, 'songs'), orderBy('createdAt', 'desc'), limit(maxItems));
  const snap = await getDocs(q);
  const items: CommunitySongMeta[] = [];
  snap.forEach((docSnap) => {
    const d = docSnap.data();
    const ts = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
    items.push({
      id: docSnap.id,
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
      complexity: Number(d.complexity || 3),
      youtubeUrl: String(d.youtubeUrl || ''),
      youtubeOffsetMs: Number(d.youtubeOffsetMs || 0),
      authorUid: String(d.authorUid || ''),
      authorName: String(d.authorName || 'Charter'),
      authorPhoto: String(d.authorPhoto || ''),
      pieceStats: (d.pieceStats as Record<string, number>) || {},
      downloads: Number(d.downloads || 0),
      createdAtMs: ts,
    });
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

  const d = songSnap.data();
  const c = chartSnap.exists() ? chartSnap.data() : { events: [], bpmEvents: [], calibrationOffsetMs: 0 };

  const ts = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
  const meta: CommunitySongMeta = {
    id: songSnap.id,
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
    complexity: Number(d.complexity || 3),
    youtubeUrl: String(d.youtubeUrl || ''),
    youtubeOffsetMs: Number(d.youtubeOffsetMs || 0),
    authorUid: String(d.authorUid || ''),
    authorName: String(d.authorName || 'Charter'),
    authorPhoto: String(d.authorPhoto || ''),
    pieceStats: (d.pieceStats as Record<string, number>) || {},
    downloads: Number(d.downloads || 0),
    createdAtMs: ts,
  };

  // Decode compact stored events {t, i, v, l} or full objects
  const rawEvents = Array.isArray(c.events) ? c.events : [];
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

  const rawBpms = Array.isArray(c.bpmEvents) ? c.bpmEvents : [];
  const bpmEvents: BpmPoint[] =
    rawBpms.length > 0
      ? rawBpms.map((b: Record<string, unknown>) => ({
          time: Number(b.time ?? 0),
          bpm: Number(b.bpm ?? meta.bpm),
        }))
      : [{ time: 0, bpm: meta.bpm }];

  const length = Math.max(
    meta.duration,
    events.length ? events[events.length - 1].time + 2 : 16,
  );

  const project: ProjectData = {
    project_id: `community_${songSnap.id}`,
    source_type: 'rlrr',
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
    stems: {},
    waveform: { drums: [], song: [], duration: length, peaks_per_second: 20 },
    options: DEFAULT_TRANSCRIPTION_OPTIONS,
    has_activations: false,
    stats: meta.pieceStats,
  };

  return { project, meta };
}

// ---- Cloud Functions v2 Callables (rate-limited & server-validated) ----

const publishSongFn = httpsCallable<Record<string, unknown>, { songId: string }>(
  functions,
  'publishSong',
);
const updateSongFn = httpsCallable<Record<string, unknown>, { ok: boolean; songId: string }>(
  functions,
  'updateSong',
);
const deleteSongFn = httpsCallable<{ songId: string }, { ok: boolean; songId: string }>(
  functions,
  'deleteSong',
);
const recordDownloadFn = httpsCallable<{ songId: string }, RecordDownloadResult>(
  functions,
  'recordDownload',
);
const getUserQuotaFn = httpsCallable<Record<string, never>, UserPublishQuota>(
  functions,
  'getUserQuota',
);

export async function fetchUserPublishQuota(): Promise<UserPublishQuota | null> {
  try {
    const res = await getUserQuotaFn({});
    return res.data;
  } catch {
    return null;
  }
}

export async function publishCommunitySong(_user: User, input: PublishSongInput): Promise<string> {
  if (!input.events.length) {
    throw new Error('A partitura precisa ter pelo menos 1 nota de bateria.');
  }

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
    complexity: Math.max(1, Math.min(5, Math.round(input.complexity || 3))),
    youtubeUrl: (input.youtubeUrl || '').trim().slice(0, 240),
    youtubeOffsetMs: Math.max(-30000, Math.min(30000, Math.round(input.youtubeOffsetMs || 0))),
    calibrationOffsetMs: Math.max(-5000, Math.min(5000, Math.round(input.calibrationOffsetMs || 0))),
    events: compactEvents,
    bpmEvents,
  });

  return res.data.songId;
}

export async function updateCommunitySong(
  songId: string,
  updates: Partial<PublishSongInput>,
): Promise<void> {
  const payload: Record<string, unknown> = { songId };
  if (updates.title !== undefined) payload.title = updates.title.trim().slice(0, 120);
  if (updates.artist !== undefined) payload.artist = updates.artist.trim().slice(0, 120);
  if (updates.album !== undefined) payload.album = updates.album.trim().slice(0, 120);
  if (updates.genre !== undefined) payload.genre = updates.genre;
  if (updates.description !== undefined) payload.description = updates.description.trim().slice(0, 1000);
  if (updates.coverDataUrl !== undefined) payload.coverDataUrl = updates.coverDataUrl;
  if (updates.bpm !== undefined) payload.bpm = updates.bpm;
  if (updates.duration !== undefined) payload.duration = updates.duration;
  if (updates.difficulty !== undefined) payload.difficulty = updates.difficulty;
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
  await updateSongFn(payload);
}

export async function deleteCommunitySong(songId: string): Promise<void> {
  await deleteSongFn({ songId });
}

export async function incrementSongDownloads(songId: string): Promise<RecordDownloadResult | null> {
  try {
    const res = await recordDownloadFn({ songId });
    return res.data;
  } catch {
    // non-fatal — download ZIP already succeeded locally
    return null;
  }
}
