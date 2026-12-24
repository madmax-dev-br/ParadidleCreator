/**
 * Auto-discovers an active Paradiddle Studio local/remote Demucs + ADTOF AI backend.
 * - On localhost/dev: uses relative `/api/...`
 * - On GitHub Pages (`https://madmax-dev-br.github.io`): probes `http://127.0.0.1:8765/api/health`
 *   with a fast timeout so users running `./start.sh` locally automatically get full Demucs
 *   stem separation even from the hosted web app, while visitors without Python seamlessly
 *   use the built-in ADTOF Frame_RNN ONNX neural network in the browser!
 */

let resolvedBase = '';

export function getApiBase(): string {
  return resolvedBase;
}

export function apiUrl(path: string): string {
  if (!path) return path;
  if (/^https?:\/\//i.test(path) || path.startsWith('blob:') || path.startsWith('data:')) {
    return path;
  }
  return resolvedBase ? `${resolvedBase}${path.startsWith('/') ? path : `/${path}`}` : path;
}

export function resolveStemUrl(url?: string | null): string | null {
  if (!url) return null;
  return apiUrl(url);
}

async function probeHealth(base: string, timeoutMs: number): Promise<{ device: string } | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/health`, {
      signal: controller.signal,
      mode: base ? 'cors' : 'same-origin',
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return null;
    const data = await res.json();
    if (data && data.status === 'ok') {
      return { device: String(data.device || 'cpu') };
    }
    return null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function discoverAiBackend(): Promise<{ online: boolean; device: string; base: string }> {
  // 1) Same-origin `/api/health` (when served by local uvicorn or Vite dev proxy)
  const sameOrigin = await probeHealth('', 1200);
  if (sameOrigin) {
    resolvedBase = '';
    return { online: true, device: sameOrigin.device, base: '' };
  }

  // 2) Auto-bridge to local `./start.sh` Demucs + ADTOF engine on loopback 8765
  const localLoopback = await probeHealth('http://127.0.0.1:8765', 750);
  if (localLoopback) {
    resolvedBase = 'http://127.0.0.1:8765';
    return { online: true, device: localLoopback.device, base: resolvedBase };
  }

  resolvedBase = '';
  return { online: false, device: 'onnx-wasm', base: '' };
}
