import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  FileMusic,
  Globe,
  ImagePlus,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { DifficultyName, DrumHit, ProjectData } from '../types/paradiddle';
import { User } from '../firebase/config';
import {
  compressCoverImage,
  extractFunctionError,
  fetchUserPublishQuota,
  generateCoverDataUrl,
  publishCommunitySong,
  SONG_GENRES,
  UserPublishQuota,
} from '../firebase/communityService';
import { parseMidiClient, parseRlrrClient } from '../utils/browserEngine';

interface PublishModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  project: ProjectData;
  activeDifficulty: DifficultyName;
  onRequireAuth: () => void;
  onPublished: (songId: string) => void;
}

export const PublishModal: React.FC<PublishModalProps> = ({
  isOpen,
  onClose,
  user,
  project,
  activeDifficulty,
  onRequireAuth,
  onPublished,
}) => {
  const [title, setTitle] = useState(project.metadata.title);
  const [artist, setArtist] = useState(project.metadata.artist);
  const [album, setAlbum] = useState('');
  const [genre, setGenre] = useState<string>('Rock');
  const [difficulty, setDifficulty] = useState<DifficultyName>(activeDifficulty);
  const [complexity, setComplexity] = useState<number>(project.metadata.complexity || 3);
  const [bpm, setBpm] = useState<number>(Math.round(project.metadata.bpm || 120));
  const [description, setDescription] = useState(project.metadata.description || '');
  const [youtubeUrl, setYoutubeUrl] = useState(project.metadata.youtube_url || '');
  const [youtubeOffsetMs, setYoutubeOffsetMs] = useState(project.metadata.youtube_offset_ms || 0);
  const [coverDataUrl, setCoverDataUrl] = useState<string>('');
  const [customEvents, setCustomEvents] = useState<DrumHit[] | null>(null);
  const [customChartLabel, setCustomChartLabel] = useState<string | null>(null);

  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publishedId, setPublishedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [quota, setQuota] = useState<UserPublishQuota | null>(null);
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  useEffect(() => {
    if (isOpen) {
      setTitle(project.metadata.title || '');
      setArtist(project.metadata.artist || '');
      setBpm(Math.round(project.metadata.bpm || 120));
      setComplexity(project.metadata.complexity || 3);
      setDifficulty(activeDifficulty);
      setDescription(project.metadata.description || '');
      setYoutubeUrl(project.metadata.youtube_url || '');
      setYoutubeOffsetMs(project.metadata.youtube_offset_ms || 0);
      setCustomEvents(null);
      setCustomChartLabel(null);
      setError(null);
      setPublishedId(null);
      setCopied(false);
      if (user) {
        void fetchUserPublishQuota().then((q) => {
          if (q) {
            setQuota(q);
            setCooldownSec(q.nextPublishInSec || 0);
          }
        });
      } else {
        setQuota(null);
        setCooldownSec(0);
      }
    }
  }, [isOpen, project, activeDifficulty, user]);

  useEffect(() => {
    if (!isOpen || cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, cooldownSec]);

  if (!isOpen) return null;

  const eventsToPublish = customEvents ?? project.events;
  const previewCover = coverDataUrl || generateCoverDataUrl(title || 'Untitled', artist || 'Artist', bpm);

  const handleCoverUpload = async (file: File | null) => {
    if (!file) return;
    setError(null);
    try {
      const compressed = await compressCoverImage(file, 400);
      setCoverDataUrl(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao processar capa.');
    }
  };

  const handleChartFileUpload = async (file: File | null) => {
    if (!file) return;
    setError(null);
    try {
      if (file.name.toLowerCase().endsWith('.mid') || file.name.toLowerCase().endsWith('.midi')) {
        const parsed = parseMidiClient(await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ''));
        setCustomEvents(parsed.events);
        setBpm(Math.round(parsed.metadata.bpm));
        setCustomChartLabel(`${file.name} (${parsed.events.length} notas)`);
      } else {
        const parsed = parseRlrrClient(await file.text(), file.name.replace(/\.[^.]+$/, ''));
        setCustomEvents(parsed.events);
        setBpm(Math.round(parsed.metadata.bpm));
        if (!title) setTitle(parsed.metadata.title);
        if (!artist || artist === 'Unknown Artist') setArtist(parsed.metadata.artist);
        setCustomChartLabel(`${file.name} (${parsed.events.length} notas)`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Arquivo de partitura inválido.');
    }
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!title.trim() || !artist.trim()) {
      setError('Informe o título e o artista da música.');
      return;
    }
    if (!eventsToPublish.length) {
      setError('A partitura está vazia. Crie ou importe notas antes de publicar.');
      return;
    }

    setPublishing(true);
    setError(null);
    try {
      const newId = await publishCommunitySong(user, {
        title: title.trim(),
        artist: artist.trim(),
        album: album.trim(),
        genre,
        description: description.trim(),
        coverDataUrl: previewCover,
        bpm: Number(bpm) || 120,
        duration: project.metadata.length || 0,
        difficulty,
        complexity,
        youtubeUrl: youtubeUrl.trim(),
        youtubeOffsetMs: Number(youtubeOffsetMs) || 0,
        calibrationOffsetMs: project.metadata.calibration_offset_ms || 0,
        events: eventsToPublish,
        bpmEvents: project.bpm_events,
      });
      setPublishedId(newId);
      onPublished(newId);
    } catch (err) {
      const parsed = extractFunctionError(err, 'Erro ao publicar no servidor.');
      setError(parsed.message);
      if (parsed.retryAfterSec > 0) {
        setCooldownSec(parsed.retryAfterSec);
      }
    } finally {
      setPublishing(false);
    }
  };

  const shareUrl = publishedId
    ? `${window.location.origin}${window.location.pathname}#/studio/${publishedId}`
    : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Publicar Música na Comunidade</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              Qualquer pessoa poderá tocar em tempo real no Studio 3D, editar e baixar para o Quest 3.
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]">
            <X className="w-4 h-4" />
          </button>
        </div>

        {publishedId ? (
          <div className="p-6 space-y-5 text-center">
            <div className="w-12 h-12 rounded-full bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center mx-auto">
              <Check className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-zinc-100">Publicada na Comunidade!</h3>
              <p className="text-xs text-zinc-400 mt-1">
                <b>{title}</b> ({artist}) já está disponível no catálogo do Paradiddle Studio.
              </p>
            </div>
            <div className="flex items-center gap-2 bg-[#09090b] border border-white/[0.08] rounded-lg p-2 max-w-lg mx-auto">
              <input
                readOnly
                value={shareUrl}
                className="flex-1 bg-transparent text-[11px] font-mono text-zinc-300 focus:outline-none px-1"
              />
              <button
                onClick={() => {
                  void navigator.clipboard.writeText(shareUrl);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1800);
                }}
                className="flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold shrink-0"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copiado' : 'Copiar link'}
              </button>
            </div>
            <div className="flex justify-center gap-2 pt-2">
              <button
                onClick={() => {
                  window.location.hash = '#/community';
                  onClose();
                }}
                className="px-4 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold"
              >
                Ver na Comunidade
              </button>
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-200 text-xs font-medium"
              >
                Voltar ao Studio
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handlePublish} className="p-5 overflow-y-auto space-y-4">
            {/* Top Row: Album Cover Upload + Core Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-[156px_1fr] gap-4">
              <div className="space-y-2">
                <label className="group relative block w-[156px] h-[156px] rounded-lg overflow-hidden border border-white/[0.12] bg-[#09090b] cursor-pointer">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => void handleCoverUpload(e.target.files?.[0] || null)}
                  />
                  {previewCover && (
                    <img src={previewCover} alt="Capa do álbum" className="w-full h-full object-cover" />
                  )}
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center gap-1 text-[11px] text-white font-medium">
                    <ImagePlus className="w-5 h-5" />
                    <span>Subir Capa</span>
                  </div>
                </label>
                {coverDataUrl && (
                  <button
                    type="button"
                    onClick={() => setCoverDataUrl('')}
                    className="w-full text-[10px] text-zinc-500 hover:text-zinc-300"
                  >
                    Usar capa automática
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      Título da Música *
                    </label>
                    <input
                      required
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Ex: Master of Puppets"
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      Artista / Banda *
                    </label>
                    <input
                      required
                      value={artist}
                      onChange={(e) => setArtist(e.target.value)}
                      placeholder="Ex: Metallica"
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      Álbum
                    </label>
                    <input
                      value={album}
                      onChange={(e) => setAlbum(e.target.value)}
                      placeholder="Ex: Master of Puppets"
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      Gênero
                    </label>
                    <select
                      value={genre}
                      onChange={(e) => setGenre(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                    >
                      {SONG_GENRES.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      BPM
                    </label>
                    <input
                      type="number"
                      min={30}
                      max={320}
                      value={bpm}
                      onChange={(e) => setBpm(Number(e.target.value) || 120)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs font-mono text-zinc-100 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      Dificuldade Base
                    </label>
                    <select
                      value={difficulty}
                      onChange={(e) => setDifficulty(e.target.value as DifficultyName)}
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100"
                    >
                      {(['Easy', 'Medium', 'Hard', 'Expert'] as DifficultyName[]).map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      Complexidade (1–5)
                    </label>
                    <input
                      type="range"
                      min={1}
                      max={5}
                      value={complexity}
                      onChange={(e) => setComplexity(Number(e.target.value))}
                      className="w-full mt-2"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Chart / Partitura Box */}
            <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <FileMusic className="w-4 h-4 text-zinc-400 shrink-0" />
                <div>
                  <div className="text-xs font-medium text-zinc-200">
                    {customChartLabel || `Partitura ativa do Studio (${eventsToPublish.length} notas)`}
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    Salva no formato oficial Paradiddle v0.7 com geração automática de Easy/Medium/Hard/Expert.
                  </div>
                </div>
              </div>
              <label className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-200 cursor-pointer shrink-0">
                <input
                  type="file"
                  accept=".rlrr,.mid,.midi,.json"
                  className="hidden"
                  onChange={(e) => void handleChartFileUpload(e.target.files?.[0] || null)}
                />
                Trocar .rlrr / .mid
              </label>
            </div>

            {/* YouTube Sync Optional */}
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_130px] gap-2.5">
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                  Link do YouTube (opcional — sincroniza a música ao vivo no site)
                </label>
                <input
                  value={youtubeUrl}
                  onChange={(e) => setYoutubeUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                  Offset YT (ms)
                </label>
                <input
                  type="number"
                  step={50}
                  value={youtubeOffsetMs}
                  onChange={(e) => setYoutubeOffsetMs(Number(e.target.value) || 0)}
                  className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs font-mono text-zinc-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                Detalhes / Notas do Charter
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Ex: Transcrição completa com viradas nos 3 tons, afinação original e acentos de crash..."
                className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none resize-none"
              />
            </div>

            {error && (
              <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-zinc-400">
                  {user
                    ? `Publicando como ${user.displayName || user.email}`
                    : 'Faça login para publicar'}
                </span>
                {quota && (
                  <span className="inline-flex items-center gap-1.5 text-[10px] font-mono text-zinc-500">
                    <ShieldCheck className="w-3 h-3 text-emerald-500/80" />
                    Cota: {quota.songsPublished}/{quota.maxSongs} músicas · {quota.hourlyRemaining}/{quota.hourlyLimit} envios/h
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={publishing || cooldownSec > 0}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition disabled:opacity-40"
                >
                  {publishing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : cooldownSec > 0 ? (
                    <Clock className="w-3.5 h-3.5" />
                  ) : (
                    <Globe className="w-3.5 h-3.5" />
                  )}
                  {publishing
                    ? 'Validando e publicando...'
                    : cooldownSec > 0
                      ? `Aguarde ${cooldownSec}s`
                      : 'Publicar na Comunidade'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
