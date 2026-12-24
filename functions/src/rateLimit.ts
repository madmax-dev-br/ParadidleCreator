import crypto from 'node:crypto';
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

export const RATE_LIMIT_COLLECTION = '_rateLimits';
const IP_HASH_SALT = 'paradiddle-studio-rl-v1';

export interface RateLimitRule {
  /** Logical bucket key (e.g. `pub_u_<uid>_1h`) */
  bucketId: string;
  /** Maximum number of allowed requests inside windowMs */
  maxRequests: number;
  /** Sliding window duration in milliseconds */
  windowMs: number;
  /** Optional minimum cooldown between consecutive requests in milliseconds */
  cooldownMs?: number;
  /** Human-readable label for PT-BR error feedback */
  actionLabel: string;
}

export interface RateLimitWindowStatus {
  used: number;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

interface RateLimitDoc {
  timestamps?: number[];
  lastAt?: number;
  expiresAt?: Timestamp;
}

/**
 * Extract client IP from Cloud Run / Firebase Functions rawRequest and return a
 * short privacy-preserving SHA-256 digest (never stores raw IP addresses).
 */
export function getHashedClientIp(rawRequest?: {
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}): string {
  const fwd = rawRequest?.headers?.['x-forwarded-for'];
  let ip = '';
  if (typeof fwd === 'string' && fwd.trim()) {
    ip = fwd.split(',')[0].trim();
  } else if (Array.isArray(fwd) && fwd.length > 0) {
    ip = String(fwd[0]).split(',')[0].trim();
  } else if (rawRequest?.ip) {
    ip = String(rawRequest.ip).trim();
  } else if (rawRequest?.socket?.remoteAddress) {
    ip = String(rawRequest.socket.remoteAddress).trim();
  }
  if (!ip) ip = 'unknown';
  return crypto
    .createHash('sha256')
    .update(`${IP_HASH_SALT}:${ip}`)
    .digest('hex')
    .slice(0, 24);
}

/** Hash an arbitrary string (for duplicate-submit detection keys) */
export function sha256Short(input: string, len = 28): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, len);
}

export function formatWaitPtBr(seconds: number): string {
  const sec = Math.max(1, Math.ceil(seconds));
  if (sec < 60) return `${sec}s`;
  const mins = Math.ceil(sec / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.ceil(mins / 60);
  return `${hours}h`;
}

/**
 * Atomically enforces one or more sliding-window + cooldown rate-limit rules
 * inside a single Firestore transaction so concurrent bursts cannot race past limits.
 * Every rule document includes an `expiresAt` Timestamp for Firestore native TTL cleanup.
 */
export async function enforceRateLimits(
  db: Firestore,
  rules: RateLimitRule[],
): Promise<void> {
  if (rules.length === 0) return;
  const now = Date.now();
  const refs = rules.map((r) => db.collection(RATE_LIMIT_COLLECTION).doc(r.bucketId));

  await db.runTransaction(async (tx) => {
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
    const nextWrites: Array<{ ref: FirebaseFirestore.DocumentReference; data: RateLimitDoc }> = [];

    for (let idx = 0; idx < rules.length; idx++) {
      const rule = rules[idx];
      const snap = snaps[idx];
      const data = (snap.exists ? snap.data() : {}) as RateLimitDoc;

      const cutoff = now - rule.windowMs;
      const recent = Array.isArray(data.timestamps)
        ? data.timestamps.filter((t) => typeof t === 'number' && t > cutoff && t <= now + 5000)
        : [];
      const lastAt = typeof data.lastAt === 'number' ? data.lastAt : 0;

      // 1) Cooldown guard
      if (rule.cooldownMs && lastAt > 0 && now - lastAt < rule.cooldownMs) {
        const retryAfterSec = Math.max(1, Math.ceil((rule.cooldownMs - (now - lastAt)) / 1000));
        throw new HttpsError(
          'resource-exhausted',
          `Aguarde ${formatWaitPtBr(retryAfterSec)} antes de ${rule.actionLabel} novamente.`,
          {
            code: 'COOLDOWN_ACTIVE',
            retryAfterSec,
            bucket: rule.bucketId,
          },
        );
      }

      // 2) Sliding window cap
      if (recent.length >= rule.maxRequests) {
        const oldestInWindow = Math.min(...recent);
        const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + rule.windowMs - now) / 1000));
        throw new HttpsError(
          'resource-exhausted',
          `Limite de taxa atingido para ${rule.actionLabel} (${rule.maxRequests} por janela). Tente novamente em ${formatWaitPtBr(retryAfterSec)}.`,
          {
            code: 'RATE_LIMITED',
            retryAfterSec,
            limit: rule.maxRequests,
            windowSec: Math.round(rule.windowMs / 1000),
            bucket: rule.bucketId,
          },
        );
      }

      recent.push(now);
      // Keep array bounded
      const trimmed = recent.slice(-Math.max(rule.maxRequests + 2, 10));
      const ttlMs = Math.max(rule.windowMs, rule.cooldownMs || 0) + 5 * 60 * 1000;
      nextWrites.push({
        ref: refs[idx],
        data: {
          timestamps: trimmed,
          lastAt: now,
          expiresAt: Timestamp.fromMillis(now + ttlMs),
        },
      });
    }

    for (const w of nextWrites) {
      tx.set(w.ref, w.data, { merge: false });
    }
  });
}

/**
 * Atomically checks and acquires a temporary deduplication lock in `_rateLimits`.
 * Returns `true` if the lock was newly acquired, or `false` if it already exists and hasn't expired.
 */
export async function tryAcquireDedupLock(
  db: Firestore,
  lockId: string,
  ttlMs: number,
): Promise<boolean> {
  const ref = db.collection(RATE_LIMIT_COLLECTION).doc(lockId);
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const data = snap.data() as { expiresAt?: Timestamp } | undefined;
      const expMs = data?.expiresAt ? data.expiresAt.toMillis() : 0;
      if (expMs > now) {
        return false;
      }
    }
    tx.set(ref, {
      createdAt: now,
      expiresAt: Timestamp.fromMillis(now + ttlMs),
    });
    return true;
  });
}

/**
 * Read-only inspection of a sliding-window bucket for UI quota display.
 */
export async function readWindowStatus(
  db: Firestore,
  bucketId: string,
  maxRequests: number,
  windowMs: number,
  cooldownMs = 0,
): Promise<RateLimitWindowStatus> {
  const snap = await db.collection(RATE_LIMIT_COLLECTION).doc(bucketId).get();
  const now = Date.now();
  if (!snap.exists) {
    return { used: 0, limit: maxRequests, remaining: maxRequests, retryAfterSec: 0 };
  }
  const data = snap.data() as RateLimitDoc;
  const cutoff = now - windowMs;
  const recent = Array.isArray(data.timestamps)
    ? data.timestamps.filter((t) => typeof t === 'number' && t > cutoff && t <= now + 5000)
    : [];
  const lastAt = typeof data.lastAt === 'number' ? data.lastAt : 0;

  let retryAfterSec = 0;
  if (cooldownMs > 0 && lastAt > 0 && now - lastAt < cooldownMs) {
    retryAfterSec = Math.max(retryAfterSec, Math.ceil((cooldownMs - (now - lastAt)) / 1000));
  }
  if (recent.length >= maxRequests) {
    const oldest = Math.min(...recent);
    retryAfterSec = Math.max(retryAfterSec, Math.ceil((oldest + windowMs - now) / 1000));
  }

  return {
    used: recent.length,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - recent.length),
    retryAfterSec,
  };
}
