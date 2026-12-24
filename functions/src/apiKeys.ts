import crypto from 'node:crypto';
import { FieldValue, Firestore, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { assertCleanCommunityText } from './moderation';

export const API_KEYS_COLLECTION = 'apiKeys';
export const MAX_API_KEYS_PER_USER = 5;
const API_KEY_PREFIX = 'ps_live_';

export interface ApiKeySummary {
  id: string;
  label: string;
  keyPrefix: string;
  scopes: string[];
  usageCount: number;
  createdAtMs: number;
  lastUsedAtMs: number | null;
}

export interface VerifiedApiKey {
  keyHash: string;
  uid: string;
  label: string;
  scopes: string[];
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
}

function makeDisplayPrefix(rawKey: string): string {
  return `${rawKey.slice(0, 14)}…${rawKey.slice(-4)}`;
}

/**
 * Create a new high-entropy Paradiddle Studio MCP API key (`ps_live_...`) for an
 * authenticated Firebase user. Stores ONLY the SHA-256 hash in Firestore.
 */
export async function createUserApiKey(
  db: Firestore,
  uid: string,
  rawLabel: unknown,
): Promise<{ rawKey: string; summary: ApiKeySummary }> {
  const label = typeof rawLabel === 'string' && rawLabel.trim()
    ? rawLabel.trim().slice(0, 60)
    : 'Chave MCP';
  assertCleanCommunityText(label, 'nome da chave');

  // Enforce active key cap per user
  const existingSnap = await db
    .collection(API_KEYS_COLLECTION)
    .where('uid', '==', uid)
    .get();

  let activeCount = 0;
  existingSnap.forEach((doc) => {
    if (doc.data()?.revoked !== true) activeCount++;
  });

  if (activeCount >= MAX_API_KEYS_PER_USER) {
    throw new HttpsError(
      'resource-exhausted',
      `Limite de ${MAX_API_KEYS_PER_USER} chaves de API ativas por conta atingido. Revogue uma chave antiga para criar outra.`,
    );
  }

  const secretPart = crypto.randomBytes(24).toString('base64url');
  const rawKey = `${API_KEY_PREFIX}${secretPart}`;
  const keyHash = hashApiKey(rawKey);
  const keyPrefix = makeDisplayPrefix(rawKey);
  const scopes = ['songs:read', 'songs:write', 'media:upload'];
  const nowMs = Date.now();

  await db.collection(API_KEYS_COLLECTION).doc(keyHash).set({
    uid,
    label,
    keyPrefix,
    scopes,
    revoked: false,
    usageCount: 0,
    createdAt: FieldValue.serverTimestamp(),
    lastUsedAt: null,
  });

  return {
    rawKey,
    summary: {
      id: keyHash.slice(0, 16),
      label,
      keyPrefix,
      scopes,
      usageCount: 0,
      createdAtMs: nowMs,
      lastUsedAtMs: null,
    },
  };
}

/** List all active (non-revoked) API keys owned by `uid` (never returns secrets or full hashes) */
export async function listUserApiKeys(db: Firestore, uid: string): Promise<ApiKeySummary[]> {
  const snap = await db
    .collection(API_KEYS_COLLECTION)
    .where('uid', '==', uid)
    .get();

  const out: ApiKeySummary[] = [];
  snap.forEach((doc) => {
    const d = doc.data();
    if (d.revoked === true) return;
    const createdAtMs = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
    const lastUsedAtMs = d.lastUsedAt instanceof Timestamp ? d.lastUsedAt.toMillis() : null;
    out.push({
      id: doc.id.slice(0, 16),
      label: String(d.label || 'Chave MCP'),
      keyPrefix: String(d.keyPrefix || 'ps_live_…'),
      scopes: Array.isArray(d.scopes) ? d.scopes.map(String) : ['songs:read', 'songs:write'],
      usageCount: Number(d.usageCount || 0),
      createdAtMs,
      lastUsedAtMs,
    });
  });

  out.sort((a, b) => b.createdAtMs - a.createdAtMs);
  return out;
}

/** Permanently revoke & delete an API key owned by `uid` (matched by 16-char short ID) */
export async function revokeUserApiKey(db: Firestore, uid: string, keyId: string): Promise<void> {
  const cleanId = typeof keyId === 'string' ? keyId.trim() : '';
  if (!cleanId || cleanId.length < 8) {
    throw new HttpsError('invalid-argument', 'ID da chave inválido.');
  }

  const snap = await db
    .collection(API_KEYS_COLLECTION)
    .where('uid', '==', uid)
    .get();

  let targetRef: FirebaseFirestore.DocumentReference | null = null;
  snap.forEach((doc) => {
    if (doc.id === cleanId || doc.id.startsWith(cleanId)) {
      targetRef = doc.ref;
    }
  });

  if (!targetRef) {
    throw new HttpsError('not-found', 'Chave de API não encontrada nesta conta.');
  }

  await (targetRef as FirebaseFirestore.DocumentReference).delete();
}

/** Extract Bearer or X-API-Key header and verify against Firestore `/apiKeys/{sha256}` */
export async function verifyApiKeyFromHeaders(
  db: Firestore,
  headers: Record<string, string | string[] | undefined>,
): Promise<VerifiedApiKey | null> {
  let rawKey = '';
  const authHeader = headers['authorization'] ?? headers['Authorization'];
  const xApiKey = headers['x-api-key'] ?? headers['X-API-Key'];

  const firstStr = (v: string | string[] | undefined): string =>
    Array.isArray(v) ? String(v[0] || '') : typeof v === 'string' ? v : '';

  const authStr = firstStr(authHeader).trim();
  if (authStr.toLowerCase().startsWith('bearer ')) {
    rawKey = authStr.slice(7).trim();
  } else if (authStr.startsWith(API_KEY_PREFIX)) {
    rawKey = authStr;
  } else {
    rawKey = firstStr(xApiKey).trim();
  }

  if (!rawKey || !rawKey.startsWith(API_KEY_PREFIX) || rawKey.length < 24 || rawKey.length > 128) {
    return null;
  }

  const keyHash = hashApiKey(rawKey);
  const docRef = db.collection(API_KEYS_COLLECTION).doc(keyHash);
  const snap = await docRef.get();
  if (!snap.exists) return null;

  const data = snap.data() as Record<string, unknown>;
  if (data.revoked === true) return null;
  const uid = typeof data.uid === 'string' ? data.uid : '';
  if (!uid) return null;

  // Fire-and-forget usage telemetry update
  void docRef
    .update({
      lastUsedAt: FieldValue.serverTimestamp(),
      usageCount: FieldValue.increment(1),
    })
    .catch(() => {});

  return {
    keyHash,
    uid,
    label: String(data.label || 'Chave MCP'),
    scopes: Array.isArray(data.scopes) ? data.scopes.map(String) : ['songs:read', 'songs:write', 'media:upload'],
  };
}
