import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Disc3,
  Download,
  ExternalLink,
  FileAudio,
  History,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  Music,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Star,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { auth, User } from '../firebase/config';
import {
  CommunitySongMeta,
  deleteCommunitySong,
  extractFunctionError,
  listMyCommunitySongs,
  loadCommunitySongFull,
  updateCommunitySong,
  updateMyProfile,
} from '../firebase/communityService';
import { ProjectData } from '../types/paradiddle';
import { ImageCropModal } from './ImageCropModal';

interface MySongsViewProps {
  user: User | null;
  refreshToken: number;
  onRequireAuth: (reason?: string) => void;
  onOpenSongPage: (meta: CommunitySongMeta, initialTab?: 'comments' | 'versions') => void;
  onEditInStudio: (project: ProjectData, meta: CommunitySongMeta) => void;
  onEditDetailsOnly: (meta: CommunitySongMeta) => void;
  onSongDeleted: (songId: string) => void;
  onProfileUpdated: () => void;
}

function formatDateShort(ms: number): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

export const MySongsView: React.FC<MySongsViewProps> = ({
  user,
  refreshToken,
  onRequireAuth,
  onOpenSongPage,
  onEditInStudio,
  onEditDetailsOnly,
  onSongDeleted,
  onProfileUpdated,
}) => {
  const [songs, setSongs] = useState<CommunitySongMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Profile editing state
  const [editingProfile, setEditingProfile] = useState(false);
  const [nickDraft, setNickDraft] = useState('');
  const [avatarPreview, setAvatarPreview] = useState<string>('');
  const [pendingAvatarBase64, setPendingAvatarBase64] = useState<string | null>(null);
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null);
  const [avatarDirectSave, setAvatarDirectSave] = useState(false);
  const [removePhotoFlag, setRemovePhotoFlag] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [profileOk, setProfileOk] = useState<string | null>(null);

  // Quick cover crop & compression directly from song management list
  const [songCoverCropTarget, setSongCoverCropTarget] = useState<{
    song: CommunitySongMeta;
    file: File;
  } | null>(null);

  // Rich Delete Confirmation Dialog state
  const [deleteTarget, setDeleteTarget] = useState<CommunitySongMeta | null>(null);
  const [deletingTarget, setDeletingTarget] = useState(false);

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

  useEffect(() => {
    if (user) {
      setNickDraft(user.displayName || user.email?.split('@')[0] || '');
      setAvatarPreview(user.photoURL || '');
      setPendingAvatarBase64(null);
      setRemovePhotoFlag(false);
    }
  }, [user, user?.displayName, user?.photoURL]);

  const handleAvatarFilePicked = (file: File | null, directSave: boolean) => {
    if (!file) return;
    setProfileErr(null);
    setProfileOk(null);
    setAvatarDirectSave(directSave);
    setAvatarCropFile(file);
  };

  const handleConfirmCroppedAvatar = async (
    compressedDataUrl: string,
    info: { originalBytes: number; compressedBytes: number },
  ) => {
    if (avatarDirectSave) {
      // User clicked their avatar directly -> save immediately to server!
      try {
        const res = await updateMyProfile({ avatarBase64: compressedDataUrl });
        await auth.currentUser?.reload();
        setAvatarPreview(res.photoURL || compressedDataUrl);
        setPendingAvatarBase64(null);
        setRemovePhotoFlag(false);
        setAvatarCropFile(null);
        setProfileOk(
          `Foto comprimida (${(info.compressedBytes / 1024).toFixed(1)} KB) e salva com sucesso!`,
        );
        onProfileUpdated();
        void loadMine();
        return;
      } catch (err) {
        throw new Error(extractFunctionError(err, 'Erro ao enviar foto de perfil.').message);
      }
    }

    // User picked photo while editing profile -> keep compressed preview in form
    setAvatarPreview(compressedDataUrl);
    setPendingAvatarBase64(compressedDataUrl);
    setRemovePhotoFlag(false);
    setAvatarCropFile(null);
    setEditingProfile(true);
    setProfileOk(
      `Foto recortada e comprimida (${(info.compressedBytes / 1024).toFixed(1)} KB). Clique em "Salvar perfil" para confirmar.`,
    );
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const cleanNick = nickDraft.trim();
    if (cleanNick.length < 2 || cleanNick.length > 50) {
      setProfileErr('O nick deve ter entre 2 e 50 caracteres.');
      return;
    }

    setSavingProfile(true);
    setProfileErr(null);
    setProfileOk(null);
    try {
      const res = await updateMyProfile({
        displayName: cleanNick,
        ...(pendingAvatarBase64 ? { avatarBase64: pendingAvatarBase64 } : {}),
        ...(removePhotoFlag ? { removePhoto: true } : {}),
      });
      // Refresh Firebase Auth client session so navbar avatar & nick update immediately
      await auth.currentUser?.reload();
      setAvatarPreview(res.photoURL || '');
      setNickDraft(res.displayName);
      setPendingAvatarBase64(null);
      setRemovePhotoFlag(false);
      setEditingProfile(false);
      setProfileOk(
        res.songsUpdated > 0
          ? `Perfil atualizado! Nick e foto sincronizados em ${res.songsUpdated} ${res.songsUpdated === 1 ? 'música' : 'músicas'}.`
          : 'Perfil atualizado com sucesso!',
      );
      onProfileUpdated();
      void loadMine();
    } catch (err) {
      setProfileErr(extractFunctionError(err, 'Erro ao atualizar perfil.').message);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleConfirmSongCoverCrop = async (
    compressedDataUrl: string,
    info: { originalBytes: number; compressedBytes: number },
  ) => {
    if (!songCoverCropTarget) return;
    const { song } = songCoverCropTarget;
    try {
      const res = await updateCommunitySong(song.id, {
        coverDataUrl: compressedDataUrl,
        changelog: 'Atualização da capa do álbum',
      });
      setSongs((prev) =>
        prev.map((s) =>
          s.id === song.id
            ? { ...s, coverDataUrl: compressedDataUrl, version: res.version, updatedAtMs: Date.now() }
            : s,
        ),
      );
      setSongCoverCropTarget(null);
      setProfileOk(
        `Capa de "${song.title}" comprimida (${(info.compressedBytes / 1024).toFixed(1)} KB) e salva na versão v${res.version}!`,
      );
      onProfileUpdated();
    } catch (err) {
      throw new Error(extractFunctionError(err, 'Erro ao atualizar a capa da música.').message);
    }
  };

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

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeletingTarget(true);
    setError(null);
    try {
      const targetId = deleteTarget.id;
      await deleteCommunitySong(targetId);
      setSongs((prev) => prev.filter((s) => s.id !== targetId));
      setDeleteTarget(null);
      onSongDeleted(targetId);
    } catch (err) {
      setError(extractFunctionError(err, 'Erro ao excluir música.').message);
    } finally {
      setDeletingTarget(false);
    }
  };

  if (!user) {
    return (
      <div className="flex-1 overflow-y-auto bg-[#09090b] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl bg-[#111114] border border-white/[0.08] p-7 text-center space-y-4">
          <div className="w-11 h-11 rounded-full bg-[#18181c] border border-white/[0.09] flex items-center justify-center mx-auto text-zinc-300">
            <UserIcon className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-zinc-100">Seu Perfil &amp; Gestão de Músicas</h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Entre com Google ou e-mail para personalizar seu nick e foto de perfil, gerenciar suas músicas publicadas,
              versionar partituras e acompanhar notas, downloads e comentários.
            </p>
          </div>
          <button
            onClick={() => onRequireAuth('Entre na sua conta para acessar seu perfil e gerenciar suas músicas.')}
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
  const displayNick = user.displayName || user.email?.split('@')[0] || 'Baterista';

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b]">
      <div className="max-w-6xl mx-auto px-5 py-7 space-y-6">
        {/* Creator Profile Header + Inline Nick & Avatar Editor */}
        <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="flex items-center gap-4 min-w-0">
              {/* Clickable Profile Avatar */}
              <label
                className="group relative w-20 h-20 rounded-full overflow-hidden bg-[#18181c] border border-white/[0.14] shrink-0 cursor-pointer"
                title="Clique para trocar sua foto de perfil"
              >
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    handleAvatarFilePicked(e.target.files?.[0] || null, !editingProfile);
                    e.target.value = '';
                  }}
                />
                {avatarPreview ? (
                  <img src={avatarPreview} alt={displayNick} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-2xl font-bold text-zinc-300">
                    {displayNick.slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="absolute inset-0 bg-black/65 opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center gap-0.5 text-[10px] text-white font-medium">
                  <Camera className="w-4 h-4" />
                  <span>Foto</span>
                </div>
              </label>

              <div className="min-w-0 space-y-1">
                <div className="inline-flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#ff4d2e]" />
                  Perfil do Criador
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-100 truncate">
                    {displayNick}
                  </h1>
                  {!editingProfile && (
                    <button
                      onClick={() => {
                        setEditingProfile(true);
                        setProfileErr(null);
                        setProfileOk(null);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-[11px] text-zinc-200 transition"
                    >
                      <Pencil className="w-3 h-3" />
                      Editar perfil
                    </button>
                  )}
                </div>
                {user.email && <p className="text-xs text-zinc-500 truncate">{user.email}</p>}
              </div>
            </div>

            {/* Creator Stats Strip */}
            <div className="grid grid-cols-4 gap-2 shrink-0">
              {[
                { label: 'Músicas', value: `${songs.length}/50` },
                { label: 'Downloads', value: String(totalDownloads) },
                { label: 'Nota média', value: overallAvg > 0 ? `${overallAvg.toFixed(1)} ★` : '—' },
                { label: 'Comentários', value: String(totalComments) },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-lg bg-[#09090b] border border-white/[0.07] px-3 py-2 text-center min-w-[76px]"
                >
                  <div className="text-sm font-mono font-bold text-zinc-100">{stat.value}</div>
                  <div className="text-[10px] text-zinc-500 mt-0.5">{stat.label}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Expandable Profile Edit Form */}
          {editingProfile && (
            <form
              onSubmit={handleSaveProfile}
              className="pt-4 border-t border-white/[0.07] space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-400 mb-1">
                    Nick público (aparece nas suas músicas e comentários)
                  </label>
                  <input
                    required
                    minLength={2}
                    maxLength={50}
                    value={nickDraft}
                    onChange={(e) => setNickDraft(e.target.value)}
                    placeholder="Seu nome ou apelido de baterista"
                    className="w-full px-3 py-2 rounded-md bg-[#09090b] border border-white/[0.1] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-xs text-zinc-200 cursor-pointer transition">
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        handleAvatarFilePicked(e.target.files?.[0] || null, false);
                        e.target.value = '';
                      }}
                    />
                    <Camera className="w-3.5 h-3.5" />
                    {avatarPreview ? 'Trocar foto' : 'Enviar foto'}
                  </label>
                  {avatarPreview && (
                    <button
                      type="button"
                      onClick={() => {
                        setAvatarPreview('');
                        setPendingAvatarBase64(null);
                        setRemovePhotoFlag(true);
                      }}
                      className="px-2.5 py-2 rounded-md bg-[#18181c] hover:bg-rose-500/20 border border-white/[0.08] text-xs text-zinc-400 hover:text-rose-300 transition"
                    >
                      Remover foto
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[10px] text-zinc-500">
                  <ShieldCheck className="w-3 h-3 text-emerald-500/80" />
                  Nick e foto passam pela moderação automática e atualizam suas músicas publicadas.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingProfile}
                    onClick={() => {
                      setEditingProfile(false);
                      setNickDraft(user.displayName || user.email?.split('@')[0] || '');
                      setAvatarPreview(user.photoURL || '');
                      setPendingAvatarBase64(null);
                      setRemovePhotoFlag(false);
                      setProfileErr(null);
                    }}
                    className="px-3 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition disabled:opacity-45"
                  >
                    {savingProfile ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    {savingProfile ? 'Salvando...' : 'Salvar perfil'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {profileErr && (
            <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3.5 py-2 text-xs text-rose-300">
              {profileErr}
            </div>
          )}
          {profileOk && (
            <div className="rounded-md bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2 text-xs text-emerald-300">
              {profileOk}
            </div>
          )}
        </section>

        {/* Song Management Section Header */}
        <section className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Gestão das Suas Músicas</h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              Acompanhe métricas, versione partituras (mantendo o áudio original protegido) ou gerencie exclusões.
            </p>
          </div>
          <button
            onClick={() => void loadMine()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#111114] border border-white/[0.08] text-xs text-zinc-400 hover:text-white transition"
            title="Atualizar lista"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </section>

        {error && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-xs text-rose-300">
            {error}
          </div>
        )}

        {/* Detailed Song Management Cards */}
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
          <section className="space-y-3.5">
            {songs.map((song) => {
              const isBusy = busyId === song.id;
              return (
                <article
                  key={song.id}
                  className="rounded-xl bg-[#111114] border border-white/[0.08] hover:border-white/[0.15] p-4 space-y-4 transition"
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    {/* Left: Cover + Detailed Info */}
                    <div className="flex items-start gap-4 min-w-0">
                      <div className="relative group w-20 h-20 sm:w-24 sm:h-24 rounded-lg overflow-hidden bg-[#09090b] border border-white/[0.08] shrink-0">
                        <div
                          onClick={() => onOpenSongPage(song, 'comments')}
                          className="w-full h-full cursor-pointer"
                        >
                          {song.coverDataUrl ? (
                            <img src={song.coverDataUrl} alt={song.title} className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-zinc-700">
                              <Disc3 className="w-7 h-7" />
                            </div>
                          )}
                        </div>
                        <label
                          onClick={(e) => e.stopPropagation()}
                          className="absolute bottom-1 right-1 p-1.5 rounded-md bg-black/80 hover:bg-[#ff4d2e] border border-white/15 text-zinc-200 hover:text-white cursor-pointer transition"
                          title="Trocar e recortar capa do álbum"
                        >
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const picked = e.target.files?.[0];
                              if (picked) setSongCoverCropTarget({ song, file: picked });
                              e.target.value = '';
                            }}
                          />
                          <Camera className="w-3 h-3" />
                        </label>
                      </div>

                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => onOpenSongPage(song, 'comments')}
                            className="text-base font-semibold text-zinc-100 hover:underline truncate text-left"
                          >
                            {song.title}
                          </button>
                          <span className="px-1.5 py-0.5 rounded bg-[#18181c] border border-white/[0.09] font-mono text-[10px] text-zinc-300">
                            v{song.version}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.07] text-[10px] text-zinc-400">
                            {song.genre}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.07] font-mono text-[10px] text-zinc-300">
                            {song.difficulty}
                          </span>
                          {song.media?.songUrl && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 font-mono text-[10px]">
                              <FileAudio className="w-2.5 h-2.5" />
                              {song.media.drumsUrl ? 'Stems OGG' : 'Áudio OGG'}
                            </span>
                          )}
                        </div>

                        <div className="text-xs text-zinc-300 truncate">
                          {song.artist}
                          {song.album ? <span className="text-zinc-500"> · {song.album}</span> : null}
                        </div>

                        {song.description && (
                          <p className="text-xs text-zinc-500 line-clamp-2 max-w-2xl">{song.description}</p>
                        )}

                        <div className="text-[11px] font-mono text-zinc-500 flex flex-wrap items-center gap-2 pt-0.5">
                          <span>Publicada em {formatDateShort(song.createdAtMs)}</span>
                          {song.updatedAtMs > song.createdAtMs + 60_000 && (
                            <>
                              <span>·</span>
                              <span>Atualizada em {formatDateShort(song.updatedAtMs)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right: Metric Tiles */}
                    <div className="grid grid-cols-4 gap-2 shrink-0">
                      <div className="rounded-lg bg-[#09090b] border border-white/[0.06] px-2.5 py-2 text-center min-w-[70px]">
                        <div className="inline-flex items-center justify-center gap-1 font-mono text-xs font-semibold text-zinc-100">
                          <Star
                            className={`w-3 h-3 ${
                              song.ratingCount > 0 ? 'text-amber-400 fill-amber-400' : 'text-zinc-600'
                            }`}
                          />
                          {song.ratingCount > 0 ? song.ratingAvg.toFixed(1) : '—'}
                        </div>
                        <div className="text-[10px] text-zinc-500 mt-0.5">
                          {song.ratingCount} {song.ratingCount === 1 ? 'voto' : 'votos'}
                        </div>
                      </div>

                      <div className="rounded-lg bg-[#09090b] border border-white/[0.06] px-2.5 py-2 text-center min-w-[70px]">
                        <div className="inline-flex items-center justify-center gap-1 font-mono text-xs font-semibold text-zinc-100">
                          <Download className="w-3 h-3 text-zinc-400" />
                          {song.downloads}
                        </div>
                        <div className="text-[10px] text-zinc-500 mt-0.5">downloads</div>
                      </div>

                      <div className="rounded-lg bg-[#09090b] border border-white/[0.06] px-2.5 py-2 text-center min-w-[70px]">
                        <div className="inline-flex items-center justify-center gap-1 font-mono text-xs font-semibold text-zinc-100">
                          <MessageSquare className="w-3 h-3 text-zinc-400" />
                          {song.commentCount}
                        </div>
                        <div className="text-[10px] text-zinc-500 mt-0.5">coment.</div>
                      </div>

                      <div className="rounded-lg bg-[#09090b] border border-white/[0.06] px-2.5 py-2 text-center min-w-[70px]">
                        <div className="inline-flex items-center justify-center gap-1 font-mono text-xs font-semibold text-zinc-100">
                          <Music className="w-3 h-3 text-zinc-400" />
                          {song.noteCount}
                        </div>
                        <div className="text-[10px] text-zinc-500 mt-0.5">notas</div>
                      </div>
                    </div>
                  </div>

                  {/* Bottom Management Action Bar */}
                  <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        onClick={() => onOpenSongPage(song, 'comments')}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-zinc-200 text-xs font-medium transition"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Ver página
                      </button>

                      <button
                        onClick={() => void handleOpenForStudioEdit(song)}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition disabled:opacity-40"
                        title="Abrir no Studio 3D completo para editar notas e salvar nova versão"
                      >
                        {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sliders className="w-3.5 h-3.5" />}
                        Editar no Studio
                      </button>

                      <button
                        onClick={() => onEditDetailsOnly(song)}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-zinc-200 text-xs font-medium transition"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Editar detalhes
                      </button>

                      <button
                        onClick={() => onOpenSongPage(song, 'versions')}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-zinc-300 text-xs font-medium transition"
                      >
                        <History className="w-3.5 h-3.5" />
                        Versões (v{song.version})
                      </button>
                    </div>

                    <button
                      onClick={() => setDeleteTarget(song)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-rose-300 hover:text-rose-200 text-xs font-medium transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Excluir música
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>

      {/* Interactive Profile Photo Crop & Compression Modal */}
      <ImageCropModal
        file={avatarCropFile}
        title="Editar foto de perfil"
        shape="circle"
        outputSize={256}
        maxBytes={45 * 1024}
        confirmLabel={avatarDirectSave ? 'Comprimir e salvar foto' : 'Aplicar foto'}
        onClose={() => setAvatarCropFile(null)}
        onConfirm={handleConfirmCroppedAvatar}
      />

      {/* Interactive Song Album Cover Crop & Compression Modal */}
      <ImageCropModal
        file={songCoverCropTarget?.file ?? null}
        title={
          songCoverCropTarget
            ? `Editar capa — ${songCoverCropTarget.song.title}`
            : 'Editar capa do álbum'
        }
        shape="square"
        outputSize={400}
        maxBytes={85 * 1024}
        confirmLabel={
          songCoverCropTarget
            ? `Comprimir e salvar v${songCoverCropTarget.song.version + 1}`
            : 'Comprimir e salvar capa'
        }
        onClose={() => setSongCoverCropTarget(null)}
        onConfirm={handleConfirmSongCoverCrop}
      />

      {/* Rich Custom Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-md bg-[#111114] border border-rose-500/30 rounded-xl shadow-2xl overflow-hidden">
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-white/[0.07]">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0 mt-0.5">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Excluir música permanentemente?</h3>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    Esta ação não pode ser desfeita.
                  </p>
                </div>
              </div>
              <button
                onClick={() => !deletingTarget && setDeleteTarget(null)}
                className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Target Summary */}
              <div className="flex items-center gap-3 rounded-lg bg-[#09090b] border border-white/[0.08] p-3">
                <div className="w-12 h-12 rounded-md overflow-hidden bg-[#18181c] shrink-0">
                  {deleteTarget.coverDataUrl ? (
                    <img
                      src={deleteTarget.coverDataUrl}
                      alt={deleteTarget.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-zinc-700">
                      <Disc3 className="w-5 h-5" />
                    </div>
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-zinc-100 truncate">{deleteTarget.title}</div>
                  <div className="text-xs text-zinc-400 truncate">
                    {deleteTarget.artist}
                    {deleteTarget.album ? ` · ${deleteTarget.album}` : ''}
                  </div>
                </div>
              </div>

              {/* Impact breakdown */}
              <div className="rounded-lg bg-rose-500/5 border border-rose-500/20 p-3.5 space-y-2 text-xs text-zinc-300">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-rose-300">
                  O que será removido definitivamente:
                </div>
                <ul className="space-y-1 text-zinc-400">
                  <li>
                    • Partitura atual e todas as <b className="text-zinc-200">{deleteTarget.version}</b>{' '}
                    {deleteTarget.version === 1 ? 'versão salva' : 'versões salvas'} ({deleteTarget.noteCount} notas)
                  </li>
                  <li>
                    • <b className="text-zinc-200">{deleteTarget.downloads}</b> downloads contabilizados,{' '}
                    <b className="text-zinc-200">{deleteTarget.ratingCount}</b> avaliações e{' '}
                    <b className="text-zinc-200">{deleteTarget.commentCount}</b> comentários
                  </li>
                  {deleteTarget.media?.songUrl && (
                    <li>
                      • Arquivos de áudio no Storage (<code className="text-zinc-300">song.ogg</code>
                      {deleteTarget.media.previewUrl ? ', preview.ogg' : ''}
                      {deleteTarget.media.drumsUrl ? ', drums.ogg' : ''})
                    </li>
                  )}
                </ul>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deletingTarget}
                  onClick={() => setDeleteTarget(null)}
                  className="px-3.5 py-2 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-xs text-zinc-200 font-medium transition disabled:opacity-40"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={deletingTarget}
                  onClick={() => void handleConfirmDelete()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition disabled:opacity-45"
                >
                  {deletingTarget ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  {deletingTarget ? 'Excluindo...' : 'Excluir permanentemente'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
