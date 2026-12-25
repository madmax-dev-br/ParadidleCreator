import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cpu,
  Disc3,
  FileArchive,
  FileAudio,
  FileMusic,
  FolderOpen,
  Loader2,
  Mic,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { HelpTooltip } from './HelpTooltip';
import {
  JobStatus,
  MidiTrackInfo,
  ProjectData,
  ProjectSummary,
  TranscriptionOptions,
} from '../types/paradiddle';
import { DEFAULT_TRANSCRIPTION_OPTIONS } from '../utils/drumKitConfig';
import { DEMO_PROJECTS } from '../utils/demoCharts';
import {
  inspectMidiTracksClient,
  parseMidiClient,
  parseRlrrClient,
} from '../utils/browserEngine';
import { transcribeAudioNeuralBrowser } from '../utils/adtofBrowserAI';
import {
  DEMUCS_DRUMS_MODEL_APPROX_MB,
  detectWebGpuSupport,
  isDemucsModelCached,
  transcribeWithDemucsBrowser,
} from '../utils/demucsBrowserAI';
import {
  createLiveRecordingProject,
  InspectedParadiddleZip,
  inspectParadiddleZip,
  loadParadiddleZipProject,
} from '../utils/paradiddleZipImport';
import { apiUrl } from '../utils/apiBase';
import {
  formatBytesCompact,
  MAX_SONG_DURATION_SEC,
  MAX_STORAGE_AUDIO_BYTES,
  MAX_STORAGE_MIDI_BYTES,
  MAX_TEXT_LIMITS,
  MAX_ZIP_IMPORT_BYTES,
  setProjectMedia,
} from '../utils/localMediaStore';
import { drumSynth } from '../audio/DrumSynthEngine';

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onProjectLoaded: (
    project: ProjectData,
    midiTracks?: MidiTrackInfo[],
    options?: { armRecord?: boolean; enableMetronome?: boolean },
  ) => void;
  backendOnline: boolean;
  backendDevice: string;
  midiDevices?: string[];
  initialTab?: ImportTab;
}

export type ImportTab = 'audio' | 'record' | 'midi' | 'zip' | 'library';
type BrowserAiEngine = 'demucs_webgpu' | 'adtof_fast';

async function readAudioDurationSec(file: File): Promise<number> {
  try {
    const ctx = drumSynth.ensureContext();
    const ab = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(ab.slice(0));
    return decoded.duration;
  } catch {
    return 0;
  }
}

export const ImportModal: React.FC<ImportModalProps> = ({
  isOpen,
  onClose,
  onProjectLoaded,
  backendOnline,
  backendDevice,
  midiDevices = [],
  initialTab = 'audio',
}) => {
  const [tab, setTab] = useState<ImportTab>(initialTab);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');

  // Audio AI engine options
  const [model, setModel] = useState<'htdemucs' | 'htdemucs_ft'>('htdemucs_ft');
  const [preferBrowserEngine, setPreferBrowserEngine] = useState<BrowserAiEngine>('demucs_webgpu');
  const [useBrowserWhenBackendOnline, setUseBrowserWhenBackendOnline] = useState(false);
  const [webgpuInfo, setWebgpuInfo] = useState<{ checked: boolean; supported: boolean; label?: string }>({
    checked: false,
    supported: false,
  });
  const [demucsCached, setDemucsCached] = useState(false);
  const [quantize, setQuantize] = useState<0 | 8 | 16>(0);
  const [splitToms, setSplitToms] = useState(true);
  const [splitCymbals, setSplitCymbals] = useState(true);
  const [detectOpenHH, setDetectOpenHH] = useState(true);

  // Live Recording tab state
  const [recBpm, setRecBpm] = useState(120);
  const [recLengthSec, setRecLengthSec] = useState(60);
  const [recBackingFile, setRecBackingFile] = useState<File | null>(null);
  const [recAutoStartMetronome, setRecAutoStartMetronome] = useState(true);

  // MIDI tab state
  const [midiTracksPreview, setMidiTracksPreview] = useState<MidiTrackInfo[]>([]);
  const [selectedMidiTrack, setSelectedMidiTrack] = useState<number | undefined>(undefined);
  const [midiBackingFile, setMidiBackingFile] = useState<File | null>(null);

  // Paradiddle ZIP / .rlrr tab state
  const [zipInspection, setZipInspection] = useState<InspectedParadiddleZip | null>(null);
  const [selectedZipRlrr, setSelectedZipRlrr] = useState<string>('');

  const [job, setJob] = useState<JobStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedProjects, setSavedProjects] = useState<ProjectSummary[]>([]);
  const pollRef = useRef<number | null>(null);

  const refreshLibrary = async () => {
    if (!backendOnline) {
      setSavedProjects([]);
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/projects'));
      if (res.ok) {
        const data = await res.json();
        setSavedProjects(data.projects || []);
      }
    } catch {
      // backend offline
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setTab(initialTab);
    void refreshLibrary();
    setError(null);
    setNotice(null);

    void Promise.all([detectWebGpuSupport(), isDemucsModelCached()]).then(([gpu, cached]) => {
      setWebgpuInfo({ checked: true, supported: gpu.supported, label: gpu.adapterLabel });
      setDemucsCached(cached);
      // Default to Demucs FT WebGPU whenever WebGPU is available; otherwise ADTOF Fast
      setPreferBrowserEngine(gpu.supported ? 'demucs_webgpu' : 'adtof_fast');
    });

    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [isOpen, initialTab]);

  if (!isOpen) return null;

  const resetTabFiles = () => {
    setSelectedFile(null);
    setMidiTracksPreview([]);
    setSelectedMidiTrack(undefined);
    setMidiBackingFile(null);
    setZipInspection(null);
    setSelectedZipRlrr('');
    setRecBackingFile(null);
    setError(null);
    setNotice(null);
    setJob(null);
  };

  const applyFilenameMetadata = (file: File) => {
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    if (base.includes(' - ')) {
      const [a, t] = base.split(' - ', 2);
      setArtist(a.trim().slice(0, MAX_TEXT_LIMITS.artist));
      setTitle(t.trim().slice(0, MAX_TEXT_LIMITS.title));
    } else {
      setTitle(base.slice(0, MAX_TEXT_LIMITS.title));
    }
  };

  const handleAudioFileChange = (file: File | null) => {
    setError(null);
    setNotice(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_STORAGE_AUDIO_BYTES) {
      setError(`Arquivo muito grande (${formatBytesCompact(file.size)}). O limite máximo é 20 MB.`);
      return;
    }
    setSelectedFile(file);
    applyFilenameMetadata(file);
  };

  const handleMidiFileChange = async (file: File | null) => {
    setError(null);
    setMidiTracksPreview([]);
    setSelectedMidiTrack(undefined);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_STORAGE_MIDI_BYTES) {
      setError(`Arquivo MIDI excede o limite de 1 MB (${formatBytesCompact(file.size)}).`);
      return;
    }
    setSelectedFile(file);
    applyFilenameMetadata(file);
    try {
      const tracks = inspectMidiTracksClient(await file.arrayBuffer());
      setMidiTracksPreview(tracks);
      const best =
        tracks.find((t) => t.is_channel_10 && t.drum_notes > 0) ||
        [...tracks].sort((a, b) => b.drum_notes - a.drum_notes)[0];
      if (best) setSelectedMidiTrack(best.index);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Arquivo MIDI inválido.');
    }
  };

  const handleZipOrRlrrChange = async (file: File | null) => {
    setError(null);
    setZipInspection(null);
    setSelectedZipRlrr('');
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      if (file.size > MAX_ZIP_IMPORT_BYTES) {
        setError(`Arquivo .zip excede o limite de 50 MB (${formatBytesCompact(file.size)}).`);
        return;
      }
      setSelectedFile(file);
      try {
        const inspected = await inspectParadiddleZip(file);
        setZipInspection(inspected);
        setSelectedZipRlrr(inspected.rlrrFiles[0]?.path || '');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Pacote .zip do Paradiddle inválido.');
      }
    } else {
      if (file.size > 5 * 1024 * 1024) {
        setError('Arquivo .rlrr excede o limite máximo de 5 MB.');
        return;
      }
      setSelectedFile(file);
    }
  };

  const handleAudioSubmit = async () => {
    if (!selectedFile) return;
    if (selectedFile.size > MAX_STORAGE_AUDIO_BYTES) {
      setError('O arquivo de áudio excede o limite máximo de 20 MB.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setJob(null);

    // Client-side max duration guard (12 minutes)
    const durCheck = await readAudioDurationSec(selectedFile);
    if (durCheck > MAX_SONG_DURATION_SEC) {
      setBusy(false);
      setError(
        `A música tem ${(durCheck / 60).toFixed(1)} min — o limite máximo é ${Math.round(MAX_SONG_DURATION_SEC / 60)} minutos.`,
      );
      return;
    }

    const options: TranscriptionOptions = {
      ...DEFAULT_TRANSCRIPTION_OPTIONS,
      model,
      quantize_subdivision: quantize,
      split_toms: splitToms,
      split_cymbals: splitCymbals,
      detect_open_hihat: detectOpenHH,
    };

    const runInBrowser = !backendOnline || useBrowserWhenBackendOnline;

    if (runInBrowser) {
      try {
        if (preferBrowserEngine === 'demucs_webgpu') {
          const result = await transcribeWithDemucsBrowser(
            selectedFile,
            title.slice(0, MAX_TEXT_LIMITS.title),
            artist.slice(0, MAX_TEXT_LIMITS.artist),
            options,
            (pct, msg, stage) => {
              setJob({
                job_id: 'browser-demucs-webgpu',
                status: pct >= 100 ? 'completed' : 'running',
                progress: pct,
                stage: stage || 'demucs-webgpu',
                message: msg,
                device: webgpuInfo.supported ? 'webgpu' : 'wasm',
              });
            },
          );
          if (result.fallbackNotice) {
            setNotice(result.fallbackNotice);
          }
          setDemucsCached(true);
          setBusy(false);
          onProjectLoaded(result.project);
          onClose();
        } else {
          const project = await transcribeAudioNeuralBrowser(
            selectedFile,
            title.slice(0, MAX_TEXT_LIMITS.title),
            artist.slice(0, MAX_TEXT_LIMITS.artist),
            options,
            (pct, msg) => {
              setJob({
                job_id: 'browser-onnx',
                status: pct >= 100 ? 'completed' : 'running',
                progress: pct,
                stage: 'adtof-onnx',
                message: msg,
                device: 'onnx-wasm',
              });
            },
          );
          setProjectMedia(project.project_id, {
            songBlob: selectedFile,
            songFileName: selectedFile.name,
          });
          project.stems = {
            ...project.stems,
            songFileName: selectedFile.name,
          };
          setBusy(false);
          onProjectLoaded(project);
          onClose();
        }
      } catch (err) {
        setBusy(false);
        setError(err instanceof Error ? err.message : 'Erro ao processar áudio no navegador.');
      }
      return;
    }

    // Local Python Backend (Demucs + ADTOF)
    const form = new FormData();
    form.append('file', selectedFile);
    form.append('title', title.slice(0, MAX_TEXT_LIMITS.title));
    form.append('artist', artist.slice(0, MAX_TEXT_LIMITS.artist));
    form.append('options_json', JSON.stringify(options));

    try {
      const res = await fetch(apiUrl('/api/upload/audio'), { method: 'POST', body: form });
      if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
      const initialJob: JobStatus = await res.json();
      setJob(initialJob);

      let missCount = 0;
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(async () => {
        try {
          const jr = await fetch(apiUrl(`/api/jobs/${initialJob.job_id}`));
          if (!jr.ok) {
            missCount++;
            if (missCount > 5) {
              if (pollRef.current) window.clearInterval(pollRef.current);
              setBusy(false);
              setError('Conexão perdida com o processamento. Verifique a Biblioteca.');
            }
            return;
          }
          missCount = 0;
          const st: JobStatus = await jr.json();
          setJob(st);
          if (st.status === 'completed' && st.project_id) {
            if (pollRef.current) window.clearInterval(pollRef.current);
            const pr = await fetch(apiUrl(`/api/projects/${st.project_id}`));
            if (pr.ok) {
              const project: ProjectData = await pr.json();
              if (project.stems) {
                project.stems = {
                  ...project.stems,
                  song: project.stems.song ? apiUrl(project.stems.song) : null,
                  drums: project.stems.drums ? apiUrl(project.stems.drums) : null,
                  preview: project.stems.preview ? apiUrl(project.stems.preview) : null,
                  original: project.stems.original ? apiUrl(project.stems.original) : null,
                  songFileName: project.stems.song ? 'song.ogg' : undefined,
                  drumsFileName: project.stems.drums ? 'drums.ogg' : undefined,
                };
              }
              setBusy(false);
              onProjectLoaded(project);
              onClose();
            }
          } else if (st.status === 'failed') {
            if (pollRef.current) window.clearInterval(pollRef.current);
            setBusy(false);
            setError(st.error || st.message || 'Erro no processamento.');
          }
        } catch {
          missCount++;
        }
      }, 650);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Falha ao enviar áudio.');
    }
  };

  const handleRecordSubmit = async () => {
    setBusy(true);
    setError(null);
    try {
      const proj = await createLiveRecordingProject({
        title: title.trim() || 'Minha Gravação',
        artist: artist.trim() || 'Baterista',
        bpm: recBpm,
        lengthSec: recLengthSec,
        backingFile: recBackingFile,
      });
      setBusy(false);
      onProjectLoaded(proj, undefined, {
        armRecord: true,
        enableMetronome: recAutoStartMetronome,
      });
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Não foi possível iniciar a sessão de gravação.');
    }
  };

  const handleMidiSubmit = async () => {
    if (!selectedFile) return;
    setBusy(true);
    setError(null);
    try {
      const buf = await selectedFile.arrayBuffer();
      const tracks = inspectMidiTracksClient(buf);
      const project = parseMidiClient(
        buf,
        title.trim().slice(0, MAX_TEXT_LIMITS.title) || selectedFile.name.replace(/\.[^.]+$/, ''),
        selectedMidiTrack,
        artist.trim().slice(0, MAX_TEXT_LIMITS.artist) || undefined,
      );
      if (project.events.length === 0) {
        throw new Error('Nenhuma nota de bateria GM encontrada nessa trilha MIDI. Selecione outra trilha.');
      }

      const mediaPatch: Parameters<typeof setProjectMedia>[1] = {
        midiBlob: selectedFile,
        midiFileName: selectedFile.name,
      };
      project.stems = {
        ...project.stems,
        midi: URL.createObjectURL(selectedFile),
        midiFileName: selectedFile.name,
      };

      // Optional paired backing track (MP3/WAV/OGG)
      if (midiBackingFile) {
        if (midiBackingFile.size > MAX_STORAGE_AUDIO_BYTES) {
          throw new Error('O áudio de acompanhamento excede o limite de 20 MB.');
        }
        const dur = await readAudioDurationSec(midiBackingFile);
        if (dur > MAX_SONG_DURATION_SEC) {
          throw new Error(`O áudio excede o limite de ${Math.round(MAX_SONG_DURATION_SEC / 60)} minutos.`);
        }
        if (dur > 0) {
          project.metadata.length = Number(Math.max(project.metadata.length, dur).toFixed(3));
        }
        project.stems.song = URL.createObjectURL(midiBackingFile);
        project.stems.songFileName = midiBackingFile.name;
        mediaPatch.songBlob = midiBackingFile;
        mediaPatch.songFileName = midiBackingFile.name;
      }

      setProjectMedia(project.project_id, mediaPatch);
      setBusy(false);
      onProjectLoaded(project, tracks);
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Erro ao importar MIDI.');
    }
  };

  const handleZipOrRlrrSubmit = async () => {
    if (!selectedFile) return;
    setBusy(true);
    setError(null);
    try {
      if (selectedFile.name.toLowerCase().endsWith('.zip')) {
        const project = await loadParadiddleZipProject(
          selectedFile,
          selectedZipRlrr || undefined,
          (pct, msg) => {
            setJob({
              job_id: 'zip-import',
              status: pct >= 100 ? 'completed' : 'running',
              progress: pct,
              stage: 'zip',
              message: msg,
              device: 'browser',
            });
          },
        );
        setBusy(false);
        onProjectLoaded(project);
        onClose();
      } else {
        const text = await selectedFile.text();
        const project = parseRlrrClient(text, selectedFile.name.replace(/\.[^.]+$/, ''));
        setBusy(false);
        onProjectLoaded(project);
        onClose();
      }
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Erro ao abrir pacote do Paradiddle.');
    }
  };

  const handleOpenSaved = async (projectId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(apiUrl(`/api/projects/${projectId}`));
      if (!res.ok) throw new Error('Projeto não encontrado');
      const project: ProjectData = await res.json();
      if (project.stems) {
        project.stems = {
          ...project.stems,
          song: project.stems.song ? apiUrl(project.stems.song) : null,
          drums: project.stems.drums ? apiUrl(project.stems.drums) : null,
          preview: project.stems.preview ? apiUrl(project.stems.preview) : null,
          original: project.stems.original ? apiUrl(project.stems.original) : null,
          songFileName: project.stems.song ? 'song.ogg' : undefined,
          drumsFileName: project.stems.drums ? 'drums.ogg' : undefined,
        };
      }
      setBusy(false);
      onProjectLoaded(project);
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Erro ao abrir projeto.');
    }
  };

  const handleDeleteSaved = async (projectId: string) => {
    await fetch(apiUrl(`/api/projects/${projectId}`), { method: 'DELETE' });
    void refreshLibrary();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Criar ou Importar Música</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              {backendOnline ? (
                <>
                  Servidor IA local conectado ({backendDevice.toUpperCase()}) + Demucs FT no navegador disponível
                </>
              ) : webgpuInfo.supported ? (
                <>
                  IA 100% no navegador:{' '}
                  <span className="text-emerald-400 font-medium">Demucs FT (WebGPU)</span> + ADTOF Neural · zero backend necessário
                </>
              ) : (
                <>
                  IA 100% no navegador: <span className="text-emerald-400 font-medium">ADTOF Neural (ONNX)</span> · WebGPU indisponível neste navegador
                </>
              )}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-35"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Clean Underline Tabs */}
        <div className="flex border-b border-white/[0.07] px-4 gap-4 overflow-x-auto shrink-0">
          {(
            [
              ['audio', 'Áudio (IA)', FileAudio],
              ['record', 'Gravar Bateria', Mic],
              ['midi', 'MIDI (.mid)', FileMusic],
              ['zip', 'ZIP / .rlrr', FileArchive],
              ['library', `Biblioteca (${savedProjects.length})`, FolderOpen],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => {
                if (busy) return;
                setTab(id);
                resetTabFiles();
              }}
              className={`flex items-center gap-1.5 py-2.5 text-xs font-medium border-b-2 transition whitespace-nowrap shrink-0 ${
                tab === id
                  ? 'border-[#ff4d2e] text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* TAB 1: AUDIO -> AI DRUM SEPARATION + TRANSCRIPTION */}
          {tab === 'audio' && (
            <>
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleAudioFileChange(f);
                }}
                className={`flex flex-col items-center justify-center border border-dashed rounded-lg p-6 cursor-pointer transition ${
                  selectedFile
                    ? 'border-white/30 bg-white/[0.04]'
                    : 'border-white/[0.14] hover:border-white/30 bg-[#09090b]'
                }`}
              >
                <input
                  type="file"
                  accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,audio/*"
                  className="hidden"
                  onChange={(e) => handleAudioFileChange(e.target.files?.[0] || null)}
                />
                {selectedFile ? (
                  <>
                    <Check className="w-6 h-6 text-emerald-400 mb-1.5" />
                    <span className="text-xs font-semibold text-zinc-100 break-all text-center">
                      {selectedFile.name}
                    </span>
                    <span className="text-[11px] font-mono text-zinc-500 mt-0.5">
                      {formatBytesCompact(selectedFile.size)} · máx. 20 MB / 12 min
                    </span>
                  </>
                ) : (
                  <>
                    <Upload className="w-6 h-6 text-zinc-400 mb-2" />
                    <span className="text-xs font-medium text-zinc-200">
                      Arraste um MP3, WAV, FLAC, OGG ou M4A
                    </span>
                    <span className="text-[11px] text-zinc-500 mt-1">
                      Separa a bateria e gera as notas + partitura automaticamente (até 20 MB · 12 min)
                    </span>
                  </>
                )}
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    <span>Título</span>
                    <span className="font-mono">{title.length}/{MAX_TEXT_LIMITS.title}</span>
                  </label>
                  <input
                    maxLength={MAX_TEXT_LIMITS.title}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Nome da música"
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    <span>Artista</span>
                    <span className="font-mono">{artist.length}/{MAX_TEXT_LIMITS.artist}</span>
                  </label>
                  <input
                    maxLength={MAX_TEXT_LIMITS.artist}
                    value={artist}
                    onChange={(e) => setArtist(e.target.value)}
                    placeholder="Banda / Artista"
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                    <span>Motor de IA</span>
                    <HelpTooltip
                      title="Motor de separação e transcrição"
                      text="Demucs FT (WebGPU) isola a bateria diretamente na GPU do seu navegador gerando stems separados (drums.ogg + song.ogg) e alimenta o ADTOF com áudio muito mais limpo. Na 1ª vez baixa ~86 MB e salva em cache permanente. ADTOF (Rápido) transcreve direto sem separar stems."
                    />
                  </label>

                  {backendOnline ? (
                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setUseBrowserWhenBackendOnline(false);
                          setModel('htdemucs_ft');
                        }}
                        className={`px-2 py-1.5 rounded-md text-left border text-[11px] transition ${
                          !useBrowserWhenBackendOnline && model === 'htdemucs_ft'
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400'
                        }`}
                      >
                        Demucs FT
                        <div className="text-[9px] opacity-70 font-normal">Local</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUseBrowserWhenBackendOnline(true);
                          setPreferBrowserEngine('demucs_webgpu');
                        }}
                        className={`px-2 py-1.5 rounded-md text-left border text-[11px] transition ${
                          useBrowserWhenBackendOnline && preferBrowserEngine === 'demucs_webgpu'
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400'
                        }`}
                      >
                        Demucs FT
                        <div className="text-[9px] opacity-70 font-normal">WebGPU</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUseBrowserWhenBackendOnline(true);
                          setPreferBrowserEngine('adtof_fast');
                        }}
                        className={`px-2 py-1.5 rounded-md text-left border text-[11px] transition ${
                          useBrowserWhenBackendOnline && preferBrowserEngine === 'adtof_fast'
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400'
                        }`}
                      >
                        ADTOF
                        <div className="text-[9px] opacity-70 font-normal">Rápido</div>
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreferBrowserEngine('demucs_webgpu')}
                        className={`px-2.5 py-2 rounded-md text-left border text-[11px] transition ${
                          preferBrowserEngine === 'demucs_webgpu'
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.07] text-zinc-300 hover:border-white/20'
                        }`}
                      >
                        <div className="flex items-center gap-1">
                          <Cpu className="w-3 h-3 shrink-0" />
                          <span>Demucs FT</span>
                        </div>
                        <div className="text-[9.5px] opacity-75 font-normal mt-0.5">
                          {webgpuInfo.supported
                            ? demucsCached
                              ? 'WebGPU · Em cache'
                              : `WebGPU · ~${DEMUCS_DRUMS_MODEL_APPROX_MB} MB`
                            : 'Sem WebGPU (fallback)'}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreferBrowserEngine('adtof_fast')}
                        className={`px-2.5 py-2 rounded-md text-left border text-[11px] transition ${
                          preferBrowserEngine === 'adtof_fast'
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.07] text-zinc-300 hover:border-white/20'
                        }`}
                      >
                        <div className="flex items-center gap-1">
                          <Zap className="w-3 h-3 shrink-0" />
                          <span>ADTOF Rápido</span>
                        </div>
                        <div className="text-[9.5px] opacity-75 font-normal mt-0.5">
                          Leve · Sem stems
                        </div>
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <label className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                    <span>Quantização</span>
                    <HelpTooltip
                      title="O que é Quantização?"
                      text='Alinha as batidas detectadas à grade do compasso/BPM. "Livre" mantém o timing humano original do baterista (recomendado para rock e ao vivo). "1/8" ou "1/16" puxa as notas para colcheias ou semicolcheias exatas.'
                    />
                  </label>
                  <div className="grid grid-cols-3 gap-1">
                    {([0, 8, 16] as const).map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setQuantize(q)}
                        className={`py-2 rounded-md text-[11px] font-mono border transition ${
                          quantize === q
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400'
                        }`}
                      >
                        {q === 0 ? 'Livre' : `1/${q}`}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {!backendOnline && preferBrowserEngine === 'demucs_webgpu' && webgpuInfo.checked && !webgpuInfo.supported && (
                <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-3 py-2 flex items-start gap-2 text-[11px] text-amber-200/90">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    WebGPU não detectado neste navegador (use Chrome/Edge atualizado para aceleração GPU). Se continuar, o Demucs tentará via WASM ou fará fallback automático para o ADTOF Rápido.
                  </span>
                </div>
              )}

              <div className="flex flex-wrap gap-4 text-[11px] text-zinc-400 pt-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={splitToms} onChange={(e) => setSplitToms(e.target.checked)} />
                  <span>3 Tons por Pitch</span>
                  <HelpTooltip
                    title="Separar 3 Tons por Pitch"
                    text="Usa a altura (frequência) de cada batida nos tons para distinguir automaticamente Tom 1 (agudo), Tom 2 (médio) e Surdo (grave)."
                  />
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={splitCymbals} onChange={(e) => setSplitCymbals(e.target.checked)} />
                  <span>Crash vs Ride</span>
                  <HelpTooltip
                    title="Separar Crash vs Ride"
                    text="Diferencia pratos de ataque (Crash) de pratos de condução (Ride) analisando o brilho e a sustentação do som."
                  />
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={detectOpenHH} onChange={(e) => setDetectOpenHH(e.target.checked)} />
                  <span>Chimbal Aberto</span>
                  <HelpTooltip
                    title="Detectar Chimbal Aberto"
                    text="Identifica batidas mais longas do chimbal aberto, separando do chimbal fechado."
                  />
                </label>
              </div>

              {job && (
                <div className="rounded-lg bg-[#09090b] border border-white/[0.09] p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="flex items-center gap-2 text-zinc-200 min-w-0 truncate">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff4d2e] shrink-0" />
                      <span className="truncate">{job.message || 'Processando...'}</span>
                    </span>
                    <span className="font-mono tabular-nums text-zinc-300 shrink-0">{Math.round(job.progress)}%</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-[#ff4d2e] transition-all duration-200"
                      style={{ width: `${Math.max(4, job.progress)}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.06]">
                <button
                  onClick={onClose}
                  disabled={busy}
                  className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleAudioSubmit}
                  disabled={!selectedFile || busy}
                  className="flex items-center gap-2 px-4 py-1.5 rounded-md text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 disabled:opacity-35 transition"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {busy ? 'Processando...' : 'Separar & Gerar Notas'}
                </button>
              </div>
            </>
          )}

          {/* TAB 2: LIVE SELF-RECORDING (KEYBOARD / PADS / ELECTRONIC MIDI DRUMS) */}
          {tab === 'record' && (
            <div className="space-y-4">
              <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
                    <Mic className="w-4 h-4 text-[#ff4d2e]" />
                    Grave sua própria bateria ao vivo no Studio 3D
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                      midiDevices.length > 0
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : 'bg-[#18181c] border-white/[0.08] text-zinc-400'
                    }`}
                  >
                    {midiDevices.length > 0
                      ? `MIDI: ${midiDevices[0]}`
                      : 'Teclado · Pads · MIDI USB'}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  Toque livremente com o metrônomo ou grave por cima de um MP3/WAV/OGG usando o{' '}
                  <b className="text-zinc-200">teclado</b>, os <b className="text-zinc-200">pads na tela</b> ou uma{' '}
                  <b className="text-zinc-200">bateria eletrônica MIDI</b> conectada ao computador.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    <span>Título *</span>
                    <span className="font-mono">{title.length}/{MAX_TEXT_LIMITS.title}</span>
                  </label>
                  <input
                    maxLength={MAX_TEXT_LIMITS.title}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Ex: Meu Groove Rock"
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    <span>Artista / Banda</span>
                    <span className="font-mono">{artist.length}/{MAX_TEXT_LIMITS.artist}</span>
                  </label>
                  <input
                    maxLength={MAX_TEXT_LIMITS.artist}
                    value={artist}
                    onChange={(e) => setArtist(e.target.value)}
                    placeholder="Seu nome ou banda"
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    BPM do Metrônomo
                  </label>
                  <input
                    type="number"
                    min={40}
                    max={260}
                    value={recBpm}
                    onChange={(e) => setRecBpm(Math.max(40, Math.min(260, Number(e.target.value) || 120)))}
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs font-mono text-zinc-100 focus:border-white/30 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    Duração inicial (segundos)
                  </label>
                  <input
                    type="number"
                    min={12}
                    max={MAX_SONG_DURATION_SEC}
                    disabled={Boolean(recBackingFile)}
                    value={recLengthSec}
                    onChange={(e) => setRecLengthSec(Math.max(12, Math.min(MAX_SONG_DURATION_SEC, Number(e.target.value) || 60)))}
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs font-mono text-zinc-100 focus:border-white/30 focus:outline-none disabled:opacity-45"
                  />
                </div>
              </div>

              {/* Optional backing audio */}
              <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-200">
                    Áudio de fundo (opcional)
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {recBackingFile
                      ? `${recBackingFile.name} (${formatBytesCompact(recBackingFile.size)})`
                      : 'Suba um MP3/WAV/OGG para gravar a bateria tocando junto (máx. 20 MB)'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <label className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-[11px] text-zinc-200 cursor-pointer transition">
                    <input
                      type="file"
                      accept=".mp3,.wav,.ogg,.m4a,audio/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        if (f && f.size > MAX_STORAGE_AUDIO_BYTES) {
                          setError('O áudio de fundo excede o limite de 20 MB.');
                          return;
                        }
                        setError(null);
                        setRecBackingFile(f);
                        if (f && !title.trim()) applyFilenameMetadata(f);
                      }}
                    />
                    {recBackingFile ? 'Trocar áudio' : 'Escolher MP3/OGG'}
                  </label>
                  {recBackingFile && (
                    <button
                      type="button"
                      onClick={() => setRecBackingFile(null)}
                      className="p-1.5 rounded text-zinc-500 hover:text-rose-400"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={recAutoStartMetronome}
                  onChange={(e) => setRecAutoStartMetronome(e.target.checked)}
                />
                Ligar metrônomo automaticamente com contagem regressiva (1 · 2 · 3 · 4)
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.06]">
                <button
                  onClick={onClose}
                  disabled={busy}
                  className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleRecordSubmit}
                  disabled={busy}
                  className="flex items-center gap-2 px-4 py-1.5 rounded-md text-xs font-semibold bg-[#ff4d2e] hover:bg-[#ff5e42] text-white disabled:opacity-35 transition"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mic className="w-3.5 h-3.5" />}
                  Abrir Estúdio para Gravar
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: IMPORT MIDI (.mid) + OPTIONAL BACKING AUDIO */}
          {tab === 'midi' && (
            <div className="space-y-4">
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleMidiFileChange(f);
                }}
                className={`flex flex-col items-center justify-center border border-dashed rounded-lg p-6 cursor-pointer transition ${
                  selectedFile
                    ? 'border-white/30 bg-white/[0.04]'
                    : 'border-white/[0.14] hover:border-white/30 bg-[#09090b]'
                }`}
              >
                <input
                  type="file"
                  accept=".mid,.midi"
                  className="hidden"
                  onChange={(e) => void handleMidiFileChange(e.target.files?.[0] || null)}
                />
                <FileMusic className="w-7 h-7 text-zinc-400 mb-2" />
                <span className="text-xs font-medium text-zinc-200 break-all text-center">
                  {selectedFile ? selectedFile.name : 'Arraste ou escolha um arquivo MIDI (.mid)'}
                </span>
                <span className="text-[11px] text-zinc-500 mt-1">
                  Suporte a Canal 10 GM, Guitar Pro, Clone Hero e baterias eletrônicas (máx. 1 MB)
                </span>
              </label>

              {midiTracksPreview.length > 0 && (
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    Trilha de Bateria no MIDI ({midiTracksPreview.length} trilhas detectadas)
                  </label>
                  <select
                    value={selectedMidiTrack ?? ''}
                    onChange={(e) => setSelectedMidiTrack(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                  >
                    {midiTracksPreview.map((tr) => (
                      <option key={tr.index} value={tr.index}>
                        {tr.name} — {tr.drum_notes} notas de bateria
                        {tr.is_channel_10 ? ' (Canal 10)' : ''} ({tr.total_notes} total)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    Título
                  </label>
                  <input
                    maxLength={MAX_TEXT_LIMITS.title}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Nome da música"
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    Artista
                  </label>
                  <input
                    maxLength={MAX_TEXT_LIMITS.artist}
                    value={artist}
                    onChange={(e) => setArtist(e.target.value)}
                    placeholder="Banda / Artista"
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                  />
                </div>
              </div>

              {/* Optional MP3/OGG backing audio paired with MIDI */}
              <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-200">
                    Áudio da música (opcional)
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {midiBackingFile
                      ? `${midiBackingFile.name} (${formatBytesCompact(midiBackingFile.size)})`
                      : 'Anexe o MP3/WAV/OGG da faixa para tocar junto com o MIDI no Studio e no Quest'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <label className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-[11px] text-zinc-200 cursor-pointer transition">
                    <input
                      type="file"
                      accept=".mp3,.wav,.ogg,.m4a,audio/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        if (f && f.size > MAX_STORAGE_AUDIO_BYTES) {
                          setError('O áudio excede o limite de 20 MB.');
                          return;
                        }
                        setError(null);
                        setMidiBackingFile(f);
                      }}
                    />
                    {midiBackingFile ? 'Trocar áudio' : 'Anexar MP3/OGG'}
                  </label>
                  {midiBackingFile && (
                    <button
                      type="button"
                      onClick={() => setMidiBackingFile(null)}
                      className="p-1.5 rounded text-zinc-500 hover:text-rose-400"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.06]">
                <button
                  onClick={onClose}
                  disabled={busy}
                  className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleMidiSubmit}
                  disabled={!selectedFile || busy}
                  className="flex items-center gap-2 px-4 py-1.5 rounded-md text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 disabled:opacity-35"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Importar MIDI
                </button>
              </div>
            </div>
          )}

          {/* TAB 4: IMPORT PARADIDDLE .ZIP PACKAGE OR SINGLE .RLRR */}
          {tab === 'zip' && (
            <div className="space-y-4">
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleZipOrRlrrChange(f);
                }}
                className={`flex flex-col items-center justify-center border border-dashed rounded-lg p-7 cursor-pointer transition ${
                  selectedFile
                    ? 'border-white/30 bg-white/[0.04]'
                    : 'border-white/[0.14] hover:border-white/30 bg-[#09090b]'
                }`}
              >
                <input
                  type="file"
                  accept=".zip,.rlrr,.json"
                  className="hidden"
                  onChange={(e) => void handleZipOrRlrrChange(e.target.files?.[0] || null)}
                />
                <FileArchive className="w-7 h-7 text-zinc-400 mb-2" />
                <span className="text-xs font-medium text-zinc-200 break-all text-center">
                  {selectedFile
                    ? selectedFile.name
                    : 'Arraste um .zip de música do Paradiddle (ou arquivo .rlrr)'}
                </span>
                <span className="text-[11px] text-zinc-500 mt-1 text-center">
                  Importa automaticamente os .rlrr, stems OGG/MP3, capa e MIDI direto no navegador (máx. 50 MB)
                </span>
              </label>

              {zipInspection && (
                <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/25 text-emerald-300 font-mono">
                      {zipInspection.rlrrFiles.length}{' '}
                      {zipInspection.rlrrFiles.length === 1 ? 'partitura .rlrr' : 'partituras .rlrr'}
                    </span>
                    {zipInspection.audioFiles.length > 0 && (
                      <span className="px-2 py-0.5 rounded bg-[#18181c] border border-white/[0.08] text-zinc-300 font-mono">
                        {zipInspection.audioFiles.length} áudio(s)
                      </span>
                    )}
                    {zipInspection.coverFile && (
                      <span className="px-2 py-0.5 rounded bg-[#18181c] border border-white/[0.08] text-zinc-300 font-mono">
                        Capa detectada
                      </span>
                    )}
                    {zipInspection.midiFile && (
                      <span className="px-2 py-0.5 rounded bg-[#18181c] border border-white/[0.08] text-zinc-300 font-mono">
                        MIDI incluído
                      </span>
                    )}
                  </div>

                  {zipInspection.rlrrFiles.length > 1 && (
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                        Escolha qual dificuldade .rlrr carregar no editor
                      </label>
                      <select
                        value={selectedZipRlrr}
                        onChange={(e) => setSelectedZipRlrr(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-md bg-[#111114] border border-white/[0.09] text-xs text-zinc-100 focus:outline-none"
                      >
                        {zipInspection.rlrrFiles.map((rf) => (
                          <option key={rf.path} value={rf.path}>
                            {rf.difficultyLabel} — {rf.fileName} ({formatBytesCompact(rf.uncompressedSize)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {job && (
                <div className="rounded-lg bg-[#09090b] border border-white/[0.09] p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 text-zinc-200">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff4d2e]" />
                      {job.message}
                    </span>
                    <span className="font-mono text-zinc-300">{Math.round(job.progress)}%</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-[#ff4d2e] transition-all duration-200"
                      style={{ width: `${Math.max(4, job.progress)}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.06]">
                <button
                  onClick={onClose}
                  disabled={busy}
                  className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleZipOrRlrrSubmit}
                  disabled={!selectedFile || busy}
                  className="flex items-center gap-2 px-4 py-1.5 rounded-md text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 disabled:opacity-35"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {selectedFile?.name.toLowerCase().endsWith('.zip') ? 'Importar Pacote .zip' : 'Abrir .rlrr'}
                </button>
              </div>
            </div>
          )}

          {/* TAB 5: LIBRARY & DEMO GROOVES */}
          {tab === 'library' && (
            <div className="space-y-4">
              {savedProjects.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                    Processados Localmente
                  </div>
                  {savedProjects.map((p) => (
                    <div
                      key={p.project_id}
                      className="flex items-center justify-between px-3 py-2.5 rounded-lg bg-[#09090b] border border-white/[0.07] hover:border-white/[0.16] transition"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-100 truncate">{p.title}</div>
                        <div className="text-[11px] text-zinc-500 flex items-center gap-2 mt-0.5 font-mono">
                          <span>{Math.round(p.bpm)} BPM</span>
                          <span>·</span>
                          <span>{p.note_count} notas</span>
                          {p.has_stems && <span className="text-zinc-300">· Stems OGG</span>}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => handleOpenSaved(p.project_id)}
                          className="px-3 py-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold"
                        >
                          Abrir
                        </button>
                        <button
                          onClick={() => handleDeleteSaved(p.project_id)}
                          className="p-1.5 rounded text-zinc-500 hover:text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Grooves Demo
                </div>
                {DEMO_PROJECTS.map((demo) => (
                  <button
                    key={demo.project_id}
                    onClick={() => {
                      onProjectLoaded(structuredClone(demo));
                      onClose();
                    }}
                    className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg bg-[#09090b] hover:bg-[#18181c] border border-white/[0.06] text-left transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Disc3 className="w-4 h-4 text-zinc-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-200 truncate">{demo.metadata.title}</div>
                        <div className="text-[11px] text-zinc-500 truncate">{demo.metadata.artist}</div>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono text-zinc-400 shrink-0 ml-2">
                      {demo.metadata.bpm} BPM
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {notice && (
            <div className="rounded-md bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs text-amber-200">
              {notice}
            </div>
          )}

          {error && (
            <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
