import React, { useEffect, useState } from 'react';
import {
  Disc3,
  Download,
  FileAudio,
  History,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Star,
  Trash2,
  Usb,
  X,
} from 'lucide-react';
import { User } from '../firebase/config';
import {
  addSongComment,
  CommunitySongMeta,
  deleteSongComment,
  extractFunctionError,
  getMySongRating,
  listSongComments,
  listSongVersions,
  rateCommunitySong,
  restoreCommunitySongVersion,
  SongComment,
  SongVersionSnapshot,
  versionSnapshotToProject,
} from '../firebase/communityService';
import { ProjectData } from '../types/paradiddle';

interface SongDetailModalProps {
  song: CommunitySongMeta | null;
  initialTab?: 'comments' | 'versions';
  user: User | null;
  onClose: () => void;
  onRequireAuth: (reason?: string) => void;
  onOpenInStudio: (song: CommunitySongMeta) => void;
  onPreviewVersionInStudio: (project: ProjectData, song: CommunitySongMeta) => void;
  onDownloadZip: (song: CommunitySongMeta) => Promise<void> | void;
  onEditSong?: (song: CommunitySongMeta) => void;
  onSongMutated: (patch: Partial<CommunitySongMeta> & { id: string }) => void;
}

function formatDatePt(ms: number): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

export const SongDetailModal: React.FC<SongDetailModalProps> = ({
  song,
  initialTab = 'comments',
  user,
  onClose,
  onRequireAuth,
  onOpenInStudio,
  onPreviewVersionInStudio,
  onDownloadZip,
  onEditSong,
  onSongMutated,
}) => {
  const [tab, setTab] = useState<'comments' | 'versions'>(initialTab);
  const [comments, setComments] = useState<SongComment[]>([]);
  const [versions, setVersions] = useState<SongVersionSnapshot[]>([]);
  const [loadingLists, setLoadingLists] = useState(false);

  const [ratingAvg, setRatingAvg] = useState(0);
  const [ratingCount, setRatingCount] = useState(0);
  const [myRating, setMyRating] = useState(0);
  const [hoverStar, setHoverStar] = useState(0);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [feedbackErr, setFeedbackErr] = useState<string | null>(null);
  const [feedbackOk, setFeedbackOk] = useState<string | null>(null);

  useEffect(() => {
    if (!song) return;
    setTab(initialTab);
    setRatingAvg(song.ratingAvg || 0);
    setRatingCount(song.ratingCount || 0);
    setMyRating(0);
    setHoverStar(0);
    setCommentText('');
    setFeedbackErr(null);
    setFeedbackOk(null);
    setLoadingLists(true);

    let cancelled = false;
    Promise.all([
      listSongComments(song.id).catch(() => []),
      listSongVersions(song.id).catch(() => []),
      user ? getMySongRating(song.id, user.uid) : Promise.resolve(0),
    ])
      .then(([cmts, vers, mine]) => {
        if (cancelled) return;
        setComments(cmts);
        setVersions(vers);
        setMyRating(mine);
      })
      .finally(() => {
        if (!cancelled) setLoadingLists(false);
      });

    return () => {
      cancelled = true;
    };
  }, [song?.id, initialTab, user?.uid]);

  if (!song) return null;

  const isOwner = Boolean(user && user.uid === song.authorUid);

  const handleRate = async (stars: number) => {
    if (!user) {
      onRequireAuth('Faça login para avaliar esta música em estrelas.');
      return;
    }
    setRatingBusy(true);
    setFeedbackErr(null);
    setFeedbackOk(null);
    try {
      const res = await rateCommunitySong(song.id, stars);
      setMyRating(res.userRating);
      setRatingAvg(res.ratingAvg);
      setRatingCount(res.ratingCount);
      onSongMutated({
        id: song.id,
        ratingAvg: res.ratingAvg,
        ratingCount: res.ratingCount,
      });
      setFeedbackOk(`Avaliação salva: ${stars} ${stars === 1 ? 'estrela' : 'estrelas'}.`);
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Erro ao enviar avaliação.').message);
    } finally {
      setRatingBusy(false);
    }
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth('Faça login para comentar nesta música.');
      return;
    }
    const clean = commentText.trim();
    if (clean.length < 2) {
      setFeedbackErr('Escreva pelo menos 2 caracteres.');
      return;
    }
    setCommentBusy(true);
    setFeedbackErr(null);
    setFeedbackOk(null);
    try {
      const created = await addSongComment(song.id, clean);
      setComments((prev) => [created, ...prev]);
      setCommentText('');
      onSongMutated({
        id: song.id,
        commentCount: comments.length + 1,
      });
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Não foi possível enviar o comentário.').message);
    } finally {
      setCommentBusy(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    setFeedbackErr(null);
    try {
      await deleteSongComment(song.id, commentId);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      onSongMutated({
        id: song.id,
        commentCount: Math.max(0, comments.length - 1),
      });
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Erro ao excluir comentário.').message);
    }
  };

  const handleRestoreVersion = async (targetVersion: number) => {
    if (!window.confirm(`Restaurar a partitura e detalhes da v${targetVersion} como uma nova versão? O áudio original (.ogg) não muda.`)) {
      return;
    }
    setRestoringVersion(targetVersion);
    setFeedbackErr(null);
    setFeedbackOk(null);
    try {
      const res = await restoreCommunitySongVersion(song.id, targetVersion);
      const updatedVersions = await listSongVersions(song.id);
      setVersions(updatedVersions);
      const latest = updatedVersions[0];
      onSongMutated({
        id: song.id,
        version: res.version,
        title: latest?.title ?? song.title,
        artist: latest?.artist ?? song.artist,
        noteCount: latest?.noteCount ?? song.noteCount,
        bpm: latest?.bpm ?? song.bpm,
      });
      setFeedbackOk(`Versão v${targetVersion} restaurada como v${res.version}.`);
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Erro ao restaurar versão.').message);
    } finally {
      setRestoringVersion(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-3xl bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Top Bar */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-semibold text-zinc-100 truncate">{song.title}</h2>
            <span className="px-1.5 py-0.5 rounded bg-[#18181c] border border-white/[0.08] font-mono text-[10px] text-zinc-300 shrink-0">
              v{song.version}
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-5">
          {/* Header Card: Cover + Meta + Actions */}
          <div className="flex flex-col sm:flex-row gap-4">
            <div className="w-36 h-36 rounded-lg overflow-hidden bg-[#09090b] border border-white/[0.08] shrink-0">
              {song.coverDataUrl ? (
                <img src={song.coverDataUrl} alt={song.title} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-zinc-700">
                  <Disc3 className="w-10 h-10" />
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="text-sm text-zinc-300 font-medium truncate">
                  {song.artist}
                  {song.album ? <span className="text-zinc-500"> · {song.album}</span> : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-zinc-400">
                  <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.08]">{song.genre}</span>
                  <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.08]">{Math.round(song.bpm)} BPM</span>
                  <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.08]">{song.noteCount} notas</span>
                  <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.08]">{song.difficulty}</span>
                  <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.08]">{song.downloads} dl</span>
                  {song.media?.songUrl && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                      <FileAudio className="w-2.5 h-2.5" />
                      {song.media.drumsUrl ? 'Stems OGG' : 'song.ogg'}
                    </span>
                  )}
                </div>
                {song.description && (
                  <p className="text-xs text-zinc-400 leading-relaxed pt-1">{song.description}</p>
                )}
                <div className="text-[11px] text-zinc-500">
                  Publicado por <span className="text-zinc-300">{song.authorName}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => onOpenInStudio(song)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Tocar no Studio 3D
                </button>
                <button
                  onClick={async () => {
                    setDownloadingZip(true);
                    try {
                      await onDownloadZip(song);
                    } finally {
                      setDownloadingZip(false);
                    }
                  }}
                  disabled={downloadingZip}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-200 text-xs font-medium transition disabled:opacity-45"
                >
                  {downloadingZip ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  {downloadingZip ? 'Gerando .zip...' : 'Baixar .zip (.ogg)'}
                </button>
                <button
                  onClick={() => {
                    window.location.href = `paradiddle-studio://install?songId=${encodeURIComponent(song.id)}`;
                  }}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-300 text-xs font-medium transition"
                >
                  <Usb className="w-3.5 h-3.5" />
                  Quest 3
                </button>
                {isOwner && onEditSong && (
                  <button
                    onClick={() => onEditSong(song)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#ff4d2e]/15 hover:bg-[#ff4d2e]/25 border border-[#ff4d2e]/35 text-[#ff6f55] text-xs font-semibold transition"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Editar (Nova Versão)
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Interactive Star Rating Strip */}
          <div className="rounded-lg bg-[#09090b] border border-white/[0.08] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map((star) => {
                  const active = (hoverStar || myRating || Math.round(ratingAvg)) >= star;
                  return (
                    <button
                      key={star}
                      type="button"
                      disabled={ratingBusy}
                      onMouseEnter={() => setHoverStar(star)}
                      onMouseLeave={() => setHoverStar(0)}
                      onClick={() => void handleRate(star)}
                      className="p-0.5 transition hover:scale-110 disabled:opacity-40"
                      title={user ? `Avaliar com ${star} estrela(s)` : 'Entre para avaliar'}
                    >
                      <Star
                        className={`w-5 h-5 transition ${
                          active
                            ? 'text-amber-400 fill-amber-400'
                            : 'text-zinc-600 hover:text-zinc-400'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
              <div className="text-xs">
                <span className="font-mono font-semibold text-zinc-100">
                  {ratingCount > 0 ? ratingAvg.toFixed(1) : '—'}
                </span>
                <span className="text-zinc-500 ml-1.5">
                  ({ratingCount} {ratingCount === 1 ? 'avaliação' : 'avaliações'})
                </span>
              </div>
            </div>

            <div className="text-[11px] text-zinc-400">
              {user ? (
                myRating > 0 ? (
                  <span className="text-amber-300/90 font-medium">Sua nota: {myRating} ★ (clique para alterar)</span>
                ) : (
                  <span>Clique nas estrelas para avaliar</span>
                )
              ) : (
                <button
                  onClick={() => onRequireAuth('Entre na sua conta para avaliar e comentar.')}
                  className="inline-flex items-center gap-1.5 text-zinc-300 hover:text-white underline underline-offset-2"
                >
                  <Lock className="w-3 h-3" />
                  Entre para avaliar
                </button>
              )}
            </div>
          </div>

          {feedbackErr && (
            <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
              {feedbackErr}
            </div>
          )}
          {feedbackOk && (
            <div className="rounded-md bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-300">
              {feedbackOk}
            </div>
          )}

          {/* Tabs: Comments vs Version History */}
          <div className="border-b border-white/[0.07] flex items-center gap-5">
            <button
              onClick={() => setTab('comments')}
              className={`flex items-center gap-1.5 pb-2.5 text-xs font-medium border-b-2 transition ${
                tab === 'comments'
                  ? 'border-zinc-100 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Comentários ({comments.length})
            </button>
            <button
              onClick={() => setTab('versions')}
              className={`flex items-center gap-1.5 pb-2.5 text-xs font-medium border-b-2 transition ${
                tab === 'versions'
                  ? 'border-zinc-100 text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Histórico de Versões ({versions.length || song.version})
            </button>
          </div>

          {loadingLists ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              Carregando...
            </div>
          ) : tab === 'comments' ? (
            <div className="space-y-4">
              {user ? (
                <form onSubmit={handleSubmitComment} className="space-y-2">
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="Comente sobre a sincronia, dificuldade ou viradas desta partitura (sem links ou palavrões)..."
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/25 focus:outline-none resize-none"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10px] text-zinc-500">
                      <ShieldCheck className="w-3 h-3 text-emerald-500/80" />
                      Moderação automática ativa (sem URLs ou ofensas) · {commentText.length}/500
                    </span>
                    <button
                      type="submit"
                      disabled={commentBusy || commentText.trim().length < 2}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition disabled:opacity-35"
                    >
                      {commentBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      Comentar
                    </button>
                  </div>
                </form>
              ) : (
                <div className="rounded-lg bg-[#09090b] border border-white/[0.08] px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-zinc-400">
                    Entre na sua conta para deixar comentários e avaliar a partitura.
                  </span>
                  <button
                    onClick={() => onRequireAuth('Entre na sua conta para comentar nesta música.')}
                    className="px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold shrink-0"
                  >
                    Entrar
                  </button>
                </div>
              )}

              {comments.length === 0 ? (
                <div className="py-6 text-center text-xs text-zinc-500">
                  Nenhum comentário ainda. Seja o primeiro a opinar!
                </div>
              ) : (
                <div className="space-y-2.5">
                  {comments.map((c) => {
                    const canDelete = Boolean(user && (user.uid === c.authorUid || isOwner));
                    return (
                      <div
                        key={c.id}
                        className="rounded-lg bg-[#09090b] border border-white/[0.06] px-3.5 py-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {c.authorPhoto ? (
                              <img
                                src={c.authorPhoto}
                                alt={c.authorName}
                                className="w-5 h-5 rounded-full object-cover border border-white/10"
                              />
                            ) : (
                              <div className="w-5 h-5 rounded-full bg-zinc-800 border border-white/10 flex items-center justify-center text-[9px] font-semibold text-zinc-300">
                                {c.authorName.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <span className="text-xs font-medium text-zinc-200 truncate">{c.authorName}</span>
                            {c.authorUid === song.authorUid && (
                              <span className="px-1.5 py-0.5 rounded bg-[#ff4d2e]/15 text-[#ff6f55] text-[9px] font-semibold">
                                Autor
                              </span>
                            )}
                            <span className="text-[10px] text-zinc-600 font-mono">
                              {formatDatePt(c.createdAtMs)}
                            </span>
                          </div>
                          {canDelete && (
                            <button
                              onClick={() => void handleDeleteComment(c.id)}
                              className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition"
                              title="Excluir comentário"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                        <p className="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap break-words">
                          {c.text}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
                <Lock className="w-3 h-3 text-zinc-400" />
                Cada edição cria uma nova versão da partitura e detalhes — o áudio original (.ogg) é imutável.
              </div>
              {versions.length === 0 ? (
                <div className="rounded-lg bg-[#09090b] border border-white/[0.06] px-4 py-3 text-xs text-zinc-400">
                  v{song.version} — Versão atual ({song.noteCount} notas · {Math.round(song.bpm)} BPM).
                </div>
              ) : (
                versions.map((ver) => {
                  const isCurrent = ver.version === song.version;
                  return (
                    <div
                      key={ver.id}
                      className="rounded-lg bg-[#09090b] border border-white/[0.07] px-3.5 py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-zinc-100">
                            v{ver.version}
                          </span>
                          {isCurrent && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[9px] font-semibold">
                              Atual
                            </span>
                          )}
                          <span className="text-[10px] font-mono text-zinc-500">
                            {formatDatePt(ver.createdAtMs)}
                          </span>
                        </div>
                        <div className="text-xs text-zinc-300">{ver.changelog}</div>
                        <div className="text-[10px] font-mono text-zinc-500">
                          {ver.noteCount} notas · {Math.round(ver.bpm)} BPM · {ver.difficulty}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => {
                            onPreviewVersionInStudio(versionSnapshotToProject(song, ver), song);
                            onClose();
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-200 transition"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          Testar
                        </button>
                        {isOwner && !isCurrent && (
                          <button
                            onClick={() => void handleRestoreVersion(ver.version)}
                            disabled={restoringVersion !== null}
                            className="flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold transition disabled:opacity-40"
                          >
                            {restoringVersion === ver.version ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RotateCcw className="w-3 h-3" />
                            )}
                            Restaurar
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
