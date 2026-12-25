import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Drum, FileMusic, Loader2, Pause, Play, RotateCcw, Square, Volume2, VolumeX } from 'lucide-react';
import {
  CanonicalDrumId,
  DifficultyName,
  PlayScoreState,
  ProjectData,
} from '../types/paradiddle';
import { filterDifficultyShared } from '../utils/browserEngine';
import { resolveStemUrl } from '../utils/apiBase';
import { drumSynth } from '../audio/DrumSynthEngine';
import { stemPlayer } from '../audio/StemPlayer';
import { DrumStage3D, DrumStage3DHandle } from './DrumStage3D';
import { DrumSheetMusic } from './DrumSheetMusic';

interface SoftStudioPlayerProps {
  project: ProjectData;
  initialDifficulty?: DifficultyName;
  availableDifficulties?: DifficultyName[];
  showSheetMusic?: boolean;
}

const EMPTY_MUTED_LANES = new Set<CanonicalDrumId>();
const IDLE_SCORE: PlayScoreState = {
  score: 0,
  combo: 0,
  maxCombo: 0,
  perfect: 0,
  good: 0,
  miss: 0,
  lastJudgment: null,
};

function fmtClock(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/**
 * Lightweight embedded 3D Drum Preview ("Soft Studio") displayed directly inside the
 * Song Page so visitors can watch the 3D kit, drumsticks, Note Highway, and listen to
 * the song without leaving the Community tab.
 */
export const SoftStudioPlayer: React.FC<SoftStudioPlayerProps> = ({
  project,
  initialDifficulty = 'Expert',
  availableDifficulties = ['Easy', 'Medium', 'Hard', 'Expert'],
  showSheetMusic = true,
}) => {
  const [viewMode, setViewMode] = useState<'3d' | 'sheet'>('3d');
  const [difficulty, setDifficulty] = useState<DifficultyName>(initialDifficulty);

  useEffect(() => {
    setDifficulty(initialDifficulty);
  }, [project.project_id, initialDifficulty]);

  useEffect(() => {
    if (!showSheetMusic && viewMode === 'sheet') {
      setViewMode('3d');
    }
  }, [showSheetMusic, viewMode]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [displayTime, setDisplayTime] = useState(0);
  const [stemsLoading, setStemsLoading] = useState(false);
  const [songMuted, setSongMuted] = useState(false);
  const [synthMuted, setSynthMuted] = useState(false);

  const stageRef = useRef<DrumStage3DHandle | null>(null);
  const audioTimeRef = useRef(0);
  const visualTimeRef = useRef(0);
  const isPlayingRef = useRef(false);
  const lastAudioIdxRef = useRef(-1);
  const lastVisualIdxRef = useRef(-1);
  const hitNoteIdsRef = useRef<Set<string>>(new Set());

  const activeEvents = useMemo(
    () => filterDifficultyShared(project.events, difficulty),
    [project.events, difficulty],
  );
  const activeEventsRef = useRef(activeEvents);
  activeEventsRef.current = activeEvents;
  const projectRef = useRef(project);
  projectRef.current = project;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const synthMutedRef = useRef(synthMuted);
  synthMutedRef.current = synthMuted;

  const duration = Math.max(4, project.metadata.length || 20);
  const hasAudioStem = Boolean(project.stems?.song || project.stems?.drums);

  // Sync audio & drum kit engines on mount / song change
  useEffect(() => {
    void drumSynth.preloadKit('pearl');
    const unsub = stemPlayer.subscribe(() => setStemsLoading(stemPlayer.isLoading()));
    return () => {
      unsub();
      isPlayingRef.current = false;
      stemPlayer.pause();
    };
  }, []);

  useEffect(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    audioTimeRef.current = 0;
    visualTimeRef.current = 0;
    setDisplayTime(0);
    lastAudioIdxRef.current = -1;
    lastVisualIdxRef.current = -1;
    stemPlayer.pause();
    void stemPlayer.loadStems(
      resolveStemUrl(project.stems?.song),
      resolveStemUrl(project.stems?.drums),
    );
    return () => {
      isPlayingRef.current = false;
      stemPlayer.pause();
    };
  }, [project.project_id, project.stems?.song, project.stems?.drums]);

  useEffect(() => {
    drumSynth.setVolume(0.88, synthMuted);
    stemPlayer.setVolumes(0.88, songMuted, 0.22, songMuted);
  }, [songMuted, synthMuted]);

  useEffect(() => {
    stemPlayer.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  // Resync cursors when difficulty changes live
  useEffect(() => {
    const curA = audioTimeRef.current;
    const curV = visualTimeRef.current;
    let aIdx = -1;
    let vIdx = -1;
    for (let i = 0; i < activeEvents.length; i++) {
      if (activeEvents[i].time <= curA + 0.002) aIdx = i;
      if (activeEvents[i].time <= curV + 0.002) vIdx = i;
      if (activeEvents[i].time > Math.max(curA, curV) + 0.01) break;
    }
    lastAudioIdxRef.current = aIdx;
    lastVisualIdxRef.current = vIdx;
  }, [activeEvents]);

  const resetCursors = useCallback((sec: number) => {
    const evs = activeEventsRef.current;
    let idx = -1;
    for (let i = 0; i < evs.length; i++) {
      if (evs[i].time < sec - 0.002) idx = i;
      else break;
    }
    lastAudioIdxRef.current = idx;
    lastVisualIdxRef.current = idx;
  }, []);

  const seekTo = useCallback(
    (sec: number) => {
      const dur = Math.max(4, projectRef.current.metadata.length || 20);
      const clamped = Math.max(0, Math.min(dur, sec));
      audioTimeRef.current = clamped;
      visualTimeRef.current = clamped;
      setDisplayTime(clamped);
      resetCursors(clamped);

      const offsetSec = (projectRef.current.metadata.calibration_offset_ms || 0) / 1000;
      if (isPlayingRef.current) {
        stemPlayer.playAt(Math.max(0, clamped + offsetSec));
      } else {
        stemPlayer.seek(Math.max(0, clamped + offsetSec));
      }
    },
    [resetCursors],
  );

  const togglePlay = useCallback(() => {
    drumSynth.ensureContext();
    if (isPlayingRef.current) {
      isPlayingRef.current = false;
      setIsPlaying(false);
      stemPlayer.pause();
    } else {
      const dur = Math.max(4, projectRef.current.metadata.length || 20);
      if (audioTimeRef.current >= dur - 0.15) {
        audioTimeRef.current = 0;
        visualTimeRef.current = 0;
        setDisplayTime(0);
      }
      resetCursors(audioTimeRef.current);
      const offsetSec = (projectRef.current.metadata.calibration_offset_ms || 0) / 1000;
      stemPlayer.playAt(Math.max(0, audioTimeRef.current + offsetSec));
      isPlayingRef.current = true;
      setIsPlaying(true);
    }
  }, [resetCursors]);

  const stopPlayback = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    stemPlayer.pause();
    seekTo(0);
  }, [seekTo]);

  const handlePadHit = useCallback((instrument: CanonicalDrumId, velocity = 114) => {
    drumSynth.ensureContext();
    drumSynth.trigger(instrument, velocity);
    stageRef.current?.triggerHitVisual(instrument, velocity, true);
  }, []);

  // Unified sample-accurate playback & visual loop
  useEffect(() => {
    let raf = 0;
    let uiAcc = 0;
    let lastPerf = performance.now();

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - lastPerf) / 1000);
      lastPerf = now;
      if (!isPlayingRef.current) return;

      const proj = projectRef.current;
      const dur = Math.max(4, proj.metadata.length || 20);
      const offsetSec = (proj.metadata.calibration_offset_ms || 0) / 1000;
      const rate = playbackRateRef.current;

      const rawAudioTime = stemPlayer.getAudioTime();
      if (rawAudioTime === null) return;

      const songAudioTime = Math.max(0, rawAudioTime - offsetSec);
      const outputLatency = drumSynth.getOutputLatencySec();
      const songVisualTime = Math.max(0, songAudioTime - outputLatency * rate);

      audioTimeRef.current = songAudioTime;
      visualTimeRef.current = songVisualTime;

      if (songVisualTime >= dur) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        stemPlayer.pause();
        audioTimeRef.current = dur;
        visualTimeRef.current = dur;
        setDisplayTime(dur);
        return;
      }

      const evs = activeEventsRef.current;
      const LOOKAHEAD_SEC = 0.035;

      while (lastAudioIdxRef.current + 1 < evs.length) {
        const nextEv = evs[lastAudioIdxRef.current + 1];
        if (nextEv.time <= songAudioTime + LOOKAHEAD_SEC) {
          lastAudioIdxRef.current++;
          if (!synthMutedRef.current) {
            const exactCtxWhen = stemPlayer.songTimeToContextTime(nextEv.time + offsetSec);
            drumSynth.trigger(nextEv.instrument, nextEv.velocity, exactCtxWhen);
          }
        } else {
          break;
        }
      }

      while (lastVisualIdxRef.current + 1 < evs.length) {
        const nextEv = evs[lastVisualIdxRef.current + 1];
        if (nextEv.time <= songVisualTime) {
          lastVisualIdxRef.current++;
          stageRef.current?.triggerHitVisual(nextEv.instrument, nextEv.velocity, false);
        } else {
          break;
        }
      }

      uiAcc += dt;
      if (uiAcc >= 0.05) {
        uiAcc = 0;
        setDisplayTime(songVisualTime);
      }
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const progressPct = Math.max(0, Math.min(100, (displayTime / duration) * 100));

  return (
    <div className="rounded-xl overflow-hidden bg-[#111114] border border-white/[0.09] flex flex-col">
      {/* Unified View Switcher (Bateria Virtual | Partitura) + Difficulty & Speed */}
      <div className="px-3 py-2 bg-[#0d0d10] border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center bg-[#09090b] border border-white/[0.08] rounded-lg p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('3d')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition ${
              viewMode === '3d'
                ? 'bg-zinc-100 text-zinc-950 font-semibold shadow-sm'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Drum className="w-3.5 h-3.5" />
            <span>Bateria Virtual</span>
          </button>
          {showSheetMusic && (
            <button
              type="button"
              onClick={() => setViewMode('sheet')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition ${
                viewMode === 'sheet'
                  ? 'bg-zinc-100 text-zinc-950 font-semibold shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <FileMusic className="w-3.5 h-3.5" />
              <span>Partitura</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Playback Speed */}
          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(parseFloat(e.target.value))}
            className="bg-[#09090b] border border-white/[0.08] rounded-md px-2 py-1 text-[11px] font-mono text-zinc-200 focus:outline-none hover:border-white/20 transition"
            title="Velocidade da reprodução"
          >
            <option value={0.5}>0.50×</option>
            <option value={0.75}>0.75×</option>
            <option value={0.9}>0.90×</option>
            <option value={1.0}>1.00×</option>
            <option value={1.15}>1.15×</option>
            <option value={1.25}>1.25×</option>
          </select>

          {/* Difficulty Selector */}
          <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5">
            {availableDifficulties.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDifficulty(d)}
                className={`px-2 py-1 rounded text-[11px] font-medium transition ${
                  difficulty === d ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                {d}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Stage Viewport: Switches seamlessly between 3D Kit & Live Sheet Music without pausing */}
      <div className="h-[390px] sm:h-[450px] relative bg-[#09090b]">
        <div className={viewMode === '3d' ? 'w-full h-full relative' : 'hidden'}>
          <DrumStage3D
            ref={stageRef}
            events={activeEvents}
            bpm={project.metadata.bpm}
            visualTimeRef={visualTimeRef}
            hitNoteIdsRef={hitNoteIdsRef}
            isPlaying={isPlaying}
            displayTime={displayTime}
            duration={duration}
            stemsLoading={stemsLoading}
            playbackRate={playbackRate}
            difficulty={difficulty}
            availableDifficulties={availableDifficulties}
            onSeekStart={() => seekTo(0)}
            onTogglePlay={togglePlay}
            onStop={stopPlayback}
            onChangePlaybackRate={setPlaybackRate}
            onChangeDifficulty={setDifficulty}
            playMode={false}
            onTogglePlayMode={() => {}}
            onPadHit={handlePadHit}
            playScore={IDLE_SCORE}
            mutedLanes={EMPTY_MUTED_LANES}
            softPreview
            hideTransportDock
          />
        </div>

        {showSheetMusic && viewMode === 'sheet' && (
          <div className="w-full h-full">
            <DrumSheetMusic
              events={activeEvents}
              metadata={project.metadata}
              difficulty={difficulty}
              currentTimeRef={visualTimeRef}
              isPlaying={isPlaying}
              variant="sheet"
              embedded
              onSeek={seekTo}
              onPreviewHit={handlePadHit}
            />
          </div>
        )}
      </div>

      {/* Unified Transport, Scrubbing & Quick Audio Balance Strip (Always visible in both tabs) */}
      <div className="px-3.5 py-2.5 bg-[#0d0d10] border-t border-white/[0.07] flex flex-wrap items-center gap-3">
        <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5 gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => seekTo(0)}
            className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition"
            title="Voltar ao início"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            disabled={stemsLoading}
            className={`px-3 py-1 rounded flex items-center gap-1.5 text-[11px] font-semibold transition disabled:opacity-40 ${
              isPlaying
                ? 'bg-[#ff4d2e] text-white'
                : 'bg-zinc-100 text-zinc-950 hover:bg-white'
            }`}
            title="Tocar / Pausar"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span>{isPlaying ? 'Pausar' : 'Tocar'}</span>
          </button>
          <button
            type="button"
            onClick={stopPlayback}
            className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition"
            title="Parar"
          >
            <Square className="w-3 h-3 fill-current" />
          </button>
        </div>

        <span className="font-mono text-[11px] tabular-nums text-zinc-400 shrink-0 w-10">
          {fmtClock(displayTime)}
        </span>

        <div
          className="relative flex-1 min-w-[120px] h-5 flex items-center cursor-pointer group"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            seekTo(ratio * duration);
          }}
        >
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-[#ff4d2e] transition-[width] duration-75"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div
            className="w-3 h-3 rounded-full bg-zinc-100 shadow absolute top-1/2 -translate-y-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition pointer-events-none"
            style={{ left: `${progressPct}%` }}
          />
        </div>

        <span className="font-mono text-[11px] tabular-nums text-zinc-500 shrink-0 w-10 text-right">
          {fmtClock(duration)}
        </span>

        <div className="w-px h-4 bg-white/[0.08] hidden sm:block" />

        <div className="flex items-center gap-1.5 shrink-0">
          {stemsLoading && (
            <span className="inline-flex items-center gap-1 text-[10px] font-mono text-zinc-400 mr-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              Carregando áudio...
            </span>
          )}
          {hasAudioStem && (
            <button
              type="button"
              onClick={() => setSongMuted((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium border transition ${
                songMuted
                  ? 'bg-[#18181c] border-white/[0.06] text-zinc-500'
                  : 'bg-[#18181c] border-white/[0.12] text-zinc-200 hover:text-white'
              }`}
              title={songMuted ? 'Ativar áudio da música' : 'Silenciar áudio da música'}
            >
              {songMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
              Música
            </button>
          )}
          <button
            type="button"
            onClick={() => setSynthMuted((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium border transition ${
              synthMuted
                ? 'bg-[#18181c] border-white/[0.06] text-zinc-500'
                : 'bg-[#18181c] border-white/[0.12] text-zinc-200 hover:text-white'
            }`}
            title={synthMuted ? 'Ativar som da bateria 3D' : 'Silenciar som da bateria 3D'}
          >
            {synthMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
            Bateria 3D
          </button>
        </div>
      </div>
    </div>
  );
};
