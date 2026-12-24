import React, { useEffect, useState } from 'react';
import {
  Disc3,
  FileAudio,
  History,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  Pencil,
  Play,
  RefreshCw,
  Sliders,
  Star,
  Trash2,
} from 'lucide-react';
import { User } from '../firebase/config';
import {
  CommunitySongMeta,
  deleteCommunitySong,
  extractFunctionError,
  listMyCommunitySongs,
  loadCommunitySongFull,
} from '../firebase/communityService';
import { ProjectData } from '../types/paradiddle';

interface MySongsViewProps {
  user: User | null;
  refreshToken: number;
  onRequireAuth: (reason?: string) => void;
  onEditInStudio: (project: ProjectData, meta: CommunitySongMeta) => void;
  onEditDetailsOnly: (meta: CommunitySongMeta) => void;
  onOpenDetail: (meta: CommunitySongMeta, initialTab?: 'comments' | 'versions') => void;
  onSongDeleted: (songId: string) => void;
}

export const MySongsView: React.FC<MySongsViewProps> = ({
  user,
  refreshToken,
  onRequireAuth,
  onEditInStudio,
  onEditDetailsOnly,
  onOpenDetail,
  onSongDeleted,
}) => {
  const [songs, setSongs] = useState<CommunitySongMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadMine = async () => {
    if (!user) {
      setSongs([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await listMyCommunitySongs(user.uid);
      setSongs(list);
    } catch (err) {
      setError(extractFunctionError(err, 'Erro ao carregar suas músicas.').message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMine();
  }, [user, refreshToken]);

  const handleOpenForStudioEdit = async (song: CommunitySongMeta) => {
    setBusyId(song.id);
    setError(null);
    try {
      const { project, meta } = await loadCommunitySongFull(song.id);
      onEditInStudio(project, meta);
    } catch (err) {
      setError(extractFunctionError(err, 'Erro ao abrir música para edição.').message);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (song: CommunitySongMeta) => {
    if (!window.confirm(`Excluir permanentemente "${song.title}" (todas as versões e áudio no Storage)?`)) {
      return;
    }
    setBusyId(song.id);
    setError(null);
    try {
      await deleteCommunitySong(song.id);
      setSongs((prev) => prev.filter((s) => s.id !== song.id));
      onSongDeleted(song.id);
    } catch (err) {
      setError(extractFunctionError(err, 'Erro ao excluir música.').message);
    } finally {
      setBusyId(null);
    }
  };

  if (!user) {
    return (
      <div className="flex-1 overflow-y-auto bg-[#09090b] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl bg-[#111114] border border-white/[0.08] p-7 text-center space-y-4">
          <div className="w-11 h-11 rounded-full bg-[#18181c] border border-white/[0.09] flex items-center justify-center mx-auto text-zinc-300">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-zinc-100">Área Minhas Músicas</h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Entre com Google ou e-mail para gerenciar suas partituras publicadas, editar notas e detalhes com
              histórico de versões e acompanhar avaliações e comentários.
            </p>
          </div>
          <button
            onClick={() => onRequireAuth('Entre para acessar e editar suas músicas publicadas.')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition"
          >
            <LogIn className="w-3.5 h-3.5" />
            Entrar na conta
          </button>
        </div>
      </div>
    );
  }

  const totalDownloads = songs.reduce((a, s) => a + (s.downloads || 0), 0);
  const totalComments = songs.reduce((a, s) => a + (s.commentCount || 0), 0);
  const ratedSongs = songs.filter((s) => s.ratingCount > 0);
  const overallAvg =
    ratedSongs.length > 0
      ? ratedSongs.reduce((a, s) => a + s.ratingAvg, 0) / ratedSongs.length
      : 0;

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b]">
      <div className="max-w-6xl mx-auto px-5 py-7 space-y-6">
        {/* Header */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-white/[0.08]">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-zinc-500">
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff4d2e]" />
              Painel do Criador · {user.displayName || user.email}
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-100">Minhas Músicas</h1>
            <p className="text-xs text-zinc-400 max-w-2xl">
              Edite a partitura no Studio 3D ou atualize os detalhes da música. Cada edição cria uma nova versão
              (<code className="text-zinc-300">v1, v2, v3...</code>) mantendo o áudio original{' '}
              <code className="text-zinc-300">.ogg</code> protegido.
            </p>
          </div>

          <div className="flex items-center gap-4 text-[11px] font-mono text-zinc-500 shrink-0">
            <div>
              <span className="text-zinc-100 font-semibold">{songs.length}</span>/50 músicas
            </div>
            <span className="text-zinc-700">·</span>
            <div>
              <span className="text-zinc-100 font-semibold">{totalDownloads}</span> downloads
            </div>
            <span className="text-zinc-700">·</span>
            <div className="inline-flex items-center gap-1">
              <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
              <span className="text-zinc-100 font-semibold">
                {overallAvg > 0 ? overallAvg.toFixed(1) : '—'}
              </span>
            </div>
            <span className="text-zinc-700">·</span>
            <div>
              <span className="text-zinc-100 font-semibold">{totalComments}</span> comentários
            </div>
            <button
              onClick={() => void loadMine()}
              className="p-1.5 rounded-md bg-[#111114] border border-white/[0.08] text-zinc-400 hover:text-white"
              title="Atualizar lista"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </section>

        {error && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-xs text-rose-300">
            {error}
          </div>
        )}

        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-zinc-500 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-xs">Carregando suas músicas...</span>
          </div>
        ) : songs.length === 0 ? (
          <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-10 text-center space-y-2">
            <Sliders className="w-7 h-7 text-zinc-500 mx-auto" />
            <h3 className="text-sm font-semibold text-zinc-200">Você ainda não publicou nenhuma música</h3>
            <p className="text-xs text-zinc-500 max-w-md mx-auto">
              Importe um MP3 ou MIDI no <b>Studio 3D</b>, revise a partitura e clique em <b>Publicar</b> na barra superior.
            </p>
          </section>
        ) : (
          <section className="space-y-3">
            {songs.map((song) => {
              const isBusy = busyId === song.id;
              return (
                <article
                  key={song.id}
                  className="rounded-xl bg-[#111114] border border-white/[0.08] hover:border-white/[0.16] p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-4 transition"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      onClick={() => onOpenDetail(song)}
                      className="w-16 h-16 rounded-lg overflow-hidden bg-[#09090b] border border-white/[0.08] shrink-0 cursor-pointer"
                    >
                      {song.coverDataUrl ? (
                        <img src={song.coverDataUrl} alt={song.title} className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-zinc-700">
                          <Disc3 className="w-6 h-6" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => onOpenDetail(song)}
                          className="text-sm font-semibold text-zinc-100 hover:underline truncate text-left"
                        >
                          {song.title}
                        </button>
                        <span className="px-1.5 py-0.5 rounded bg-[#18181c] border border-white/[0.09] font-mono text-[10px] text-zinc-300">
                          v{song.version}
                        </span>
                        {song.media?.songUrl && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 font-mono text-[10px]">
                            <FileAudio className="w-2.5 h-2.5" />
                            {song.media.drumsUrl ? 'Stems OGG' : 'song.ogg'}
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-zinc-400 truncate">
                        {song.artist}
                        {song.album ? <span className="text-zinc-600"> · {song.album}</span> : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-zinc-500">
                        <span>{Math.round(song.bpm)} BPM</span>
                        <span>{song.noteCount} notas</span>
                        <span>{song.downloads} dl</span>
                        <span className="inline-flex items-center gap-1 text-zinc-300">
                          <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
                          {song.ratingCount > 0 ? `${song.ratingAvg.toFixed(1)} (${song.ratingCount})` : '—'}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="w-3 h-3" />
                          {song.commentCount}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Creator Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => void handleOpenForStudioEdit(song)}
                      disabled={isBusy}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition disabled:opacity-40"
                      title="Abrir no Studio 3D para editar notas e salvar nova versão"
                    >
                      {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                      Editar no Studio
                    </button>
                    <button
                      onClick={() => onEditDetailsOnly(song)}
                      disabled={isBusy}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-200 text-xs font-medium transition"
                      title="Editar nome, capa, álbum e detalhes (cria nova versão)"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Detalhes
                    </button>
                    <button
                      onClick={() => onOpenDetail(song, 'versions')}
                      disabled={isBusy}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-300 text-xs font-medium transition"
                      title="Ver histórico de versões, estrelas e comentários"
                    >
                      <History className="w-3.5 h-3.5" />
                      Versões
                    </button>
                    <button
                      onClick={() => void handleDelete(song)}
                      disabled={isBusy}
                      className="p-1.5 rounded-md bg-[#18181c] hover:bg-rose-500/20 border border-white/[0.08] text-zinc-400 hover:text-rose-300 transition"
                      title="Excluir música"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>
    </div>
  );
};
