import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { Bucket } from '@google-cloud/storage';
import { HttpsError } from 'firebase-functions/v2/https';
import ffmpegPath from 'ffmpeg-static';
import { CANONICAL_DRUM_IDS, CompactEvent } from './validation';

const execFileAsync = promisify(execFile);

export const MAX_AUDIO_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_MIDI_UPLOAD_BYTES = 1 * 1024 * 1024; // 1 MB
export const MAX_COVER_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB before 400x400 resize
export const MAX_SONG_DURATION_SEC = 720; // 12 minutes max
const MAX_RLRR_JSON_CHARS = 2_000_000; // 2 MB anti-DoS cap

function getFfmpegBinary(): string {
  if (!ffmpegPath || typeof ffmpegPath !== 'string') {
    throw new HttpsError(
      'internal',
      'Transcodificador FFmpeg indisponível neste servidor.',
    );
  }
  return ffmpegPath;
}

function isOggVorbisBuffer(buf: Buffer): boolean {
  if (buf.length < 36) return false;
  // "OggS" container magic + "vorbis" identification header inside first 64 bytes
  const magic = buf.subarray(0, 4).toString('ascii');
  if (magic !== 'OggS') return false;
  return buf.subarray(0, Math.min(buf.length, 96)).includes(Buffer.from('vorbis', 'ascii'));
}

export function isMidiBuffer(buf: Buffer): boolean {
  return buf.length >= 14 && buf.subarray(0, 4).toString('ascii') === 'MThd';
}

/** Probe audio duration in seconds using ffmpeg stderr output */
async function probeDurationSeconds(ff: string, filePath: string): Promise<number> {
  try {
    await execFileAsync(ff, ['-i', filePath, '-f', 'null', '-'], {
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (err) {
    const stderr = String((err as { stderr?: string })?.stderr || '');
    const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (m) {
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    }
  }
  return 0;
}

/**
 * Convert any uploaded audio file (MP3, WAV, M4A, FLAC, OGG, WebM) into official
 * Paradiddle VR Ogg Vorbis (`44.1 kHz`, stereo, `libvorbis -q:a 5`) plus an optional
 * 25-second faded `preview.ogg`.
 */
export async function transcodeAudioToParadiddleOgg(
  inputBuf: Buffer,
  originalFileName: string,
  generatePreview: boolean,
): Promise<{
  songOgg: Buffer;
  previewOgg: Buffer | null;
  durationSec: number;
}> {
  if (!inputBuf.length) {
    throw new HttpsError('invalid-argument', 'Arquivo de áudio vazio.');
  }
  if (inputBuf.length > MAX_AUDIO_UPLOAD_BYTES) {
    throw new HttpsError('invalid-argument', 'Arquivo de áudio excede o limite máximo de 20 MB.');
  }

  const ff = getFfmpegBinary();
  const tmpId = `ps_${crypto.randomUUID()}`;
  const rawExt = path.extname(originalFileName || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  const safeExt = rawExt && rawExt.length <= 6 ? rawExt : '.bin';
  const inPath = path.join(os.tmpdir(), `${tmpId}_in${safeExt}`);
  const outSongPath = path.join(os.tmpdir(), `${tmpId}_song.ogg`);
  const outPrevPath = path.join(os.tmpdir(), `${tmpId}_preview.ogg`);

  try {
    await fs.writeFile(inPath, inputBuf);
    const durationSec = await probeDurationSeconds(ff, inPath);
    if (durationSec > MAX_SONG_DURATION_SEC) {
      throw new HttpsError(
        'invalid-argument',
        `A música tem ${(durationSec / 60).toFixed(1)} min e excede o limite máximo de ${Math.round(MAX_SONG_DURATION_SEC / 60)} minutos.`,
      );
    }

    let songOgg: Buffer;
    if (isOggVorbisBuffer(inputBuf)) {
      // Already genuine Ogg Vorbis — keep original bytes to avoid generational loss
      songOgg = inputBuf;
    } else {
      try {
        await execFileAsync(
          ff,
          [
            '-y',
            '-v',
            'error',
            '-i',
            inPath,
            '-vn',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-c:a',
            'libvorbis',
            '-q:a',
            '5',
            outSongPath,
          ],
          { timeout: 90_000, maxBuffer: 4 * 1024 * 1024 },
        );
      } catch (err) {
        const msg = String((err as { stderr?: string; message?: string })?.stderr || (err as Error)?.message || '');
        throw new HttpsError(
          'invalid-argument',
          `Falha ao converter áudio para Ogg Vorbis (.ogg): ${msg.slice(0, 180) || 'formato não suportado.'}`,
        );
      }
      songOgg = await fs.readFile(outSongPath);
    }

    if (songOgg.length > MAX_AUDIO_UPLOAD_BYTES) {
      throw new HttpsError('invalid-argument', 'Áudio convertido (.ogg) excede o limite máximo de 20 MB.');
    }

    let previewOgg: Buffer | null = null;
    if (generatePreview) {
      const startSec = durationSec > 35 ? Math.max(0, Math.min(durationSec - 25, durationSec * 0.25)) : 0;
      const clipLen = durationSec > 0 ? Math.min(25, Math.max(3, durationSec - startSec)) : 25;
      const fadeOutStart = Math.max(0, clipLen - 2.5);
      const af = `afade=t=in:st=0:d=1.2,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=2.5`;

      try {
        await execFileAsync(
          ff,
          [
            '-y',
            '-v',
            'error',
            '-ss',
            startSec.toFixed(2),
            '-t',
            clipLen.toFixed(2),
            '-i',
            inPath,
            '-vn',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-af',
            af,
            '-c:a',
            'libvorbis',
            '-q:a',
            '4',
            outPrevPath,
          ],
          { timeout: 45_000, maxBuffer: 4 * 1024 * 1024 },
        );
        previewOgg = await fs.readFile(outPrevPath);
      } catch {
        // Fallback: if preview slice fails on tiny audio, skip preview instead of failing upload
        previewOgg = null;
      }
    }

    return { songOgg, previewOgg, durationSec };
  } finally {
    await Promise.all([
      fs.unlink(inPath).catch(() => {}),
      fs.unlink(outSongPath).catch(() => {}),
      fs.unlink(outPrevPath).catch(() => {}),
    ]);
  }
}

/**
 * Decode base64 (raw or data URL) into a Buffer safely.
 */
export function decodeBase64Input(raw: string, maxBytes: number, fieldLabel: string): Buffer {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new HttpsError('invalid-argument', `Campo "${fieldLabel}" em base64 está vazio.`);
  }
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(',');
  const b64 = trimmed.startsWith('data:') && commaIdx !== -1 ? trimmed.slice(commaIdx + 1) : trimmed;
  const estBytes = Math.ceil((b64.length * 3) / 4);
  if (estBytes > maxBytes) {
    throw new HttpsError(
      'invalid-argument',
      `Arquivo em "${fieldLabel}" excede o tamanho máximo permitido (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    );
  }
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) {
    throw new HttpsError('invalid-argument', `Base64 inválido em "${fieldLabel}".`);
  }
  if (buf.length > maxBytes) {
    throw new HttpsError(
      'invalid-argument',
      `Arquivo em "${fieldLabel}" excede o tamanho máximo permitido (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    );
  }
  return buf;
}

/**
 * Square-crop and compress ANY image (JPEG, PNG, WebP, GIF, BMP) into a Paradiddle-compatible
 * 400x400 JPEG data URL (< 120 KB) using ffmpeg.
 */
export async function normalizeCoverImageToDataUrl(inputBuf: Buffer): Promise<string> {
  if (!inputBuf.length) {
    throw new HttpsError('invalid-argument', 'Imagem de capa vazia.');
  }
  if (inputBuf.length > MAX_COVER_UPLOAD_BYTES) {
    throw new HttpsError('invalid-argument', 'Imagem de capa excede o limite de 10 MB.');
  }

  const ff = getFfmpegBinary();
  const tmpId = `ps_cov_${crypto.randomUUID()}`;
  const inPath = path.join(os.tmpdir(), `${tmpId}_in`);
  const outPath = path.join(os.tmpdir(), `${tmpId}_out.webp`);

  try {
    await fs.writeFile(inPath, inputBuf);
    try {
      await execFileAsync(
        ff,
        [
          '-y',
          '-v',
          'error',
          '-i',
          inPath,
          '-frames:v',
          '1',
          '-vf',
          "crop=min(iw\\,ih):min(iw\\,ih),scale=400:400:flags=lanczos",
          '-c:v',
          'libwebp',
          '-quality',
          '80',
          '-compression_level',
          '6',
          outPath,
        ],
        { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
      );
    } catch {
      throw new HttpsError(
        'invalid-argument',
        'Imagem de capa inválida ou corrompida. Envie uma imagem PNG, JPEG ou WebP válida.',
      );
    }

    const webpBuf = await fs.readFile(outPath);
    if (!webpBuf.length || webpBuf.length > 240_000) {
      throw new HttpsError('invalid-argument', 'Falha ao processar a imagem de capa.');
    }
    return `data:image/webp;base64,${webpBuf.toString('base64')}`;
  } finally {
    await Promise.all([
      fs.unlink(inPath).catch(() => {}),
      fs.unlink(outPath).catch(() => {}),
    ]);
  }
}

/**
 * Square-crop and compress an uploaded profile avatar (JPEG/PNG/WebP up to 10 MB)
 * into a crisp 256x256 WebP (80% quality) buffer + dataUrl for Cloud Vision SafeSearch.
 */
export async function normalizeAvatarImage(
  inputBuf: Buffer,
): Promise<{ webpBuffer: Buffer; dataUrl: string }> {
  if (!inputBuf.length) {
    throw new HttpsError('invalid-argument', 'Foto de perfil vazia.');
  }
  if (inputBuf.length > MAX_COVER_UPLOAD_BYTES) {
    throw new HttpsError('invalid-argument', 'A foto de perfil excede o limite de 10 MB.');
  }

  const ff = getFfmpegBinary();
  const tmpId = `ps_av_${crypto.randomUUID()}`;
  const inPath = path.join(os.tmpdir(), `${tmpId}_in`);
  const outPath = path.join(os.tmpdir(), `${tmpId}_out.webp`);

  try {
    await fs.writeFile(inPath, inputBuf);
    try {
      await execFileAsync(
        ff,
        [
          '-y',
          '-v',
          'error',
          '-i',
          inPath,
          '-frames:v',
          '1',
          '-vf',
          "crop=min(iw\\,ih):min(iw\\,ih),scale=256:256:flags=lanczos",
          '-c:v',
          'libwebp',
          '-quality',
          '80',
          '-compression_level',
          '6',
          outPath,
        ],
        { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
      );
    } catch {
      throw new HttpsError(
        'invalid-argument',
        'Formato de imagem inválido. Envie uma foto PNG, JPEG ou WebP válida.',
      );
    }

    const webpBuffer = await fs.readFile(outPath);
    if (!webpBuffer.length || webpBuffer.length > 160_000) {
      throw new HttpsError('invalid-argument', 'Falha ao processar a foto de perfil.');
    }
    return {
      webpBuffer,
      dataUrl: `data:image/webp;base64,${webpBuffer.toString('base64')}`,
    };
  } finally {
    await Promise.all([
      fs.unlink(inPath).catch(() => {}),
      fs.unlink(outPath).catch(() => {}),
    ]);
  }
}

/**
 * Pure Node minimal matte-vinyl 200x200 PNG generator (zero external dependencies)
 * used as a clean default cover when an MCP caller omits `coverBase64`.
 */
export function generateDefaultCoverPngDataUrl(seedTitle: string): string {
  const w = 200;
  const h = 200;
  let hash = 0;
  for (let i = 0; i < seedTitle.length; i++) {
    hash = (hash * 31 + seedTitle.charCodeAt(i)) | 0;
  }
  const palette: Array<[number, number, number]> = [
    [255, 77, 46],
    [245, 158, 11],
    [16, 185, 129],
    [56, 189, 248],
    [168, 85, 247],
    [236, 72, 153],
  ];
  const [ar, ag, ab] = palette[Math.abs(hash) % palette.length];
  const cx = w / 2;
  const cy = h / 2;

  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    row[0] = 0; // PNG filter none
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.sqrt(dx * dx + dy * dy);
      let cr = 17;
      let cg = 17;
      let cb = 20;
      if (r <= 6) {
        cr = 9;
        cg = 9;
        cb = 11;
      } else if (r <= 24) {
        cr = ar;
        cg = ag;
        cb = ab;
      } else if (Math.abs(r - 74) <= 1.8) {
        cr = ar;
        cg = ag;
        cb = ab;
      } else if (r > 32 && r < 72 && Math.floor(r) % 8 === 0) {
        cr = 32;
        cg = 32;
        cb = 38;
      }
      const o = 1 + x * 3;
      row[o] = cr;
      row[o + 1] = cg;
      row[o + 2] = cb;
    }
    rows.push(row);
  }

  const raw = Buffer.concat(rows);
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

/**
 * Save a Buffer directly to Firebase Storage with a public Firebase download token URL
 * (identical format to the Web SDK `getDownloadURL` so Paradiddle Studio & Quest 3 App can stream it).
 */
export async function saveBufferToFirebaseStorage(
  bucket: Bucket,
  storagePath: string,
  buffer: Buffer,
  contentType: string,
): Promise<{ downloadUrl: string; sizeBytes: number }> {
  const token = crypto.randomUUID();
  const file = bucket.file(storagePath);
  await file.save(buffer, {
    resumable: false,
    metadata: {
      contentType,
      cacheControl: 'public, max-age=31536000, immutable',
      metadata: {
        firebaseStorageDownloadTokens: token,
      },
    },
  });
  const encodedPath = encodeURIComponent(storagePath);
  const downloadUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodedPath}?alt=media&token=${token}`;
  return { downloadUrl, sizeBytes: buffer.length };
}

// ============================================================================
// High-Level Drum Pattern DSL + .rlrr Parser for Fast MCP Song Creation
// ============================================================================

export interface PatternSectionInput {
  name?: string;
  bars?: number;
  bpm?: number;
  stepsPerBar?: number;
  /** Map of canonical drum ID -> step grid string (`X`=122 accent, `x`=104 normal, `o`=88, `g`=52 ghost, `.`/`-`/`_`=rest) */
  pattern: Record<string, string>;
}

const DRUM_ALIAS_MAP: Record<string, string> = {
  bd: 'kick',
  bass: 'kick',
  kick: 'kick',
  bumbo: 'kick',
  sd: 'snare',
  snare: 'snare',
  caixa: 'snare',
  hh: 'hihat',
  hihat: 'hihat',
  chimbal: 'hihat',
  hho: 'hihat_open',
  hihat_open: 'hihat_open',
  open_hihat: 'hihat_open',
  t1: 'tom1',
  tom1: 'tom1',
  tom_high: 'tom1',
  t2: 'tom2',
  tom2: 'tom2',
  tom_mid: 'tom2',
  ft: 'floortom',
  floortom: 'floortom',
  surdo: 'floortom',
  tom3: 'floortom',
  cr1: 'crash15',
  crash: 'crash15',
  crash15: 'crash15',
  crash_left: 'crash15',
  cr2: 'crash17',
  crash17: 'crash17',
  crash_right: 'crash17',
  rd1: 'ride17',
  ride: 'ride17',
  ride17: 'ride17',
  rd2: 'ride20',
  ride20: 'ride20',
  ride_bell: 'ride20',
};

function resolveDrumAlias(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const mapped = DRUM_ALIAS_MAP[key] || key;
  if (!CANONICAL_DRUM_IDS.has(mapped)) {
    throw new HttpsError(
      'invalid-argument',
      `Peça de bateria desconhecida no padrão ("${raw}"). Use: ${Array.from(CANONICAL_DRUM_IDS).join(', ')}.`,
    );
  }
  return mapped;
}

/**
 * Expand high-level musical `sections` (step-sequencer notation) into exact
 * timestamped Paradiddle drum events + BPM map.
 */
export function buildChartFromSections(
  sections: unknown,
  defaultBpm: number,
  startOffsetSec = 0,
): {
  events: CompactEvent[];
  bpmEvents: Array<{ time: number; bpm: number }>;
  duration: number;
} {
  if (!Array.isArray(sections) || sections.length === 0) {
    throw new HttpsError('invalid-argument', 'Informe pelo menos 1 seção em "sections".');
  }
  if (sections.length > 120) {
    throw new HttpsError('invalid-argument', 'Máximo de 120 seções por música.');
  }

  const events: CompactEvent[] = [];
  const bpmEvents: Array<{ time: number; bpm: number }> = [];
  let cursorSec = Math.max(0, Number(startOffsetSec) || 0);
  let lastBpm = 0;

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx] as PatternSectionInput;
    if (!sec || typeof sec !== 'object' || !sec.pattern || typeof sec.pattern !== 'object') {
      throw new HttpsError('invalid-argument', `Seção #${sIdx + 1} precisa conter um objeto "pattern".`);
    }

    const bpm = Math.max(30, Math.min(320, Number(sec.bpm || defaultBpm || 120)));
    const bars = Math.max(1, Math.min(64, Math.round(Number(sec.bars || 1))));
    const stepsPerBar = Math.max(4, Math.min(32, Math.round(Number(sec.stepsPerBar || 16))));
    const barDurationSec = (60 / bpm) * 4;
    const stepDurationSec = barDurationSec / stepsPerBar;

    if (bpm !== lastBpm) {
      bpmEvents.push({ time: Number(cursorSec.toFixed(4)), bpm: Number(bpm.toFixed(2)) });
      lastBpm = bpm;
    }

    const entries = Object.entries(sec.pattern);
    for (let bar = 0; bar < bars; bar++) {
      const barStart = cursorSec + bar * barDurationSec;
      for (const [rawInst, rawGrid] of entries) {
        if (typeof rawGrid !== 'string') continue;
        const inst = resolveDrumAlias(rawInst);
        // Strip bar separators (`|`, spaces) so grids like `"x... x... | x..x ...."` work cleanly!
        const grid = rawGrid.replace(/[\s|]/g, '');
        if (!grid.length) continue;

        for (let step = 0; step < stepsPerBar; step++) {
          const ch = grid[step % grid.length];
          let vel = 0;
          if (ch === 'X' || ch === 'A' || ch === '!') vel = 122;
          else if (ch === 'x' || ch === '1' || ch === '*') vel = 104;
          else if (ch === 'o' || ch === 'O') vel = 88;
          else if (ch === 'g' || ch === 'G') vel = 54;
          else continue;

          const t = Number((barStart + step * stepDurationSec).toFixed(4));
          events.push({ t, i: inst, v: vel, l: 0 });
          if (events.length > 12_000) {
            throw new HttpsError('invalid-argument', 'Partitura gerada excedeu o limite de 12.000 notas.');
          }
        }
      }
    }

    cursorSec += bars * barDurationSec;
  }

  events.sort((a, b) => a.t - b.t);
  if (events.length === 0) {
    throw new HttpsError(
      'invalid-argument',
      'Nenhuma nota encontrada em "sections". Use "x", "X", "o" ou "g" para marcar batidas no grid.',
    );
  }

  return {
    events,
    bpmEvents: bpmEvents.length > 0 ? bpmEvents : [{ time: 0, bpm: defaultBpm }],
    duration: Number(Math.max(cursorSec + 1, events[events.length - 1].t + 1.5).toFixed(2)),
  };
}

/**
 * Parse a raw Paradiddle `.rlrr` JSON string into validated events, BPM map, and optional metadata.
 */
export function parseRlrrJsonPayload(rlrrJson: string): {
  events: CompactEvent[];
  bpmEvents: Array<{ time: number; bpm: number }>;
  title?: string;
  artist?: string;
  duration?: number;
  bpm?: number;
} {
  if (typeof rlrrJson !== 'string' || rlrrJson.length > MAX_RLRR_JSON_CHARS) {
    throw new HttpsError('invalid-argument', 'Arquivo .rlrr excede o limite máximo permitido (2 MB).');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rlrrJson) as Record<string, unknown>;
  } catch {
    throw new HttpsError('invalid-argument', 'JSON .rlrr inválido.');
  }

  const instrMap: Record<string, string> = {};
  const instruments = parsed.instruments as Array<{ name?: string; class?: string }> | undefined;
  if (Array.isArray(instruments)) {
    for (const item of instruments) {
      const name = String(item.name || '').trim();
      const cls = String(item.class || '').toLowerCase();
      if (!name) continue;
      if (cls.includes('kick')) instrMap[name] = 'kick';
      else if (cls.includes('snare')) instrMap[name] = 'snare';
      else if (cls.includes('hihat')) instrMap[name] = 'hihat';
      else if (cls.includes('tom') && name.toLowerCase().includes('floor')) instrMap[name] = 'floortom';
      else if (cls.includes('tom') && (name.includes('1') || name.toLowerCase().includes('high'))) instrMap[name] = 'tom1';
      else if (cls.includes('tom')) instrMap[name] = 'tom2';
      else if (cls.includes('crash') && name.includes('17')) instrMap[name] = 'crash17';
      else if (cls.includes('crash')) instrMap[name] = 'crash15';
      else if (cls.includes('ride') && name.includes('20')) instrMap[name] = 'ride20';
      else if (cls.includes('ride')) instrMap[name] = 'ride17';
      else instrMap[name] = 'snare';
    }
  }

  const rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
  const events: CompactEvent[] = [];
  for (const raw of rawEvents) {
    if (!raw || typeof raw !== 'object') continue;
    const ev = raw as Record<string, unknown>;
    const t = Number(ev.time ?? ev.t ?? 0);
    const rawName = String(ev.name ?? ev.i ?? ev.instrument ?? '');
    const mapped = CANONICAL_DRUM_IDS.has(rawName)
      ? rawName
      : instrMap[rawName] || DRUM_ALIAS_MAP[rawName.toLowerCase()] || 'snare';
    const rawVel = Number(ev.vel ?? ev.v ?? 0.8);
    const v = rawVel <= 1.05 ? Math.max(1, Math.min(127, Math.round(rawVel * 127))) : Math.max(1, Math.min(127, Math.round(rawVel)));
    const l = Math.max(0, Math.min(10, Math.round(Number(ev.loc ?? ev.l ?? 0))));
    if (Number.isFinite(t) && t >= 0) {
      events.push({ t: Number(t.toFixed(4)), i: mapped, v, l });
    }
  }

  events.sort((a, b) => a.t - b.t);
  if (!events.length) {
    throw new HttpsError('invalid-argument', 'O arquivo .rlrr informado não contém notas válidas.');
  }

  const bpmEvents: Array<{ time: number; bpm: number }> = [];
  const rawBpm = parsed.bpmEvents;
  if (rawBpm && typeof rawBpm === 'object' && !Array.isArray(rawBpm)) {
    for (const [k, val] of Object.entries(rawBpm as Record<string, unknown>)) {
      const time = Number(k);
      const bpm = Number(val);
      if (Number.isFinite(time) && Number.isFinite(bpm) && bpm >= 30 && bpm <= 320) {
        bpmEvents.push({ time, bpm });
      }
    }
  } else if (Array.isArray(rawBpm)) {
    for (const b of rawBpm) {
      const obj = b as Record<string, unknown>;
      const time = Number(obj.time ?? 0);
      const bpm = Number(obj.bpm ?? 120);
      if (Number.isFinite(time) && Number.isFinite(bpm) && bpm >= 30 && bpm <= 320) {
        bpmEvents.push({ time, bpm });
      }
    }
  }

  const meta = (parsed.recordingMetadata || {}) as Record<string, unknown>;
  const firstBpm = bpmEvents[0]?.bpm;

  return {
    events,
    bpmEvents: bpmEvents.length > 0 ? bpmEvents : [{ time: 0, bpm: firstBpm || 120 }],
    title: typeof meta.title === 'string' ? meta.title : undefined,
    artist: typeof meta.artist === 'string' ? meta.artist : undefined,
    duration: typeof meta.length === 'number' ? meta.length : undefined,
    bpm: firstBpm,
  };
}
