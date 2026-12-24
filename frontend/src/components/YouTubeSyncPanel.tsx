import React, { useEffect, useRef, useState } from 'react';
import { Link2, X, Youtube } from 'lucide-react';

interface YouTubeSyncPanelProps {
  isOpen: boolean;
  onClose: () => void;
  youtubeUrl: string;
  offsetMs: number;
  onUpdateUrl: (url: string) => void;
  onUpdateOffset: (ms: number) => void;
  isPlaying: boolean;
  currentTimeRef: React.MutableRefObject<number>;
}

function extractVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace('/', '').slice(0, 11) || null;
    }
    const v = u.searchParams.get('v');
    if (v) return v.slice(0, 11);
    const parts = u.pathname.split('/');
    const embedIdx = parts.indexOf('embed');
    if (embedIdx !== -1 && parts[embedIdx + 1]) return parts[embedIdx + 1].slice(0, 11);
  } catch {
    return null;
  }
  return null;
}

export const YouTubeSyncPanel: React.FC<YouTubeSyncPanelProps> = ({
  isOpen,
  onClose,
  youtubeUrl,
  offsetMs,
  onUpdateUrl,
  onUpdateOffset,
  isPlaying,
  currentTimeRef,
}) => {
  const [inputUrl, setInputUrl] = useState(youtubeUrl);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const videoId = extractVideoId(youtubeUrl);

  useEffect(() => {
    setInputUrl(youtubeUrl);
  }, [youtubeUrl]);

  useEffect(() => {
    if (!isOpen || !videoId || !iframeRef.current?.contentWindow) return;
    const win = iframeRef.current.contentWindow;
    const postCmd = (func: string, args: unknown[] = []) => {
      win.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
    };
    const targetSec = Math.max(0, currentTimeRef.current + offsetMs / 1000);
    if (isPlaying) {
      postCmd('seekTo', [targetSec, true]);
      postCmd('playVideo');
    } else {
      postCmd('pauseVideo');
    }
  }, [isPlaying, isOpen, videoId, offsetMs, currentTimeRef]);

  if (!isOpen) return null;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-[350px] bg-[#111114]/95 backdrop-blur-xl border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-white/[0.07]">
        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
          <Youtube className="w-4 h-4 text-[#ff4d2e]" />
          YouTube Sync
        </div>
        <button onClick={onClose} className="text-zinc-400 hover:text-white p-0.5">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-3 space-y-2.5">
        <div className="flex gap-1.5">
          <input
            value={inputUrl}
            onChange={(e) => setInputUrl(e.target.value)}
            placeholder="URL do YouTube ou ID..."
            className="flex-1 px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
          />
          <button
            onClick={() => onUpdateUrl(inputUrl)}
            className="px-2.5 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold flex items-center gap-1"
          >
            <Link2 className="w-3.5 h-3.5" /> Abrir
          </button>
        </div>

        {videoId ? (
          <div className="aspect-video rounded-lg overflow-hidden bg-black border border-white/[0.08]">
            <iframe
              ref={iframeRef}
              className="w-full h-full"
              src={`https://www.youtube.com/embed/${videoId}?enablejsapi=1&rel=0`}
              title="YouTube Sync"
              allow="autoplay; encrypted-media"
              allowFullScreen
            />
          </div>
        ) : (
          <div className="aspect-video rounded-lg bg-[#09090b] border border-dashed border-white/[0.1] flex items-center justify-center text-[11px] text-zinc-500 text-center p-4">
            Cole um link do YouTube para sincronizar o vídeo com o emulador.
          </div>
        )}

        <div>
          <div className="flex justify-between text-[11px] text-zinc-400 mb-1">
            <span>Offset de Sincronia</span>
            <span className="font-mono tabular-nums text-zinc-200">
              {offsetMs > 0 ? '+' : ''}
              {offsetMs} ms
            </span>
          </div>
          <input
            type="range"
            min={-5000}
            max={5000}
            step={50}
            value={offsetMs}
            onChange={(e) => onUpdateOffset(Number(e.target.value))}
            className="w-full"
          />
        </div>
      </div>
    </div>
  );
};
