import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  Loader2,
  RefreshCw,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DrumKitPreset,
  MidiTrackInfo,
  MixerState,
  ProjectData,
  SongMetadata,
  TranscriptionOptions,
} from '../types/paradiddle';
import { DEFAULT_TRANSCRIPTION_OPTIONS, DRUM_PIECES } from '../utils/drumKitConfig';
import { HelpTooltip } from './HelpTooltip';

export interface RetranscribeResult {
  ok: boolean;
  noteCount?: number;
  error?: string;
}

interface StudioSidebarProps {
  project: ProjectData;
  mixer: MixerState;
  onChangeMixer: (patch: Partial<MixerState>) => void;
  kitPreset: DrumKitPreset;
  kitLoaded: boolean;
  onChangeKitPreset: (preset: DrumKitPreset) => void;
  onUpdateMetadata: (patch: Partial<SongMetadata>) => void;
  onRetranscribe: (options: TranscriptionOptions) => Promise<RetranscribeResult>;
  retranscribing: boolean;
  midiDevices: string[];
  midiTracks: MidiTrackInfo[];
  onSwitchMidiTrack: (trackIndex: number) => void;
  backendOnline: boolean;
  backendDevice: string;
}

function cloneTranscriptionOptions(opts: TranscriptionOptions): TranscriptionOptions {
  return {
    ...opts,
    thresholds: { ...opts.thresholds },
  };
}

function areTranscriptionOptionsEqual(a: TranscriptionOptions, b: TranscriptionOptions): boolean {
  const eps = 1e-4;
  return (
    Math.abs(a.thresholds.kick - b.thresholds.kick) < eps &&
    Math.abs(a.thresholds.snare - b.thresholds.snare) < eps &&
    Math.abs(a.thresholds.toms - b.thresholds.toms) < eps &&
    Math.abs(a.thresholds.hihat - b.thresholds.hihat) < eps &&
    Math.abs(a.thresholds.cymbals - b.thresholds.cymbals) < eps &&
    a.quantize_subdivision === b.quantize_subdivision &&
    Math.abs((a.quantize_strength ?? 0.65) - (b.quantize_strength ?? 0.65)) < eps &&
    a.split_toms === b.split_toms &&
    a.split_cymbals === b.split_cymbals &&
    a.detect_open_hihat === b.detect_open_hihat
  );
}

type InspectorTab = 'mixer' | 'ai' | 'kit';

export const StudioSidebar: React.FC<StudioSidebarProps> = ({
  project,
  mixer,
  onChangeMixer,
  kitPreset,
  kitLoaded,
  onChangeKitPreset,
  onUpdateMetadata,
  onRetranscribe,
  retranscribing,
  midiDevices,
  midiTracks,
  onSwitchMidiTrack,
  backendOnline,
  backendDevice,
}) => {
  const [tab, setTab] = useState<InspectorTab>('mixer');
  const [localOpts, setLocalOpts] = useState<TranscriptionOptions>(() =>
    cloneTranscriptionOptions(project.options),
  );
  const [aiFeedback, setAiFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setLocalOpts(cloneTranscriptionOptions(project.options));
  }, [project.project_id, project.options]);

  useEffect(() => {
    setAiFeedback(null);
  }, [project.project_id]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const showAiFeedback = (kind: 'ok' | 'err', text: string) => {
    setAiFeedback({ kind, text });
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => {
      setAiFeedback(null);
      feedbackTimerRef.current = null;
    }, 3500);
  };

  const isModifiedFromDefault = !areTranscriptionOptionsEqual(localOpts, DEFAULT_TRANSCRIPTION_OPTIONS);
  const hasPendingAiChanges = !areTranscriptionOptionsEqual(localOpts, project.options);

  const handleApplyAiOptions = async (optsToApply: TranscriptionOptions, prefix = 'Re-detectado') => {
    const prevCount = project.events.length;
    const res = await onRetranscribe(cloneTranscriptionOptions(optsToApply));
    if (res.ok) {
      const nextCount = res.noteCount ?? prevCount;
      const diff = nextCount - prevCount;
      const deltaStr = diff === 0 ? '' : diff > 0 ? ` (+${diff})` : ` (${diff})`;
      showAiFeedback('ok', `${prefix}: ${nextCount} notas${deltaStr}`);
    } else if (res.error) {
      showAiFeedback('err', res.error);
    }
  };

  const handleResetAiDefaults = async () => {
    const resetOpts: TranscriptionOptions = {
      ...cloneTranscriptionOptions(DEFAULT_TRANSCRIPTION_OPTIONS),
      model: localOpts.model,
    };
    setLocalOpts(resetOpts);
    if (!areTranscriptionOptionsEqual(project.options, resetOpts)) {
      await handleApplyAiOptions(resetOpts, 'Padrões restaurados');
    } else {
      showAiFeedback('ok', 'Parâmetros restaurados para o padrão');
    }
  };

  const hasStems = Boolean(project.stems?.song || project.stems?.drums);

  const applyMixPreset = (preset: 'full' | 'drumless' | 'isolated' | 'emulator') => {
    if (preset === 'full') {
      onChangeMixer({
        songVolume: 0.88,
        songMuted: false,
        drumsVolume: 0.25,
        drumsMuted: false,
        synthVolume: 0.88,
        synthMuted: false,
      });
    } else if (preset === 'drumless') {
      onChangeMixer({
        songVolume: 0.94,
        songMuted: false,
        drumsVolume: 0,
        drumsMuted: true,
        synthVolume: 0.94,
        synthMuted: false,
      });
    } else if (preset === 'isolated') {
      onChangeMixer({
        songVolume: 0,
        songMuted: true,
        drumsVolume: 0.95,
        drumsMuted: false,
        synthVolume: 0.2,
        synthMuted: false,
      });
    } else {
      onChangeMixer({
        songVolume: 0,
        songMuted: true,
        drumsVolume: 0,
        drumsMuted: true,
        synthVolume: 0.95,
        synthMuted: false,
      });
    }
  };

  const counts: Record<string, number> = {};
  for (const ev of project.events) {
    counts[ev.instrument] = (counts[ev.instrument] || 0) + 1;
  }
  const maxPieceCount = Math.max(1, ...Object.values(counts));

  return (
    <aside className="w-[288px] shrink-0 bg-[#111114] border-l border-white/[0.07] flex flex-col h-full overflow-hidden">
      {/* Flat Segmented Tabs */}
      <div className="grid grid-cols-3 border-b border-white/[0.07] px-2 pt-2 gap-1 shrink-0">
        {(
          [
            ['mixer', 'Mixer'],
            ['ai', 'Detecção IA'],
            ['kit', 'Kit & Info'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`pb-2 text-[11px] font-medium border-b-2 transition ${
              tab === id
                ? 'border-zinc-100 text-zinc-100'
                : 'border-transparent text-zinc-500 hover:text-zinc-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Scrollable Inspector Content (Flat Architectural Sections, Zero Nested Boxes) */}
      <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06] text-xs">
        {tab === 'mixer' && (
          <>
            {/* Drum Kit Audio Samples */}
            <section className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Kit Acústico (Samples Reais)
                </span>
                {!kitLoaded && kitPreset !== 'tr808' && (
                  <Loader2 className="w-3 h-3 animate-spin text-zinc-400" />
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['pearl', 'Black Pearl', 'Estúdio • Sabian'],
                    ['zeppelin', 'Red Zeppelin', 'Ludwig 26" Rock'],
                    ['metal', 'Metal Tight', 'Punch & Click'],
                    ['tr808', 'TR-808', 'Analógico Synth'],
                  ] as const
                ).map(([id, name, desc]) => (
                  <button
                    key={id}
                    onClick={() => onChangeKitPreset(id)}
                    className={`px-2.5 py-2 rounded-md text-left border transition ${
                      kitPreset === id
                        ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                        : 'bg-[#18181c] border-white/[0.06] text-zinc-300 hover:border-white/20'
                    }`}
                  >
                    <div className="font-semibold text-[11px] leading-tight">{name}</div>
                    <div
                      className={`text-[10px] mt-0.5 ${
                        kitPreset === id ? 'text-zinc-600' : 'text-zinc-500'
                      }`}
                    >
                      {desc}
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* Quick Monitoring Modes */}
            <section className="p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                <span>Monitoramento</span>
                <HelpTooltip
                  title="Modos de Monitoramento"
                  text='Alterna rapidamente o que você ouve: "Sem Bateria" toca a faixa sem bateria + kit 3D; "Só Stem Demucs" isola apenas a bateria original; "Só Emulador" toca só as notas da partitura.'
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => applyMixPreset('drumless')}
                  disabled={!hasStems}
                  className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.06] text-[11px] font-medium text-zinc-200 text-left disabled:opacity-30 transition"
                >
                  Sem Bateria
                </button>
                <button
                  onClick={() => applyMixPreset('full')}
                  disabled={!hasStems}
                  className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.06] text-[11px] font-medium text-zinc-200 text-left disabled:opacity-30 transition"
                >
                  Mix + Kit 3D
                </button>
                <button
                  onClick={() => applyMixPreset('isolated')}
                  disabled={!hasStems}
                  className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.06] text-[11px] font-medium text-zinc-200 text-left disabled:opacity-30 transition"
                >
                  Só Stem Demucs
                </button>
                <button
                  onClick={() => applyMixPreset('emulator')}
                  className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.06] text-[11px] font-medium text-zinc-200 text-left transition"
                >
                  Só Emulador
                </button>
              </div>
            </section>

            {/* Channel Faders */}
            <section className="p-3.5 space-y-3.5">
              <div className={!hasStems ? 'opacity-35' : ''}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-zinc-200">Música (Sem Bateria)</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums text-[10px] text-zinc-500">
                      {Math.round(mixer.songVolume * 100)}
                    </span>
                    <button
                      disabled={!hasStems}
                      onClick={() => onChangeMixer({ songMuted: !mixer.songMuted })}
                      className={`p-0.5 rounded ${mixer.songMuted ? 'text-rose-400' : 'text-zinc-400 hover:text-white'}`}
                    >
                      {mixer.songMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  disabled={!hasStems}
                  min={0}
                  max={1}
                  step={0.01}
                  value={mixer.songVolume}
                  onChange={(e) => onChangeMixer({ songVolume: parseFloat(e.target.value), songMuted: false })}
                  className="w-full"
                />
              </div>

              <div className={!hasStems ? 'opacity-35' : ''}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-zinc-200">Bateria Original (IA)</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums text-[10px] text-zinc-500">
                      {Math.round(mixer.drumsVolume * 100)}
                    </span>
                    <button
                      disabled={!hasStems}
                      onClick={() => onChangeMixer({ drumsMuted: !mixer.drumsMuted })}
                      className={`p-0.5 rounded ${mixer.drumsMuted ? 'text-rose-400' : 'text-zinc-400 hover:text-white'}`}
                    >
                      {mixer.drumsMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  disabled={!hasStems}
                  min={0}
                  max={1}
                  step={0.01}
                  value={mixer.drumsVolume}
                  onChange={(e) => onChangeMixer({ drumsVolume: parseFloat(e.target.value), drumsMuted: false })}
                  className="w-full"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-zinc-200">Emulador 3D</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums text-[10px] text-zinc-500">
                      {Math.round(mixer.synthVolume * 100)}
                    </span>
                    <button
                      onClick={() => onChangeMixer({ synthMuted: !mixer.synthMuted })}
                      className={`p-0.5 rounded ${mixer.synthMuted ? 'text-rose-400' : 'text-zinc-400 hover:text-white'}`}
                    >
                      {mixer.synthMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.2}
                  step={0.01}
                  value={mixer.synthVolume}
                  onChange={(e) => onChangeMixer({ synthVolume: parseFloat(e.target.value), synthMuted: false })}
                  className="w-full"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-zinc-400">Sala / Reverb</span>
                  <span className="font-mono tabular-nums text-[10px] text-zinc-500">
                    {Math.round(mixer.reverbWet * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.65}
                  step={0.01}
                  value={mixer.reverbWet}
                  onChange={(e) => onChangeMixer({ reverbWet: parseFloat(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="pt-1">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="flex items-center gap-2 cursor-pointer text-[11px] text-zinc-300">
                    <input
                      type="checkbox"
                      checked={mixer.metronomeEnabled}
                      onChange={(e) => onChangeMixer({ metronomeEnabled: e.target.checked })}
                    />
                    Metrônomo
                  </label>
                  <span className="font-mono tabular-nums text-[10px] text-zinc-500">
                    {Math.round(project.metadata.bpm)} BPM
                  </span>
                </div>
                {mixer.metronomeEnabled && (
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={mixer.metronomeVolume}
                    onChange={(e) => onChangeMixer({ metronomeVolume: parseFloat(e.target.value) })}
                    className="w-full"
                  />
                )}
              </div>
            </section>

            {/* Sync Offset & Stem Downloads */}
            <section className="p-3.5 space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                    <span>Offset de Calibração</span>
                    <HelpTooltip
                      title="Offset de Calibração (ms)"
                      text="Ajusta a sincronia fina entre o áudio da música e as notas 3D. Use se sentir que as notas estão chegando um pouco antes ou depois da batida real."
                    />
                  </span>
                  <span className="font-mono tabular-nums text-[10px] text-zinc-200">
                    {project.metadata.calibration_offset_ms > 0 ? '+' : ''}
                    {project.metadata.calibration_offset_ms} ms
                  </span>
                </div>
                <input
                  type="range"
                  min={-250}
                  max={250}
                  step={5}
                  value={project.metadata.calibration_offset_ms}
                  onChange={(e) => onUpdateMetadata({ calibration_offset_ms: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              {hasStems && (
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {project.stems.drums && (
                    <a
                      href={project.stems.drums}
                      download="drums.ogg"
                      className="flex items-center justify-center gap-1 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.07] text-[11px] text-zinc-300"
                    >
                      <Download className="w-3 h-3" /> drums.ogg
                    </a>
                  )}
                  {project.stems.song && (
                    <a
                      href={project.stems.song}
                      download="song.ogg"
                      className="flex items-center justify-center gap-1 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.07] text-[11px] text-zinc-300"
                    >
                      <Download className="w-3 h-3" /> song.ogg
                    </a>
                  )}
                </div>
              )}
            </section>
          </>
        )}

        {tab === 'ai' && (
          <>
            {project.has_activations ? (
              <section className="p-3.5 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                    <span>Threshold ADTOF</span>
                    <HelpTooltip
                      title="Sensibilidade da IA (Threshold)"
                      text="Controla o quão forte um som precisa ser para virar nota. Valores menores detectam ghost notes e batidas sutis; valores maiores removem notas falsas e deixam apenas ataques fortes."
                    />
                  </span>
                  {isModifiedFromDefault && (
                    <button
                      type="button"
                      onClick={() => void handleResetAiDefaults()}
                      disabled={retranscribing}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-[10px] font-medium text-zinc-300 hover:text-white transition cursor-pointer disabled:opacity-40"
                      title="Restaurar parâmetros padrão de detecção da IA"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      Resetar
                    </button>
                  )}
                </div>

                <div className="space-y-3">
                  {(
                    [
                      ['kick', 'Bumbo', '#f97316'],
                      ['snare', 'Caixa', '#ef4444'],
                      ['hihat', 'Chimbal', '#38bdf8'],
                      ['toms', 'Tons', '#a855f7'],
                      ['cymbals', 'Pratos', '#eab308'],
                    ] as const
                  ).map(([key, label, color]) => (
                    <div key={key}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="flex items-center gap-1.5 text-[11px] text-zinc-200">
                          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />
                          {label}
                        </span>
                        <span className="font-mono tabular-nums text-[10px] text-zinc-400">
                          {localOpts.thresholds[key].toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.08}
                        max={0.75}
                        step={0.02}
                        value={localOpts.thresholds[key]}
                        onChange={(e) =>
                          setLocalOpts((prev) => ({
                            ...prev,
                            thresholds: { ...prev.thresholds, [key]: parseFloat(e.target.value) },
                          }))
                        }
                        className="w-full"
                      />
                    </div>
                  ))}
                </div>

                <div className="pt-1 space-y-2">
                  <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                    <span>Quantização</span>
                    <HelpTooltip
                      title="Quantização na grade do ritmo"
                      text='Puxa cada nota para a subdivisão mais próxima do BPM (Off = tempo humano livre; 1/8 = colcheia; 1/16 = semicolcheia; 1/32 = fusa). Ideal para corrigir pequenas imprecisões sem precisar editar nota por nota.'
                    />
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {([0, 8, 16, 32] as const).map((sub) => (
                      <button
                        key={sub}
                        onClick={() => setLocalOpts((p) => ({ ...p, quantize_subdivision: sub }))}
                        className={`py-1 rounded text-[11px] font-mono border transition ${
                          localOpts.quantize_subdivision === sub
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {sub === 0 ? 'Off' : `1/${sub}`}
                      </button>
                    ))}
                  </div>

                  {localOpts.quantize_subdivision > 0 && (
                    <div>
                      <div className="flex justify-between text-[10px] text-zinc-400 mb-1">
                        <span className="flex items-center gap-1">
                          <span>Força</span>
                          <HelpTooltip
                            title="Força da Quantização"
                            text="Define o quanto a nota é puxada para a grade: 100% crava exatamente no grid (mais robótico); 40%–70% alinha suavemente preservando o groove humano."
                          />
                        </span>
                        <span className="font-mono">{Math.round(localOpts.quantize_strength * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={localOpts.quantize_strength}
                        onChange={(e) =>
                          setLocalOpts((p) => ({ ...p, quantize_strength: parseFloat(e.target.value) }))
                        }
                        className="w-full"
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-1.5 text-[11px] text-zinc-300">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={localOpts.split_toms}
                      onChange={(e) => setLocalOpts((p) => ({ ...p, split_toms: e.target.checked }))}
                    />
                    Separar Tom 1 / Tom 2 / Surdo
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={localOpts.split_cymbals}
                      onChange={(e) => setLocalOpts((p) => ({ ...p, split_cymbals: e.target.checked }))}
                    />
                    Separar Crash vs Ride
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={localOpts.detect_open_hihat}
                      onChange={(e) =>
                        setLocalOpts((p) => ({ ...p, detect_open_hihat: e.target.checked }))
                      }
                    />
                    Detectar Chimbal Aberto
                  </label>
                </div>

                <div className="space-y-2 pt-1">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleApplyAiOptions(localOpts)}
                      disabled={retranscribing}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] active:scale-[0.99] text-white font-semibold text-xs shadow-sm transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        hasPendingAiChanges ? 'ring-1 ring-[#ff866e]/70' : ''
                      }`}
                    >
                      {retranscribing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>{retranscribing ? 'Recalculando...' : 'Aplicar e Re-detectar'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleResetAiDefaults()}
                      disabled={retranscribing || !isModifiedFromDefault}
                      className="inline-flex items-center justify-center gap-1 py-2 px-2.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-zinc-200 hover:text-white text-xs font-medium transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
                      title="Voltar parâmetros para os valores padrão"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {aiFeedback && (
                    <div
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] ${
                        aiFeedback.kind === 'ok'
                          ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                      }`}
                    >
                      {aiFeedback.kind === 'ok' && <Check className="w-3.5 h-3.5 shrink-0" />}
                      <span className="leading-snug">{aiFeedback.text}</span>
                    </div>
                  )}
                </div>
              </section>
            ) : (
              <section className="p-3.5 text-[11px] text-zinc-500">
                Importe um arquivo MP3/WAV para ajustar a sensibilidade neural sem reprocessar o Demucs.
              </section>
            )}

            {midiTracks.length > 1 && (
              <section className="p-3.5 space-y-2">
                <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Faixas MIDI
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {midiTracks.map((tr) => (
                    <button
                      key={tr.index}
                      onClick={() => onSwitchMidiTrack(tr.index)}
                      className="w-full flex items-center justify-between px-2 py-1.5 rounded bg-[#18181c] hover:bg-[#222228] text-left text-[11px]"
                    >
                      <span className="truncate text-zinc-200">
                        #{tr.index} {tr.name}
                      </span>
                      <span className="font-mono text-zinc-500 shrink-0 ml-2">{tr.drum_notes}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-zinc-500 mb-1">
                <span>Notas por Peça</span>
                <span className="font-mono text-zinc-300">{project.events.length}</span>
              </div>
              {DRUM_PIECES.map((p) => {
                const c = counts[p.id] || 0;
                return (
                  <div key={p.id} className="flex items-center gap-2 text-[11px]">
                    <span className="w-9 font-mono text-zinc-400">{p.shortLabel}</span>
                    <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${(c / maxPieceCount) * 100}%`,
                          backgroundColor: p.color,
                        }}
                      />
                    </div>
                    <span className="w-8 text-right font-mono tabular-nums text-zinc-400">{c}</span>
                  </div>
                );
              })}
            </section>
          </>
        )}

        {tab === 'kit' && (
          <>
            <section className="p-3.5 space-y-2.5">
              <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                Metadados (.rlrr)
              </div>
              <div>
                <label className="text-[10px] text-zinc-500">Título</label>
                <input
                  value={project.metadata.title}
                  onChange={(e) => onUpdateMetadata({ title: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-zinc-500">Artista</label>
                  <input
                    value={project.metadata.artist}
                    onChange={(e) => onUpdateMetadata({ artist: e.target.value })}
                    className="w-full mt-1 px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-zinc-500">BPM</label>
                  <input
                    type="number"
                    min={40}
                    max={280}
                    value={Math.round(project.metadata.bpm)}
                    onChange={(e) => onUpdateMetadata({ bpm: Number(e.target.value) || 120 })}
                    className="w-full mt-1 px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs font-mono text-zinc-100 focus:border-white/25 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] text-zinc-500">Criador</label>
                <input
                  value={project.metadata.creator}
                  onChange={(e) => onUpdateMetadata({ creator: e.target.value })}
                  className="w-full mt-1 px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                />
              </div>
            </section>

            <section className="p-3.5 space-y-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                Web MIDI (E-Drums)
              </div>
              {midiDevices.length > 0 ? (
                <div className="space-y-1">
                  {midiDevices.map((name, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-2 text-[11px] text-zinc-200 bg-[#18181c] border border-white/[0.07] rounded px-2 py-1"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      {name}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-zinc-500 leading-relaxed">
                  Nenhum dispositivo MIDI conectado. Plugue uma bateria eletrônica USB-MIDI para tocar ao vivo.
                </p>
              )}
            </section>

            <section className="p-3.5 space-y-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                Atalhos de Teclado
              </div>
              <div className="grid grid-cols-2 gap-1">
                {DRUM_PIECES.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between px-2 py-1 rounded bg-[#18181c] border border-white/[0.05]"
                  >
                    <span className="flex items-center gap-1.5 text-[10px] text-zinc-300">
                      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: p.color }} />
                      {p.shortLabel}
                    </span>
                    <kbd className="font-mono text-[10px] text-zinc-400">
                      {p.keyDisplay === 'SPACE' ? 'SPC' : p.keyDisplay}
                    </kbd>
                  </div>
                ))}
              </div>
            </section>

            <section className="p-3.5 flex items-center justify-between text-[10px] font-mono text-zinc-500">
              <span>BACKEND</span>
              <span className="text-zinc-300">
                {backendOnline ? `ONLINE · ${backendDevice.toUpperCase()}` : 'OFFLINE'}
              </span>
            </section>
          </>
        )}
      </div>
    </aside>
  );
};
