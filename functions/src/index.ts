import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { setGlobalOptions } from 'firebase-functions/v2';
import { CallableRequest, HttpsError, onCall } from 'firebase-functions/v2/https';
import {
  enforceRateLimits,
  getHashedClientIp,
  readWindowStatus,
  sha256Short,
  tryAcquireDedupLock,
} from './rateLimit';
import {
  validateChartPayload,
  validateSongId,
  validateSongMetadata,
} from './validation';

initializeApp();
const db = getFirestore();
const adminAuth = getAuth();

// Global cost & latency guardrails:
// - Co-located with Firestore `(default)` in southamerica-east1 (São Paulo)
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
const PUBLISH_COOLDOWN_MS = 30 * 1000; // 30s between publishes
const PUBLISH_HOURLY_LIMIT = 5;
const PUBLISH_DAILY_LIMIT = 15;
const PUBLISH_IP_HOURLY_LIMIT = 10;
const PUBLISH_DEDUP_TTL_MS = 10 * 60 * 1000; // 10 min duplicate-submit guard

const UPDATE_COOLDOWN_MS = 10 * 1000; // 10s
const UPDATE_HOURLY_LIMIT = 20;
const DELETE_HOURLY_LIMIT = 20;

const DOWNLOAD_IP_BURST_LIMIT = 30; // per minute per IP
const DOWNLOAD_DEDUP_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours per IP per song

const ONE_MINUTE_MS = 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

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

/**
 * Publish a new community song + chart atomically with:
 * - Auth verification (server-derived authorUid/name/photo)
 * - Transactional sliding-window rate limits (30s cooldown, 5/h & 15/day per account, 10/h per IP)
 * - Per-account total catalog quota (50 active songs)
 * - Duplicate rapid-submit fingerprint lock (10 min)
 * - Full validation of metadata, raster cover magic bytes, YouTube URL, and all <= 18,000 drum events
 */
export const publishSong = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const ipHash = getHashedClientIp(request.rawRequest);
  const payload = (request.data ?? {}) as Record<string, unknown>;

  // 1) Enforce multi-tier rate limits BEFORE heavy validation or queries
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

  // 2) Enforce total active songs quota per account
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

  // 3) Deep server-side validation & sanitization
  const meta = validateSongMetadata(payload);
  const chart = validateChartPayload(
    payload.events,
    payload.bpmEvents,
    payload.calibrationOffsetMs,
    meta.bpm,
  );
  const duration = Math.max(
    1,
    Math.min(3600, Number(Math.max(meta.duration, chart.lastNoteTime + 1).toFixed(2))),
  );

  // 4) Duplicate content guard (10 min window per author + title + artist + chart fingerprint)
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

  // 5) Resolve verified author identity from Firebase Auth
  const { authorName, authorPhoto } = await resolveAuthorProfile(
    uid,
    request.auth?.token as Record<string, unknown> | undefined,
  );

  // 6) Atomic batch write of catalog entry + chart subdocument
  const songRef = db.collection('songs').doc();
  const chartRef = songRef.collection('chart').doc('main');
  const now = FieldValue.serverTimestamp();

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
    complexity: meta.complexity,
    youtubeUrl: meta.youtubeUrl,
    youtubeOffsetMs: meta.youtubeOffsetMs,
    authorUid: uid,
    authorName,
    authorPhoto,
    pieceStats: chart.pieceStats,
    downloads: 0,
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

  await batch.commit();

  return {
    songId: songRef.id,
    noteCount: chart.noteCount,
    songsPublished: currentCount + 1,
    maxSongs: MAX_SONGS_PER_USER,
  };
});

/**
 * Update an existing community song (owner only, rate-limited).
 * Preserves immutable `authorUid`, `downloads`, and `createdAt`.
 */
export const updateSong = onCall(CALLABLE_OPTS, async (request) => {
  const uid = requireAuth(request);
  const payload = (request.data ?? {}) as Record<string, unknown>;
  const songId = validateSongId(payload.songId);

  await enforceRateLimits(db, [
    {
      bucketId: `upd_u_1h_${uid}`,
      maxRequests: UPDATE_HOURLY_LIMIT,
      windowMs: ONE_HOUR_MS,
      cooldownMs: UPDATE_COOLDOWN_MS,
      actionLabel: 'editar músicas',
    },
  ]);

  const songRef = db.collection('songs').doc(songId);
  const existingSnap = await songRef.get();
  if (!existingSnap.exists) {
    throw new HttpsError('not-found', 'Música não encontrada.');
  }
  const existing = existingSnap.data() as Record<string, unknown>;
  if (existing.authorUid !== uid) {
    throw new HttpsError('permission-denied', 'Você só pode editar músicas publicadas por você.');
  }

  const meta = validateSongMetadata({
    ...existing,
    ...payload,
  });

  const hasChartUpdate = Array.isArray(payload.events);
  const now = FieldValue.serverTimestamp();
  const batch = db.batch();

  if (hasChartUpdate) {
    const chart = validateChartPayload(
      payload.events,
      payload.bpmEvents,
      payload.calibrationOffsetMs,
      meta.bpm,
    );
    const duration = Math.max(
      1,
      Math.min(3600, Number(Math.max(meta.duration, chart.lastNoteTime + 1).toFixed(2))),
    );
    batch.update(songRef, {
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
      complexity: meta.complexity,
      youtubeUrl: meta.youtubeUrl,
      youtubeOffsetMs: meta.youtubeOffsetMs,
      pieceStats: chart.pieceStats,
      updatedAt: now,
    });
    batch.set(songRef.collection('chart').doc('main'), {
      authorUid: uid,
      rlrrVersion: 0.7,
      events: chart.events,
      bpmEvents: chart.bpmEvents,
      calibrationOffsetMs: chart.calibrationOffsetMs,
      updatedAt: now,
    });
  } else {
    batch.update(songRef, {
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      genre: meta.genre,
      description: meta.description,
      coverDataUrl: meta.coverDataUrl,
      bpm: meta.bpm,
      difficulty: meta.difficulty,
      complexity: meta.complexity,
      youtubeUrl: meta.youtubeUrl,
      youtubeOffsetMs: meta.youtubeOffsetMs,
      updatedAt: now,
    });
  }

  await batch.commit();
  return { ok: true, songId };
});

/**
 * Delete a community song and its chart subdocument atomically (owner only, rate-limited).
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

  const batch = db.batch();
  batch.delete(songRef.collection('chart').doc('main'));
  batch.delete(songRef);
  await batch.commit();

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
