import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Magnet,
  Repeat,
  Trash2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CanonicalDrumId, DrumHit, WaveformData } from '../types/paradiddle';
import { DRUM_PIECE_MAP, TIMELINE_LANES } from '../utils/drumKitConfig';

interface TimelineEditorProps {
  events: DrumHit[];
  duration: number;
  bpm: number;
  currentTimeRef: React.MutableRefObject<number>;
  isPlaying: boolean;
  waveform: WaveformData;
  selectedNoteId: string | null;
  onSelectNote: (id: string | null) => void;
  onSeek: (time: number) => void;
  onAddNote: (time: number, instrument: CanonicalDrumId, velocity?: number) => void;
  onDeleteNote: (id: string) => void;
  onUpdateNote: (id: string, patch: Partial<DrumHit>) => void;
  onPreviewHit: (instrument: CanonicalDrumId, velocity: number) => void;
  mutedLanes: Set<CanonicalDrumId>;
  onToggleMuteLane: (instrument: CanonicalDrumId) => void;
  loopRange: [number, number] | null;
  onSetLoopRange: (range: [number, number] | null) => void;
  toolbarPrefix?: React.ReactNode;
}

const LANE_HEADER_WIDTH = 152;
const RULER_HEIGHT = 26;
const ROW_HEIGHT = 23;

export const TimelineEditor: React.FC<TimelineEditorProps> = ({
  events,
  duration,
  bpm,
  currentTimeRef,
  isPlaying,
  waveform,
  selectedNoteId,
  onSelectNote,
  onSeek,
  onAddNote,
  onDeleteNote,
  onUpdateNote,
  onPreviewHit,
  mutedLanes,
  onToggleMuteLane,
  loopRange,
  onSetLoopRange,
  toolbarPrefix,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [pxPerSec, setPxPerSec] = useState(110);
  const [snapDivision, setSnapDivision] = useState<0 | 8 | 16>(16);
  const [waveformSource, setWaveformSource] = useState<'drums' | 'song' | 'off'>('drums');
  const [autoFollow, setAutoFollow] = useState(true);
  const [draggingNote, setDraggingNote] = useState<{
    id: string;
    startX: number;
    origTime: number;
  } | null>(null);

  const safeDuration = Math.max(8, duration || 16);
  const totalWidth = Math.max(900, Math.ceil((safeDuration + 2) * pxPerSec));
  const lanesHeight = TIMELINE_LANES.length * ROW_HEIGHT;

  const selectedNote = useMemo(
    () => events.find((e) => e.id === selectedNoteId) || null,
    [events, selectedNoteId],
  );

  const beatLines = useMemo(() => {
    const safeBpm = Math.max(40, Math.min(260, bpm || 120));
    const beatSec = 60 / safeBpm;
    const lines: Array<{ time: number; isBar: boolean; barNum: number }> = [];
    let idx = 0;
    for (let t = 0; t <= safeDuration + 1; t += beatSec) {
      lines.push({ time: t, isBar: idx % 4 === 0, barNum: Math.floor(idx / 4) + 1 });
      idx++;
    }
    return lines;
  }, [bpm, safeDuration]);

  const snapTime = useCallback(
    (rawTime: number): number => {
      const clamped = Math.max(0, Math.min(safeDuration, rawTime));
      if (snapDivision === 0) return Number(clamped.toFixed(4));
      const safeBpm = Math.max(40, Math.min(260, bpm || 120));
      const step = 60 / safeBpm / (snapDivision / 4);
      return Number((Math.round(clamped / step) * step).toFixed(4));
    },
    [bpm, safeDuration, snapDivision],
  );

  // Subtle neutral studio waveform behind drum grid
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas) return;
    const peaks = waveformSource === 'drums' ? waveform.drums : waveformSource === 'song' ? waveform.song : [];
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = Math.min(totalWidth, 16000);
    const h = lanesHeight;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.clearRect(0, 0, w, h);

    if (waveformSource === 'off' || peaks.length === 0 || waveform.duration <= 0) return;

    const scaleX = w / totalWidth;
    const midY = h / 2;
    const maxAmp = h * 0.42;
    ctx.fillStyle = waveformSource === 'drums' ? 'rgba(244, 244, 245, 0.09)' : 'rgba(161, 161, 170, 0.07)';

    const secPerPeak = waveform.duration / peaks.length;
    const barW = Math.max(1, secPerPeak * pxPerSec * scaleX);

    for (let i = 0; i < peaks.length; i++) {
      const x = i * secPerPeak * pxPerSec * scaleX;
      if (x > w) break;
      const amp = peaks[i] * maxAmp;
      ctx.fillRect(x, midY - amp, Math.max(1, barW - 0.5), amp * 2);
    }
  }, [waveform, waveformSource, totalWidth, lanesHeight, pxPerSec]);

  // 60/120fps Playhead + Auto-Follow
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const t = currentTimeRef.current;
      const x = t * pxPerSec;
      if (playheadRef.current) {
        playheadRef.current.style.transform = `translateX(${x}px)`;
      }
      if (isPlaying && autoFollow && scrollRef.current) {
        const sc = scrollRef.current;
        const viewW = sc.clientWidth - LANE_HEADER_WIDTH;
        if (x > sc.scrollLeft + viewW * 0.78 || x < sc.scrollLeft) {
          sc.scrollLeft = Math.max(0, x - viewW * 0.2);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pxPerSec, isPlaying, autoFollow, currentTimeRef]);

  useEffect(() => {
    if (!draggingNote) return;
    const onMove = (e: MouseEvent) => {
      const dx = e.clientX - draggingNote.startX;
      const newTime = snapTime(draggingNote.origTime + dx / pxPerSec);
      onUpdateNote(draggingNote.id, { time: newTime });
    };
    const onUp = () => setDraggingNote(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingNote, pxPerSec, snapTime, onUpdateNote]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selectedNoteId) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        onDeleteNote(selectedNoteId);
        onSelectNote(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedNoteId, onDeleteNote, onSelectNote]);

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const t = Math.max(0, Math.min(safeDuration, x / pxPerSec));
    if (e.shiftKey) {
      if (!loopRange) {
        onSetLoopRange([t, Math.min(safeDuration, t + 4)]);
      } else {
        const [a] = loopRange;
        onSetLoopRange(t > a ? [a, t] : [t, a]);
      }
      return;
    }
    onSeek(t);
  };

  const handleLaneDoubleClick = (e: React.MouseEvent<HTMLDivElement>, instrument: CanonicalDrumId) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const t = snapTime(x / pxPerSec);
    onAddNote(t, instrument, 108);
    onPreviewHit(instrument, 108);
  };

  return (
    <div className="flex flex-col h-full bg-[#09090b] border-t border-white/[0.08] select-none">
      {/* Slim Flat DAW Toolbar */}
      <div className="h-9 px-3 flex items-center justify-between gap-2 bg-[#111114] border-b border-white/[0.07] text-xs shrink-0 overflow-x-auto">
        <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
          {toolbarPrefix || <span className="text-[11px] font-semibold text-zinc-200">Sequenciador</span>}
          <span className="text-[10px] font-mono tabular-nums text-zinc-500">
            {events.length} notas
          </span>

          <div className="h-3.5 w-px bg-white/[0.08]" />

          <div className="flex items-center gap-0.5 bg-[#09090b] border border-white/[0.08] rounded p-0.5">
            <Magnet className="w-3 h-3 text-zinc-500 mx-1 shrink-0" />
            {([0, 8, 16] as const).map((div) => (
              <button
                key={div}
                onClick={() => setSnapDivision(div)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition ${
                  snapDivision === div ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {div === 0 ? 'Livre' : `1/${div}`}
              </button>
            ))}
          </div>

          {waveform.drums.length > 0 && (
            <div className="flex items-center gap-0.5 bg-[#09090b] border border-white/[0.08] rounded p-0.5">
              {(
                [
                  ['drums', 'Bateria'],
                  ['song', 'Música'],
                  ['off', 'Off'],
                ] as const
              ).map(([src, label]) => (
                <button
                  key={src}
                  onClick={() => setWaveformSource(src)}
                  className={`px-1.5 py-0.5 rounded text-[10px] transition ${
                    waveformSource === src ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {loopRange && (
            <button
              onClick={() => onSetLoopRange(null)}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-mono"
              title="Limpar Loop A-B"
            >
              <Repeat className="w-3 h-3" />
              {loopRange[0].toFixed(1)}s–{loopRange[1].toFixed(1)}s ×
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
          {selectedNote && (
            <div className="flex items-center gap-2 bg-[#18181c] border border-white/15 rounded px-2 py-0.5 text-[10px]">
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: DRUM_PIECE_MAP[selectedNote.instrument].color }}
              />
              <span className="font-mono text-zinc-200">
                {DRUM_PIECE_MAP[selectedNote.instrument].shortLabel}
              </span>
              <span className="font-mono tabular-nums text-zinc-400">{selectedNote.time.toFixed(3)}s</span>
              <input
                type="range"
                min={20}
                max={127}
                value={selectedNote.velocity}
                onChange={(e) => onUpdateNote(selectedNote.id, { velocity: Number(e.target.value) })}
                className="w-14"
              />
              <span className="font-mono tabular-nums text-zinc-300 w-5">{selectedNote.velocity}</span>
              <button
                onClick={() => {
                  onDeleteNote(selectedNote.id);
                  onSelectNote(null);
                }}
                className="text-zinc-400 hover:text-rose-400"
                title="Excluir (Delete)"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          )}

          <button
            onClick={() => setAutoFollow((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10px] border transition ${
              autoFollow
                ? 'bg-zinc-800 border-white/15 text-zinc-100'
                : 'border-white/[0.08] text-zinc-500 hover:text-zinc-300'
            }`}
          >
            Seguir
          </button>

          <div className="flex items-center gap-1 bg-[#09090b] border border-white/[0.08] rounded px-1.5 py-0.5">
            <button
              onClick={() => setPxPerSec((z) => Math.max(40, z - 25))}
              className="text-zinc-400 hover:text-white p-0.5"
            >
              <ZoomOut className="w-3 h-3" />
            </button>
            <span className="text-[10px] font-mono tabular-nums text-zinc-400 w-8 text-center">
              {Math.round((pxPerSec / 110) * 100)}%
            </span>
            <button
              onClick={() => setPxPerSec((z) => Math.min(320, z + 25))}
              className="text-zinc-400 hover:text-white p-0.5"
            >
              <ZoomIn className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Unified Scroll Piano Roll */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto relative bg-[#09090b]">
        <div
          className="relative flex"
          style={{ width: LANE_HEADER_WIDTH + totalWidth, height: RULER_HEIGHT + lanesHeight }}
        >
          {/* Sticky Left Track Labels */}
          <div
            className="sticky left-0 z-30 shrink-0 bg-[#111114] border-r border-white/[0.07] flex flex-col"
            style={{ width: LANE_HEADER_WIDTH, height: RULER_HEIGHT + lanesHeight }}
          >
            <div
              className="sticky top-0 z-40 bg-[#111114] flex items-center justify-between px-2.5 border-b border-white/[0.07] text-[10px] font-mono text-zinc-600 uppercase shrink-0"
              style={{ height: RULER_HEIGHT }}
            >
              <span>Peça</span>
              <span>Tecla</span>
            </div>

            {TIMELINE_LANES.map((inst) => {
              const spec = DRUM_PIECE_MAP[inst];
              const isMuted = mutedLanes.has(inst);
              return (
                <div
                  key={inst}
                  className={`flex items-center justify-between px-2 border-b border-white/[0.04] transition ${
                    isMuted ? 'opacity-35' : 'hover:bg-white/[0.03]'
                  }`}
                  style={{ height: ROW_HEIGHT }}
                >
                  <button
                    onClick={() => onPreviewHit(inst, 112)}
                    className="flex items-center gap-1.5 text-left truncate flex-1 min-w-0"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: spec.color }}
                    />
                    <span className="text-[11px] font-medium text-zinc-200 shrink-0">
                      {spec.shortLabel}
                    </span>
                    <span className="text-[10px] text-zinc-500 truncate">
                      {spec.label.split(' ')[0]}
                    </span>
                  </button>
                  <div className="flex items-center gap-1 shrink-0 ml-1">
                    <span className="text-[9px] font-mono text-zinc-500">
                      {spec.keyDisplay === 'SPACE' ? 'SPC' : spec.keyDisplay}
                    </span>
                    <button
                      onClick={() => onToggleMuteLane(inst)}
                      className={`p-0.5 rounded transition ${
                        isMuted ? 'text-rose-400' : 'text-zinc-600 hover:text-zinc-200'
                      }`}
                    >
                      {isMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Grid Area */}
          <div className="relative shrink-0" style={{ width: totalWidth, height: RULER_HEIGHT + lanesHeight }}>
            <div
              onClick={handleRulerClick}
              className="sticky top-0 z-20 bg-[#111114]/95 border-b border-white/[0.07] cursor-pointer"
              style={{ height: RULER_HEIGHT, width: totalWidth }}
            >
              {loopRange && (
                <div
                  className="absolute top-0 bottom-0 bg-amber-400/15 border-x border-amber-400/60 pointer-events-none"
                  style={{
                    left: loopRange[0] * pxPerSec,
                    width: Math.max(4, (loopRange[1] - loopRange[0]) * pxPerSec),
                  }}
                />
              )}
              {beatLines.map((b, idx) => (
                <div
                  key={idx}
                  className="absolute top-0 bottom-0 pointer-events-none"
                  style={{ left: b.time * pxPerSec }}
                >
                  <div className={`w-px ${b.isBar ? 'h-full bg-zinc-700' : 'h-2 mt-4 bg-zinc-800'}`} />
                  {b.isBar && (
                    <span className="absolute top-0.5 left-1 text-[9px] font-mono text-zinc-500">
                      {b.barNum} <span className="text-zinc-700">{b.time.toFixed(1)}s</span>
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div className="relative" style={{ height: lanesHeight, width: totalWidth }}>
              <canvas
                ref={waveformCanvasRef}
                className="absolute inset-0 pointer-events-none"
                style={{ width: totalWidth, height: lanesHeight }}
              />

              {beatLines.map((b, idx) => (
                <div
                  key={idx}
                  className={`absolute top-0 bottom-0 w-px pointer-events-none ${
                    b.isBar ? 'bg-white/[0.07]' : 'bg-white/[0.025]'
                  }`}
                  style={{ left: b.time * pxPerSec }}
                />
              ))}

              {loopRange && (
                <div
                  className="absolute top-0 bottom-0 bg-amber-400/5 border-x border-amber-400/25 pointer-events-none"
                  style={{
                    left: loopRange[0] * pxPerSec,
                    width: Math.max(4, (loopRange[1] - loopRange[0]) * pxPerSec),
                  }}
                />
              )}

              {TIMELINE_LANES.map((inst, rowIdx) => (
                <div
                  key={inst}
                  onDoubleClick={(e) => handleLaneDoubleClick(e, inst)}
                  className={`absolute left-0 right-0 border-b border-white/[0.04] ${
                    rowIdx % 2 === 1 ? 'bg-white/[0.012]' : ''
                  }`}
                  style={{ top: rowIdx * ROW_HEIGHT, height: ROW_HEIGHT }}
                />
              ))}

              {events.map((ev) => {
                const rowIdx = TIMELINE_LANES.indexOf(ev.instrument);
                if (rowIdx === -1) return null;
                const spec = DRUM_PIECE_MAP[ev.instrument];
                const isSelected = ev.id === selectedNoteId;
                const isMuted = mutedLanes.has(ev.instrument);
                const x = ev.time * pxPerSec;
                const y = rowIdx * ROW_HEIGHT + 3;
                const velOpacity = 0.58 + (ev.velocity / 127) * 0.42;

                return (
                  <div
                    key={ev.id}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      if (e.button === 2) return;
                      onSelectNote(ev.id);
                      setDraggingNote({ id: ev.id, startX: e.clientX, origTime: ev.time });
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onDeleteNote(ev.id);
                      if (selectedNoteId === ev.id) onSelectNote(null);
                    }}
                    title={`${spec.label} · ${ev.time.toFixed(3)}s · vel ${ev.velocity}`}
                    className={`absolute rounded-[3px] cursor-ew-resize ${
                      isSelected ? 'ring-1.5 ring-white z-20' : 'z-10 hover:brightness-125'
                    }`}
                    style={{
                      left: x - 5,
                      top: y,
                      width: ev.instrument === 'kick' ? 11 : 9,
                      height: ROW_HEIGHT - 6,
                      backgroundColor: spec.color,
                      opacity: isMuted ? 0.2 : velOpacity,
                    }}
                  />
                );
              })}
            </div>

            {/* Studio Vermilion Playhead */}
            <div
              ref={playheadRef}
              className="pointer-events-none absolute top-0 bottom-0 left-0 z-30 will-change-transform"
              style={{ transform: 'translateX(0px)' }}
            >
              <div className="w-[1.5px] h-full bg-[#ff4d2e]" />
              <div className="absolute -top-0.5 -left-[4px] w-2.5 h-2.5 bg-[#ff4d2e] rotate-45 rounded-[1px]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
