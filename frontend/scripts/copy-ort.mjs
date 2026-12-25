import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'node_modules', 'onnxruntime-web', 'dist');
const dstDir = path.join(root, 'public', 'ort');

fs.mkdirSync(dstDir, { recursive: true });

// Stage both pure-WASM (for lightweight ADTOF) and WebGPU asyncify runtimes (for Demucs FT)
const files = [
  'ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.asyncify.mjs',
];

for (const name of files) {
  const from = path.join(srcDir, name);
  const to = path.join(dstDir, name);
  if (fs.existsSync(from)) {
    fs.copyFileSync(from, to);
  }
}

// Clean any stale oversized asyncify/jsep/jspi variants
for (const existing of fs.readdirSync(dstDir)) {
  if (!files.includes(existing)) {
    fs.rmSync(path.join(dstDir, existing), { force: true });
  }
}

console.log(`[copy-ort] Staged ${files.join(', ')} into public/ort/`);
