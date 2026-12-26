/**
 * Real Neural Drum Transcription directly in the browser via ADTOF Frame_RNN (ONNX WebAssembly).
 *
 * Bit-accurate TypeScript port of `adtof_pytorch`:
 * - Hardware resample to 44,100 Hz mono (OfflineAudioContext)
 * - Exact STFT (n_fft=2048, hop=441 = 100fps, center=true, Hanning window)
 * - Exact madmom 12-band/octave logarithmic filterbank (20 Hz .. 20 kHz -> 84 bins, log10(1 + x))
 * - Chunked ONNX inference (`adtof_frame_rnn.onnx`, 1.74 MB) with overlapping BiGRU context
 * - Exact madmom NotePeakPickingProcessor + acoustic sub-classifier (3 Toms, Open/Closed Hi-Hat, Crash/Ride)
 * - In-memory activation cache so live AI threshold/quantize sliders work instantaneously on static web too!
 */

import * as ort from 'onnxruntime-web/wasm';
import {
  BpmPoint,
  CanonicalDrumId,
  DrumHit,
  ProjectData,
  TranscriptionOptions,
} from '../types/paradiddle';
import { drumSynth } from '../audio/DrumSynthEngine';

const SR = 44100;
const FPS = 100;
const HOP = 441;
const N_FFT = 2048;
const HALF_FFT = N_FFT / 2; // 1024

interface SparseFilter {
  startBin: number;
  weights: Float32Array;
}

// ---- Precomputed FFT + Filterbank singletons ----
let fftReady = false;
const bitRev = new Uint32Array(N_FFT);
const twiddleRe = new Float32Array(HALF_FFT);
const twiddleIm = new Float32Array(HALF_FFT);
const hannWin = new Float32Array(N_FFT);
let adtofFilterbank: SparseFilter[] | null = null;
let cachedSessionPromise: Promise<ort.InferenceSession> | null = null;

function ensureFftTables(): void {
  if (fftReady) return;
  const bits = 11; // log2(2048)
  for (let i = 0; i < N_FFT; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
    // Matches numpy.hanning(2048)
    hannWin[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N_FFT - 1));
  }
  for (let k = 0; k < HALF_FFT; k++) {
    const angle = (-2 * Math.PI * k) / N_FFT;
    twiddleRe[k] = Math.cos(angle);
    twiddleIm[k] = Math.sin(angle);
  }
  fftReady = true;
}

/** Fast in-place iterative Cooley-Tukey Radix-2 FFT for N=2048 */
function fft2048(re: Float32Array, im: Float32Array): void {
  for (let i = 0; i < N_FFT; i++) {
    const j = bitRev[i];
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
        const wRe = twiddleRe[twIdx];
        const wIm = twiddleIm[twIdx];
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

/** Exact port of `adtof_pytorch.audio.AudioProcessor._setup_filterbank` -> 84 sparse triangular bands */
function getAdtofFilterbank(): SparseFilter[] {
  if (adtofFilterbank) return adtofFilterbank;

  const bandsPerOctave = 12;
  const fmin = 20.0;
  const fmax = 20000.0;
  const factor = Math.pow(2.0, 1.0 / bandsPerOctave);

  const targetFreqs: number[] = [];
  let f = fmin;
  while (f <= fmax * (1 + 1e-12)) {
    targetFreqs.push(f);
    f *= factor;
  }

  const fftFreqs = new Float64Array(HALF_FFT);
  for (let k = 0; k < HALF_FFT; k++) {
    fftFreqs[k] = (k * SR) / N_FFT;
  }

  // Frequencies -> unique nearest FFT bins
  const uniqueBins: number[] = [];
  let lastBin = -1;
  for (const tf of targetFreqs) {
    let bestBin = 0;
    let bestDist = Infinity;
    for (let k = 0; k < HALF_FFT; k++) {
      const d = Math.abs(fftFreqs[k] - tf);
      if (d < bestDist) {
        bestDist = d;
        bestBin = k;
      }
    }
    if (bestBin > lastBin) {
      uniqueBins.push(bestBin);
      lastBin = bestBin;
    }
  }

  const nFilters = uniqueBins.length - 2; // exact 84
  const filters: SparseFilter[] = [];
  for (let i = 0; i < nFilters; i++) {
    const left = uniqueBins[i];
    const center = uniqueBins[i + 1];
    const right = uniqueBins[i + 2];

    if (right - left < 2) {
      const w = new Float32Array(1);
      w[0] = 1.0;
      filters.push({ startBin: Math.max(0, Math.min(HALF_FFT - 1, left)), weights: w });
      continue;
    }

    const endExcl = Math.min(right, HALF_FFT);
    const len = Math.max(1, endExcl - left);
    const w = new Float32Array(len);

    if (center > left) {
      for (let b = left; b < center && b < endExcl; b++) {
        w[b - left] = (b - left) / (center - left);
      }
    }
    if (center >= left && center < endExcl) {
      w[center - left] = 1.0;
    }
    if (right > center) {
      for (let b = center + 1; b < endExcl; b++) {
        w[b - left] = (right - b) / (right - center);
      }
    }

    let sum = 0;
    for (let k = 0; k < len; k++) sum += w[k];
    if (sum > 0) {
      for (let k = 0; k < len; k++) w[k] /= sum;
    }
    filters.push({ startBin: left, weights: w });
  }

  adtofFilterbank = filters;
  return filters;
}

const yieldFrame = () =>
  new Promise<void>((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    } else {
      window.setTimeout(resolve, 0);
    }
  });

async function getAdtofSession(): Promise<ort.InferenceSession> {
  if (!cachedSessionPromise) {
    cachedSessionPromise = (async () => {
      // Self-hosted WASM runtime in `./ort/` (zero CDN dependency, works on GitHub Pages without COOP/COEP)
      const ortBase = new URL('./ort/', window.location.href).href;
      ort.env.wasm.wasmPaths = ortBase;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.simd = true;

      const modelUrl = new URL('./models/adtof_frame_rnn.onnx', window.location.href).href;
      const resp = await fetch(modelUrl);
      if (!resp.ok) {
        throw new Error(`Falha ao baixar modelo neural ADTOF (HTTP ${resp.status}).`);
      }
      const modelBytes = new Uint8Array(await resp.arrayBuffer());
      return ort.InferenceSession.create(modelBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
    })().catch((err) => {
      cachedSessionPromise = null;
      throw err;
    });
  }
  return cachedSessionPromise;
}

/** Resamples any AudioBuffer to exact 44,100 Hz mono Float32Array */
async function resampleTo44kMono(audioBuf: AudioBuffer): Promise<Float32Array> {
  if (audioBuf.sampleRate === SR) {
    const n = audioBuf.length;
    const mono = new Float32Array(n);
    if (audioBuf.numberOfChannels === 1) {
      mono.set(audioBuf.getChannelData(0));
    } else {
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = audioBuf.getChannelData(1);
      for (let i = 0; i < n; i++) mono[i] = 0.5 * (ch0[i] + ch1[i]);
    }
    return mono;
  }

  const targetLen = Math.max(1, Math.ceil(audioBuf.duration * SR));
  const offline = new OfflineAudioContext(1, targetLen, SR);
  const src = offline.createBufferSource();
  src.buffer = audioBuf;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return new Float32Array(rendered.getChannelData(0));
}

/** Compute exact ADTOF [T, 84] log-magnitude filterbank spectrogram asynchronously */
async function computeAdtofSpectrogram(
  mono44k: Float32Array,
  onProgress?: (pct: number) => void,
): Promise<{ spec: Float32Array; numFrames: number; nBins: number }> {
  ensureFftTables();
  const filters = getAdtofFilterbank();
  const nBins = filters.length; // 84
  const nSamples = mono44k.length;
  const numFrames = Math.floor(nSamples / HOP) + 1;
  const spec = new Float32Array(numFrames * nBins);

  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);
  const mag = new Float32Array(HALF_FFT);

  const YIELD_STEP = 900;
  for (let t = 0; t < numFrames; t++) {
    const startSample = t * HOP - HALF_FFT;
    for (let k = 0; k < N_FFT; k++) {
      const idx = startSample + k;
      re[k] = idx >= 0 && idx < nSamples ? mono44k[idx] * hannWin[k] : 0;
      im[k] = 0;
    }

    fft2048(re, im);

    for (let k = 0; k < HALF_FFT; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
    }

    const rowOffset = t * nBins;
    for (let b = 0; b < nBins; b++) {
      const f = filters[b];
      const w = f.weights;
      const s = f.startBin;
      let acc = 0;
      for (let j = 0; j < w.length; j++) {
        acc += w[j] * mag[s + j];
      }
      spec[rowOffset + b] = Math.log10(1.0 + acc);
    }

    if (t > 0 && t % YIELD_STEP === 0) {
      onProgress?.(t / numFrames);
      await yieldFrame();
    }
  }

  onProgress?.(1);
  return { spec, numFrames, nBins };
}

/** Run ONNX ADTOF Frame_RNN in overlapping 30s chunks so long songs stay fast & responsive */
async function runAdtofOnnxChunked(
  session: ort.InferenceSession,
  spec: Float32Array,
  numFrames: number,
  nBins: number,
  onProgress?: (pct: number, chunkIdx: number, totalChunks: number) => void,
): Promise<Float32Array> {
  const activations = new Float32Array(numFrames * 5);
  const CHUNK_CORE = 3000; // 30 seconds
  const OVERLAP = 200; // 2 seconds context on both edges for BiGRU continuity
  const totalChunks = Math.max(1, Math.ceil(numFrames / CHUNK_CORE));

  for (let c = 0; c < totalChunks; c++) {
    const coreStart = c * CHUNK_CORE;
    const coreEnd = Math.min(numFrames, coreStart + CHUNK_CORE);
    const inStart = Math.max(0, coreStart - OVERLAP);
    const inEnd = Math.min(numFrames, coreEnd + OVERLAP);
    const inLen = inEnd - inStart;

    const chunkSlice = spec.subarray(inStart * nBins, inEnd * nBins);
    // Copy into contiguous buffer for ONNX Tensor
    const inputData = new Float32Array(chunkSlice);
    const tensor = new ort.Tensor('float32', inputData, [1, inLen, nBins, 1]);

    const outputs = await session.run({ spectrogram: tensor });
    const outTensor = outputs.activations || Object.values(outputs)[0];
    const outData = outTensor.data as Float32Array;

    const copyOffset = coreStart - inStart;
    const copyLen = coreEnd - coreStart;
    activations.set(
      outData.subarray(copyOffset * 5, (copyOffset + copyLen) * 5),
      coreStart * 5,
    );

    onProgress?.((c + 1) / totalChunks, c + 1, totalChunks);
    await yieldFrame();
  }

  return activations;
}

/** Exact port of `adtof_pytorch.post_processing.NotePeakPickingProcessor` */
function pickPeaksForClass(
  activations: Float32Array,
  numFrames: number,
  classIdx: number,
  threshold: number,
  minGapSec: number,
): Array<{ time: number; strength: number }> {
  const act = new Float32Array(numFrames);
  for (let t = 0; t < numFrames; t++) act[t] = activations[t * 5 + classIdx];

  const preAvg = Math.round(0.1 * FPS); // 10
  const postAvg = Math.round(0.01 * FPS); // 1
  const winSize = preAvg + 1 + postAvg;

  // Moving average with edge padding
  const proc = new Float32Array(numFrames);
  for (let t = 0; t < numFrames; t++) {
    let sum = 0;
    for (let k = -preAvg; k <= postAvg; k++) {
      const idx = t + k < 0 ? 0 : t + k >= numFrames ? numFrames - 1 : t + k;
      sum += act[idx];
    }
    const val = act[t] - sum / winSize;
    proc[t] = val > 0 ? val : 0;
  }

  const preMax = Math.round(0.02 * FPS); // 2
  const postMax = Math.round(0.01 * FPS); // 1
  const peakIndices: number[] = [];

  for (let t = 0; t < numFrames; t++) {
    const v = proc[t];
    if (v < threshold) continue;
    let isMax = true;
    for (let k = -preMax; k <= postMax; k++) {
      const idx = t + k < 0 ? 0 : t + k >= numFrames ? numFrames - 1 : t + k;
      if (proc[idx] > v) {
        isMax = false;
        break;
      }
    }
    if (isMax) peakIndices.push(t);
  }

  if (peakIndices.length === 0) return [];

  const combineFrames = Math.max(1, Math.round(Math.max(0.02, minGapSec) * FPS));
  const out: Array<{ time: number; strength: number }> = [];

  let groupBestIdx = peakIndices[0];
  let groupLastIdx = peakIndices[0];
  for (let i = 1; i < peakIndices.length; i++) {
    const idx = peakIndices[i];
    if (idx - groupLastIdx <= combineFrames) {
      if (proc[idx] > proc[groupBestIdx]) groupBestIdx = idx;
      groupLastIdx = idx;
    } else {
      out.push({
        time: Number((groupBestIdx / FPS).toFixed(4)),
        strength: Math.min(1, act[groupBestIdx]),
      });
      groupBestIdx = idx;
      groupLastIdx = idx;
    }
  }
  out.push({
    time: Number((groupBestIdx / FPS).toFixed(4)),
    strength: Math.min(1, act[groupBestIdx]),
  });

  return out;
}

/** Estimate tom dominant pitch (55..320 Hz) via 2048-pt FFT centered on transient */
function estimateTomPitchHz(mono44k: Float32Array, timeSec: number): number {
  ensureFftTables();
  const start = Math.max(0, Math.floor((timeSec - 0.004) * SR));
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);
  for (let k = 0; k < N_FFT; k++) {
    const idx = start + k;
    re[k] = idx < mono44k.length ? mono44k[idx] * hannWin[k] : 0;
  }
  fft2048(re, im);

  const minBin = Math.max(2, Math.floor((55 * N_FFT) / SR));
  const maxBin = Math.min(HALF_FFT - 1, Math.ceil((320 * N_FFT) / SR));
  let bestBin = minBin;
  let bestMag = 0;
  for (let b = minBin; b <= maxBin; b++) {
    const m = re[b] * re[b] + im[b] * im[b];
    if (m > bestMag) {
      bestMag = m;
      bestBin = b;
    }
  }
  return (bestBin * SR) / N_FFT;
}

/** Estimate high-frequency (> 5 kHz) energy inside [startSec, endSec] via 2nd-order finite difference */
function estimateHighFreqRms(mono44k: Float32Array, startSec: number, endSec: number): number {
  const i0 = Math.max(2, Math.floor(startSec * SR));
  const i1 = Math.min(mono44k.length - 1, Math.floor(endSec * SR));
  if (i1 <= i0) return 0;
  let sumSq = 0;
  for (let i = i0; i < i1; i++) {
    // 2nd derivative strongly emphasizes >5kHz cymbal/hi-hat sheen while attenuating vocals/guitar
    const d2 = mono44k[i] - 2 * mono44k[i - 1] + mono44k[i - 2];
    sumSq += d2 * d2;
  }
  return Math.sqrt(sumSq / (i1 - i0));
}

function estimateLocalRms(mono44k: Float32Array, timeSec: number, winSec = 0.045): number {
  const i0 = Math.max(0, Math.floor((timeSec - 0.006) * SR));
  const i1 = Math.min(mono44k.length, Math.floor((timeSec + winSec) * SR));
  if (i1 <= i0) return 0.01;
  let sumSq = 0;
  for (let i = i0; i < i1; i++) {
    const x = mono44k[i];
    sumSq += x * x;
  }
  return Math.sqrt(sumSq / (i1 - i0) + 1e-10);
}

/** Estimate song BPM from neural Kick + Snare onset curve (guitars & vocals already ignored!) */
function estimateBpmFromNeuralActivations(activations: Float32Array, numFrames: number): number {
  // Combine kick (0) + snare (1) activations at 100fps
  const pulse = new Float32Array(numFrames);
  let mean = 0;
  for (let t = 0; t < numFrames; t++) {
    const v = activations[t * 5] * 1.15 + activations[t * 5 + 1];
    pulse[t] = v;
    mean += v;
  }
  mean /= Math.max(1, numFrames);
  for (let t = 0; t < numFrames; t++) pulse[t] = Math.max(0, pulse[t] - mean * 0.5);

  // Autocorrelation over beat lags corresponding to 68..190 BPM (lag = 60*100 / bpm frames)
  let bestBpm = 120;
  let bestScore = -1;
  const maxFrames = Math.min(numFrames, 12000); // up to 2 minutes is plenty for tempo lock

  for (let bpm = 68; bpm <= 188; bpm++) {
    const lag = Math.round((60 * FPS) / bpm);
    const lag2 = lag * 2;
    let corr1 = 0;
    let corr2 = 0;
    const lim1 = maxFrames - lag;
    for (let t = 0; t < lim1; t += 2) {
      corr1 += pulse[t] * pulse[t + lag];
    }
    const lim2 = maxFrames - lag2;
    for (let t = 0; t < lim2; t += 2) {
      corr2 += pulse[t] * pulse[t + lag2];
    }
    // Slight preference for typical 90..155 BPM rock/pop drumming range to avoid half/double errors
    const prior = bpm >= 88 && bpm <= 158 ? 1.08 : 0.96;
    const score = (corr1 / Math.max(1, lim1) + 0.65 * (corr2 / Math.max(1, lim2))) * prior;
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  return bestBpm;
}

// ---- In-memory cache so StudioSidebar AI sliders can re-transcribe instantaneously on github.io! ----
interface CachedBrowserActivations {
  activations: Float32Array;
  numFrames: number;
  mono44k: Float32Array;
  duration: number;
  bpm: number;
}

const browserActivationsCache = new Map<string, CachedBrowserActivations>();

export function hasBrowserActivations(projectId: string): boolean {
  return browserActivationsCache.has(projectId);
}

/** Decode ADTOF neural activations [T, 5] into full 11-piece Paradiddle DrumHit[] */
export function decodeBrowserActivations(
  cache: CachedBrowserActivations,
  options: TranscriptionOptions,
  bpmOverride?: number,
): { events: DrumHit[]; stats: Record<string, number>; bpmEvents: BpmPoint[] } {
  const { activations, numFrames, mono44k } = cache;
  const bpm =
    typeof bpmOverride === 'number' && Number.isFinite(bpmOverride) && bpmOverride >= 40 && bpmOverride <= 300
      ? bpmOverride
      : cache.bpm;
  const minGapSec = Math.max(0.025, (options.min_gap_ms || 42) / 1000);

  // ADTOF LABELS_5 order: [0: Kick, 1: Snare, 2: Toms, 3: HiHat, 4: Cymbals]
  const kickPeaks = pickPeaksForClass(activations, numFrames, 0, options.thresholds.kick, minGapSec);
  const snarePeaks = pickPeaksForClass(activations, numFrames, 1, options.thresholds.snare, minGapSec);
  const tomPeaks = pickPeaksForClass(activations, numFrames, 2, options.thresholds.toms, minGapSec);
  const hhPeaks = pickPeaksForClass(activations, numFrames, 3, options.thresholds.hihat, Math.min(minGapSec, 0.035));
  const cymPeaks = pickPeaksForClass(activations, numFrames, 4, options.thresholds.cymbals, minGapSec);

  // Normalize RMS across detected hits for natural dynamics
  const allTimes = [
    ...kickPeaks,
    ...snarePeaks,
    ...tomPeaks,
    ...hhPeaks,
    ...cymPeaks,
  ];
  const rmsVals = allTimes.map((p) => estimateLocalRms(mono44k, p.time));
  rmsVals.sort((a, b) => a - b);
  const rmsP90 = rmsVals.length ? rmsVals[Math.floor(rmsVals.length * 0.9)] : 0.2;
  const normVel = (time: number, actStrength: number, floor = 56, ceil = 125) => {
    const r = Math.min(1.2, estimateLocalRms(mono44k, time) / Math.max(1e-4, rmsP90));
    const combined = 0.55 * Math.min(1, actStrength * 1.35) + 0.45 * Math.min(1, r);
    return Math.max(floor, Math.min(ceil, Math.round(floor + combined * (ceil - floor))));
  };

  const hits: DrumHit[] = [];

  // 1) Kick
  for (const p of kickPeaks) {
    hits.push({
      id: `nk_${hits.length}`,
      time: p.time,
      instrument: 'kick',
      velocity: normVel(p.time, p.strength, 74, 126),
      loc: 0,
      confidence: Number(p.strength.toFixed(3)),
    });
  }

  // 2) Snare
  for (const p of snarePeaks) {
    hits.push({
      id: `ns_${hits.length}`,
      time: p.time,
      instrument: 'snare',
      velocity: normVel(p.time, p.strength, 52, 126),
      loc: 0,
      confidence: Number(p.strength.toFixed(3)),
    });
  }

  // 3) Toms -> Pitch-based 3-tom split (tom1 / tom2 / floortom)
  if (tomPeaks.length > 0) {
    if (options.split_toms && tomPeaks.length >= 3) {
      const pitches = tomPeaks.map((p) => estimateTomPitchHz(mono44k, p.time));
      const sortedP = [...pitches].sort((a, b) => a - b);
      const lowCut = Math.max(85, Math.min(135, sortedP[Math.floor(sortedP.length * 0.33)]));
      const highCut = Math.max(lowCut + 22, Math.min(220, sortedP[Math.floor(sortedP.length * 0.67)]));
      for (let i = 0; i < tomPeaks.length; i++) {
        const p = tomPeaks[i];
        const hz = pitches[i];
        const inst: CanonicalDrumId = hz >= highCut ? 'tom1' : hz <= lowCut ? 'floortom' : 'tom2';
        hits.push({
          id: `nt_${hits.length}`,
          time: p.time,
          instrument: inst,
          velocity: normVel(p.time, p.strength, 68, 124),
          loc: 0,
          confidence: Number(p.strength.toFixed(3)),
        });
      }
    } else {
      for (const p of tomPeaks) {
        hits.push({
          id: `nt_${hits.length}`,
          time: p.time,
          instrument: 'tom2',
          velocity: normVel(p.time, p.strength, 68, 124),
          loc: 0,
          confidence: Number(p.strength.toFixed(3)),
        });
      }
    }
  }

  // 4) Hi-Hat -> Closed vs Open sub-classification by HF sustain decay ratio
  if (hhPeaks.length > 0) {
    const ratios = options.detect_open_hihat
      ? hhPeaks.map((p) => {
          const att = estimateHighFreqRms(mono44k, p.time, p.time + 0.045);
          const sus = estimateHighFreqRms(mono44k, p.time + 0.075, p.time + 0.21);
          return sus / (att + 1e-6);
        })
      : [];
    for (let i = 0; i < hhPeaks.length; i++) {
      const p = hhPeaks[i];
      const nextGap = i + 1 < hhPeaks.length ? hhPeaks[i + 1].time - p.time : 1.0;
      const isOpen = options.detect_open_hihat && nextGap >= 0.24 && ratios[i] > 0.72 && p.strength > 0.42;
      hits.push({
        id: `nh_${hits.length}`,
        time: p.time,
        instrument: isOpen ? 'hihat_open' : 'hihat',
        velocity: normVel(p.time, p.strength, 48, 118),
        loc: isOpen ? 1 : 0,
        confidence: Number(p.strength.toFixed(3)),
      });
    }
  }

  // 5) Cymbals -> Crash 15" / Crash 17" vs Ride 17" / Ride 20"
  if (cymPeaks.length > 0) {
    let crashSide = 0;
    const kickTimes = kickPeaks.map((k) => k.time);
    const hasNearbyKick = (t: number) => kickTimes.some((kt) => Math.abs(kt - t) < 0.045);

    for (let i = 0; i < cymPeaks.length; i++) {
      const p = cymPeaks[i];
      let inst: CanonicalDrumId = 'crash15';
      if (options.split_cymbals) {
        const prevGap = i > 0 ? p.time - cymPeaks[i - 1].time : 99;
        const nextGap = i + 1 < cymPeaks.length ? cymPeaks[i + 1].time - p.time : 99;
        const steadyPattern =
          (prevGap >= 0.14 && prevGap <= 0.72) && (nextGap >= 0.14 && nextGap <= 0.72);
        const att = estimateHighFreqRms(mono44k, p.time, p.time + 0.05);
        const sus = estimateHighFreqRms(mono44k, p.time + 0.08, p.time + 0.25);
        const isBigCrash =
          !steadyPattern || (hasNearbyKick(p.time) && p.strength > 0.62 && sus / (att + 1e-6) > 0.78);

        if (isBigCrash) {
          inst = crashSide++ % 2 === 0 ? 'crash15' : 'crash17';
        } else {
          inst = p.strength > 0.58 ? 'ride20' : 'ride17';
        }
      } else {
        inst = crashSide++ % 2 === 0 ? 'crash15' : 'crash17';
      }

      hits.push({
        id: `nc_${hits.length}`,
        time: p.time,
        instrument: inst,
        velocity: normVel(p.time, p.strength, 62, 126),
        loc: 0,
        confidence: Number(p.strength.toFixed(3)),
      });
    }
  }

  // Optional rhythmic grid quantization
  if (options.quantize_subdivision > 0 && bpm >= 45) {
    const gridSec = 60 / bpm / (options.quantize_subdivision / 4);
    const strength = Math.max(0, Math.min(1, options.quantize_strength ?? 0.65));
    for (const h of hits) {
      const snapped = Math.round(h.time / gridSec) * gridSec;
      if (Math.abs(snapped - h.time) <= gridSec * 0.45) {
        h.time = Number(Math.max(0, h.time + (snapped - h.time) * strength).toFixed(4));
      }
    }
  }

  hits.sort((a, b) => a.time - b.time);

  const stats: Record<string, number> = { total: hits.length };
  for (const h of hits) stats[h.instrument] = (stats[h.instrument] || 0) + 1;

  return {
    events: hits,
    stats,
    bpmEvents: [{ time: 0, bpm }],
  };
}

export function retranscribeBrowserProject(
  projectId: string,
  options: TranscriptionOptions,
  bpmOverride?: number,
): { events: DrumHit[]; stats: Record<string, number>; bpmEvents: BpmPoint[] } | null {
  const cache = browserActivationsCache.get(projectId);
  if (!cache) return null;
  return decodeBrowserActivations(cache, options, bpmOverride);
}

/**
 * Full browser-side Neural Drum Transcription pipeline (ADTOF Frame_RNN ONNX).
 * Works 100% offline/static on GitHub Pages with real neural accuracy on full rock/pop/metal mixes!
 */
export async function transcribeAudioNeuralBrowser(
  file: File,
  title: string,
  artist: string,
  options: TranscriptionOptions,
  onProgress?: (pct: number, msg: string) => void,
): Promise<ProjectData> {
  onProgress?.(6, 'Decodificando áudio (Web Audio)...');
  const ctx = drumSynth.ensureContext();
  const ab = await file.arrayBuffer();
  const decoded = await ctx.decodeAudioData(ab.slice(0));
  const duration = decoded.duration;

  onProgress?.(14, 'Convertendo áudio para 44.1 kHz mono + carregando rede neural ADTOF...');
  const [mono44k, session] = await Promise.all([
    resampleTo44kMono(decoded),
    getAdtofSession(),
  ]);

  // Compute waveform peaks (20/sec) for timeline
  const peaksPerSec = 20;
  const totalBins = Math.max(1, Math.min(12000, Math.round(duration * peaksPerSec)));
  const binLen = Math.max(1, Math.floor(mono44k.length / totalBins));
  const wavePeaks: number[] = new Array(totalBins);
  let maxPeak = 1e-5;
  for (let b = 0; b < totalBins; b++) {
    let m = 0;
    const s0 = b * binLen;
    for (let i = s0; i < s0 + binLen && i < mono44k.length; i += 8) {
      const v = Math.abs(mono44k[i]);
      if (v > m) m = v;
    }
    wavePeaks[b] = m;
    if (m > maxPeak) maxPeak = m;
  }
  for (let i = 0; i < totalBins; i++) wavePeaks[i] = Number((wavePeaks[i] / maxPeak).toFixed(3));

  onProgress?.(22, 'Extraindo espectrograma logarítmico (84 bandas @ 100 fps)...');
  const { spec, numFrames, nBins } = await computeAdtofSpectrogram(mono44k, (frac) => {
    onProgress?.(22 + frac * 24, `Extraindo espectrograma neural (${Math.round(frac * 100)}%)...`);
  });

  onProgress?.(48, 'Rodando rede neural ADTOF Frame_RNN (ONNX)...');
  const activations = await runAdtofOnnxChunked(session, spec, numFrames, nBins, (frac, idx, tot) => {
    onProgress?.(
      48 + frac * 38,
      `IA Neural ADTOF analisando bateria (bloco ${idx}/${tot})...`,
    );
  });

  onProgress?.(88, 'Estimando BPM e classificando peças (Bumbo, Caixa, 3 Tons, Chimbal, Pratos)...');
  await yieldFrame();

  const bpm = estimateBpmFromNeuralActivations(activations, numFrames);
  const projectId = `neural_web_${Date.now()}`;
  const cacheEntry: CachedBrowserActivations = {
    activations,
    numFrames,
    mono44k,
    duration,
    bpm,
  };
  browserActivationsCache.set(projectId, cacheEntry);

  const { events, stats, bpmEvents } = decodeBrowserActivations(cacheEntry, options);
  const objectUrl = URL.createObjectURL(file);

  onProgress?.(100, `Concluído com IA Neural ADTOF: ${events.length} notas (${bpm} BPM)`);

  return {
    project_id: projectId,
    source_type: 'audio',
    metadata: {
      title: title.trim() || file.name.replace(/\.[^.]+$/, ''),
      artist: artist.trim() || 'Unknown Artist',
      creator: 'Paradiddle Studio (ADTOF Neural)',
      description: 'Transcrito via rede neural ADTOF Frame_RNN (ONNX no navegador)',
      length: Number(duration.toFixed(4)),
      complexity: 3,
      bpm,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events,
    bpm_events: bpmEvents,
    stems: {
      song: objectUrl,
      songFileName: file.name,
    },
    waveform: {
      drums: wavePeaks,
      song: wavePeaks,
      duration: Number(duration.toFixed(4)),
      peaks_per_second: peaksPerSec,
    },
    options,
    has_activations: true,
    stats,
  };
}

function computeWaveformPeaks(mono44k: Float32Array, duration: number, peaksPerSec = 20): number[] {
  const totalBins = Math.max(1, Math.min(12000, Math.round(duration * peaksPerSec)));
  const binLen = Math.max(1, Math.floor(mono44k.length / totalBins));
  const wavePeaks: number[] = new Array(totalBins);
  let maxPeak = 1e-5;
  for (let b = 0; b < totalBins; b++) {
    let m = 0;
    const s0 = b * binLen;
    for (let i = s0; i < s0 + binLen && i < mono44k.length; i += 8) {
      const v = Math.abs(mono44k[i]);
      if (v > m) m = v;
    }
    wavePeaks[b] = m;
    if (m > maxPeak) maxPeak = m;
  }
  for (let i = 0; i < totalBins; i++) wavePeaks[i] = Number((wavePeaks[i] / maxPeak).toFixed(3));
  return wavePeaks;
}

/**
 * Runs ADTOF Frame_RNN directly on an ALREADY-ISOLATED 44.1 kHz mono drum stem
 * (e.g. produced in-browser by Demucs FT WebGPU) while keeping the activation cache
 * populated so Studio sensitivity & quantize sliders update instantaneously.
 */
export async function transcribeIsolatedDrumsPcmNeuralBrowser(params: {
  drumsMono44k: Float32Array;
  songMono44k: Float32Array;
  duration: number;
  title: string;
  artist: string;
  options: TranscriptionOptions;
  stems: ProjectData['stems'];
  description?: string;
  onProgress?: (pct: number, msg: string) => void;
}): Promise<ProjectData> {
  const { drumsMono44k, songMono44k, duration, title, artist, options, stems, description, onProgress } = params;
  const peaksPerSec = 20;
  const drumsPeaks = computeWaveformPeaks(drumsMono44k, duration, peaksPerSec);
  const songPeaks = computeWaveformPeaks(songMono44k, duration, peaksPerSec);

  onProgress?.(5, 'Carregando rede neural ADTOF...');
  const session = await getAdtofSession();

  onProgress?.(12, 'Extraindo espectrograma do stem isolado de bateria...');
  const { spec, numFrames, nBins } = await computeAdtofSpectrogram(drumsMono44k, (frac) => {
    onProgress?.(12 + frac * 30, `Analisando espectrograma da bateria isolada (${Math.round(frac * 100)}%)...`);
  });

  onProgress?.(44, 'Transcrevendo notas com ADTOF Frame_RNN sobre o stem Demucs...');
  const activations = await runAdtofOnnxChunked(session, spec, numFrames, nBins, (frac, idx, tot) => {
    onProgress?.(44 + frac * 46, `Transcrevendo bateria isolada (bloco ${idx}/${tot})...`);
  });

  onProgress?.(92, 'Estimando BPM e classificando peças de bateria...');
  await yieldFrame();

  const bpm = estimateBpmFromNeuralActivations(activations, numFrames);
  const projectId = `demucs_web_${Date.now()}`;
  const cacheEntry: CachedBrowserActivations = {
    activations,
    numFrames,
    mono44k: drumsMono44k,
    duration,
    bpm,
  };
  browserActivationsCache.set(projectId, cacheEntry);

  const { events, stats, bpmEvents } = decodeBrowserActivations(cacheEntry, options);

  onProgress?.(100, `Concluído: ${events.length} notas (${bpm} BPM)`);

  return {
    project_id: projectId,
    source_type: 'audio',
    metadata: {
      title: title.trim() || 'Untitled Track',
      artist: artist.trim() || 'Unknown Artist',
      creator: 'Paradiddle Studio (Demucs FT WebGPU + ADTOF)',
      description:
        description ||
        'Bateria separada no navegador com Demucs FT (WebGPU) e transcrita com ADTOF Frame_RNN',
      length: Number(duration.toFixed(4)),
      complexity: 3,
      bpm,
      calibration_offset_ms: 0,
      youtube_url: '',
      youtube_offset_ms: 0,
    },
    events,
    bpm_events: bpmEvents,
    stems,
    waveform: {
      drums: drumsPeaks,
      song: songPeaks,
      duration: Number(duration.toFixed(4)),
      peaks_per_second: peaksPerSec,
    },
    options,
    has_activations: true,
    stats,
  };
}
