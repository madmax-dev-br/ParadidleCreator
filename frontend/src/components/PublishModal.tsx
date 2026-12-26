import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  FileAudio,
  FileMusic,
  Globe,
  History,
  ImagePlus,
  Loader2,
  Lock,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { BpmPoint, DifficultyName, DrumHit, ProjectData, SongMetadata } from '../types/paradiddle';
import { User } from '../firebase/config';
import {
  ALL_DIFFICULTIES,
  CommunitySongMeta,
  extractFunctionError,
  fetchUserPublishQuota,
  generateCoverDataUrl,
  publishCommunitySong,
  PublishMediaFiles,
  SONG_GENRES,
  updateCommunitySong,
  UserPublishQuota,
} from '../firebase/communityService';
import { ImageCropModal } from './ImageCropModal';
import { HelpTooltip } from './HelpTooltip';
import { parseMidiClient, parseRlrrClient } from '../utils/browserEngine';
import {
  formatBytesCompact,
  getProjectMedia,
  MAX_SONG_DURATION_SEC,
  MAX_STORAGE_AUDIO_BYTES,
  MAX_STORAGE_MIDI_BYTES,
  MAX_TEXT_LIMITS,
  setProjectMedia,
} from '../utils/localMediaStore';
import { apiUrl } from '../utils/apiBase';

interface PublishModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  project: ProjectData;
  activeDifficulty: DifficultyName;
  /** When provided, modal saves a NEW IMMUTABLE VERSION of this published song (audio locked!) */
  editingSong?: CommunitySongMeta | null;
  /** True when editing directly from Studio 3D so updated notes/bpmEvents are included in the new version */
  includeChartOnEdit?: boolean;
  /** Syncs non-demo Studio metadata when the user closes the modal without publishing */
  onSaveDraftMetadata?: (patch: Partial<SongMetadata>) => void;
  onRequireAuth: () => void;
  onPublished: (songId: string, newVersion?: number) => void;
}

interface PublishDraftState {
  title: string;
  artist: string;
  album: string;
  genre: string;
  selectedDifficulties: DifficultyName[];
  complexity: number;
  bpm: number;
  description: string;
  youtubeUrl: string;
  youtubeOffsetMs: number;
  coverDataUrl: string;
  coverSourceFile: File | null;
  changelog: string;
  customEvents: DrumHit[] | null;
  customDuration: number | null;
  customBpmEvents: BpmPoint[] | null;
  customChartLabel: string | null;
  attachedAudioFile: File | null;
  attachedMidiFile: File | null;
  includeProjectAudio: boolean;
  includeProjectMidi: boolean;
  baseProjectTitle: string;
  baseProjectArtist: string;
  baseProjectBpm: number;
}

const publishDraftsMap = new Map<string, PublishDraftState>();

function isBuiltInDemoProject(project: ProjectData): boolean {
  const titleLower = (project.metadata.title || '').trim().toLowerCase();
  return (
    project.source_type === 'demo' ||
    project.project_id.startsWith('demo_') ||
    titleLower === 'studio rock showcase'
  );
}

export const PublishModal: React.FC<PublishModalProps> = ({
  isOpen,
  onClose,
  user,
  project,
  activeDifficulty,
  editingSong = null,
  includeChartOnEdit = true,
  onSaveDraftMetadata,
  onRequireAuth,
  onPublished,
}) => {
  const isEditing = Boolean(editingSong);
  const isDemoProject = !isEditing && isBuiltInDemoProject(project);
  const draftKey = editingSong
    ? `edit:${editingSong.id}`
    : isDemoProject
      ? 'create:blank_demo'
      : `create:${project.project_id}`;

  const [title, setTitle] = useState(isDemoProject ? '' : project.metadata.title);
  const [artist, setArtist] = useState(isDemoProject ? '' : project.metadata.artist);
  const [album, setAlbum] = useState('');
  const [genre, setGenre] = useState<string>('Rock');
  const [selectedDifficulties, setSelectedDifficulties] = useState<DifficultyName[]>([...ALL_DIFFICULTIES]);
  const [complexity, setComplexity] = useState<number>(isDemoProject ? 3 : project.metadata.complexity || 3);
  const [bpm, setBpm] = useState<number>(isDemoProject ? 120 : Math.round(project.metadata.bpm || 120));
  const [description, setDescription] = useState(isDemoProject ? '' : project.metadata.description || '');
  const [youtubeUrl, setYoutubeUrl] = useState(isDemoProject ? '' : project.metadata.youtube_url || '');
  const [youtubeOffsetMs, setYoutubeOffsetMs] = useState(isDemoProject ? 0 : project.metadata.youtube_offset_ms || 0);
  const [coverDataUrl, setCoverDataUrl] = useState<string>('');
  const [coverCropFile, setCoverCropFile] = useState<File | null>(null);
  const [coverSourceFile, setCoverSourceFile] = useState<File | null>(null);
  const [changelog, setChangelog] = useState<string>('');
  const [customEvents, setCustomEvents] = useState<DrumHit[] | null>(null);
  const [customDuration, setCustomDuration] = useState<number | null>(null);
  const [customBpmEvents, setCustomBpmEvents] = useState<BpmPoint[] | null>(null);
  const [customChartLabel, setCustomChartLabel] = useState<string | null>(null);

  // Audio / MIDI Storage attachments (create mode only — audio is immutable on edit!)
  const [attachedAudioFile, setAttachedAudioFile] = useState<File | null>(null);
  const [attachedMidiFile, setAttachedMidiFile] = useState<File | null>(null);
  const [includeProjectAudio, setIncludeProjectAudio] = useState(true);
  const [includeProjectMidi, setIncludeProjectMidi] = useState(true);

  const [publishing, setPublishing] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ pct: number; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishedId, setPublishedId] = useState<string | null>(null);
  const [publishedVersion, setPublishedVersion] = useState<number>(1);
  const [copied, setCopied] = useState(false);
  const [quota, setQuota] = useState<UserPublishQuota | null>(null);
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  const localMedia = isDemoProject ? undefined : getProjectMedia(project.project_id);
  const hasProjectAudio = !isDemoProject && Boolean(localMedia?.songBlob || project.stems?.song || project.stems?.drums);
  const hasProjectMidi = !isDemoProject && Boolean(localMedia?.midiBlob || project.stems?.midi);
  const initializedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      initializedKeyRef.current = null;
      return;
    }
    if (initializedKeyRef.current === draftKey) return;
    initializedKeyRef.current = draftKey;

    if (isOpen) {
      const savedDraft = publishDraftsMap.get(draftKey);
      if (savedDraft) {
        const useProjectTitle =
          !editingSong && !isDemoProject && project.metadata.title !== savedDraft.baseProjectTitle;
        const useProjectArtist =
          !editingSong && !isDemoProject && project.metadata.artist !== savedDraft.baseProjectArtist;
        const useProjectBpm =
          !editingSong &&
          !isDemoProject &&
          Math.round(project.metadata.bpm || 120) !== savedDraft.baseProjectBpm;

        setTitle(useProjectTitle ? project.metadata.title || '' : savedDraft.title);
        setArtist(useProjectArtist ? project.metadata.artist || '' : savedDraft.artist);
        setAlbum(savedDraft.album);
        setGenre(savedDraft.genre);
        setSelectedDifficulties(
          savedDraft.selectedDifficulties.length > 0
            ? [...savedDraft.selectedDifficulties]
            : [...ALL_DIFFICULTIES],
        );
        setComplexity(savedDraft.complexity);
        setBpm(useProjectBpm ? Math.round(project.metadata.bpm || 120) : savedDraft.bpm);
        setDescription(savedDraft.description);
        setYoutubeUrl(savedDraft.youtubeUrl);
        setYoutubeOffsetMs(savedDraft.youtubeOffsetMs);
        setCoverDataUrl(savedDraft.coverDataUrl);
        setCoverSourceFile(savedDraft.coverSourceFile);
        setChangelog(savedDraft.changelog);
        setCustomEvents(savedDraft.customEvents);
        setCustomDuration(savedDraft.customDuration);
        setCustomBpmEvents(savedDraft.customBpmEvents);
        setCustomChartLabel(savedDraft.customChartLabel);
        setAttachedAudioFile(savedDraft.attachedAudioFile);
        setAttachedMidiFile(savedDraft.attachedMidiFile);
        setIncludeProjectAudio(savedDraft.includeProjectAudio);
        setIncludeProjectMidi(savedDraft.includeProjectMidi);
      } else {
        if (editingSong) {
          setTitle(editingSong.title || '');
          setArtist(editingSong.artist || '');
          setAlbum(editingSong.album || '');
          setGenre(editingSong.genre || 'Rock');
          setSelectedDifficulties(
            editingSong.difficulties && editingSong.difficulties.length > 0
              ? [...editingSong.difficulties]
              : [...ALL_DIFFICULTIES],
          );
          setComplexity(editingSong.complexity || 3);
          setBpm(Math.round((includeChartOnEdit ? project.metadata.bpm : editingSong.bpm) || 120));
          setDescription(editingSong.description || '');
          setYoutubeUrl(editingSong.youtubeUrl || '');
          setYoutubeOffsetMs(editingSong.youtubeOffsetMs || 0);
          setCoverDataUrl(editingSong.coverDataUrl || '');
          setChangelog('');
        } else if (isDemoProject) {
          setTitle('');
          setArtist('');
          setAlbum('');
          setGenre('Rock');
          setBpm(120);
          setComplexity(3);
          setSelectedDifficulties([...ALL_DIFFICULTIES]);
          setDescription('');
          setYoutubeUrl('');
          setYoutubeOffsetMs(0);
          setCoverDataUrl('');
          setChangelog('');
        } else {
          setTitle(project.metadata.title || '');
          setArtist(project.metadata.artist || '');
          setAlbum('');
          setGenre('Rock');
          setBpm(Math.round(project.metadata.bpm || 120));
          setComplexity(project.metadata.complexity || 3);
          setSelectedDifficulties([...ALL_DIFFICULTIES]);
          setDescription(project.metadata.description || '');
          setYoutubeUrl(project.metadata.youtube_url || '');
          setYoutubeOffsetMs(project.metadata.youtube_offset_ms || 0);
          setCoverDataUrl(localMedia?.coverDataUrl || '');
          setChangelog('');
        }
        setCustomEvents(null);
        setCustomDuration(null);
        setCustomBpmEvents(null);
        setCustomChartLabel(null);
        setCoverSourceFile(null);
        setAttachedAudioFile(null);
        setAttachedMidiFile(null);
        setIncludeProjectAudio(true);
        setIncludeProjectMidi(true);
      }
      setCoverCropFile(null);
      setUploadProgress(null);
      setError(null);
      setPublishedId(null);
      setPublishedVersion(1);
      setCopied(false);
      if (user && !editingSong) {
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
  }, [isOpen, draftKey, project, activeDifficulty, user, editingSong, includeChartOnEdit]);

  useEffect(() => {
    if (!isOpen || cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, cooldownSec]);

  if (!isOpen) return null;

  const persistDraftNow = () => {
    if (publishedId) return;
    const syncedTitle = !isEditing && !isDemoProject ? title.trim() || project.metadata.title : project.metadata.title;
    const syncedArtist =
      !isEditing && !isDemoProject ? artist.trim() || project.metadata.artist : project.metadata.artist;
    const syncedBpm =
      !isEditing && !isDemoProject ? Number(bpm) || Math.round(project.metadata.bpm || 120) : Math.round(project.metadata.bpm || 120);

    publishDraftsMap.set(draftKey, {
      title,
      artist,
      album,
      genre,
      selectedDifficulties: [...selectedDifficulties],
      complexity,
      bpm: Number(bpm) || 120,
      description,
      youtubeUrl,
      youtubeOffsetMs: Number(youtubeOffsetMs) || 0,
      coverDataUrl,
      coverSourceFile,
      changelog,
      customEvents,
      customDuration,
      customBpmEvents,
      customChartLabel,
      attachedAudioFile,
      attachedMidiFile,
      includeProjectAudio,
      includeProjectMidi,
      baseProjectTitle: syncedTitle,
      baseProjectArtist: syncedArtist,
      baseProjectBpm: syncedBpm,
    });

    if (!isEditing && !isDemoProject) {
      onSaveDraftMetadata?.({
        title: syncedTitle,
        artist: syncedArtist,
        bpm: syncedBpm,
        complexity,
        description,
        youtube_url: youtubeUrl,
        youtube_offset_ms: Number(youtubeOffsetMs) || 0,
      });
      setProjectMedia(project.project_id, { coverDataUrl });
    }
  };

  const handleClose = () => {
    persistDraftNow();
    onClose();
  };

  const isDemoBlocked = isDemoProject && !customEvents;
  const eventsToPublish = customEvents ?? (isDemoProject ? [] : project.events);
  const durationToPublish = customDuration ?? (isDemoProject ? 0 : project.metadata.length || 0);
  const bpmEventsToPublish = customBpmEvents ?? (isDemoProject ? [] : project.bpm_events);
  const previewCover = coverDataUrl || generateCoverDataUrl(title || 'Untitled', artist || 'Artist', bpm);

  const handleCoverUpload = (file: File | null) => {
    if (!file) return;
    setError(null);
    setCoverSourceFile(file);
    setCoverCropFile(file);
  };

  const handleReopenCoverCrop = async () => {
    if (coverSourceFile) {
      setCoverCropFile(coverSourceFile);
      return;
    }
    if (!coverDataUrl) return;
    try {
      const resp = await fetch(coverDataUrl);
      const blob = await resp.blob();
      setCoverCropFile(new File([blob], 'capa.jpg', { type: blob.type || 'image/jpeg' }));
    } catch {
      // ignore
    }
  };

  const handleChartFileUpload = async (file: File | null) => {
    if (!file) return;
    setError(null);
    try {
      if (file.name.toLowerCase().endsWith('.mid') || file.name.toLowerCase().endsWith('.midi')) {
        if (file.size > MAX_STORAGE_MIDI_BYTES) {
          setError('Arquivo MIDI excede o limite de 1 MB.');
          return;
        }
        const parsed = parseMidiClient(await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ''));
        setCustomEvents(parsed.events);
        setCustomDuration(parsed.metadata.length || 0);
        setCustomBpmEvents(parsed.bpm_events);
        setBpm(Math.round(parsed.metadata.bpm));
        if (!title) setTitle(parsed.metadata.title);
        setCustomChartLabel(`${file.name} (${parsed.events.length} notas)`);
        if (!isEditing) setAttachedMidiFile(file);
      } else {
        const parsed = parseRlrrClient(await file.text(), file.name.replace(/\.[^.]+$/, ''));
        setCustomEvents(parsed.events);
        setCustomDuration(parsed.metadata.length || 0);
        setCustomBpmEvents(parsed.bpm_events);
        setBpm(Math.round(parsed.metadata.bpm));
        if (!title) setTitle(parsed.metadata.title);
        if (!artist || artist === 'Unknown Artist') setArtist(parsed.metadata.artist);
        setCustomChartLabel(`${file.name} (${parsed.events.length} notas)`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Arquivo de partitura inválido.');
    }
  };

  const handleAudioAttachment = (file: File | null) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_STORAGE_AUDIO_BYTES) {
      setError('O arquivo de áudio excede o limite máximo de 20 MB.');
      return;
    }
    setAttachedAudioFile(file);
  };

  const handleMidiAttachment = (file: File | null) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_STORAGE_MIDI_BYTES) {
      setError('O arquivo MIDI excede o limite máximo de 1 MB.');
      return;
    }
    setAttachedMidiFile(file);
  };

  const resolveMediaFilesForUpload = async (): Promise<PublishMediaFiles> => {
    const out: PublishMediaFiles = {};

    if (attachedAudioFile) {
      out.songBlob = attachedAudioFile;
      out.songFileName = attachedAudioFile.name;
    } else if (includeProjectAudio) {
      if (localMedia?.songBlob) {
        out.songBlob = localMedia.songBlob;
        out.songFileName = localMedia.songFileName || project.stems?.songFileName || 'song.mp3';
      } else if (project.stems?.song) {
        setUploadProgress({ pct: 5, label: 'Preparando áudio da música...' });
        const resp = await fetch(apiUrl(project.stems.song));
        if (resp.ok) {
          const blob = await resp.blob();
          out.songBlob = blob;
          const inferredName =
            project.stems.songFileName ||
            (project.stems.song.includes('.ogg') ? 'song.ogg' : 'song.mp3');
          out.songFileName = inferredName;
        }
      }

      if (localMedia?.drumsBlob) {
        out.drumsBlob = localMedia.drumsBlob;
        out.drumsFileName = localMedia.drumsFileName || 'drums.ogg';
      } else if (project.stems?.drums) {
        setUploadProgress({ pct: 8, label: 'Preparando stem de bateria...' });
        const resp = await fetch(apiUrl(project.stems.drums));
        if (resp.ok) {
          out.drumsBlob = await resp.blob();
          out.drumsFileName = project.stems.drumsFileName || 'drums.ogg';
        }
      }

      if (localMedia?.previewBlob) {
        out.previewBlob = localMedia.previewBlob;
      } else if (project.stems?.preview) {
        const resp = await fetch(apiUrl(project.stems.preview));
        if (resp.ok) {
          out.previewBlob = await resp.blob();
        }
      }
    }

    if (attachedMidiFile) {
      out.midiBlob = attachedMidiFile;
      out.midiFileName = attachedMidiFile.name;
    } else if (includeProjectMidi) {
      if (localMedia?.midiBlob) {
        out.midiBlob = localMedia.midiBlob;
        out.midiFileName = localMedia.midiFileName || 'original.mid';
      } else if (project.stems?.midi) {
        const resp = await fetch(project.stems.midi);
        if (resp.ok) {
          out.midiBlob = await resp.blob();
          out.midiFileName = project.stems.midiFileName || 'original.mid';
        }
      }
    }

    return out;
  };

  const toggleDifficulty = (d: DifficultyName) => {
    setSelectedDifficulties((prev) => {
      if (prev.includes(d)) {
        // Keep at least 1 difficulty selected
        if (prev.length <= 1) return prev;
        return prev.filter((item) => item !== d);
      }
      return ALL_DIFFICULTIES.filter((level) => level === d || prev.includes(level));
    });
  };

  const primaryDifficulty: DifficultyName =
    selectedDifficulties[selectedDifficulties.length - 1] || activeDifficulty || 'Expert';

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      persistDraftNow();
      onRequireAuth();
      return;
    }
    if (
      isDemoBlocked ||
      (!isEditing &&
        title.trim().toLowerCase() === 'studio rock showcase' &&
        artist.trim().toLowerCase() === 'paradidlecreator demo kit')
    ) {
      setError(
        'Músicas de demonstração (como Studio Rock Showcase) são apenas para teste e não podem ser publicadas. Importe sua própria música no Studio ou carregue um arquivo .rlrr / .mid.',
      );
      return;
    }
    if (!title.trim() || !artist.trim()) {
      setError('Informe o título e o artista da música.');
      return;
    }
    if (durationToPublish > MAX_SONG_DURATION_SEC) {
      setError(`A música excede o limite máximo de ${Math.round(MAX_SONG_DURATION_SEC / 60)} minutos.`);
      return;
    }
    if (!isEditing && quota && quota.dailyRemaining <= 0) {
      setError(`Você atingiu o limite diário de ${quota.dailyLimit} subidas por dia. Tente novamente amanhã.`);
      return;
    }

    setPublishing(true);
    setError(null);

    try {
      if (editingSong) {
        const shouldSendChart = Boolean(customEvents) || includeChartOnEdit;
        if (shouldSendChart && !eventsToPublish.length) {
          setError('A partitura está vazia.');
          setPublishing(false);
          return;
        }
        setUploadProgress({
          pct: 55,
          label: 'Validando textos, capa (SafeSearch IA) e gravando nova versão...',
        });
        const res = await updateCommunitySong(editingSong.id, {
          title: title.trim(),
          artist: artist.trim(),
          album: album.trim(),
          genre,
          description: description.trim(),
          coverDataUrl: previewCover,
          bpm: Number(bpm) || 120,
          duration: shouldSendChart ? durationToPublish || editingSong.duration : editingSong.duration,
          difficulty: primaryDifficulty,
          difficulties: selectedDifficulties,
          complexity,
          youtubeUrl: youtubeUrl.trim(),
          youtubeOffsetMs: Number(youtubeOffsetMs) || 0,
          calibrationOffsetMs: project.metadata.calibration_offset_ms || 0,
          changelog: changelog.trim() || 'Atualização da partitura e detalhes',
          ...(shouldSendChart
            ? {
                events: eventsToPublish,
                bpmEvents: bpmEventsToPublish,
              }
            : {}),
        });
        setUploadProgress({ pct: 100, label: `Versão v${res.version} salva!` });
        publishDraftsMap.delete(draftKey);
        setPublishedId(editingSong.id);
        setPublishedVersion(res.version);
        onPublished(editingSong.id, res.version);
        return;
      }

      if (!eventsToPublish.length) {
        setError('A partitura está vazia. Crie ou importe notas antes de publicar.');
        setPublishing(false);
        return;
      }

      setUploadProgress({ pct: 4, label: 'Preparando arquivos...' });
      const mediaFiles = await resolveMediaFilesForUpload();
      const newId = await publishCommunitySong(
        user,
        {
          title: title.trim(),
          artist: artist.trim(),
          album: album.trim(),
          genre,
          description: description.trim(),
          coverDataUrl: previewCover,
          bpm: Number(bpm) || 120,
          duration: durationToPublish,
          difficulty: primaryDifficulty,
          difficulties: selectedDifficulties,
          complexity,
          youtubeUrl: youtubeUrl.trim(),
          youtubeOffsetMs: Number(youtubeOffsetMs) || 0,
          calibrationOffsetMs: project.metadata.calibration_offset_ms || 0,
          events: eventsToPublish,
          bpmEvents: bpmEventsToPublish,
          mediaFiles,
        },
        (pct, label) => setUploadProgress({ pct, label }),
      );
      publishDraftsMap.delete(draftKey);
      setPublishedId(newId);
      setPublishedVersion(1);
      onPublished(newId, 1);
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
    ? `${window.location.origin}${window.location.pathname}#/song/${publishedId}`
    : '';

  const activeAudioSummary = attachedAudioFile
    ? `${attachedAudioFile.name} (${formatBytesCompact(attachedAudioFile.size)})`
    : includeProjectAudio && hasProjectAudio
      ? localMedia?.songBlob
        ? `${localMedia.songFileName || 'Áudio importado'} (${formatBytesCompact(localMedia.songBlob.size)})`
        : project.stems?.drums
          ? 'Stems separados do Studio (song.ogg + drums.ogg)'
          : project.stems?.songFileName || 'Áudio ativo do Studio'
      : null;

  const activeMidiSummary = attachedMidiFile
    ? `${attachedMidiFile.name} (${formatBytesCompact(attachedMidiFile.size)})`
    : includeProjectMidi && hasProjectMidi
      ? localMedia?.midiBlob
        ? `${localMedia.midiFileName || 'original.mid'} (${formatBytesCompact(localMedia.midiBlob.size)})`
        : project.stems?.midiFileName || 'MIDI ativo do Studio'
      : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              {isEditing && editingSong ? (
                <>
                  <History className="w-4 h-4 text-[#ff4d2e]" />
                  <span>
                    Salvar Nova Versão (v{editingSong.version} → v{editingSong.version + 1})
                  </span>
                </>
              ) : (
                'Publicar Música na Comunidade'
              )}
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              {isEditing
                ? 'Apenas partitura, capa e detalhes são versionados — o áudio original (.ogg) permanece protegido.'
                : 'Partitura, capa e áudio (.ogg) validados automaticamente e salvos no Firebase para tocar no Studio 3D e Quest 2 / 3.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={publishing}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-35"
            title="Fechar (mantém suas alterações salvas)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {publishedId ? (
          <div className="p-6 space-y-5 text-center">
            <div className="w-12 h-12 rounded-full bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center mx-auto">
              <Check className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-zinc-100">
                {isEditing ? `Versão v${publishedVersion} salva!` : 'Publicada na Comunidade!'}
              </h3>
              <p className="text-xs text-zinc-400 mt-1">
                <b>{title}</b> ({artist}) — versão <span className="font-mono text-zinc-200">v{publishedVersion}</span>{' '}
                já está disponível no catálogo do Paradiddle Studio.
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
                  window.location.hash = publishedId ? `#/song/${publishedId}` : '#/profile';
                  onClose();
                }}
                className="px-4 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold"
              >
                Ver página da música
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
                    onChange={(e) => {
                      handleCoverUpload(e.target.files?.[0] || null);
                      e.target.value = '';
                    }}
                  />
                  {previewCover && (
                    <img src={previewCover} alt="Capa do álbum" className="w-full h-full object-cover" />
                  )}
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center gap-1 text-[11px] text-white font-medium">
                    <ImagePlus className="w-5 h-5" />
                    <span>{coverDataUrl ? 'Trocar Capa' : 'Subir Capa'}</span>
                  </div>
                </label>

                <div className="flex items-center gap-1.5 w-[156px]">
                  <label className="flex-1 text-center px-2 py-1 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-[10px] font-medium text-zinc-200 cursor-pointer transition">
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        handleCoverUpload(e.target.files?.[0] || null);
                        e.target.value = '';
                      }}
                    />
                    {coverDataUrl ? 'Trocar' : 'Subir foto'}
                  </label>
                  {coverDataUrl && (
                    <button
                      type="button"
                      onClick={() => void handleReopenCoverCrop()}
                      className="px-2 py-1 rounded bg-[#18181c] hover:bg-[#222228] border border-white/[0.09] text-[10px] font-medium text-zinc-300 transition"
                      title="Abrir editor de recorte e zoom"
                    >
                      Recortar
                    </button>
                  )}
                </div>

                {coverDataUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setCoverDataUrl('');
                      setCoverSourceFile(null);
                    }}
                    className="w-[156px] text-[10px] text-zinc-500 hover:text-zinc-300"
                  >
                    Usar disco padrão
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      <span>Título da Música *</span>
                      <span className="font-mono">{title.length}/{MAX_TEXT_LIMITS.title}</span>
                    </label>
                    <input
                      required
                      maxLength={MAX_TEXT_LIMITS.title}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Ex: Master of Puppets"
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      <span>Artista / Banda *</span>
                      <span className="font-mono">{artist.length}/{MAX_TEXT_LIMITS.artist}</span>
                    </label>
                    <input
                      required
                      maxLength={MAX_TEXT_LIMITS.artist}
                      value={artist}
                      onChange={(e) => setArtist(e.target.value)}
                      placeholder="Ex: Metallica"
                      className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      <span>Álbum</span>
                      <span className="font-mono">{album.length}/{MAX_TEXT_LIMITS.album}</span>
                    </label>
                    <input
                      maxLength={MAX_TEXT_LIMITS.album}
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

                <div className="space-y-2.5">
                  <div>
                    <label className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                      <span>Níveis incluídos na música</span>
                      <HelpTooltip
                        title="Níveis de dificuldade"
                        text="Escolha quais níveis serão exibidos na página da música e gerados automaticamente ao baixar o pacote .zip para o Paradiddle VR."
                      />
                    </label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {ALL_DIFFICULTIES.map((d) => {
                        const checked = selectedDifficulties.includes(d);
                        return (
                          <label
                            key={d}
                            className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md border text-[11px] font-medium cursor-pointer select-none transition ${
                              checked
                                ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                                : 'bg-[#09090b] border-white/[0.09] text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleDifficulty(d)}
                              className="accent-[#ff4d2e] w-3 h-3"
                            />
                            <span>{d}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                      <span>Complexidade geral (1–5)</span>
                      <span className="font-mono text-zinc-300">{complexity}/5</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={5}
                      value={complexity}
                      onChange={(e) => setComplexity(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Changelog input (Edit Mode Only) */}
            {isEditing && (
              <div>
                <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-400 mb-1">
                  <span>O que mudou nesta versão? (Changelog)</span>
                  <span className="font-mono">{changelog.length}/{MAX_TEXT_LIMITS.changelog}</span>
                </label>
                <input
                  maxLength={MAX_TEXT_LIMITS.changelog}
                  value={changelog}
                  onChange={(e) => setChangelog(e.target.value)}
                  placeholder="Ex: Corrigi a virada dos tons no refrão e ajustei BPM"
                  className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.12] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                />
              </div>
            )}

            {/* Chart / Partitura Box */}
            <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <FileMusic className="w-4 h-4 text-zinc-400 shrink-0" />
                <div>
                  <div className="text-xs font-medium text-zinc-200">
                    {customChartLabel ||
                      (isDemoBlocked
                        ? 'Nenhuma partitura selecionada'
                        : isEditing && !includeChartOnEdit
                          ? `Mantendo partitura atual (${editingSong?.noteCount ?? 0} notas)`
                          : `Partitura ativa do Studio (${eventsToPublish.length} notas)`)}
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    {isDemoBlocked
                      ? 'Selecione um arquivo .rlrr ou .mid para enviar sua partitura.'
                      : 'Salva no formato oficial Paradiddle v0.7 com geração automática de Easy/Medium/Hard/Expert.'}
                  </div>
                </div>
              </div>
              <label className="px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-200 cursor-pointer shrink-0 transition">
                <input
                  type="file"
                  accept=".rlrr,.mid,.midi,.json"
                  className="hidden"
                  onChange={(e) => void handleChartFileUpload(e.target.files?.[0] || null)}
                />
                {isDemoBlocked ? 'Carregar .rlrr / .mid' : 'Trocar .rlrr / .mid'}
              </label>
            </div>

            {/* Audio & MIDI Storage Box (Locked on Edit Mode!) */}
            {isEditing ? (
              <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3 flex items-center gap-2.5">
                <Lock className="w-4 h-4 text-zinc-400 shrink-0" />
                <div className="text-xs text-zinc-400">
                  <span className="text-zinc-200 font-medium">Áudio original protegido: </span>
                  {editingSong?.media?.songUrl
                    ? `${editingSong.media.songFileName || 'song.ogg'} não pode ser substituído em novas versões — apenas partitura, capa e detalhes.`
                    : 'Edições versionam apenas a partitura, capa e detalhes.'}
                </div>
              </div>
            ) : (
              <div className="rounded-lg bg-[#09090b] border border-white/[0.08] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Arquivos no Firebase Storage (Áudio / MIDI)
                  </span>
                  <span className="text-[10px] font-mono text-zinc-500">MP3/OGG/WAV até 20 MB (12 min) · MIDI até 1 MB</span>
                </div>

                {/* Audio row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.05]">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileAudio className={`w-4 h-4 shrink-0 ${activeAudioSummary ? 'text-emerald-400' : 'text-zinc-500'}`} />
                    <div className="min-w-0">
                      <div className="text-xs text-zinc-200 truncate">
                        {activeAudioSummary || 'Nenhum áudio anexado (apenas bateria 3D)'}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        Convertido automaticamente para <span className="font-mono text-zinc-400">song.ogg + preview.ogg</span> (Ogg Vorbis 44.1 kHz oficial do Paradiddle VR).
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {activeAudioSummary && (
                      <button
                        type="button"
                        onClick={() => {
                          setAttachedAudioFile(null);
                          setIncludeProjectAudio(false);
                        }}
                        className="p-1.5 rounded bg-[#18181c] hover:bg-rose-500/20 border border-white/[0.08] text-zinc-400 hover:text-rose-300"
                        title="Remover áudio deste envio"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <label className="px-2.5 py-1 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-200 cursor-pointer">
                      <input
                        type="file"
                        accept=".mp3,.ogg,.wav,.m4a,audio/*"
                        className="hidden"
                        onChange={(e) => handleAudioAttachment(e.target.files?.[0] || null)}
                      />
                      {activeAudioSummary ? 'Trocar Áudio' : 'Anexar MP3/OGG'}
                    </label>
                  </div>
                </div>

                {/* MIDI row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.05]">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileMusic className={`w-4 h-4 shrink-0 ${activeMidiSummary ? 'text-sky-400' : 'text-zinc-500'}`} />
                    <div className="text-xs text-zinc-300 truncate">
                      {activeMidiSummary || 'MIDI original opcional (já geramos .mid da partitura no ZIP)'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {activeMidiSummary && (
                      <button
                        type="button"
                        onClick={() => {
                          setAttachedMidiFile(null);
                          setIncludeProjectMidi(false);
                        }}
                        className="p-1.5 rounded bg-[#18181c] hover:bg-rose-500/20 border border-white/[0.08] text-zinc-400 hover:text-rose-300"
                        title="Remover MIDI original"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <label className="px-2.5 py-1 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-200 cursor-pointer">
                      <input
                        type="file"
                        accept=".mid,.midi"
                        className="hidden"
                        onChange={(e) => handleMidiAttachment(e.target.files?.[0] || null)}
                      />
                      {activeMidiSummary ? 'Trocar .mid' : 'Anexar .mid'}
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* YouTube Sync Optional */}
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_130px] gap-2.5">
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                  Link do YouTube (opcional)
                </label>
                <input
                  value={youtubeUrl}
                  onChange={(e) => setYoutubeUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                />
              </div>
              <div>
                <label className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                  <span>Offset YT (ms)</span>
                  <HelpTooltip
                    title="Offset do YouTube (ms)"
                    text="Atrasa ou adianta a sincronização caso o vídeo do YouTube tenha silêncio ou introdução diferente do MP3 original."
                  />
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
              <label className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                <span>Detalhes / Notas do Charter (sem links ou palavrões)</span>
                <span className="font-mono">{description.length}/{MAX_TEXT_LIMITS.description}</span>
              </label>
              <textarea
                rows={2}
                maxLength={MAX_TEXT_LIMITS.description}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Ex: Transcrição completa com viradas nos 3 tons, afinação original e acentos de crash..."
                className="w-full px-2.5 py-1.5 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none resize-none"
              />
            </div>

            {publishing && uploadProgress && (
              <div className="rounded-lg bg-[#09090b] border border-white/[0.09] p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="flex items-center gap-2 text-zinc-200">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#ff4d2e]" />
                    {uploadProgress.label}
                  </span>
                  <span className="font-mono text-zinc-400">{Math.round(uploadProgress.pct)}%</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full bg-[#ff4d2e] transition-all duration-200"
                    style={{ width: `${Math.max(5, uploadProgress.pct)}%` }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
              <div className="flex flex-col gap-0.5">
                <span className="inline-flex items-center gap-1.5 text-[10px] text-zinc-400">
                  <ShieldCheck className="w-3 h-3 text-emerald-500/80" />
                  Moderação automática: filtro PT/EN + bloqueio de URLs + análise SafeSearch de capa
                </span>
                {quota && !isEditing && (
                  <span className="text-[10px] font-mono text-zinc-500">
                    Cota: {quota.songsPublished}/{quota.maxSongs} músicas · {quota.dailyUsed}/{quota.dailyLimit} envios hoje · {quota.hourlyRemaining}/{quota.hourlyLimit} nesta hora
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={publishing}
                  className="px-3.5 py-1.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
                  title="Fecha a janela mantendo suas alterações salvas"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={publishing || cooldownSec > 0 || (!isEditing && eventsToPublish.length === 0)}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {publishing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : cooldownSec > 0 ? (
                    <Clock className="w-3.5 h-3.5" />
                  ) : isEditing ? (
                    <History className="w-3.5 h-3.5" />
                  ) : (
                    <Globe className="w-3.5 h-3.5" />
                  )}
                  {publishing
                    ? 'Validando...'
                    : cooldownSec > 0
                      ? `Aguarde ${cooldownSec}s`
                      : isEditing && editingSong
                        ? `Salvar v${editingSong.version + 1}`
                        : 'Publicar na Comunidade'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
      <ImageCropModal
        file={coverCropFile}
        title="Editar capa do álbum"
        shape="square"
        outputSize={400}
        maxBytes={45 * 1024}
        confirmLabel="Salvar"
        onClose={() => setCoverCropFile(null)}
        onConfirm={(compressedDataUrl) => {
          setCoverDataUrl(compressedDataUrl);
          setCoverCropFile(null);
        }}
      />
    </div>
  );
};
