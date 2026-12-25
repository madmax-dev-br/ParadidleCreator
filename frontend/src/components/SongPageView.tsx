import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Disc3,
  Download,
  FileAudio,
  Flag,
  History,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Sliders,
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
  DIFFICULTY_BADGE_CLASS,
  extractFunctionError,
  getMySongRating,
  listSongComments,
  listSongVersions,
  loadCommunitySongFull,
  rateCommunitySong,
  reportCommunitySong,
  restoreCommunitySongVersion,
  SONG_REPORT_REASONS,
  SongComment,
  SongReportReason,
  SongVersionSnapshot,
  versionSnapshotToProject,
} from '../firebase/communityService';
import { ProjectData } from '../types/paradiddle';
import { SoftStudioPlayer } from './SoftStudioPlayer';

interface SongPageViewProps {
  songId: string;
  initialMeta?: CommunitySongMeta | null;
  initialTab?: 'comments' | 'versions';
  user: User | null;
  onBack: () => void;
  onRequireAuth: (reason?: string) => void;
  onOpenInFullStudio: (project: ProjectData, meta: CommunitySongMeta, isOwner: boolean) => void;
  onDownloadZip: (song: CommunitySongMeta) => Promise<void> | void;
  onSendToQuestApp: (song: CommunitySongMeta) => void;
  onEditDetails?: (song: CommunitySongMeta) => void;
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

export const SongPageView: React.FC<SongPageViewProps> = ({
  songId,
  initialMeta = null,
  initialTab = 'comments',
  user,
  onBack,
  onRequireAuth,
  onOpenInFullStudio,
  onDownloadZip,
  onSendToQuestApp,
  onEditDetails,
  onSongMutated,
}) => {
  const [meta, setMeta] = useState<CommunitySongMeta | null>(initialMeta);
  const [project, setProject] = useState<ProjectData | null>(null);
  const [previewingVersion, setPreviewingVersion] = useState<number | null>(null);
  const [loadingSong, setLoadingSong] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [tab, setTab] = useState<'comments' | 'versions'>(initialTab);
  const [comments, setComments] = useState<SongComment[]>([]);
  const [versions, setVersions] = useState<SongVersionSnapshot[]>([]);
  const [loadingLists, setLoadingLists] = useState(false);

  const [ratingAvg, setRatingAvg] = useState(initialMeta?.ratingAvg || 0);
  const [ratingCount, setRatingCount] = useState(initialMeta?.ratingCount || 0);
  const [myRating, setMyRating] = useState(0);
  const [hoverStar, setHoverStar] = useState(0);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [restoreConfirmTarget, setRestoreConfirmTarget] = useState<SongVersionSnapshot | null>(null);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportReason, setReportReason] = useState<SongReportReason>('inappropriate_content');
  const [reportDetails, setReportDetails] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [reportErr, setReportErr] = useState<string | null>(null);
  const [reportSubmitted, setReportSubmitted] = useState(false);
  const [alreadyReported, setAlreadyReported] = useState(false);
  const [feedbackErr, setFeedbackErr] = useState<string | null>(null);
  const [feedbackOk, setFeedbackOk] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, songId]);

  useEffect(() => {
    if (!user) {
      setAlreadyReported(false);
      return;
    }
    try {
      setAlreadyReported(window.localStorage.getItem(`ps_reported_${user.uid}_${songId}`) === '1');
    } catch {
      setAlreadyReported(false);
    }
  }, [user, songId]);

  useEffect(() => {
    let cancelled = false;
    setLoadingSong(true);
    setLoadingLists(true);
    setLoadError(null);
    setPreviewingVersion(null);
    setFeedbackErr(null);
    setFeedbackOk(null);

    Promise.all([
      loadCommunitySongFull(songId),
      listSongComments(songId).catch(() => []),
      listSongVersions(songId).catch(() => []),
      user ? getMySongRating(songId, user.uid) : Promise.resolve(0),
    ])
      .then(([{ project: loadedProject, meta: loadedMeta }, cmts, vers, mine]) => {
        if (cancelled) return;
        setMeta(loadedMeta);
        setProject(loadedProject);
        setRatingAvg(loadedMeta.ratingAvg || 0);
        setRatingCount(loadedMeta.ratingCount || 0);
        setComments(cmts);
        setVersions(vers);
        setMyRating(mine);
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar esta música.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingSong(false);
          setLoadingLists(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [songId, user?.uid]);

  const activePreviewProject =
    previewingVersion !== null && meta
      ? (() => {
          const found = versions.find((v) => v.version === previewingVersion);
          return found ? versionSnapshotToProject(meta, found) : project;
        })()
      : project;

  const isOwner = Boolean(user && meta && user.uid === meta.authorUid);

  const handleRate = async (stars: number) => {
    if (!meta) return;
    if (!user) {
      onRequireAuth('Faça login para avaliar esta música em estrelas.');
      return;
    }
    setRatingBusy(true);
    setFeedbackErr(null);
    setFeedbackOk(null);
    try {
      const res = await rateCommunitySong(meta.id, stars);
      setMyRating(res.userRating);
      setRatingAvg(res.ratingAvg);
      setRatingCount(res.ratingCount);
      setMeta((prev) => (prev ? { ...prev, ratingAvg: res.ratingAvg, ratingCount: res.ratingCount } : prev));
      onSongMutated({ id: meta.id, ratingAvg: res.ratingAvg, ratingCount: res.ratingCount });
      setFeedbackOk(`Avaliação salva: ${stars} ${stars === 1 ? 'estrela' : 'estrelas'}.`);
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Erro ao enviar avaliação.').message);
    } finally {
      setRatingBusy(false);
    }
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meta) return;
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
      const created = await addSongComment(meta.id, clean);
      const nextCount = comments.length + 1;
      setComments((prev) => [created, ...prev]);
      setCommentText('');
      setMeta((prev) => (prev ? { ...prev, commentCount: nextCount } : prev));
      onSongMutated({ id: meta.id, commentCount: nextCount });
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Não foi possível enviar o comentário.').message);
    } finally {
      setCommentBusy(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!meta) return;
    setFeedbackErr(null);
    try {
      await deleteSongComment(meta.id, commentId);
      const nextCount = Math.max(0, comments.length - 1);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      setMeta((prev) => (prev ? { ...prev, commentCount: nextCount } : prev));
      onSongMutated({ id: meta.id, commentCount: nextCount });
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Erro ao excluir comentário.').message);
    }
  };

  const handleConfirmRestoreVersion = async () => {
    if (!meta || !restoreConfirmTarget) return;
    const targetVersion = restoreConfirmTarget.version;
    setRestoringVersion(targetVersion);
    setFeedbackErr(null);
    setFeedbackOk(null);
    try {
      const res = await restoreCommunitySongVersion(meta.id, targetVersion);
      const [{ project: freshProj, meta: freshMeta }, updatedVersions] = await Promise.all([
        loadCommunitySongFull(meta.id),
        listSongVersions(meta.id),
      ]);
      setProject(freshProj);
      setMeta(freshMeta);
      setVersions(updatedVersions);
      setPreviewingVersion(null);
      setRestoreConfirmTarget(null);
      onSongMutated({
        id: meta.id,
        version: res.version,
        title: freshMeta.title,
        artist: freshMeta.artist,
        noteCount: freshMeta.noteCount,
      });
      setFeedbackOk(`Versão v${targetVersion} restaurada com sucesso como v${res.version}.`);
    } catch (err) {
      setFeedbackErr(extractFunctionError(err, 'Erro ao restaurar versão.').message);
    } finally {
      setRestoringVersion(null);
    }
  };

  const handleOpenReportModal = () => {
    if (!user) {
      onRequireAuth('Entre com Google ou e-mail para denunciar esta música.');
      return;
    }
    setReportReason('inappropriate_content');
    setReportDetails('');
    setReportErr(null);
    setReportSubmitted(false);
    setReportModalOpen(true);
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meta || !user) return;
    if (reportReason === 'other' && reportDetails.trim().length < 5) {
      setReportErr('Descreva brevemente o motivo da denúncia (mínimo de 5 caracteres).');
      return;
    }
    setReportBusy(true);
    setReportErr(null);
    try {
      await reportCommunitySong(meta.id, reportReason, reportDetails.trim());
      setReportSubmitted(true);
      setAlreadyReported(true);
      try {
        window.localStorage.setItem(`ps_reported_${user.uid}_${meta.id}`, '1');
      } catch {
        // ignore storage errors
      }
    } catch (err) {
      const parsed = extractFunctionError(err, 'Não foi possível enviar a denúncia.');
      if (parsed.message.toLowerCase().includes('já enviou uma denúncia')) {
        setAlreadyReported(true);
        try {
          window.localStorage.setItem(`ps_reported_${user.uid}_${meta.id}`, '1');
        } catch {
          // ignore
        }
      }
      setReportErr(parsed.message);
    } finally {
      setReportBusy(false);
    }
  };

  if (loadingSong && !meta) {
    return (
      <div className="flex-1 overflow-y-auto bg-[#09090b] flex items-center justify-center p-12 text-zinc-500 gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="text-xs">Carregando música...</span>
      </div>
    );
  }

  if (loadError || !meta) {
    return (
      <div className="flex-1 overflow-y-auto bg-[#09090b] p-6">
        <div className="max-w-3xl mx-auto space-y-4">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-100"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Voltar para Comunidade
          </button>
          <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-5 text-xs text-rose-300">
            {loadError || 'Música não encontrada.'}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b]">
      <div className="max-w-6xl mx-auto px-5 py-6 space-y-6">
        {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#111114] hover:bg-[#18181c] border border-white/[0.08] text-xs text-zinc-300 hover:text-white transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Voltar para Comunidade
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={async () => {
                setDownloadingZip(true);
                try {
                  await onDownloadZip(meta);
                  setMeta((prev) => (prev ? { ...prev, downloads: prev.downloads + 1 } : prev));
                } finally {
                  setDownloadingZip(false);
                }
              }}
              disabled={downloadingZip}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-zinc-200 text-xs font-medium transition disabled:opacity-45"
            >
              {downloadingZip ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              {downloadingZip ? 'Gerando .zip...' : 'Baixar .zip'}
            </button>

            <button
              onClick={() => onSendToQuestApp(meta)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-zinc-200 text-xs font-medium transition"
              title="Enviar direto por USB para Meta Quest 2 / Quest 3"
            >
              <Usb className="w-3.5 h-3.5" />
              Quest 2 / 3
            </button>

            {isOwner && onEditDetails && (
              <button
                onClick={() => onEditDetails(meta)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-zinc-200 text-xs font-medium transition"
              >
                <Pencil className="w-3.5 h-3.5" />
                Editar detalhes
              </button>
            )}

            {!isOwner && (
              <button
                type="button"
                onClick={handleOpenReportModal}
                disabled={alreadyReported}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition ${
                  alreadyReported
                    ? 'bg-[#111114] border-white/[0.06] text-zinc-500 cursor-not-allowed'
                    : 'bg-[#18181c] hover:bg-rose-500/15 border-white/[0.1] hover:border-rose-500/35 text-zinc-400 hover:text-rose-300'
                }`}
                title={alreadyReported ? 'Você já denunciou esta música' : 'Denunciar música imprópria, spam ou com problema'}
              >
                <Flag className="w-3.5 h-3.5" />
                <span>{alreadyReported ? 'Denunciada' : 'Denunciar'}</span>
              </button>
            )}

            {activePreviewProject && (
              <button
                onClick={() => onOpenInFullStudio(activePreviewProject, meta, isOwner)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition"
              >
                <Sliders className="w-3.5 h-3.5" />
                {isOwner ? 'Editar no Studio' : 'Abrir no Studio'}
              </button>
            )}
          </div>
        </div>

        {/* Clean Song Header (No BPM or redundant platform branding) */}
        <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-4 sm:p-5 flex flex-col sm:flex-row gap-4 sm:items-center">
          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-lg overflow-hidden bg-[#09090b] border border-white/[0.08] shrink-0">
            {meta.coverDataUrl ? (
              <img src={meta.coverDataUrl} alt={meta.title} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-zinc-700">
                <Disc3 className="w-9 h-9" />
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-100 truncate">
                {meta.title}
              </h1>
              {meta.version > 1 && (
                <span className="px-1.5 py-0.5 rounded bg-[#18181c] border border-white/[0.09] font-mono text-[10px] text-zinc-300">
                  v{meta.version}
                </span>
              )}
            </div>

            <div className="text-sm text-zinc-300">
              {meta.artist}
              {meta.album ? <span className="text-zinc-500"> · {meta.album}</span> : null}
            </div>

            {meta.description && (
              <p className="text-xs text-zinc-400 leading-relaxed max-w-3xl">{meta.description}</p>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
              <span className="inline-flex items-center gap-1.5 text-zinc-400">
                {meta.authorPhoto ? (
                  <img
                    src={meta.authorPhoto}
                    alt={meta.authorName}
                    className="w-4 h-4 rounded-full object-cover border border-white/15"
                  />
                ) : (
                  <span className="w-4 h-4 rounded-full bg-zinc-800 border border-white/15 flex items-center justify-center text-[9px] font-semibold text-zinc-300">
                    {meta.authorName.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="text-zinc-200 font-medium">{meta.authorName}</span>
              </span>

              <span className="px-2 py-0.5 rounded bg-[#09090b] border border-white/[0.08] text-[10px] text-zinc-300">
                {meta.genre}
              </span>
              <div className="inline-flex flex-wrap items-center gap-1">
                {meta.difficulties.map((d) => (
                  <span
                    key={d}
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${DIFFICULTY_BADGE_CLASS[d]}`}
                  >
                    {d}
                  </span>
                ))}
              </div>
              {meta.media?.songUrl && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[10px] font-mono">
                  <FileAudio className="w-2.5 h-2.5" />
                  {meta.media.drumsUrl ? 'Stems OGG' : 'Áudio OGG'}
                </span>
              )}

              <span className="text-zinc-700">·</span>

              <span className="inline-flex items-center gap-1 font-mono text-zinc-200">
                <Star className={`w-3.5 h-3.5 ${ratingCount > 0 ? 'text-amber-400 fill-amber-400' : 'text-zinc-600'}`} />
                <span className="font-semibold">{ratingCount > 0 ? ratingAvg.toFixed(1) : '—'}</span>
                <span className="text-zinc-500">({ratingCount})</span>
              </span>

              <span className="inline-flex items-center gap-1 font-mono text-zinc-400">
                <MessageSquare className="w-3.5 h-3.5" />
                {comments.length}
              </span>

              <span className="inline-flex items-center gap-1 font-mono text-zinc-400">
                <Download className="w-3.5 h-3.5" />
                {meta.downloads} {meta.downloads === 1 ? 'download' : 'downloads'}
              </span>
            </div>
          </div>
        </section>

        {/* Soft 3D Studio Preview (Watch Drums & Note Highway directly inside Community!) */}
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff4d2e]" />
              <span>
                Alterne entre <b className="text-zinc-200">Bateria Virtual</b> e <b className="text-zinc-200">Partitura</b> e aperte <b className="text-zinc-200">Tocar</b> para acompanhar em tempo real
              </span>
            </div>
            {previewingVersion !== null && (
              <div className="flex items-center gap-2 text-[11px] bg-amber-500/10 border border-amber-500/25 text-amber-300 px-2.5 py-1 rounded-md">
                <span>Pré-visualizando versão v{previewingVersion}</span>
                <button
                  onClick={() => setPreviewingVersion(null)}
                  className="underline hover:text-white font-medium"
                >
                  Voltar para v{meta.version}
                </button>
              </div>
            )}
          </div>

          {activePreviewProject ? (
            <SoftStudioPlayer
              project={activePreviewProject}
              initialDifficulty={
                meta.difficulties.includes(meta.difficulty)
                  ? meta.difficulty
                  : meta.difficulties[meta.difficulties.length - 1]
              }
              availableDifficulties={meta.difficulties}
            />
          ) : (
            <div className="h-[380px] rounded-xl bg-[#111114] border border-white/[0.08] flex items-center justify-center gap-2 text-xs text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              Carregando prévia da bateria 3D...
            </div>
          )}
        </section>

        {/* Star Rating Bar */}
        <section className="rounded-xl bg-[#111114] border border-white/[0.08] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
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
                        active ? 'text-amber-400 fill-amber-400' : 'text-zinc-600 hover:text-zinc-400'
                      }`}
                    />
                  </button>
                );
              })}
            </div>
            <div className="text-xs">
              <span className="font-mono font-semibold text-zinc-100">
                {ratingCount > 0 ? ratingAvg.toFixed(1) : 'Sem notas ainda'}
              </span>
              {ratingCount > 0 && (
                <span className="text-zinc-500 ml-1.5">
                  ({ratingCount} {ratingCount === 1 ? 'avaliação' : 'avaliações'})
                </span>
              )}
            </div>
          </div>

          <div className="text-xs text-zinc-400">
            {user ? (
              myRating > 0 ? (
                <span className="text-amber-300/90 font-medium">
                  Sua nota: {myRating} ★ (clique nas estrelas para alterar)
                </span>
              ) : (
                <span>Clique nas estrelas para avaliar esta partitura</span>
              )
            ) : (
              <button
                onClick={() => onRequireAuth('Entre na sua conta para avaliar e comentar.')}
                className="inline-flex items-center gap-1.5 text-zinc-200 hover:text-white underline underline-offset-2"
              >
                <Lock className="w-3.5 h-3.5" />
                Entre para avaliar
              </button>
            )}
          </div>
        </section>

        {feedbackErr && (
          <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300">
            {feedbackErr}
          </div>
        )}
        {feedbackOk && (
          <div className="rounded-md bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 text-xs text-emerald-300">
            {feedbackOk}
          </div>
        )}

        {/* Comments & Version History Tabs */}
        <section className="rounded-xl bg-[#111114] border border-white/[0.08] p-5 space-y-4">
          <div className="border-b border-white/[0.07] flex items-center gap-6">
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
              Histórico de Versões ({versions.length || meta.version})
            </button>
          </div>

          {loadingLists ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              Carregando...
            </div>
          ) : tab === 'comments' ? (
            <div className="space-y-4">
              {user ? (
                <form onSubmit={handleSubmitComment} className="space-y-2">
                  <textarea
                    rows={2}
                    maxLength={400}
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="Escreva um comentário sobre a partitura, sincronia ou viradas (sem links ou palavrões)..."
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/25 focus:outline-none resize-none"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10px] text-zinc-500">
                      <ShieldCheck className="w-3 h-3 text-emerald-500/80" />
                      Moderação automática ativa · {commentText.length}/400
                    </span>
                    <button
                      type="submit"
                      disabled={commentBusy || commentText.trim().length < 2}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition disabled:opacity-35"
                    >
                      {commentBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      Comentar
                    </button>
                  </div>
                </form>
              ) : (
                <div className="rounded-lg bg-[#09090b] border border-white/[0.08] px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-zinc-400">
                    Entre na sua conta para comentar e avaliar esta música.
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
                            {c.authorUid === meta.authorUid && (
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
                  v{meta.version} — Versão atual ({meta.noteCount} notas).
                </div>
              ) : (
                versions.map((ver) => {
                  const isCurrent = ver.version === meta.version;
                  const isPreviewing = previewingVersion === ver.version;
                  return (
                    <div
                      key={ver.id}
                      className="rounded-lg bg-[#09090b] border border-white/[0.07] px-3.5 py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-zinc-100">v{ver.version}</span>
                          {isCurrent && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[9px] font-semibold">
                              Atual
                            </span>
                          )}
                          {isPreviewing && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/25 text-[9px] font-semibold">
                              Na prévia 3D
                            </span>
                          )}
                          <span className="text-[10px] font-mono text-zinc-500">
                            {formatDatePt(ver.createdAtMs)}
                          </span>
                        </div>
                        <div className="text-xs text-zinc-300">{ver.changelog}</div>
                        <div className="text-[10px] font-mono text-zinc-500">
                          {ver.noteCount} notas · {ver.difficulty}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => setPreviewingVersion(isCurrent ? null : ver.version)}
                          className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-200 transition"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          Prévia 3D
                        </button>
                        {isOwner && !isCurrent && (
                          <button
                            onClick={() => setRestoreConfirmTarget(ver)}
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
        </section>
      </div>

      {/* Rich Restore Version Confirmation Modal */}
      {restoreConfirmTarget && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => {
            if (restoringVersion === null) setRestoreConfirmTarget(null);
          }}
        >
          <div
            className="w-full max-w-md bg-[#111114] border border-white/[0.11] rounded-xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-white/[0.07] flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-[#ff4d2e]/15 border border-[#ff4d2e]/30 flex items-center justify-center text-[#ff6f55] shrink-0">
                  <RotateCcw className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Confirmar restauração de versão
                  </h3>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    Restaurar <span className="font-mono text-zinc-200">v{restoreConfirmTarget.version}</span> como nova versão{' '}
                    <span className="font-mono text-emerald-300">v{meta.version + 1}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={restoringVersion !== null}
                onClick={() => setRestoreConfirmTarget(null)}
                className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-100 truncate">
                    {restoreConfirmTarget.title || meta.title}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[#18181c] border border-white/[0.08] font-mono text-[10px] text-zinc-300 shrink-0">
                    v{restoreConfirmTarget.version}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-400">
                  {restoreConfirmTarget.artist || meta.artist} · {restoreConfirmTarget.noteCount} notas ·{' '}
                  {restoreConfirmTarget.difficulty}
                </div>
                <div className="text-[11px] text-zinc-300 pt-1 border-t border-white/[0.06]">
                  <span className="text-zinc-500">Alteração registrada:</span> {restoreConfirmTarget.changelog}
                </div>
                <div className="text-[10px] font-mono text-zinc-500">
                  Salva em {formatDatePt(restoreConfirmTarget.createdAtMs)}
                </div>
              </div>

              <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-3 py-2.5 flex items-start gap-2 text-[11px] text-emerald-200/90 leading-relaxed">
                <Lock className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <b>Sem perda de dados:</b> o áudio original (.ogg) permanece travado e a versão atual (v{meta.version}) continua salva no histórico.
                </span>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-white/[0.07] flex items-center justify-end gap-2 bg-[#0d0d10]">
              <button
                type="button"
                disabled={restoringVersion !== null}
                onClick={() => setRestoreConfirmTarget(null)}
                className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={restoringVersion !== null}
                onClick={() => void handleConfirmRestoreVersion()}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition disabled:opacity-40"
              >
                {restoringVersion !== null ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                {restoringVersion !== null ? 'Restaurando...' : `Restaurar v${restoreConfirmTarget.version}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Report Song Modal */}
      {reportModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => {
            if (!reportBusy) setReportModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-md bg-[#111114] border border-white/[0.11] rounded-xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-white/[0.07] flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                  <Flag className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Denunciar música
                  </h3>
                  <p className="text-[11px] text-zinc-400 mt-0.5 truncate">
                    {meta.title} · {meta.artist}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={reportBusy}
                onClick={() => setReportModalOpen(false)}
                className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {reportSubmitted ? (
              <div className="p-6 text-center space-y-4">
                <div className="w-11 h-11 rounded-full bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center mx-auto">
                  <Check className="w-5 h-5 text-emerald-400" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold text-zinc-100">Denúncia enviada</h4>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Recebemos sua denúncia para análise da moderação. Obrigado por ajudar a manter a comunidade do Paradiddle Studio segura.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReportModalOpen(false)}
                  className="px-4 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition"
                >
                  Fechar
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitReport} className="p-5 space-y-4">
                <div className="space-y-1.5">
                  <label className="block text-[10px] uppercase tracking-wider text-zinc-500">
                    Selecione o motivo
                  </label>
                  <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-0.5">
                    {SONG_REPORT_REASONS.map((item) => {
                      const active = reportReason === item.id;
                      return (
                        <label
                          key={item.id}
                          className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition ${
                            active
                              ? 'bg-rose-500/10 border-rose-500/40'
                              : 'bg-[#09090b] border-white/[0.08] hover:border-white/[0.16]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="song-report-reason"
                            value={item.id}
                            checked={active}
                            onChange={() => setReportReason(item.id)}
                            className="mt-0.5 accent-rose-500"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-100">{item.label}</div>
                            <div className="text-[11px] text-zinc-400 leading-snug mt-0.5">
                              {item.description}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                    <span>
                      Detalhes adicionais {reportReason === 'other' ? '(obrigatório)' : '(opcional)'}
                    </span>
                    <span className="font-mono">{reportDetails.length}/400</span>
                  </label>
                  <textarea
                    rows={3}
                    maxLength={400}
                    value={reportDetails}
                    onChange={(e) => setReportDetails(e.target.value)}
                    placeholder="Explique brevemente o que há de errado nesta música..."
                    className="w-full px-3 py-2 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none resize-none"
                  />
                </div>

                {reportErr && (
                  <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                    {reportErr}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.07]">
                  <button
                    type="button"
                    disabled={reportBusy}
                    onClick={() => setReportModalOpen(false)}
                    className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={reportBusy || (reportReason === 'other' && reportDetails.trim().length < 5)}
                    className="flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition disabled:opacity-40"
                  >
                    {reportBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Flag className="w-3.5 h-3.5" />}
                    {reportBusy ? 'Enviando...' : 'Enviar denúncia'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
