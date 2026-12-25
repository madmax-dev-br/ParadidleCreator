/**
 * 100% In-Browser Demucs FT (Fine-Tuned Drums Specialist) via ONNX Runtime Web + WebGPU.
 *
 * Architecture:
 * - Downloads the single fine-tuned drums specialist ONNX FP16 model (~86 MB) from Firebase Storage
 *   on first use with live byte progress and permanently caches it via Cache API / IndexedDB.
 * - Executes `onnxruntime-web/webgpu` with `executionProviders: ['webgpu', 'wasm']`, preferring WebGPU.
 * - Computes exact HTDemucs STFT / ISTFT (n_fft=4096, hop=1024, periodic Hann window, normalized=True,
 *   segment=343,980 samples = 7.80s, 336 frames, Complex-as-Channels).
 * - Runs overlapping segments (25% overlap with smooth linear overlap-add crossfade), explicitly
 *   disposing every input/output tensor per chunk (`tensor.dispose()`) to prevent VRAM/RAM leaks.
 * - Produces both stems in-browser: `drums` (isolated drums) and `song` (drumless backing = original - drums),
 *   encodes `drums.ogg`, `song.ogg`, and `preview.ogg` via `wasm-media-encoders`, and feeds the isolated
 *   drums stem into ADTOF Frame_RNN (`adtofBrowserAI.ts`) for clean note transcription.
 * - Automatically falls back to direct ADTOF if WebGPU is unavailable/fails or OOM occurs.
 */

import * as ort from 'onnxruntime-web/webgpu';
import { ProjectData, TranscriptionOptions } from '../types/paradiddle';
import {
  transcribeAudioNeuralBrowser,
  transcribeIsolatedDrumsPcmNeuralBrowser,
} from './adtofBrowserAI';
import {
  createPreviewOggFromStereo,
  decodeTo44kStereo,
  encodeStereoPcmToOgg,
} from './oggEncoder';
import { setProjectMedia } from './localMediaStore';

export const DEMUCS_DRUMS_MODEL_URL =
  'https://firebasestorage.googleapis.com/v0/b/paradiddle-studio.firebasestorage.app/o/models%2Fhtdemucs_ft_drums_fp16.onnx?alt=media';
export const DEMUCS_DRUMS_MODEL_APPROX_MB = 86.2;

const MODEL_CACHE_NAME = 'paradiddle-studio-ai-models-v1';
const IDB_DB_NAME = 'paradiddle_studio_models_db';
const IDB_STORE_NAME = 'onnx_models';
const IDB_MODEL_KEY = 'htdemucs_ft_drums_fp16_v1';

// Exact HTDemucs (`htdemucs_ft`) constants
const SR = 44100;
const SEGMENT_SAMPLES = 343980; // int(Fraction(39, 5) * 44100) = 7.80s
const N_FFT = 4096;
const HALF_FFT = N_FFT / 2; // 2048
const HOP = 1024;
const FRAMES = 336; // ceil(343980 / 1024)
const PAD_LEFT = 1536; // (HOP / 2) * 3
const PAD_RIGHT = 1620; // PAD_LEFT + FRAMES * HOP - SEGMENT_SAMPLES
const PADDED_LEN = SEGMENT_SAMPLES + PAD_LEFT + PAD_RIGHT; // 347136
const NORM_SCALE = 1 / Math.sqrt(N_FFT); // 1 / 64.0
const OVERLAP_RATIO = 0.25;
const STRIDE_SAMPLES = Math.round(SEGMENT_SAMPLES * (1 - OVERLAP_RATIO)); // 257985

// ---- Precomputed Radix-2 FFT-4096 & Periodic Hann Window Tables ----
let fft4096Ready = false;
const bitRev4096 = new Uint32Array(N_FFT);
const twRe4096 = new Float32Array(HALF_FFT);
const twIm4096 = new Float32Array(HALF_FFT);
const hannPeriodic4096 = new Float32Array(N_FFT);
let istftWinSqNorm: Float32Array | null = null;

function ensureFft4096Tables(): void {
  if (fft4096Ready) return;
  const bits = 12; // log2(4096)
  for (let i = 0; i < N_FFT; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev4096[i] = rev;
    // Matches PyTorch `torch.hann_window(4096)` (periodic=True default)
    hannPeriodic4096[i] = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / N_FFT));
  }
  for (let k = 0; k < HALF_FFT; k++) {
    const angle = (-2.0 * Math.PI * k) / N_FFT;
    twRe4096[k] = Math.cos(angle);
    twIm4096[k] = Math.sin(angle);
  }

  // Exact PyTorch torch.istft(center=True) window-squared envelope across all 340 frames (t = 0..339)
  const winSq = new Float32Array(PADDED_LEN);
  const totalPaddedFrames = FRAMES + 4; // 340
  for (let t = 0; t < totalPaddedFrames; t++) {
    const start = t * HOP - HALF_FFT;
    for (let n = 0; n < N_FFT; n++) {
      const idx = start + n;
      if (idx >= 0 && idx < PADDED_LEN) {
        const w = hannPeriodic4096[n];
        winSq[idx] += w * w;
      }
    }
  }
  istftWinSqNorm = winSq;
  fft4096Ready = true;
}

/** Fast iterative in-place Radix-2 FFT/IFFT for N=4096 */
function fft4096(re: Float32Array, im: Float32Array, inverse: boolean): void {
  for (let i = 0; i < N_FFT; i++) {
    const j = bitRev4096[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let size = 2; size <= N_FFT; size <<= 1) {
    const half = size >> 1;
    const step = N_FFT / size;
    for (let i = 0; i < N_FFT; i += size) {
      let twIdx = 0;
      for (let j = 0; j < half; j++) {
        const wRe = twRe4096[twIdx];
        const wIm = inverse ? -twIm4096[twIdx] : twIm4096[twIdx];
        twIdx += step;
        const a = i + j;
        const b = a + half;
        const tRe = wRe * re[b] - wIm * im[b];
        const tIm = wRe * im[b] + wIm * re[b];
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
      }
    }
  }
}

/** Reflect-pad a 1D Float32Array exactly matching PyTorch F.pad(x, (padLeft, padRight), mode='reflect') */
function reflectPad1d(src: Float32Array, padLeft: number, padRight: number, dst: Float32Array): void {
  const n = src.length;
  for (let i = 0; i < padLeft; i++) {
    const srcIdx = Math.min(n - 1, Math.max(0, padLeft - i));
    dst[i] = src[srcIdx];
  }
  dst.set(src, padLeft);
  for (let i = 0; i < padRight; i++) {
    const srcIdx = Math.max(0, Math.min(n - 1, n - 2 - i));
    dst[padLeft + n + i] = src[srcIdx];
  }
}

/**
 * Exact JS mirror of HTDemucs._spec + _magnitude (cac=True):
 * Takes stereo [2, 343980] -> writes [4, 2048, 336] ([L_re, L_im, R_re, R_im]).
 */
function computeDemucsSpecInput(
  mixLeft: Float32Array,
  mixRight: Float32Array,
  specOut: Float32Array,
  scratchPad: Float32Array,
  scratchRe: Float32Array,
  scratchIm: Float32Array,
): void {
  ensureFft4096Tables();
  const planeStride = HALF_FFT * FRAMES;

  for (let ch = 0; ch < 2; ch++) {
    const src = ch === 0 ? mixLeft : mixRight;
    reflectPad1d(src, PAD_LEFT, PAD_RIGHT, scratchPad);

    const rePlaneBase = ch * 2 * planeStride;
    const imPlaneBase = (ch * 2 + 1) * planeStride;

    for (let f = 0; f < FRAMES; f++) {
      const start = f * HOP;
      for (let n = 0; n < N_FFT; n++) {
        scratchRe[n] = scratchPad[start + n] * hannPeriodic4096[n];
        scratchIm[n] = 0;
      }
      fft4096(scratchRe, scratchIm, false);

      // Drop Nyquist bin (k=2048); store k=0..2047 normalized by 1/sqrt(4096)
      for (let k = 0; k < HALF_FFT; k++) {
        const idx = k * FRAMES + f;
        specOut[rePlaneBase + idx] = scratchRe[k] * NORM_SCALE;
        specOut[imPlaneBase + idx] = scratchIm[k] * NORM_SCALE;
      }
    }
  }
}

/**
 * Exact JS mirror of HTDemucs._mask (cac=True) + _ispec:
 * Takes drums_spec [4, 2048, 336] -> writes stereo [2, 343980] into outLeft / outRight.
 */
function computeDemucsIspecOutput(
  drumsSpec: Float32Array,
  outLeft: Float32Array,
  outRight: Float32Array,
  scratchAccum: Float32Array,
  scratchRe: Float32Array,
  scratchIm: Float32Array,
): void {
  ensureFft4096Tables();
  const winSq = istftWinSqNorm!;
  const planeStride = HALF_FFT * FRAMES;

  for (let ch = 0; ch < 2; ch++) {
    scratchAccum.fill(0);
    const rePlaneBase = ch * 2 * planeStride;
    const imPlaneBase = (ch * 2 + 1) * planeStride;

    for (let f = 0; f < FRAMES; f++) {
      // Conjugate-symmetric 4096-point spectrum (Nyquist bin 2048 = 0)
      scratchRe[0] = drumsSpec[rePlaneBase + f];
      scratchIm[0] = drumsSpec[imPlaneBase + f];
      for (let k = 1; k < HALF_FFT; k++) {
        const idx = k * FRAMES + f;
        const r = drumsSpec[rePlaneBase + idx];
        const im = drumsSpec[imPlaneBase + idx];
        scratchRe[k] = r;
        scratchIm[k] = im;
        scratchRe[N_FFT - k] = r;
        scratchIm[N_FFT - k] = -im;
      }
      scratchRe[HALF_FFT] = 0;
      scratchIm[HALF_FFT] = 0;

      // Inverse FFT normalized by 1/sqrt(4096) matching torch.istft(normalized=True)
      fft4096(scratchRe, scratchIm, true);

      const start = f * HOP;
      for (let n = 0; n < N_FFT; n++) {
        scratchAccum[start + n] += scratchRe[n] * NORM_SCALE * hannPeriodic4096[n];
      }
    }

    const dst = ch === 0 ? outLeft : outRight;
    for (let i = 0; i < SEGMENT_SAMPLES; i++) {
      const pIdx = PAD_LEFT + i;
      const denom = winSq[pIdx];
      dst[i] = denom > 1e-8 ? scratchAccum[pIdx] / denom : 0;
    }
  }
}

const yieldMainThread = () =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });

// ---- WebGPU Detection ----
export interface WebGpuCapability {
  supported: boolean;
  adapterLabel?: string;
}

let cachedWebGpuCap: Promise<WebGpuCapability> | null = null;

export function detectWebGpuSupport(): Promise<WebGpuCapability> {
  if (!cachedWebGpuCap) {
    cachedWebGpuCap = (async () => {
      try {
        const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
        if (!gpu || typeof gpu.requestAdapter !== 'function') {
          return { supported: false };
        }
        const adapter = (await gpu.requestAdapter()) as
          | { info?: { vendor?: string; architecture?: string; description?: string } }
          | null;
        if (!adapter) return { supported: false };
        const info = adapter.info;
        const label = [info?.vendor, info?.description || info?.architecture]
          .filter(Boolean)
          .join(' ')
          .trim();
        return { supported: true, adapterLabel: label || 'WebGPU' };
      } catch {
        return { supported: false };
      }
    })();
  }
  return cachedWebGpuCap;
}

// ---- Permanent Model Cache (Cache API + IndexedDB fallback) ----
function openModelIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
        db.createObjectStore(IDB_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readModelFromIdb(): Promise<Uint8Array | null> {
  try {
    const db = await openModelIdb();
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const req = tx.objectStore(IDB_STORE_NAME).get(IDB_MODEL_KEY);
      req.onsuccess = () => {
        const val = req.result;
        resolve(val instanceof ArrayBuffer ? new Uint8Array(val) : val instanceof Uint8Array ? val : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function writeModelToIdb(bytes: Uint8Array): Promise<void> {
  try {
    const db = await openModelIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      tx.objectStore(IDB_STORE_NAME).put(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), IDB_MODEL_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal: quota exceeded or private browsing
  }
}

export async function isDemucsModelCached(): Promise<boolean> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(DEMUCS_DRUMS_MODEL_URL);
      if (hit) return true;
    }
  } catch {
    // ignore
  }
  const idbHit = await readModelFromIdb();
  return Boolean(idbHit && idbHit.byteLength > 50_000_000);
}

async function loadDemucsModelBytes(
  onDownloadProgress?: (loadedBytes: number, totalBytes: number) => void,
): Promise<Uint8Array> {
  // 1) Try Cache API first (zero-copy instant disk cache)
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cachedResp = await cache.match(DEMUCS_DRUMS_MODEL_URL);
      if (cachedResp) {
        const buf = new Uint8Array(await cachedResp.arrayBuffer());
        if (buf.byteLength > 50_000_000) {
          onDownloadProgress?.(buf.byteLength, buf.byteLength);
          return buf;
        }
      }
    }
  } catch {
    // fallback to IDB/network
  }

  // 2) Try IndexedDB fallback
  const idbBytes = await readModelFromIdb();
  if (idbBytes && idbBytes.byteLength > 50_000_000) {
    onDownloadProgress?.(idbBytes.byteLength, idbBytes.byteLength);
    return idbBytes;
  }

  // 3) Stream download from Firebase Storage with live progress bar
  const resp = await fetch(DEMUCS_DRUMS_MODEL_URL, { mode: 'cors' });
  if (!resp.ok) {
    throw new Error(`Falha ao baixar Demucs FT ONNX (HTTP ${resp.status}).`);
  }

  const totalBytes = Number(resp.headers.get('content-length')) || Math.round(DEMUCS_DRUMS_MODEL_APPROX_MB * 1024 * 1024);
  if (!resp.body) {
    const ab = await resp.arrayBuffer();
    const bytes = new Uint8Array(ab);
    onDownloadProgress?.(bytes.byteLength, bytes.byteLength);
    await persistModelBytes(bytes);
    return bytes;
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      loaded += value.byteLength;
      onDownloadProgress?.(loaded, Math.max(totalBytes, loaded));
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  chunks.length = 0;

  if (merged.byteLength < 50_000_000) {
    throw new Error('Download do modelo Demucs FT ficou incompleto.');
  }

  await persistModelBytes(merged);
  return merged;
}

async function persistModelBytes(bytes: Uint8Array): Promise<void> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cacheResp = new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.byteLength),
        },
      });
      await cache.put(DEMUCS_DRUMS_MODEL_URL, cacheResp);
      return;
    }
  } catch {
    // fallback to IDB
  }
  await writeModelToIdb(bytes);
}

// ---- ONNX Runtime WebGPU/WASM Session Singleton ----
let cachedDemucsSession: { session: ort.InferenceSession; provider: 'webgpu' | 'wasm' } | null = null;

async function getDemucsSession(
  onDownloadProgress?: (loadedBytes: number, totalBytes: number) => void,
  onStatus?: (msg: string) => void,
): Promise<{ session: ort.InferenceSession; provider: 'webgpu' | 'wasm' }> {
  if (cachedDemucsSession) return cachedDemucsSession;

  const ortBase = new URL('./ort/', window.location.href).href;
  ort.env.wasm.wasmPaths = ortBase;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;

  const modelBytes = await loadDemucsModelBytes(onDownloadProgress);
  const webgpu = await detectWebGpuSupport();

  onStatus?.(
    webgpu.supported
      ? `Inicializando Demucs FT na GPU (${webgpu.adapterLabel || 'WebGPU'})...`
      : 'Inicializando Demucs FT (WASM)...',
  );
  await yieldMainThread();

  if (webgpu.supported) {
    try {
      const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ['webgpu', 'wasm'],
        graphOptimizationLevel: 'all',
      });
      cachedDemucsSession = { session, provider: 'webgpu' };
      return cachedDemucsSession;
    } catch (gpuErr) {
      console.warn('[DemucsBrowser] WebGPU init failed, trying WASM fallback:', gpuErr);
    }
  }

  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  cachedDemucsSession = { session, provider: 'wasm' };
  return cachedDemucsSession;
}

export async function disposeDemucsSession(): Promise<void> {
  if (!cachedDemucsSession) return;
  try {
    await cachedDemucsSession.session.release();
  } catch {
    // ignore
  }
  cachedDemucsSession = null;
}

/**
 * Separates stereo 44.1 kHz PCM into isolated `drums` and drumless `song` stems
 * using overlapping 7.8s segments with linear triangular overlap-add crossfading.
 * Explicitly disposes every tensor on every segment to prevent GPU/RAM leaks.
 */
async function separateDrumsStereoPcm(
  session: ort.InferenceSession,
  provider: 'webgpu' | 'wasm',
  origLeft: Float32Array,
  origRight: Float32Array,
  onProgress?: (frac: number, segIdx: number, totalSegs: number) => void,
): Promise<{
  drumsLeft: Float32Array;
  drumsRight: Float32Array;
  songLeft: Float32Array;
  songRight: Float32Array;
}> {
  const totalSamples = origLeft.length;
  const drumsLeft = new Float32Array(totalSamples);
  const drumsRight = new Float32Array(totalSamples);
  const weightSum = new Float32Array(totalSamples);

  // Build exact Demucs linear triangular crossfade weight curve (transition_power = 1)
  const segWeight = new Float32Array(SEGMENT_SAMPLES);
  const halfSeg = Math.floor(SEGMENT_SAMPLES / 2);
  for (let i = 0; i < halfSeg; i++) {
    segWeight[i] = (i + 1) / halfSeg;
  }
  for (let i = halfSeg; i < SEGMENT_SAMPLES; i++) {
    segWeight[i] = Math.max(1e-4, (SEGMENT_SAMPLES - i) / (SEGMENT_SAMPLES - halfSeg));
  }

  // Reusable per-chunk scratch buffers (allocated ONCE -> zero GC pressure)
  const mixChunkFlat = new Float32Array(2 * SEGMENT_SAMPLES);
  const mixChunkL = mixChunkFlat.subarray(0, SEGMENT_SAMPLES);
  const mixChunkR = mixChunkFlat.subarray(SEGMENT_SAMPLES, 2 * SEGMENT_SAMPLES);
  const specInputBuf = new Float32Array(4 * HALF_FFT * FRAMES);
  const scratchPad = new Float32Array(PADDED_LEN);
  const scratchAccum = new Float32Array(PADDED_LEN);
  const scratchRe = new Float32Array(N_FFT);
  const scratchIm = new Float32Array(N_FFT);
  const specOutL = new Float32Array(SEGMENT_SAMPLES);
  const specOutR = new Float32Array(SEGMENT_SAMPLES);

  // Compute segment offsets covering the entire song
  const offsets: number[] = [];
  if (totalSamples <= SEGMENT_SAMPLES) {
    offsets.push(0);
  } else {
    for (let pos = 0; pos < totalSamples; pos += STRIDE_SAMPLES) {
      offsets.push(pos);
      if (pos + SEGMENT_SAMPLES >= totalSamples) break;
    }
  }

  const totalSegs = offsets.length;

  for (let s = 0; s < totalSegs; s++) {
    const start = offsets[s];
    const validLen = Math.min(SEGMENT_SAMPLES, totalSamples - start);

    // Fill segment buffers (zero-pad tail if final segment is shorter than 7.8s)
    mixChunkL.fill(0);
    mixChunkR.fill(0);
    mixChunkL.set(origLeft.subarray(start, start + validLen), 0);
    mixChunkR.set(origRight.subarray(start, start + validLen), 0);

    // Compute exact HTDemucs complex spectrogram [1, 4, 2048, 336]
    computeDemucsSpecInput(mixChunkL, mixChunkR, specInputBuf, scratchPad, scratchRe, scratchIm);

    const mixTensor = new ort.Tensor('float32', mixChunkFlat, [1, 2, SEGMENT_SAMPLES]);
    const specTensor = new ort.Tensor('float32', specInputBuf, [1, 4, HALF_FFT, FRAMES]);

    let outTimeTensor: ort.Tensor | null = null;
    let outSpecTensor: ort.Tensor | null = null;

    try {
      const outputs = await session.run({ mix: mixTensor, spec: specTensor });
      outTimeTensor = outputs.drums_time ?? null;
      outSpecTensor = outputs.drums_spec ?? null;
      if (!outTimeTensor || !outSpecTensor) {
        throw new Error('Saída inesperada do modelo Demucs FT ONNX.');
      }

      // getData() safely downloads GPU buffers on WebGPU and returns typed array directly on WASM
      const timeData = (await outTimeTensor.getData()) as Float32Array;
      const specData = (await outSpecTensor.getData()) as Float32Array;

      computeDemucsIspecOutput(specData, specOutL, specOutR, scratchAccum, scratchRe, scratchIm);

      // Overlap-add: drums = drums_time + ispectro(drums_spec)
      for (let i = 0; i < validLen; i++) {
        const w = totalSegs === 1 ? 1.0 : segWeight[i];
        const dL = timeData[i] + specOutL[i];
        const dR = timeData[SEGMENT_SAMPLES + i] + specOutR[i];
        drumsLeft[start + i] += dL * w;
        drumsRight[start + i] += dR * w;
        weightSum[start + i] += w;
      }
    } finally {
      mixTensor.dispose();
      specTensor.dispose();
      outTimeTensor?.dispose();
      outSpecTensor?.dispose();
    }

    onProgress?.((s + 1) / totalSegs, s + 1, totalSegs);
    // Yield to browser paint loop after every chunk so UI & progress bar stay silky smooth
    await yieldMainThread();
  }

  // Normalize overlap-add weights & build drumless backing stem (`song = original - drums`)
  const songLeft = new Float32Array(totalSamples);
  const songRight = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const w = weightSum[i];
    const dL = w > 1e-6 ? drumsLeft[i] / w : 0;
    const dR = w > 1e-6 ? drumsRight[i] / w : 0;
    drumsLeft[i] = Math.max(-1, Math.min(1, dL));
    drumsRight[i] = Math.max(-1, Math.min(1, dR));
    songLeft[i] = Math.max(-1, Math.min(1, origLeft[i] - drumsLeft[i]));
    songRight[i] = Math.max(-1, Math.min(1, origRight[i] - drumsRight[i]));
  }

  void provider;
  return { drumsLeft, drumsRight, songLeft, songRight };
}

export interface BrowserDemucsResult {
  project: ProjectData;
  usedDemucs: boolean;
  provider: 'webgpu' | 'wasm' | 'adtof_fallback';
  fallbackNotice?: string;
}

/**
 * Full 100% client-side pipeline:
 *   1) Download/cache Demucs FT drums ONNX FP16 (~86 MB once)
 *   2) Separate stereo drums + drumless backing via WebGPU (with automatic fallback to direct ADTOF)
 *   3) Transcribe isolated drums via ADTOF Frame_RNN (ONNX) with activation cache for live sliders
 *   4) Encode Paradiddle VR official `song.ogg`, `drums.ogg`, and `preview.ogg` via libvorbis WASM
 */
export async function transcribeWithDemucsBrowser(
  file: File,
  title: string,
  artist: string,
  options: TranscriptionOptions,
  onProgress?: (pct: number, msg: string, stage?: string) => void,
): Promise<BrowserDemucsResult> {
  try {
    onProgress?.(2, 'Decodificando áudio para 44.1 kHz estéreo...', 'decode');
    const { left: origLeft, right: origRight } = await decodeTo44kStereo(file);
    const duration = origLeft.length / SR;

    const alreadyCached = await isDemucsModelCached();
    onProgress?.(
      5,
      alreadyCached
        ? 'Carregando Demucs FT do cache local...'
        : `Baixando modelo Demucs FT (${DEMUCS_DRUMS_MODEL_APPROX_MB} MB · salvo em cache)...`,
      'download',
    );

    const { session, provider } = await getDemucsSession(
      (loaded, total) => {
        const frac = total > 0 ? Math.min(1, loaded / total) : 0;
        const loadedMb = (loaded / (1024 * 1024)).toFixed(1);
        const totalMb = (total / (1024 * 1024)).toFixed(1);
        onProgress?.(
          5 + frac * 17,
          alreadyCached
            ? 'Carregando Demucs FT do cache local...'
            : `Baixando modelo Demucs FT (${loadedMb} / ${totalMb} MB · ${Math.round(frac * 100)}%)...`,
          'download',
        );
      },
      (statusMsg) => onProgress?.(23, statusMsg, 'init'),
    );

    const providerTag = provider === 'webgpu' ? 'WebGPU' : 'WASM';
    onProgress?.(25, `Separando bateria com Demucs FT (${providerTag})...`, 'demucs');

    const { drumsLeft, drumsRight, songLeft, songRight } = await separateDrumsStereoPcm(
      session,
      provider,
      origLeft,
      origRight,
      (frac, idx, tot) => {
        onProgress?.(
          25 + frac * 43,
          `Separando bateria com Demucs FT (${providerTag} · trecho ${idx}/${tot})...`,
          'demucs',
        );
      },
    );

    // Prepare mono buffers for ADTOF neural transcription & timeline waveforms
    const n = origLeft.length;
    const drumsMono = new Float32Array(n);
    const songMono = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      drumsMono[i] = 0.5 * (drumsLeft[i] + drumsRight[i]);
      songMono[i] = 0.5 * (songLeft[i] + songRight[i]);
    }

    // Encode Paradiddle VR official Ogg Vorbis stems (drums.ogg, song.ogg, preview.ogg)
    onProgress?.(70, 'Gerando stems Ogg Vorbis (drums.ogg + song.ogg + preview.ogg)...', 'encode');
    const drumsOgg = await encodeStereoPcmToOgg(drumsLeft, drumsRight, 5, (frac) => {
      onProgress?.(70 + frac * 7, `Codificando stem de bateria (drums.ogg · ${Math.round(frac * 100)}%)...`, 'encode');
    });
    const songOgg = await encodeStereoPcmToOgg(songLeft, songRight, 5, (frac) => {
      onProgress?.(77 + frac * 7, `Codificando playback sem bateria (song.ogg · ${Math.round(frac * 100)}%)...`, 'encode');
    });
    const previewOgg = await createPreviewOggFromStereo(origLeft, origRight);

    const songUrl = URL.createObjectURL(songOgg);
    const drumsUrl = URL.createObjectURL(drumsOgg);
    const previewUrl = URL.createObjectURL(previewOgg);

    // Transcribe isolated drums via ADTOF Frame_RNN (much cleaner than full mix!)
    onProgress?.(85, 'Transcrevendo notas no stem isolado de bateria (ADTOF)...', 'transcribe');
    const project = await transcribeIsolatedDrumsPcmNeuralBrowser({
      drumsMono44k: drumsMono,
      songMono44k: songMono,
      duration,
      title: title.trim() || file.name.replace(/\.[^.]+$/, ''),
      artist: artist.trim() || 'Unknown Artist',
      options,
      stems: {
        song: songUrl,
        drums: drumsUrl,
        preview: previewUrl,
        songFileName: 'song.ogg',
        drumsFileName: 'drums.ogg',
      },
      description: `Bateria separada no navegador com Demucs FT (${providerTag}) e transcrita com ADTOF Frame_RNN`,
      onProgress: (p, msg) => {
        onProgress?.(85 + (p / 100) * 15, msg, 'transcribe');
      },
    });

    // Register all generated OGG blobs so ExportModal (.zip) and PublishModal (Firebase Storage) use them directly!
    setProjectMedia(project.project_id, {
      songBlob: songOgg,
      songFileName: 'song.ogg',
      drumsBlob: drumsOgg,
      drumsFileName: 'drums.ogg',
      previewBlob: previewOgg,
    });

    onProgress?.(
      100,
      `Concluído com Demucs FT (${providerTag}) + ADTOF: ${project.events.length} notas (${project.metadata.bpm} BPM)`,
      'done',
    );

    return {
      project,
      usedDemucs: true,
      provider,
    };
  } catch (err) {
    // Automatic graceful fallback to direct ADTOF if WebGPU fails, OOMs, or model download is unreachable
    const reason = err instanceof Error ? err.message : 'erro de GPU/memória';
    console.warn('[DemucsBrowser] Falling back to direct ADTOF:', err);
    await disposeDemucsSession();

    const fallbackNotice = `Demucs FT no navegador indisponível (${reason}). Continuando automaticamente com ADTOF direto.`;
    onProgress?.(10, fallbackNotice, 'fallback');

    const project = await transcribeAudioNeuralBrowser(file, title, artist, options, (pct, msg) => {
      onProgress?.(10 + pct * 0.9, msg, 'fallback');
    });

    setProjectMedia(project.project_id, {
      songBlob: file,
      songFileName: file.name,
    });
    project.stems = {
      ...project.stems,
      songFileName: file.name,
    };

    return {
      project,
      usedDemucs: false,
      provider: 'adtof_fallback',
      fallbackNotice,
    };
  }
}
