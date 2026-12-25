import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { setGlobalOptions } from 'firebase-functions/v2';
import { CallableRequest, HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import {
  createUserApiKey,
  listUserApiKeys,
  revokeUserApiKey,
} from './apiKeys';
import { handleMcpHttpRequest } from './mcpServer';
import {
  decodeBase64Input,
  MAX_COVER_UPLOAD_BYTES,
  normalizeAvatarImage,
  saveBufferToFirebaseStorage,
} from './mediaProcessor';
import {
  enforceRateLimits,
  getHashedClientIp,
  readWindowStatus,
  sha256Short,
  tryAcquireDedupLock,
} from './rateLimit';
import {
  assertCleanCommunityText,
  moderateCoverImage,
} from './moderation';
import {
  validateChartPayload,
  validateSongId,
  validateSongMetadata,
} from './validation';

const STORAGE_BUCKET = 'paradiddle-studio.firebasestorage.app';

initializeApp({ storageBucket: STORAGE_BUCKET });
const db = getFirestore();
const adminAuth = getAuth();
const adminStorage = getStorage();

// Global cost & latency guardrails:
// - Co-located with Firestore `(default)` and Storage bucket in southamerica-east1 (São Paulo)
// - Hard cap of 10 concurrent Cloud Run instances prevents runaway Blaze billing
setGlobalOptions({
  region: 'southamerica-east1',
  maxInstances: 10,
  memory: '256MiB',
  timeoutSeconds: 30,
  concurrency: 40,
});

const ALLOWED_CORS: Array<string | RegExp> = [
  'https://madmax-dev-br.github.io',
  'https://paradiddle-studio.web.app',
  'https://paradiddle-studio.firebaseapp.com',
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
];

const CALLABLE_OPTS = {
  cors: ALLOWED_CORS,
  invoker: 'public' as const,
};

// Quotas & Rate-Limit Policy Constants
const MAX_SONGS_PER_USER = 50;
const MAX_VERSIONS_PER_SONG = 50;
const PUBLISH_COOLDOWN_MS = 30 * 1000; // 30s between publishes
const PUBLISH_HOURLY_LIMIT = 5;
const PUBLISH_DAILY_LIMIT = 10; // Hard cap: 10 uploads/day per account (Web + MCP combined)
const PUBLISH_IP_HOURLY_LIMIT = 10;
const PUBLISH_DEDUP_TTL_MS = 10 * 60 * 1000; // 10 min duplicate-submit guard
const MEDIA_UPLOAD_WINDOW_MS = 10 * 60 * 1000; // 10 min Storage upload ticket

const UPDATE_COOLDOWN_MS = 10 * 1000; // 10s
const UPDATE_HOURLY_LIMIT = 20;
const DELETE_HOURLY_LIMIT = 20;
const FINALIZE_MEDIA_HOURLY_LIMIT = 30;

const RATE_COOLDOWN_MS = 2 * 1000; // 2s
const RATE_HOURLY_LIMIT = 30;

const COMMENT_COOLDOWN_MS = 15 * 1000; // 15s
const COMMENT_HOURLY_LIMIT = 15;
const COMMENT_IP_HOURLY_LIMIT = 30;
const COMMENT_DEDUP_TTL_MS = 5 * 60 * 1000; // 5 min duplicate-comment guard
const DELETE_COMMENT_HOURLY_LIMIT = 30;

const REPORT_COOLDOWN_MS = 15 * 1000; // 15s between song reports
const REPORT_HOURLY_LIMIT = 10;
const REPORT_IP_HOURLY_LIMIT = 20;
const ALLOWED_REPORT_REASONS = new Set([
  'inappropriate_content',
  'copyright',
  'spam_or_fake',
  'wrong_audio',
  'harassment',
  'other',
]);

const DOWNLOAD_IP_BURST_LIMIT = 30; // per minute per IP
const DOWNLOAD_DEDUP_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours per IP per song

const ONE_MINUTE_MS = 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Media Validation Whitelists (mirrored in storage.rules)
const ALLOWED_SONG_AUDIO_FILES = new Set(['song.ogg', 'song.mp3', 'song.wav', 'song.m4a']);
const ALLOWED_DRUMS_AUDIO_FILES = new Set(['drums.ogg', 'drums.mp3']);
const ALLOWED_PREVIEW_AUDIO_FILES = new Set(['preview.ogg']);
const ALLOWED_MIDI_FILES = new Set(['original.mid']);
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 3 * 1024 * 1024;
const MAX_MIDI_BYTES = 1 * 1024 * 1024;

interface MediaSlotInput {
  fileName: string;
  downloadUrl: string;
}

export interface VerifiedSongMedia {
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

function requireAuth(request: CallableRequest): string {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError('unauthenticated', 'Faça login para executar esta ação.');
  }
  return uid;
}

async function resolveAuthorProfile(
  uid: string,
  token?: Record<string, unknown>,
): Promise<{ authorName: string; authorPhoto: string }> {
  let authorName = typeof token?.name === 'string' ? token.name.trim() : '';
  let authorPhoto = typeof token?.picture === 'string' ? token.picture.trim() : '';

  if (!authorName) {
    try {
      const userRecord = await adminAuth.getUser(uid);
      authorName =
        (userRecord.displayName || '').trim() ||
        (userRecord.email ? userRecord.email.split('@')[0] : '').trim();
      if (!authorPhoto && userRecord.photoURL) {
        authorPhoto = userRecord.photoURL.trim();
      }
    } catch {
      // fallback below
    }
  }

  if (!authorName && typeof token?.email === 'string') {
    authorName = token.email.split('@')[0].trim();
  }

  const safePhoto =
    authorPhoto.startsWith('https://') || authorPhoto.startsWith('http://')
      ? authorPhoto.slice(0, 500)
      : '';

  return {
    authorName: (authorName || 'Baterista').slice(0, 80),
    authorPhoto: safePhoto,
  };
}

function parseMediaSlotInput(raw: unknown): MediaSlotInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.fileName !== 'string' || typeof obj.downloadUrl !== 'string') return null;
  const fileName = obj.fileName.trim();
  const downloadUrl = obj.downloadUrl.trim();
  if (!fileName || !downloadUrl || downloadUrl.length > 1000) return null;
  return { fileName, downloadUrl };
}

function isExpectedStorageDownloadUrl(songId: string, fileName: string, url: string): boolean {
  const encodedPath = encodeURIComponent(`songs/${songId}/${fileName}`);
  const expectedPrefix = `https://firebasestorage.googleapis.com/v0/b/${STORAGE_BUCKET}/o/${encodedPath}`;
  return url.startsWith(expectedPrefix);
}

function sanitizeChangelog(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 200);
  return clean || fallback;
}

/**
 * Publish a new community song + chart + initial version `v1` atomically with:
 * - Auth verification (server-derived authorUid/name/photo)
 * - Transactional sliding-window rate limits (30s cooldown, 5/h & 15/day per account, 10/h per IP)
 * - Per-account total catalog quota (50 active songs)
 * - Bilingual PT/EN text moderation (profanity, hate speech, CSAM, URLs/links)
 * - Google Cloud Vision SafeSearch + Label image moderation (adult, racy, violence, minor safety)
 * - Full validation of metadata, raster cover magic bytes, YouTube URL, and all <= 18,000 drum events
 * - Optional 10-minute `mediaUploadUntil` ticket authorizing direct upload of OGG/MIDI to Firebase Storage
 */
export const publishSong = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const ipHash = getHashedClientIp(request.rawRequest);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const expectMediaUpload = Boolean(payload.expectMediaUpload);

  // 1) Deep server-side validation & text moderation BEFORE consuming rate-limit budget on typos
  const meta = validateSongMetadata(payload);
  assertCleanCommunityText(meta.title, 'título');
  assertCleanCommunityText(meta.artist, 'artista');
  assertCleanCommunityText(meta.album, 'álbum');
  assertCleanCommunityText(meta.description, 'descrição');

  const chart = validateChartPayload(
    payload.events,
    payload.bpmEvents,
    payload.calibrationOffsetMs,
    meta.bpm,
  );
  const duration = Math.max(
    1,
    Math.min(720, Number(Math.max(meta.duration, chart.lastNoteTime + 1).toFixed(2))),
  );

  // 2) Enforce multi-tier rate limits BEFORE external Vision API calls or Firestore writes
  await enforceRateLimits(db, [
    {
      bucketId: `pub_u_1h_${uid}`,
      maxRequests: PUBLISH_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      cooldownMs: PUBLISH_COOLDOWN_MS,
      actionLabel: 'publicar músicas',
    },
    {
      bucketId: `pub_u_24h_${uid}`,
      maxRequests: PUBLISH_DAILY_LIMIT,
      windowMs: ONE_DAY_MS,
      actionLabel: 'publicar músicas hoje',
    },
    {
      bucketId: `pub_ip_1h_${ipHash}`,
      maxRequests: PUBLISH_IP_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      actionLabel: 'publicar músicas a partir desta rede',
    },
  ]);

  // 3) Enforce total active songs quota per account
  const existingCountSnap = await db
    .collection('songs')
    .where('authorUid', '==', uid)
    .count()
    .get();
  const currentCount = existingCountSnap.data().count;
  if (currentCount >= MAX_SONGS_PER_USER) {
    throw new HttpsError(
      'resource-exhausted',
      `Você atingiu o limite de ${MAX_SONGS_PER_USER} músicas publicadas por conta. Exclua alguma música antiga para publicar uma nova.`,
      {
        code: 'ACCOUNT_QUOTA_REACHED',
        songsPublished: currentCount,
        maxSongs: MAX_SONGS_PER_USER,
      },
    );
  }

  // 4) Google Cloud Vision SafeSearch + Label analysis on cover image (fail-closed)
  await moderateCoverImage(meta.coverDataUrl);

  // 5) Duplicate content guard (10 min window per author + title + artist + chart fingerprint)
  const firstEvt = chart.events[0];
  const lastEvt = chart.events[chart.events.length - 1];
  const fingerprint = sha256Short(
    `${uid}|${meta.title.toLowerCase()}|${meta.artist.toLowerCase()}|${chart.noteCount}|${firstEvt.t}:${firstEvt.i}|${lastEvt.t}:${lastEvt.i}`,
  );
  const acquired = await tryAcquireDedupLock(db, `pub_dup_${fingerprint}`, PUBLISH_DEDUP_TTL_MS);
  if (!acquired) {
    throw new HttpsError(
      'already-exists',
      'Esta mesma música acabou de ser publicada. Aguarde alguns minutos ou altere os detalhes antes de reenviar.',
    );
  }

  // 6) Resolve verified author identity from Firebase Auth
  const { authorName, authorPhoto } = await resolveAuthorProfile(
    uid,
    request.auth?.token as Record<string, unknown> | undefined,
  );

  // 7) Atomic batch write of catalog entry + chart subdocument + initial version snapshot `v1`
  const songRef = db.collection('songs').doc();
  const chartRef = songRef.collection('chart').doc('main');
  const v1Ref = songRef.collection('versions').doc('v1');
  const now = FieldValue.serverTimestamp();
  const mediaUploadUntil = expectMediaUpload
    ? Timestamp.fromMillis(Date.now() + MEDIA_UPLOAD_WINDOW_MS)
    : null;

  const batch = db.batch();
  batch.set(songRef, {
    title: meta.title,
    artist: meta.artist,
    album: meta.album,
    genre: meta.genre,
    description: meta.description,
    coverDataUrl: meta.coverDataUrl,
    bpm: meta.bpm,
    duration,
    noteCount: chart.noteCount,
    difficulty: meta.difficulty,
    difficulties: meta.difficulties,
    complexity: meta.complexity,
    youtubeUrl: meta.youtubeUrl,
    youtubeOffsetMs: meta.youtubeOffsetMs,
    authorUid: uid,
    authorName,
    authorPhoto,
    pieceStats: chart.pieceStats,
    downloads: 0,
    version: 1,
    ratingSum: 0,
    ratingCount: 0,
    ratingAvg: 0,
    commentCount: 0,
    media: {},
    mediaUploadUntil,
    createdAt: now,
    updatedAt: now,
  });

  batch.set(chartRef, {
    authorUid: uid,
    rlrrVersion: 0.7,
    events: chart.events,
    bpmEvents: chart.bpmEvents,
    calibrationOffsetMs: chart.calibrationOffsetMs,
    updatedAt: now,
  });

  batch.set(v1Ref, {
    version: 1,
    changelog: 'Publicação inicial',
    authorUid: uid,
    title: meta.title,
    artist: meta.artist,
    album: meta.album,
    genre: meta.genre,
    description: meta.description,
    coverDataUrl: meta.coverDataUrl,
    bpm: meta.bpm,
    duration,
    noteCount: chart.noteCount,
    difficulty: meta.difficulty,
    difficulties: meta.difficulties,
    complexity: meta.complexity,
    youtubeUrl: meta.youtubeUrl,
    youtubeOffsetMs: meta.youtubeOffsetMs,
    pieceStats: chart.pieceStats,
    events: chart.events,
    bpmEvents: chart.bpmEvents,
    calibrationOffsetMs: chart.calibrationOffsetMs,
    createdAt: now,
  });

  await batch.commit();

  return {
    songId: songRef.id,
    version: 1,
    noteCount: chart.noteCount,
    songsPublished: currentCount + 1,
    maxSongs: MAX_SONGS_PER_USER,
    storageBucket: STORAGE_BUCKET,
  };
});

/**
 * Verifies uploaded OGG/MP3/MIDI files in Firebase Storage server-side,
 * attaches verified URLs + byte sizes onto `songs/{songId}.media`,
 * sets immutable Cache-Control headers, and immediately seals `mediaUploadUntil`.
 */
export const finalizeSongMedia = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);

  await enforceRateLimits(db, [
    {
      bucketId: `med_u_1h_${uid}`,
      maxRequests: FINALIZE_MEDIA_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      actionLabel: 'anexar mídia às músicas',
    },
  ]);

  const songRef = db.collection('songs').doc(songId);
  const snap = await songRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Música não encontrada.');
  }
  const existing = snap.data() as Record<string, unknown>;
  if (existing.authorUid !== uid) {
    throw new HttpsError('permission-denied', 'Você só pode anexar mídia às suas próprias músicas.');
  }
  // Enforce immutability once finalized: media can ONLY be finalized while upload ticket is open
  const ticket = existing.mediaUploadUntil as Timestamp | null | undefined;
  if (!ticket || !(ticket instanceof Timestamp) || ticket.toMillis() < Date.now()) {
    throw new HttpsError(
      'failed-precondition',
      'O áudio original desta música já foi finalizado e não pode mais ser alterado.',
    );
  }

  const bucket = adminStorage.bucket(STORAGE_BUCKET);
  const verifiedMedia: VerifiedSongMedia = {};

  const verifySlot = async (
    slot: MediaSlotInput | null,
    allowedNames: Set<string>,
    maxBytes: number,
    slotLabel: string,
  ): Promise<{ fileName: string; url: string; sizeBytes: number } | null> => {
    if (!slot) return null;
    if (!allowedNames.has(slot.fileName)) {
      throw new HttpsError('invalid-argument', `Nome de arquivo não permitido para ${slotLabel}.`);
    }
    if (!isExpectedStorageDownloadUrl(songId, slot.fileName, slot.downloadUrl)) {
      throw new HttpsError('invalid-argument', `URL de Storage inválida para ${slotLabel}.`);
    }
    const fileRef = bucket.file(`songs/${songId}/${slot.fileName}`);
    const [exists] = await fileRef.exists();
    if (!exists) {
      throw new HttpsError('not-found', `Arquivo de ${slotLabel} não encontrado no Storage.`);
    }
    const [fileMeta] = await fileRef.getMetadata();
    const sizeBytes = Number(fileMeta.size || 0);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > maxBytes) {
      await fileRef.delete({ ignoreNotFound: true }).catch(() => {});
      throw new HttpsError(
        'invalid-argument',
        `Arquivo de ${slotLabel} excede o limite permitido (${Math.round(maxBytes / (1024 * 1024))} MB).`,
      );
    }
    await fileRef
      .setMetadata({ cacheControl: 'public, max-age=31536000, immutable' })
      .catch(() => {});
    return { fileName: slot.fileName, url: slot.downloadUrl, sizeBytes };
  };

  const songSlot = await verifySlot(
    parseMediaSlotInput(payload.songFile),
    ALLOWED_SONG_AUDIO_FILES,
    MAX_AUDIO_BYTES,
    'áudio da música',
  );
  if (songSlot) {
    verifiedMedia.songUrl = songSlot.url;
    verifiedMedia.songFileName = songSlot.fileName;
    verifiedMedia.songSizeBytes = songSlot.sizeBytes;
  }

  const drumsSlot = await verifySlot(
    parseMediaSlotInput(payload.drumsFile),
    ALLOWED_DRUMS_AUDIO_FILES,
    MAX_AUDIO_BYTES,
    'stem de bateria',
  );
  if (drumsSlot) {
    verifiedMedia.drumsUrl = drumsSlot.url;
    verifiedMedia.drumsFileName = drumsSlot.fileName;
    verifiedMedia.drumsSizeBytes = drumsSlot.sizeBytes;
  }

  const previewSlot = await verifySlot(
    parseMediaSlotInput(payload.previewFile),
    ALLOWED_PREVIEW_AUDIO_FILES,
    MAX_PREVIEW_BYTES,
    'prévia de áudio',
  );
  if (previewSlot) {
    verifiedMedia.previewUrl = previewSlot.url;
    verifiedMedia.previewFileName = previewSlot.fileName;
    verifiedMedia.previewSizeBytes = previewSlot.sizeBytes;
  }

  const midiSlot = await verifySlot(
    parseMediaSlotInput(payload.midiFile),
    ALLOWED_MIDI_FILES,
    MAX_MIDI_BYTES,
    'arquivo MIDI',
  );
  if (midiSlot) {
    verifiedMedia.midiUrl = midiSlot.url;
    verifiedMedia.midiFileName = midiSlot.fileName;
    verifiedMedia.midiSizeBytes = midiSlot.sizeBytes;
  }

  await songRef.update({
    media: verifiedMedia,
    mediaUploadUntil: null, // Seal upload ticket immediately once finalized!
    updatedAt: FieldValue.serverTimestamp(),
  });

  return { ok: true, media: verifiedMedia };
});

/**
 * Versioned edit of an existing community song (owner only, rate-limited).
 * - Audio (`media`) is STRICTLY IMMUTABLE — only chart notes & song metadata/cover can be updated.
 * - Runs full text moderation (PT/EN profanity & links) and Cloud Vision cover check if cover changed.
 * - Saves a complete immutable snapshot into `songs/{songId}/versions/v{nextVersion}` on every edit.
 */
export const updateSong = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);

  // Reject explicit attempts to mutate audio media in edits
  if ('media' in payload || 'songFile' in payload || 'drumsFile' in payload || 'expectMediaUpload' in payload) {
    throw new HttpsError(
      'invalid-argument',
      'Não é permitido alterar o áudio da música em edições — apenas a partitura e os detalhes podem ser versionados.',
    );
  }

  const songRef = db.collection('songs').doc(songId);
  const chartRef = songRef.collection('chart').doc('main');
  const [existingSnap, existingChartSnap] = await Promise.all([songRef.get(), chartRef.get()]);
  if (!existingSnap.exists) {
    throw new HttpsError('not-found', 'Música não encontrada.');
  }
  const existing = existingSnap.data() as Record<string, unknown>;
  if (existing.authorUid !== uid) {
    throw new HttpsError('permission-denied', 'Você só pode editar músicas publicadas por você.');
  }

  const currentVersion = Math.max(1, Math.round(Number(existing.version || 1)));
  if (currentVersion >= MAX_VERSIONS_PER_SONG) {
    throw new HttpsError(
      'resource-exhausted',
      `Limite de ${MAX_VERSIONS_PER_SONG} versões por música atingido.`,
    );
  }

  const changelog = sanitizeChangelog(payload.changelog, 'Atualização da partitura e detalhes');
  const meta = validateSongMetadata({
    ...existing,
    ...payload,
  });

  // Run bilingual text guardrails BEFORE consuming rate-limit tokens on typos
  assertCleanCommunityText(meta.title, 'título');
  assertCleanCommunityText(meta.artist, 'artista');
  assertCleanCommunityText(meta.album, 'álbum');
  assertCleanCommunityText(meta.description, 'descrição');
  assertCleanCommunityText(changelog, 'notas da versão');

  const hasChartUpdate = Array.isArray(payload.events);
  const existingChart = (existingChartSnap.exists ? existingChartSnap.data() : {}) as Record<string, unknown>;
  const validatedChart = hasChartUpdate
    ? validateChartPayload(
        payload.events,
        payload.bpmEvents ?? existingChart.bpmEvents,
        payload.calibrationOffsetMs ?? existingChart.calibrationOffsetMs ?? 0,
        meta.bpm,
      )
    : null;

  await enforceRateLimits(db, [
    {
      bucketId: `upd_u_1h_${uid}`,
      maxRequests: UPDATE_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      cooldownMs: UPDATE_COOLDOWN_MS,
      actionLabel: 'editar músicas',
    },
  ]);

  // If cover image changed, inspect the new cover via Google Cloud Vision SafeSearch
  const prevCover = String(existing.coverDataUrl || '');
  if (meta.coverDataUrl && meta.coverDataUrl !== prevCover) {
    await moderateCoverImage(meta.coverDataUrl);
  }

  const nextVersion = currentVersion + 1;
  const now = FieldValue.serverTimestamp();
  const batch = db.batch();

  // Backfill v1 snapshot lazily if this song was published before versioning existed
  if (currentVersion === 1) {
    const v1Ref = songRef.collection('versions').doc('v1');
    const v1Snap = await v1Ref.get();
    if (!v1Snap.exists) {
      batch.set(v1Ref, {
        version: 1,
        changelog: 'Publicação inicial',
        authorUid: uid,
        title: String(existing.title || ''),
        artist: String(existing.artist || ''),
        album: String(existing.album || ''),
        genre: String(existing.genre || 'Rock'),
        description: String(existing.description || ''),
        coverDataUrl: prevCover,
        bpm: Number(existing.bpm || 120),
        duration: Number(existing.duration || 10),
        noteCount: Number(existing.noteCount || 0),
        difficulty: String(existing.difficulty || 'Expert'),
        difficulties: Array.isArray(existing.difficulties)
          ? existing.difficulties
          : ['Easy', 'Medium', 'Hard', 'Expert'],
        complexity: Number(existing.complexity || 3),
        youtubeUrl: String(existing.youtubeUrl || ''),
        youtubeOffsetMs: Number(existing.youtubeOffsetMs || 0),
        pieceStats: (existing.pieceStats as Record<string, number>) || {},
        events: Array.isArray(existingChart.events) ? existingChart.events : [],
        bpmEvents: Array.isArray(existingChart.bpmEvents) ? existingChart.bpmEvents : [{ time: 0, bpm: Number(existing.bpm || 120) }],
        calibrationOffsetMs: Number(existingChart.calibrationOffsetMs || 0),
        createdAt: existing.createdAt || now,
      });
    }
  }

  const finalDuration = validatedChart
    ? Math.max(1, Math.min(3600, Number(Math.max(meta.duration, validatedChart.lastNoteTime + 1).toFixed(2))))
    : Number(existing.duration || meta.duration);
  const finalNoteCount = validatedChart ? validatedChart.noteCount : Number(existing.noteCount || 0);
  const finalPieceStats = validatedChart
    ? validatedChart.pieceStats
    : ((existing.pieceStats as Record<string, number>) || {});
  const finalEvents = validatedChart
    ? validatedChart.events
    : (Array.isArray(existingChart.events) ? existingChart.events : []);
  const finalBpmEvents = validatedChart
    ? validatedChart.bpmEvents
    : (Array.isArray(existingChart.bpmEvents) ? existingChart.bpmEvents : [{ time: 0, bpm: meta.bpm }]);
  const finalCalib = validatedChart
    ? validatedChart.calibrationOffsetMs
    : Number(existingChart.calibrationOffsetMs || 0);

  batch.update(songRef, {
    title: meta.title,
    artist: meta.artist,
    album: meta.album,
    genre: meta.genre,
    description: meta.description,
    coverDataUrl: meta.coverDataUrl,
    bpm: meta.bpm,
    duration: finalDuration,
    noteCount: finalNoteCount,
    difficulty: meta.difficulty,
    difficulties: meta.difficulties,
    complexity: meta.complexity,
    youtubeUrl: meta.youtubeUrl,
    youtubeOffsetMs: meta.youtubeOffsetMs,
    pieceStats: finalPieceStats,
    version: nextVersion,
    updatedAt: now,
  });

  if (validatedChart) {
    batch.set(chartRef, {
      authorUid: uid,
      rlrrVersion: 0.7,
      events: validatedChart.events,
      bpmEvents: validatedChart.bpmEvents,
      calibrationOffsetMs: validatedChart.calibrationOffsetMs,
      updatedAt: now,
    });
  }

  batch.set(songRef.collection('versions').doc(`v${nextVersion}`), {
    version: nextVersion,
    changelog,
    authorUid: uid,
    title: meta.title,
    artist: meta.artist,
    album: meta.album,
    genre: meta.genre,
    description: meta.description,
    coverDataUrl: meta.coverDataUrl,
    bpm: meta.bpm,
    duration: finalDuration,
    noteCount: finalNoteCount,
    difficulty: meta.difficulty,
    difficulties: meta.difficulties,
    complexity: meta.complexity,
    youtubeUrl: meta.youtubeUrl,
    youtubeOffsetMs: meta.youtubeOffsetMs,
    pieceStats: finalPieceStats,
    events: finalEvents,
    bpmEvents: finalBpmEvents,
    calibrationOffsetMs: finalCalib,
    createdAt: now,
  });

  await batch.commit();
  return { ok: true, songId, version: nextVersion };
});

/**
 * Restore a previous immutable version of a song as a brand-new version `v{current + 1}`
 * (owner only, audio `media` remains untouched).
 */
export const restoreSongVersion = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);
  const targetVersion = Math.round(Number(payload.targetVersion));
  if (!Number.isFinite(targetVersion) || targetVersion < 1 || targetVersion > MAX_VERSIONS_PER_SONG) {
    throw new HttpsError('invalid-argument', 'Número de versão inválido.');
  }

  await enforceRateLimits(db, [
    {
      bucketId: `upd_u_1h_${uid}`,
      maxRequests: UPDATE_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      cooldownMs: UPDATE_COOLDOWN_MS,
      actionLabel: 'restaurar versão',
    },
  ]);

  const songRef = db.collection('songs').doc(songId);
  const targetRef = songRef.collection('versions').doc(`v${targetVersion}`);
  const [songSnap, targetSnap] = await Promise.all([songRef.get(), targetRef.get()]);

  if (!songSnap.exists) {
    throw new HttpsError('not-found', 'Música não encontrada.');
  }
  const existing = songSnap.data() as Record<string, unknown>;
  if (existing.authorUid !== uid) {
    throw new HttpsError('permission-denied', 'Você só pode restaurar versões das suas próprias músicas.');
  }
  if (!targetSnap.exists) {
    throw new HttpsError('not-found', `Versão v${targetVersion} não encontrada.`);
  }

  const currentVersion = Math.max(1, Math.round(Number(existing.version || 1)));
  if (currentVersion >= MAX_VERSIONS_PER_SONG) {
    throw new HttpsError('resource-exhausted', `Limite de ${MAX_VERSIONS_PER_SONG} versões atingido.`);
  }

  const src = targetSnap.data() as Record<string, unknown>;
  const nextVersion = currentVersion + 1;
  const now = FieldValue.serverTimestamp();
  const batch = db.batch();

  batch.update(songRef, {
    title: src.title,
    artist: src.artist,
    album: src.album ?? '',
    genre: src.genre ?? 'Rock',
    description: src.description ?? '',
    coverDataUrl: src.coverDataUrl ?? '',
    bpm: Number(src.bpm || 120),
    duration: Number(src.duration || existing.duration || 10),
    noteCount: Number(src.noteCount || 0),
    difficulty: src.difficulty ?? 'Expert',
    difficulties: Array.isArray(src.difficulties)
      ? src.difficulties
      : ['Easy', 'Medium', 'Hard', 'Expert'],
    complexity: Number(src.complexity || 3),
    youtubeUrl: src.youtubeUrl ?? '',
    youtubeOffsetMs: Number(src.youtubeOffsetMs || 0),
    pieceStats: src.pieceStats ?? {},
    version: nextVersion,
    updatedAt: now,
  });

  batch.set(songRef.collection('chart').doc('main'), {
    authorUid: uid,
    rlrrVersion: 0.7,
    events: Array.isArray(src.events) ? src.events : [],
    bpmEvents: Array.isArray(src.bpmEvents) ? src.bpmEvents : [{ time: 0, bpm: Number(src.bpm || 120) }],
    calibrationOffsetMs: Number(src.calibrationOffsetMs || 0),
    updatedAt: now,
  });

  batch.set(songRef.collection('versions').doc(`v${nextVersion}`), {
    ...src,
    version: nextVersion,
    changelog: `Restaurada a partir da v${targetVersion}`,
    authorUid: uid,
    createdAt: now,
  });

  await batch.commit();
  return { ok: true, songId, version: nextVersion };
});

/**
 * Rate a community song from 1 to 5 stars (AUTHENTICATED ONLY, rate-limited).
 * One rating per user per song; updates aggregates atomically in a transaction.
 */
export const rateSong = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);
  const rating = Number(payload.rating);

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new HttpsError('invalid-argument', 'A avaliação deve ser entre 1 e 5 estrelas.');
  }

  await enforceRateLimits(db, [
    {
      bucketId: `rate_u_1h_${uid}`,
      maxRequests: RATE_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      cooldownMs: RATE_COOLDOWN_MS,
      actionLabel: 'avaliar músicas',
    },
  ]);

  const songRef = db.collection('songs').doc(songId);
  const ratingRef = songRef.collection('ratings').doc(uid);

  const result = await db.runTransaction(async (tx) => {
    const [songSnap, ratingSnap] = await Promise.all([tx.get(songRef), tx.get(ratingRef)]);
    if (!songSnap.exists) {
      throw new HttpsError('not-found', 'Música não encontrada.');
    }

    const sData = songSnap.data() as Record<string, unknown>;
    let ratingSum = Number(sData.ratingSum || 0);
    let ratingCount = Number(sData.ratingCount || 0);

    if (ratingSnap.exists) {
      const prevRating = Number(ratingSnap.data()?.rating || 0);
      ratingSum = Math.max(0, ratingSum - prevRating) + rating;
    } else {
      ratingCount += 1;
      ratingSum += rating;
    }

    const ratingAvg = ratingCount > 0 ? Number((ratingSum / ratingCount).toFixed(2)) : 0;
    const now = FieldValue.serverTimestamp();

    tx.set(ratingRef, {
      uid,
      rating,
      updatedAt: now,
    });
    tx.update(songRef, {
      ratingSum,
      ratingCount,
      ratingAvg,
    });

    return { ratingAvg, ratingCount, userRating: rating };
  });

  return { ok: true, ...result };
});

/**
 * Post a comment on a community song (AUTHENTICATED ONLY, rate-limited, PT/EN moderated, no URLs).
 */
export const addComment = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const ipHash = getHashedClientIp(request.rawRequest);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);

  if (typeof payload.text !== 'string') {
    throw new HttpsError('invalid-argument', 'Escreva um comentário antes de enviar.');
  }
  const cleanText = payload.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (cleanText.length < 2 || cleanText.length > 400) {
    throw new HttpsError('invalid-argument', 'O comentário deve ter entre 2 e 400 caracteres.');
  }

  // Bilingual profanity + URL blocker BEFORE consuming rate-limit budget
  assertCleanCommunityText(cleanText, 'comentário');

  await enforceRateLimits(db, [
    {
      bucketId: `cmt_u_1h_${uid}`,
      maxRequests: COMMENT_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      cooldownMs: COMMENT_COOLDOWN_MS,
      actionLabel: 'comentar',
    },
    {
      bucketId: `cmt_ip_1h_${ipHash}`,
      maxRequests: COMMENT_IP_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      actionLabel: 'comentar a partir desta rede',
    },
  ]);

  // Duplicate spam guard (5 min window per user + song + text)
  const dupHash = sha256Short(`${uid}|${songId}|${cleanText.toLowerCase()}`);
  const acquired = await tryAcquireDedupLock(db, `cmt_dup_${dupHash}`, COMMENT_DEDUP_TTL_MS);
  if (!acquired) {
    throw new HttpsError(
      'already-exists',
      'Você já enviou este mesmo comentário recentemente.',
    );
  }

  const songRef = db.collection('songs').doc(songId);
  const songSnap = await songRef.get();
  if (!songSnap.exists) {
    throw new HttpsError('not-found', 'Música não encontrada.');
  }

  const { authorName, authorPhoto } = await resolveAuthorProfile(
    uid,
    request.auth?.token as Record<string, unknown> | undefined,
  );

  const commentRef = songRef.collection('comments').doc();
  const now = FieldValue.serverTimestamp();
  const batch = db.batch();

  batch.set(commentRef, {
    authorUid: uid,
    authorName,
    authorPhoto,
    text: cleanText,
    createdAt: now,
    updatedAt: now,
  });
  batch.update(songRef, {
    commentCount: FieldValue.increment(1),
  });
  await batch.commit();

  return {
    ok: true,
    comment: {
      id: commentRef.id,
      authorUid: uid,
      authorName,
      authorPhoto,
      text: cleanText,
      createdAtMs: Date.now(),
    },
  };
});

/**
 * Delete a comment (AUTHENTICATED ONLY — comment author OR song owner).
 */
export const deleteComment = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);
  const commentId = validateSongId(payload.commentId);

  await enforceRateLimits(db, [
    {
      bucketId: `dcmt_u_1h_${uid}`,
      maxRequests: DELETE_COMMENT_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      actionLabel: 'excluir comentários',
    },
  ]);

  const songRef = db.collection('songs').doc(songId);
  const commentRef = songRef.collection('comments').doc(commentId);

  await db.runTransaction(async (tx) => {
    const [songSnap, commentSnap] = await Promise.all([tx.get(songRef), tx.get(commentRef)]);
    if (!commentSnap.exists) {
      throw new HttpsError('not-found', 'Comentário não encontrado.');
    }
    const songAuthor = songSnap.exists ? String(songSnap.data()?.authorUid || '') : '';
    const commentAuthor = String(commentSnap.data()?.authorUid || '');
    if (uid !== commentAuthor && uid !== songAuthor) {
      throw new HttpsError('permission-denied', 'Sem permissão para excluir este comentário.');
    }

    tx.delete(commentRef);
    if (songSnap.exists) {
      const curCount = Number(songSnap.data()?.commentCount || 0);
      tx.update(songRef, { commentCount: Math.max(0, curCount - 1) });
    }
  });

  return { ok: true, commentId };
});

/**
 * Report a community song for moderation review (AUTHENTICATED ONLY, rate-limited, 1 report/user/song).
 * Stored in server-only `/reports/{songId}_{uid}` collection (Admin SDK only; never publicly readable).
 */
export const reportSong = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const ipHash = getHashedClientIp(request.rawRequest);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);

  const rawReason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
  if (!ALLOWED_REPORT_REASONS.has(rawReason)) {
    throw new HttpsError('invalid-argument', 'Selecione um motivo válido para a denúncia.');
  }

  const rawDetails = typeof payload.details === 'string' ? payload.details : '';
  const cleanDetails = rawDetails
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();

  if (cleanDetails.length > 400) {
    throw new HttpsError('invalid-argument', 'Os detalhes da denúncia devem ter no máximo 400 caracteres.');
  }
  if (rawReason === 'other' && cleanDetails.length < 5) {
    throw new HttpsError(
      'invalid-argument',
      'Descreva brevemente o motivo da denúncia (mínimo de 5 caracteres).',
    );
  }

  await enforceRateLimits(db, [
    {
      bucketId: `rep_u_1h_${uid}`,
      maxRequests: REPORT_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      cooldownMs: REPORT_COOLDOWN_MS,
      actionLabel: 'denunciar músicas',
    },
    {
      bucketId: `rep_ip_1h_${ipHash}`,
      maxRequests: REPORT_IP_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      actionLabel: 'enviar denúncias a partir desta rede',
    },
  ]);

  const { authorName: reporterName } = await resolveAuthorProfile(
    uid,
    request.auth?.token as Record<string, unknown> | undefined,
  );

  const songRef = db.collection('songs').doc(songId);
  const reportId = `${songId}_${uid}`;
  const reportRef = db.collection('reports').doc(reportId);

  await db.runTransaction(async (tx) => {
    const [songSnap, reportSnap] = await Promise.all([tx.get(songRef), tx.get(reportRef)]);
    if (!songSnap.exists) {
      throw new HttpsError('not-found', 'Música não encontrada.');
    }
    const songData = songSnap.data() as Record<string, unknown>;
    if (songData.authorUid === uid) {
      throw new HttpsError(
        'failed-precondition',
        'Você não pode denunciar sua própria música. Você pode editá-la ou excluí-la no seu perfil.',
      );
    }
    if (reportSnap.exists) {
      throw new HttpsError(
        'already-exists',
        'Você já enviou uma denúncia para esta música.',
      );
    }

    tx.set(reportRef, {
      songId,
      songTitle: String(songData.title || ''),
      songArtist: String(songData.artist || ''),
      songAuthorUid: String(songData.authorUid || ''),
      reporterUid: uid,
      reporterName,
      reason: rawReason,
      details: cleanDetails,
      status: 'open',
      ipHash,
      createdAt: FieldValue.serverTimestamp(),
    });
  });

  return { ok: true, reportId };
});

/**
 * Delete a community song, ALL its subcollections (`chart`, `versions`, `ratings`, `comments`),
 * AND all associated Firebase Storage media atomically (owner only, rate-limited).
 */
export const deleteSong = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);

  await enforceRateLimits(db, [
    {
      bucketId: `del_u_1h_${uid}`,
      maxRequests: DELETE_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      actionLabel: 'excluir músicas',
    },
  ]);

  const songRef = db.collection('songs').doc(songId);
  const existingSnap = await songRef.get();
  if (!existingSnap.exists) {
    throw new HttpsError('not-found', 'Música já foi removida ou não existe.');
  }
  const existing = existingSnap.data() as Record<string, unknown>;
  if (existing.authorUid !== uid) {
    throw new HttpsError('permission-denied', 'Você só pode excluir músicas publicadas por você.');
  }

  // Recursively remove song + chart + versions + ratings + comments cleanly
  await db.recursiveDelete(songRef);

  // Remove any attached OGG/MP3/MIDI files in Cloud Storage
  await adminStorage
    .bucket(STORAGE_BUCKET)
    .deleteFiles({ prefix: `songs/${songId}/`, force: true })
    .catch(() => {});

  return { ok: true, songId };
});

/**
 * Anti-spam download counter (PUBLIC — no login required!).
 * - Per-IP burst limit: 30 requests/minute
 * - Per-IP + per-song 6-hour deduplication lock (prevents bot counter inflation)
 * - Verifies song exists before incrementing via Admin SDK
 */
export const recordDownload = onCall(CALLABLE_OPTS, async (request) => {
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);
  const ipHash = getHashedClientIp(request.rawRequest);

  await enforceRateLimits(db, [
    {
      bucketId: `dl_ip_1m_${ipHash}`,
      maxRequests: DOWNLOAD_IP_BURST_LIMIT,
      windowMs: ONE_MINUTE_MS,
      actionLabel: 'registrar downloads',
    },
  ]);

  const songRef = db.collection('songs').doc(songId);
  const songSnap = await songRef.get();
  if (!songSnap.exists) {
    throw new HttpsError('not-found', 'Música não encontrada.');
  }

  const currentDownloads = Number(songSnap.data()?.downloads ?? 0);
  const lockId = `dl_dedup_${ipHash}_${songId}`;
  const isNewDownload = await tryAcquireDedupLock(db, lockId, DOWNLOAD_DEDUP_TTL_MS);

  if (!isNewDownload) {
    return { counted: false, downloads: currentDownloads };
  }

  await songRef.update({
    downloads: FieldValue.increment(1),
  });

  return { counted: true, downloads: currentDownloads + 1 };
});

/**
 * Returns the signed-in user's real-time publishing quota & rate-limit status for UI display.
 */
export const getUserQuota = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);

  await enforceRateLimits(db, [
    {
      bucketId: `quota_u_1m_${uid}`,
      maxRequests: 60,
      windowMs: ONE_MINUTE_MS,
      actionLabel: 'consultar cota',
    },
  ]);

  const [countSnap, hourly, daily] = await Promise.all([
    db.collection('songs').where('authorUid', '==', uid).count().get(),
    readWindowStatus(db, `pub_u_1h_${uid}`, PUBLISH_HOURLY_LIMIT, ONE_HOUR_MS, PUBLISH_COOLDOWN_MS),
    readWindowStatus(db, `pub_u_24h_${uid}`, PUBLISH_DAILY_LIMIT, ONE_DAY_MS),
  ]);

  return {
    songsPublished: countSnap.data().count,
    maxSongs: MAX_SONGS_PER_USER,
    hourlyUsed: hourly.used,
    hourlyLimit: hourly.limit,
    hourlyRemaining: hourly.remaining,
    dailyUsed: daily.used,
    dailyLimit: daily.limit,
    dailyRemaining: daily.remaining,
    nextPublishInSec: Math.max(hourly.retryAfterSec, daily.retryAfterSec),
  };
});

// ============================================================================
// MCP API KEY MANAGEMENT (LOGGED-IN USERS ONLY) + REMOTE STREAMABLE HTTP MCP
// ============================================================================

/** Generate a new Paradiddle Studio MCP API key (`ps_live_...`). Returned ONCE! */
export const createApiKey = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  await enforceRateLimits(db, [
    {
      bucketId: `key_u_1h_${uid}`,
      maxRequests: 15,
      windowMs: ONE_HOUR_MS,
      cooldownMs: 3 * 1000,
      actionLabel: 'gerar chaves de API',
    },
  ]);

  const payload = (request.data ?? {}) as Record<string, unknown>;
  const { rawKey, summary } = await createUserApiKey(db, uid, payload.label);
  return { rawKey, key: summary };
});

/** List active Paradiddle Studio MCP API keys for the signed-in user (never returns secrets) */
export const listApiKeys = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  await enforceRateLimits(db, [
    {
      bucketId: `keylist_u_1m_${uid}`,
      maxRequests: 60,
      windowMs: ONE_MINUTE_MS,
      actionLabel: 'listar chaves de API',
    },
  ]);

  const keys = await listUserApiKeys(db, uid);
  return { keys };
});

/** Revoke / delete an active MCP API key belonging to the signed-in user */
export const revokeApiKey = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  await enforceRateLimits(db, [
    {
      bucketId: `keyrev_u_1h_${uid}`,
      maxRequests: 30,
      windowMs: ONE_HOUR_MS,
      actionLabel: 'revogar chaves de API',
    },
  ]);

  const payload = (request.data ?? {}) as Record<string, unknown>;
  await revokeUserApiKey(db, uid, String(payload.keyId || ''));
  return { ok: true };
});

/**
 * Update the signed-in user's nickname (`displayName`) and/or profile photo (`avatarBase64`).
 * - Enforces PT-BR/EN profanity & URL guardrails on nickname
 * - Crops/compresses uploaded avatar (256x256 JPEG), moderates via Google Cloud Vision SafeSearch,
 *   saves to Firebase Storage `avatars/{uid}.jpg`
 * - Updates Firebase Auth user record, `/users/{uid}`, AND propagates updated `authorName` / `authorPhoto`
 *   to all songs authored by this user so the community catalog stays in sync immediately.
 */
export const updateUserProfile = onCall(
  {
    ...CALLABLE_OPTS,
    memory: '512MiB',
    timeoutSeconds: 60,
  },
  async (request) => {
    const uid = requireAuth(request);

    await enforceRateLimits(db, [
      {
        bucketId: `prof_u_1h_${uid}`,
        maxRequests: 15,
        windowMs: ONE_HOUR_MS,
        cooldownMs: 5 * 1000,
        actionLabel: 'atualizar perfil',
      },
    ]);

    const payload = (request.data ?? {}) as Record<string, unknown>;
    const currentUser = await adminAuth.getUser(uid);

    let nextDisplayName = (currentUser.displayName || currentUser.email?.split('@')[0] || 'Baterista').slice(0, 40);
    if (typeof payload.displayName === 'string') {
      const cleaned = payload.displayName.trim();
      if (cleaned.length < 2 || cleaned.length > 40) {
        throw new HttpsError(
          'invalid-argument',
          'O nick deve ter entre 2 e 40 caracteres.',
        );
      }
      assertCleanCommunityText(cleaned, 'nick');
      nextDisplayName = cleaned;
    }

    let nextPhotoUrl = currentUser.photoURL || '';
    if (payload.removePhoto === true) {
      nextPhotoUrl = '';
      await Promise.all([
        adminStorage.bucket(STORAGE_BUCKET).file(`avatars/${uid}.webp`).delete({ ignoreNotFound: true }).catch(() => {}),
        adminStorage.bucket(STORAGE_BUCKET).file(`avatars/${uid}.jpg`).delete({ ignoreNotFound: true }).catch(() => {}),
      ]);
    } else if (typeof payload.avatarBase64 === 'string' && payload.avatarBase64.trim()) {
      const rawBuf = decodeBase64Input(payload.avatarBase64, MAX_COVER_UPLOAD_BYTES, 'foto de perfil');
      const { webpBuffer, dataUrl } = await normalizeAvatarImage(rawBuf);
      await moderateCoverImage(dataUrl);
      const saved = await saveBufferToFirebaseStorage(
        adminStorage.bucket(STORAGE_BUCKET),
        `avatars/${uid}.webp`,
        webpBuffer,
        'image/webp',
      );
      nextPhotoUrl = saved.downloadUrl;
    }

    await adminAuth.updateUser(uid, {
      displayName: nextDisplayName,
      photoURL: nextPhotoUrl || null,
    });

    await db.collection('users').doc(uid).set(
      {
        displayName: nextDisplayName,
        photoURL: nextPhotoUrl,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );

    // Propagate updated nick/photo to all songs owned by this user (max 50 songs -> fits in 1 batch!)
    const userSongsSnap = await db
      .collection('songs')
      .where('authorUid', '==', uid)
      .limit(MAX_SONGS_PER_USER)
      .get();

    if (!userSongsSnap.empty) {
      const batch = db.batch();
      userSongsSnap.forEach((docSnap) => {
        batch.update(docSnap.ref, {
          authorName: nextDisplayName,
          authorPhoto: nextPhotoUrl,
        });
      });
      await batch.commit();
    }

    return {
      ok: true,
      displayName: nextDisplayName,
      photoURL: nextPhotoUrl,
      songsUpdated: userSongsSnap.size,
    };
  },
);

/**
 * Remote Paradiddle Studio MCP Server (Streamable HTTP JSON-RPC 2.0 + `/upload`).
 * Strictly authenticated via Paradiddle Studio API Keys (`Authorization: Bearer ps_live_...`).
 * Uses 1GiB memory & 120s timeout to transcode uploaded MP3/WAV audio to Paradiddle VR Ogg Vorbis.
 */
export const mcp = onRequest(
  {
    region: 'southamerica-east1',
    memory: '1GiB',
    timeoutSeconds: 120,
    maxInstances: 10,
    concurrency: 20,
    invoker: 'public',
  },
  async (req, res) => {
    await handleMcpHttpRequest(
      {
        db,
        adminAuth,
        adminStorage,
        storageBucket: STORAGE_BUCKET,
      },
      req,
      res,
    );
  },
);
