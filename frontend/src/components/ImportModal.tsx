import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Disc3,
  FileAudio,
  FileJson,
  FileMusic,
  FolderOpen,
  Loader2,
  Trash2,
  Upload,
  X,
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
  parseMidiClient,
  parseRlrrClient,
} from '../utils/browserEngine';
import { transcribeAudioNeuralBrowser } from '../utils/adtofBrowserAI';
import { apiUrl } from '../utils/apiBase';
import { setProjectMedia } from '../utils/localMediaStore';

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onProjectLoaded: (project: ProjectData, midiTracks?: MidiTrackInfo[]) => void;
  backendOnline: boolean;
  backendDevice: string;
}

type ImportTab = 'audio' | 'midi' | 'rlrr' | 'library';

export const ImportModal: React.FC<ImportModalProps> = ({
  isOpen,
  onClose,
  onProjectLoaded,
  backendOnline,
  backendDevice,
}) => {
  const [tab, setTab] = useState<ImportTab>('audio');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [model, setModel] = useState<'htdemucs' | 'htdemucs_ft'>('htdemucs_ft');
  const [preferBrowserNeural, setPreferBrowserNeural] = useState(false);
  const [quantize, setQuantize] = useState<0 | 8 | 16>(0);
  const [splitToms, setSplitToms] = useState(true);
  const [splitCymbals, setSplitCymbals] = useState(true);
  const [detectOpenHH, setDetectOpenHH] = useState(true);

  const [job, setJob] = useState<JobStatus | null>(null);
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
    if (isOpen) {
      void refreshLibrary();
      setError(null);
    }
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleFileChange = (file: File | null) => {
    setSelectedFile(file);
    setError(null);
    if (file) {
      const base = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      if (base.includes(' - ')) {
        const [a, t] = base.split(' - ', 2);
        setArtist(a.trim());
        setTitle(t.trim());
      } else {
        setTitle(base.trim());
      }
    }
  };

  const handleAudioSubmit = async () => {
    if (!selectedFile) return;
    setBusy(true);
    setError(null);
    setJob(null);

    const options: TranscriptionOptions = {
      ...DEFAULT_TRANSCRIPTION_OPTIONS,
      model,
      quantize_subdivision: quantize,
      split_toms: splitToms,
      split_cymbals: splitCymbals,
      detect_open_hihat: detectOpenHH,
    };

    // Real in-browser ADTOF Frame_RNN Neural Network (ONNX WebAssembly — works 100% on GitHub Pages!)
    if (!backendOnline || preferBrowserNeural) {
      try {
        const project = await transcribeAudioNeuralBrowser(selectedFile, title, artist, options, (pct, msg) => {
          setJob({
            job_id: 'browser-onnx',
            status: pct >= 100 ? 'completed' : 'running',
            progress: pct,
            stage: 'adtof-onnx',
            message: msg,
            device: 'onnx-wasm',
          });
        });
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
      } catch (err) {
        setBusy(false);
        setError(err instanceof Error ? err.message : 'Erro ao rodar IA neural ADTOF no navegador.');
      }
      return;
    }

    const form = new FormData();
    form.append('file', selectedFile);
    form.append('title', title);
    form.append('artist', artist);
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

  const handleMidiSubmit = async () => {
    if (!selectedFile) return;
    setBusy(true);
    setError(null);
    if (!backendOnline) {
      try {
        const buf = await selectedFile.arrayBuffer();
        const project = parseMidiClient(buf, selectedFile.name.replace(/\.[^.]+$/, ''));
        setProjectMedia(project.project_id, {
          midiBlob: selectedFile,
          midiFileName: selectedFile.name,
        });
        project.stems = {
          ...project.stems,
          midi: URL.createObjectURL(selectedFile),
          midiFileName: selectedFile.name,
        };
        setBusy(false);
        onProjectLoaded(project);
        onClose();
      } catch (err) {
        setBusy(false);
        setError(err instanceof Error ? err.message : 'Erro ao ler MIDI no navegador.');
      }
      return;
    }
    const form = new FormData();
    form.append('file', selectedFile);
    try {
      const res = await fetch(apiUrl('/api/upload/midi'), { method: 'POST', body: form });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      setProjectMedia(data.project.project_id, {
        midiBlob: selectedFile,
        midiFileName: selectedFile.name,
      });
      data.project.stems = {
        ...(data.project.stems || {}),
        midi: URL.createObjectURL(selectedFile),
        midiFileName: selectedFile.name,
      };
      setBusy(false);
      onProjectLoaded(data.project, data.tracks);
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Erro ao importar MIDI.');
    }
  };

  const handleRlrrSubmit = async () => {
    if (!selectedFile) return;
    setBusy(true);
    setError(null);
    if (!backendOnline) {
      try {
        const text = await selectedFile.text();
        const project = parseRlrrClient(text, selectedFile.name.replace(/\.[^.]+$/, ''));
        setBusy(false);
        onProjectLoaded(project);
        onClose();
      } catch (err) {
        setBusy(false);
        setError(err instanceof Error ? err.message : 'Erro ao ler .rlrr no navegador.');
      }
      return;
    }
    const form = new FormData();
    form.append('file', selectedFile);
    try {
      const res = await fetch(apiUrl('/api/upload/rlrr'), { method: 'POST', body: form });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      setBusy(false);
      onProjectLoaded(data.project);
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Erro ao importar .rlrr.');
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
      <div className="w-full max-w-xl bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Importar Áudio ou Chart</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              {backendOnline ? (
                <>
                  IA Completa: Demucs + ADTOF local ·{' '}
                  <span className="font-mono uppercase text-emerald-400">{backendDevice}</span>
                </>
              ) : (
                <>
                  IA Neural no Navegador: <span className="text-emerald-400 font-medium">ADTOF Frame_RNN (ONNX)</span> · Rode ./start.sh local para separar stems Demucs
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
        <div className="flex border-b border-white/[0.07] px-5 gap-5">
          {(
            [
              ['audio', 'Áudio (MP3/WAV)', FileAudio],
              ['midi', 'MIDI', FileMusic],
              ['rlrr', '.rlrr', FileJson],
              ['library', `Biblioteca (${savedProjects.length})`, FolderOpen],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => {
                if (busy) return;
                setTab(id);
                setSelectedFile(null);
                setError(null);
              }}
              className={`flex items-center gap-1.5 py-2.5 text-xs font-medium border-b-2 transition ${
                tab === id
                  ? 'border-zinc-100 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {tab === 'audio' && (
            <>
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleFileChange(f);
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
                  onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                />
                {selectedFile ? (
                  <>
                    <Check className="w-6 h-6 text-emerald-400 mb-1.5" />
                    <span className="text-xs font-semibold text-zinc-100">{selectedFile.name}</span>
                    <span className="text-[11px] font-mono text-zinc-500 mt-0.5">
                      {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
                    </span>
                  </>
                ) : (
                  <>
                    <Upload className="w-6 h-6 text-zinc-400 mb-2" />
                    <span className="text-xs font-medium text-zinc-200">
                      Arraste um MP3, WAV, FLAC, OGG ou M4A
                    </span>
                    <span className="text-[11px] text-zinc-500 mt-1">
                      Separa bateria + gera notas automaticamente
                    </span>
                  </>
                )}
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    Título
                  </label>
                  <input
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
                    value={artist}
                    onChange={(e) => setArtist(e.target.value)}
                    placeholder="Banda / Artista"
                    className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.08] text-xs text-zinc-100 focus:border-white/25 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                    <span>{backendOnline ? 'Motor de IA' : 'Rede Neural Ativa'}</span>
                    <HelpTooltip
                      title="Motor de separação e transcrição"
                      text={
                        backendOnline
                          ? 'Demucs FT (padrão) usa 4 modelos refinados para isolar a bateria com máxima precisão. Demucs é mais rápido. ADTOF roda direto no navegador sem separar stems.'
                          : 'ADTOF Frame_RNN analisa a música direto no seu navegador, focando apenas na bateria e ignorando guitarra e voz.'
                      }
                    />
                  </label>
                  {backendOnline ? (
                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setPreferBrowserNeural(false);
                          setModel('htdemucs_ft');
                        }}
                        className={`px-2 py-1.5 rounded-md text-left border text-[11px] transition ${
                          !preferBrowserNeural && model === 'htdemucs_ft'
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400'
                        }`}
                      >
                        Demucs FT
                        <div className="text-[9px] opacity-70 font-normal">Ultra</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPreferBrowserNeural(false);
                          setModel('htdemucs');
                        }}
                        className={`px-2 py-1.5 rounded-md text-left border text-[11px] transition ${
                          !preferBrowserNeural && model === 'htdemucs'
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400'
                        }`}
                      >
                        Demucs
                        <div className="text-[9px] opacity-70 font-normal">Stems</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreferBrowserNeural(true)}
                        className={`px-2 py-1.5 rounded-md text-left border text-[11px] transition ${
                          preferBrowserNeural
                            ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                            : 'bg-[#18181c] border-white/[0.06] text-zinc-400'
                        }`}
                      >
                        ADTOF
                        <div className="text-[9px] opacity-70 font-normal">Direto</div>
                      </button>
                    </div>
                  ) : (
                    <div className="px-2.5 py-1.5 rounded-md bg-[#09090b] border border-emerald-500/25 text-[11px]">
                      <div className="font-semibold text-zinc-100">ADTOF Frame_RNN (ONNX)</div>
                      <div className="text-[10px] text-zinc-500">
                        Rede neural real (ignora guitarra/voz)
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                    <span>Quantização</span>
                    <HelpTooltip
                      title="O que é Quantização?"
                      text='Alinha as batidas detectadas à grade do compasso/BPM. "Livre" mantém o timing humano original do baterista (recomendado para rock e ao vivo). "1/8" ou "1/16" puxa as notas para colcheias ou semicolcheias exatas (útil em eletrônica ou batidas muito mecânicas).'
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
                    text="Diferencia pratos de ataque (Crash) de pratos de condução (Ride) analisando o brilho e o tempo de sustentação do som."
                  />
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={detectOpenHH} onChange={(e) => setDetectOpenHH(e.target.checked)} />
                  <span>Chimbal Aberto</span>
                  <HelpTooltip
                    title="Detectar Chimbal Aberto"
                    text="Identifica batidas mais longas e chiadas do chimbal aberto, separando das batidas secas de chimbal fechado."
                  />
                </label>
              </div>

              {job && (
                <div className="rounded-lg bg-[#09090b] border border-white/[0.09] p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 text-zinc-200">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff4d2e]" />
                      {job.message || 'Processando...'}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-300">{Math.round(job.progress)}%</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-zinc-100 transition-all duration-300"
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

          {tab === 'midi' && (
            <div className="space-y-4">
              <label className="flex flex-col items-center justify-center border border-dashed border-white/[0.14] hover:border-white/30 rounded-lg p-8 cursor-pointer bg-[#09090b]">
                <input
                  type="file"
                  accept=".mid,.midi"
                  className="hidden"
                  onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                />
                <FileMusic className="w-7 h-7 text-zinc-400 mb-2" />
                <span className="text-xs font-medium text-zinc-200">
                  {selectedFile ? selectedFile.name : 'Escolher arquivo MIDI (.mid)'}
                </span>
                <span className="text-[11px] text-zinc-500 mt-1">
                  Suporte a Canal 10 GM e Rock Band / Clone Hero
                </span>
              </label>
              <div className="flex justify-end">
                <button
                  onClick={handleMidiSubmit}
                  disabled={!selectedFile || busy}
                  className="px-4 py-1.5 rounded-md text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 disabled:opacity-35"
                >
                  Importar MIDI
                </button>
              </div>
            </div>
          )}

          {tab === 'rlrr' && (
            <div className="space-y-4">
              <label className="flex flex-col items-center justify-center border border-dashed border-white/[0.14] hover:border-white/30 rounded-lg p-8 cursor-pointer bg-[#09090b]">
                <input
                  type="file"
                  accept=".rlrr,.json"
                  className="hidden"
                  onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                />
                <FileJson className="w-7 h-7 text-zinc-400 mb-2" />
                <span className="text-xs font-medium text-zinc-200">
                  {selectedFile ? selectedFile.name : 'Escolher mapa Paradiddle (.rlrr)'}
                </span>
              </label>
              <div className="flex justify-end">
                <button
                  onClick={handleRlrrSubmit}
                  disabled={!selectedFile || busy}
                  className="px-4 py-1.5 rounded-md text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 disabled:opacity-35"
                >
                  Abrir .rlrr
                </button>
              </div>
            </div>
          )}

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
