/**
 * Pure WebAssembly Ogg Vorbis encoder (`wasm-media-encoders` / libvorbis) for Paradiddle VR.
 *
 * Paradiddle VR (Meta Quest 3 & PCVR) officially requires Ogg Vorbis (`.ogg`, 44.1 kHz stereo):
 * - `song.ogg` (backing track / full song with zero MP3 encoder padding delay)
 * - `drums.ogg` (optional isolated drum stem when Demucs separation ran)
 * - `preview.ogg` (25s fade-in/fade-out snippet played in Paradiddle VR's in-game song browser)
 */

import { createOggEncoder } from 'wasm-media-encoders';
import { drumSynth } from '../audio/DrumSynthEngine';

const TARGET_SR = 44100;

const yieldTask = () =>
  new Promise<void>((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    } else {
      window.setTimeout(resolve, 0);
    }
  });

/** Returns true ONLY if the blob is genuine Ogg Vorbis (`OggS` container + `vorbis` codec header) */
export async function isOggVorbisBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 40) return false;
  try {
    const header = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
    const isOgg =
      header[0] === 0x4f && header[1] === 0x67 && header[2] === 0x67 && header[3] === 0x53; // "OggS"
    if (!isOgg) return false;
    const ascii = String.fromCharCode(...header);
    return ascii.includes('vorbis');
  } catch {
    return false;
  }
}

/** Decode any browser-supported audio (MP3, WAV, M4A, FLAC, OGG) into exact 44.1kHz stereo PCM */
export async function decodeTo44kStereo(blob: Blob): Promise<{ left: Float32Array; right: Float32Array }> {
  const ctx = drumSynth.ensureContext();
  const ab = await blob.arrayBuffer();
  const decoded = await ctx.decodeAudioData(ab.slice(0));

  if (decoded.sampleRate === TARGET_SR) {
    const ch0 = new Float32Array(decoded.getChannelData(0));
    const ch1 =
      decoded.numberOfChannels > 1
        ? new Float32Array(decoded.getChannelData(1))
        : new Float32Array(ch0);
    return { left: ch0, right: ch1 };
  }

  const targetLen = Math.max(1, Math.ceil(decoded.duration * TARGET_SR));
  const offline = new OfflineAudioContext(2, targetLen, TARGET_SR);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return {
    left: new Float32Array(rendered.getChannelData(0)),
    right: new Float32Array(rendered.getChannelData(rendered.numberOfChannels > 1 ? 1 : 0)),
  };
}

/** Encode 44.1kHz stereo Float32 PCM arrays to an Ogg Vorbis Blob asynchronously */
export async function encodeStereoPcmToOgg(
  left: Float32Array,
  right: Float32Array,
  vbrQuality = 5,
  onProgress?: (frac: number) => void,
): Promise<Blob> {
  const encoder = await createOggEncoder();
  encoder.configure({
    channels: 2,
    sampleRate: TARGET_SR,
    vbrQuality,
  });

  const chunks: Uint8Array[] = [];
  const totalSamples = left.length;
  const BLOCK = TARGET_SR; // 1 second per chunk

  for (let offset = 0; offset < totalSamples; offset += BLOCK) {
    const end = Math.min(totalSamples, offset + BLOCK);
    const out = encoder.encode([left.subarray(offset, end), right.subarray(offset, end)]);
    if (out.length > 0) {
      chunks.push(new Uint8Array(out));
    }
    onProgress?.(end / totalSamples);
    await yieldTask();
  }

  const tail = encoder.finalize();
  if (tail.length > 0) {
    chunks.push(new Uint8Array(tail));
  }

  onProgress?.(1);
  return new Blob(chunks as BlobPart[], { type: 'audio/ogg' });
}

/** Build a smooth 25-second preview slice (fade-in 1.5s, fade-out 2.0s) for Paradiddle VR song menu */
export async function createPreviewOggFromStereo(
  left: Float32Array,
  right: Float32Array,
): Promise<Blob> {
  const totalSamples = left.length;
  const durationSec = totalSamples / TARGET_SR;
  const previewSec = Math.min(25, Math.max(3, durationSec));
  const startSec = durationSec > 35 ? Math.min(durationSec * 0.25, durationSec - previewSec) : 0;

  const startIdx = Math.max(0, Math.floor(startSec * TARGET_SR));
  const len = Math.min(totalSamples - startIdx, Math.floor(previewSec * TARGET_SR));

  const pLeft = new Float32Array(len);
  const pRight = new Float32Array(len);
  pLeft.set(left.subarray(startIdx, startIdx + len));
  pRight.set(right.subarray(startIdx, startIdx + len));

  const fadeInSamples = Math.min(Math.floor(1.5 * TARGET_SR), Math.floor(len * 0.25));
  const fadeOutSamples = Math.min(Math.floor(2.0 * TARGET_SR), Math.floor(len * 0.3));

  for (let i = 0; i < fadeInSamples; i++) {
    const g = i / fadeInSamples;
    pLeft[i] *= g;
    pRight[i] *= g;
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = len - 1 - i;
    const g = i / fadeOutSamples;
    pLeft[idx] *= g;
    pRight[idx] *= g;
  }

  return encodeStereoPcmToOgg(pLeft, pRight, 4);
}

/**
 * Converts ANY user audio file (MP3, WAV, M4A, FLAC, OGG) into official Paradiddle VR
 * Ogg Vorbis (`song.ogg` + `preview.ogg`, 44.1 kHz stereo, zero MP3 encoder padding).
 */
export async function convertAudioToParadiddleOgg(
  sourceBlob: Blob,
  onProgress?: (pct: number, label: string) => void,
  existingPreviewBlob?: Blob | null,
): Promise<{ songOgg: Blob; previewOgg: Blob }> {
  const alreadyVorbis = await isOggVorbisBlob(sourceBlob);
  if (alreadyVorbis && existingPreviewBlob && (await isOggVorbisBlob(existingPreviewBlob))) {
    onProgress?.(100, 'Áudio já está em Ogg Vorbis (.ogg) oficial do Paradiddle.');
    return { songOgg: sourceBlob, previewOgg: existingPreviewBlob };
  }

  onProgress?.(8, 'Decodificando áudio para 44.1 kHz estéreo (removendo atraso de MP3)...');
  const { left, right } = await decodeTo44kStereo(sourceBlob);

  let songOgg: Blob;
  if (alreadyVorbis) {
    songOgg = sourceBlob;
    onProgress?.(78, 'Áudio principal já em Ogg Vorbis — gerando preview.ogg...');
  } else {
    onProgress?.(18, 'Convertendo música para Ogg Vorbis (song.ogg) compatível com Paradiddle VR...');
    songOgg = await encodeStereoPcmToOgg(left, right, 5, (frac) => {
      onProgress?.(
        18 + frac * 62,
        `Convertendo para song.ogg oficial do Paradiddle (${Math.round(frac * 100)}%)...`,
      );
    });
  }

  let previewOgg: Blob;
  if (existingPreviewBlob && (await isOggVorbisBlob(existingPreviewBlob))) {
    previewOgg = existingPreviewBlob;
  } else {
    onProgress?.(84, 'Gerando prévia de 25s (preview.ogg) para o menu do Paradiddle...');
    previewOgg = await createPreviewOggFromStereo(left, right);
  }

  onProgress?.(100, 'Áudio convertido para Ogg Vorbis (.ogg) com sucesso!');
  return { songOgg, previewOgg };
}

/**
 * Converts a single audio blob (e.g. drums stem) to Ogg Vorbis if it isn't already Ogg Vorbis.
 */
export async function ensureOggVorbisBlob(
  sourceBlob: Blob,
  onProgress?: (pct: number) => void,
): Promise<Blob> {
  if (await isOggVorbisBlob(sourceBlob)) {
    onProgress?.(100);
    return sourceBlob;
  }
  const { left, right } = await decodeTo44kStereo(sourceBlob);
  return encodeStereoPcmToOgg(left, right, 5, (frac) => onProgress?.(Math.round(frac * 100)));
}
