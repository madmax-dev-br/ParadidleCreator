import { HttpsError } from 'firebase-functions/v2/https';

export const ALLOWED_GENRES = new Set([
  'Rock',
  'Metal',
  'Pop',
  'Funk',
  'Jazz',
  'Eletrônica',
  'Indie',
  'MPB / BR',
  'Outros',
]);

export const DIFFICULTY_ORDER = ['Easy', 'Medium', 'Hard', 'Expert'] as const;
export const ALLOWED_DIFFICULTIES = new Set<string>(DIFFICULTY_ORDER);

export const CANONICAL_DRUM_IDS = new Set([
  'kick',
  'snare',
  'hihat',
  'hihat_open',
  'tom1',
  'tom2',
  'floortom',
  'crash15',
  'crash17',
  'ride17',
  'ride20',
]);

export const MAX_EVENTS = 12_000;
export const MAX_BPM_EVENTS = 300;
export const MAX_SONG_DURATION_SEC = 720; // 12 minutes max
export const MAX_COVER_DATA_URL_LEN = 260_000;
export const MAX_CHART_DOC_BYTES = 850_000; // safely below Firestore 1 MiB limit
const OWN_STORAGE_PREFIX =
  'https://firebasestorage.googleapis.com/v0/b/paradiddle-studio.firebasestorage.app/o/';

export interface CompactEvent {
  t: number;
  i: string;
  v: number;
  l: number;
}

export interface CompactBpmEvent {
  time: number;
  bpm: number;
}

export interface ValidatedSongMetadata {
  title: string;
  artist: string;
  album: string;
  genre: string;
  description: string;
  coverDataUrl: string;
  bpm: number;
  duration: number;
  difficulty: string;
  difficulties: string[];
  complexity: number;
  youtubeUrl: string;
  youtubeOffsetMs: number;
}

export interface ValidatedChartPayload {
  events: CompactEvent[];
  bpmEvents: CompactBpmEvent[];
  calibrationOffsetMs: number;
  pieceStats: Record<string, number>;
  noteCount: number;
  lastNoteTime: number;
}

function stripControlChars(str: string): string {
  // Remove non-printable ASCII control chars except newline/tab
  return str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function asTrimmedString(val: unknown, fieldName: string, minLen: number, maxLen: number): string {
  if (typeof val !== 'string') {
    if (minLen === 0 && (val === undefined || val === null)) return '';
    throw new HttpsError('invalid-argument', `Campo "${fieldName}" inválido.`);
  }
  const clean = stripControlChars(val).trim();
  if (clean.length < minLen || clean.length > maxLen) {
    throw new HttpsError(
      'invalid-argument',
      `Campo "${fieldName}" deve ter entre ${minLen} e ${maxLen} caracteres.`,
    );
  }
  return clean;
}

function asBoundedNumber(val: unknown, fieldName: string, min: number, max: number, fallback?: number): number {
  const n = val === undefined || val === null || val === '' ? fallback : Number(val);
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
    throw new HttpsError(
      'invalid-argument',
      `Campo "${fieldName}" deve ser um número entre ${min} e ${max}.`,
    );
  }
  return n;
}

export function validateCoverDataUrl(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') {
    throw new HttpsError('invalid-argument', 'Capa do álbum inválida.');
  }
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed.length > MAX_COVER_DATA_URL_LEN) {
    throw new HttpsError('invalid-argument', 'Imagem de capa excede o limite permitido (250 KB).');
  }

  // Only allow URLs strictly hosted on our own Firebase Storage bucket (blocks SSRF, tracking pixels & post-moderation swaps)
  if (trimmed.startsWith('https://')) {
    if (trimmed.length > 500 || !trimmed.startsWith(OWN_STORAGE_PREFIX)) {
      throw new HttpsError(
        'invalid-argument',
        'URLs externas de capa não são permitidas por segurança. Envie a imagem diretamente.',
      );
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'firebasestorage.googleapis.com') {
        throw new Error('invalid host');
      }
      return parsed.toString();
    } catch {
      throw new HttpsError('invalid-argument', 'URL da capa inválida.');
    }
  }

  // Strictly raster base64 data URLs (blocks SVG/HTML/JS XSS vectors)
  const match = /^data:image\/(jpeg|jpg|webp|png);base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
  if (!match) {
    throw new HttpsError(
      'invalid-argument',
      'Formato de capa inválido. Use PNG, JPEG ou WebP.',
    );
  }

  // Decode header bytes to verify genuine raster magic bytes
  const headerBuf = Buffer.from(match[2].slice(0, 32), 'base64');
  const isJpeg = headerBuf.length >= 3 && headerBuf[0] === 0xff && headerBuf[1] === 0xd8 && headerBuf[2] === 0xff;
  const isPng =
    headerBuf.length >= 4 &&
    headerBuf[0] === 0x89 &&
    headerBuf[1] === 0x50 &&
    headerBuf[2] === 0x4e &&
    headerBuf[3] === 0x47;
  const isWebp =
    headerBuf.length >= 12 &&
    headerBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    headerBuf.subarray(8, 12).toString('ascii') === 'WEBP';

  if (!isJpeg && !isPng && !isWebp) {
    throw new HttpsError(
      'invalid-argument',
      'Conteúdo da imagem de capa corrompido ou não suportado.',
    );
  }

  return trimmed;
}

export function validateYoutubeUrl(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') {
    throw new HttpsError('invalid-argument', 'Link do YouTube inválido.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 240) {
    throw new HttpsError('invalid-argument', 'Link do YouTube muito longo.');
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const allowedHosts = new Set([
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com',
      'youtu.be',
      'www.youtu.be',
    ]);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !allowedHosts.has(host)) {
      throw new Error('invalid host');
    }
    return parsed.toString();
  } catch {
    throw new HttpsError(
      'invalid-argument',
      'Informe um link válido do YouTube (youtube.com ou youtu.be) ou ID de 11 caracteres.',
    );
  }
}

export function validateSongMetadata(raw: Record<string, unknown>): ValidatedSongMetadata {
  const title = asTrimmedString(raw.title, 'título', 1, 80);
  const artist = asTrimmedString(raw.artist, 'artista', 1, 80);
  const album = asTrimmedString(raw.album ?? '', 'álbum', 0, 80);
  const rawGenre = asTrimmedString(raw.genre ?? 'Rock', 'gênero', 1, 40);
  const genre = ALLOWED_GENRES.has(rawGenre) ? rawGenre : 'Outros';
  const description = asTrimmedString(raw.description ?? '', 'descrição', 0, 500);
  const coverDataUrl = validateCoverDataUrl(raw.coverDataUrl);
  const bpm = Number(asBoundedNumber(raw.bpm, 'BPM', 30, 320, 120).toFixed(2));
  const duration = Number(
    asBoundedNumber(raw.duration, 'duração', 1, MAX_SONG_DURATION_SEC, 10).toFixed(2),
  );
  let difficulties: string[] = [...DIFFICULTY_ORDER];
  if (raw.difficulties !== undefined) {
    if (!Array.isArray(raw.difficulties) || raw.difficulties.length === 0) {
      throw new HttpsError(
        'invalid-argument',
        'Selecione pelo menos 1 nível de dificuldade (Easy, Medium, Hard ou Expert).',
      );
    }
    const picked = new Set<string>();
    for (const item of raw.difficulties) {
      const val = typeof item === 'string' ? item.trim() : '';
      if (!ALLOWED_DIFFICULTIES.has(val)) {
        throw new HttpsError('invalid-argument', `Dificuldade inválida ("${val}").`);
      }
      picked.add(val);
    }
    difficulties = DIFFICULTY_ORDER.filter((d) => picked.has(d));
  }

  const rawDifficulty =
    typeof raw.difficulty === 'string' && ALLOWED_DIFFICULTIES.has(raw.difficulty.trim())
      ? raw.difficulty.trim()
      : difficulties[difficulties.length - 1];
  const difficulty = difficulties.includes(rawDifficulty)
    ? rawDifficulty
    : difficulties[difficulties.length - 1];

  const complexity = Math.round(asBoundedNumber(raw.complexity, 'complexidade', 1, 5, 3));
  const youtubeUrl = validateYoutubeUrl(raw.youtubeUrl);
  const youtubeOffsetMs = Math.round(
    asBoundedNumber(raw.youtubeOffsetMs, 'offset do YouTube', -30000, 30000, 0),
  );

  return {
    title,
    artist,
    album,
    genre,
    description,
    coverDataUrl,
    bpm,
    duration,
    difficulty,
    difficulties,
    complexity,
    youtubeUrl,
    youtubeOffsetMs,
  };
}

export function validateChartPayload(
  rawEvents: unknown,
  rawBpmEvents: unknown,
  rawCalibrationOffsetMs: unknown,
  fallbackBpm: number,
): ValidatedChartPayload {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    throw new HttpsError('invalid-argument', 'A partitura precisa ter pelo menos 1 nota de bateria.');
  }
  if (rawEvents.length > MAX_EVENTS) {
    throw new HttpsError(
      'invalid-argument',
      `Limite máximo de ${MAX_EVENTS.toLocaleString('pt-BR')} notas por partitura excedido.`,
    );
  }

  const events: CompactEvent[] = [];
  const pieceStats: Record<string, number> = {};
  let lastNoteTime = 0;

  for (let idx = 0; idx < rawEvents.length; idx++) {
    const item = rawEvents[idx];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpsError('invalid-argument', `Nota #${idx + 1} com formato inválido.`);
    }
    const obj = item as Record<string, unknown>;
    const rawTime = Number(obj.t ?? obj.time);
    const rawInst = String(obj.i ?? obj.instrument ?? '');
    const rawVel = Number(obj.v ?? obj.velocity ?? 100);
    const rawLoc = Number(obj.l ?? obj.loc ?? 0);

    if (!Number.isFinite(rawTime) || rawTime < 0 || rawTime > MAX_SONG_DURATION_SEC) {
      throw new HttpsError(
        'invalid-argument',
        `Tempo inválido na nota #${idx + 1} (máximo ${Math.round(MAX_SONG_DURATION_SEC / 60)} min).`,
      );
    }
    if (!CANONICAL_DRUM_IDS.has(rawInst)) {
      throw new HttpsError('invalid-argument', `Peça de bateria inválida ("${rawInst}") na nota #${idx + 1}.`);
    }

    const t = Number(rawTime.toFixed(4));
    const v = Math.max(1, Math.min(127, Math.round(Number.isFinite(rawVel) ? rawVel : 100)));
    const l = Math.max(0, Math.min(10, Math.round(Number.isFinite(rawLoc) ? rawLoc : 0)));

    events.push({ t, i: rawInst, v, l });
    pieceStats[rawInst] = (pieceStats[rawInst] || 0) + 1;
    if (t > lastNoteTime) lastNoteTime = t;
  }

  events.sort((a, b) => a.t - b.t);

  const bpmEvents: CompactBpmEvent[] = [];
  if (Array.isArray(rawBpmEvents) && rawBpmEvents.length > 0) {
    const slice = rawBpmEvents.slice(0, MAX_BPM_EVENTS);
    for (const rawBpm of slice) {
      if (!rawBpm || typeof rawBpm !== 'object') continue;
      const obj = rawBpm as Record<string, unknown>;
      const t = Number(obj.time ?? 0);
      const b = Number(obj.bpm ?? fallbackBpm);
      if (Number.isFinite(t) && t >= 0 && t <= MAX_SONG_DURATION_SEC && Number.isFinite(b) && b >= 30 && b <= 320) {
        bpmEvents.push({
          time: Number(t.toFixed(4)),
          bpm: Number(b.toFixed(2)),
        });
      }
    }
  }
  if (bpmEvents.length === 0) {
    bpmEvents.push({ time: 0, bpm: fallbackBpm });
  }
  bpmEvents.sort((a, b) => a.time - b.time);

  const calibrationOffsetMs = Math.round(
    asBoundedNumber(rawCalibrationOffsetMs, 'calibração', -5000, 5000, 0),
  );

  // Guard against Firestore 1 MiB document size ceiling
  const estimatedBytes = Buffer.byteLength(
    JSON.stringify({ events, bpmEvents, calibrationOffsetMs }),
    'utf8',
  );
  if (estimatedBytes > MAX_CHART_DOC_BYTES) {
    throw new HttpsError(
      'invalid-argument',
      'A partitura excede o tamanho máximo suportado pelo banco de dados. Reduza a densidade de notas.',
    );
  }

  return {
    events,
    bpmEvents,
    calibrationOffsetMs,
    pieceStats,
    noteCount: events.length,
    lastNoteTime,
  };
}

export function validateSongId(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new HttpsError('invalid-argument', 'ID da música inválido.');
  }
  const id = raw.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new HttpsError('invalid-argument', 'Formato de ID da música inválido.');
  }
  return id;
}
