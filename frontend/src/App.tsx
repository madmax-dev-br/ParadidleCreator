import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Cpu,
  Download,
  Drum,
  FileMusic,
  Globe,
  HardDriveDownload,
  History,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RotateCcw,
  Square,
  Upload,
  UserCircle2,
  X,
  Youtube,
} from 'lucide-react';
import {
  CanonicalDrumId,
  DifficultyName,
  DrumHit,
  DrumKitPreset,
  MidiTrackInfo,
  MixerState,
  PlayScoreState,
  ProjectData,
  SongMetadata,
  TranscriptionOptions,
} from './types/paradiddle';
import { DEMO_PROJECTS } from './utils/demoCharts';
import { KEY_TO_DRUM, MIDI_NOTE_TO_DRUM } from './utils/drumKitConfig';
import { filterDifficultyShared, parseMidiClient } from './utils/browserEngine';
import { getProjectMedia, MAX_SONG_DURATION_SEC } from './utils/localMediaStore';
import {
  hasBrowserActivations,
  retranscribeBrowserProject,
} from './utils/adtofBrowserAI';
import {
  apiUrl,
  discoverAiBackend,
  resolveStemUrl,
} from './utils/apiBase';
import { drumSynth } from './audio/DrumSynthEngine';
import { stemPlayer } from './audio/StemPlayer';
import { auth, onAuthStateChanged, signOut, User } from './firebase/config';
import {
  CommunitySongMeta,
  downloadCommunitySongZip,
  loadCommunitySongFull,
} from './firebase/communityService';
import { DrumStage3D, DrumStage3DHandle } from './components/DrumStage3D';
import { TimelineEditor } from './components/TimelineEditor';
import { DrumSheetMusic } from './components/DrumSheetMusic';
import { StudioSidebar } from './components/StudioSidebar';
import { ImportModal, ImportTab } from './components/ImportModal';
import { ExportModal } from './components/ExportModal';
import { YouTubeSyncPanel } from './components/YouTubeSyncPanel';
import { AuthModal } from './components/AuthModal';
import { PublishModal } from './components/PublishModal';
import { CommunityView } from './components/CommunityView';
import { MySongsView } from './components/MySongsView';
import { SongPageView } from './components/SongPageView';
import { QuestAppLaunchModal } from './components/QuestAppLaunchModal';
import { DesktopAppView } from './components/DesktopAppView';
import { McpView } from './components/McpView';

type AppRoute = 'community' | 'profile' | 'studio' | 'desktop' | 'mcp';

function parseHashRoute(): { route: AppRoute; songId: string | null; communitySongId: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw || raw === 'community' || raw === 'comunidade') {
    return { route: 'community', songId: null, communitySongId: null };
  }
  if (raw.startsWith('song/') || raw.startsWith('community/')) {
    const id = decodeURIComponent(raw.slice(raw.indexOf('/') + 1).split('?')[0]);
    return { route: 'community', songId: null, communitySongId: id || null };
  }
  if (raw === 'profile' || raw === 'perfil' || raw === 'my-songs' || raw === 'minhas-musicas') {
    return { route: 'profile', songId: null, communitySongId: null };
  }
  if (raw === 'desktop' || raw === 'quest' || raw === 'app' || raw === 'install' || raw === 'instalar') {
    return { route: 'desktop', songId: null, communitySongId: null };
  }
  if (raw === 'mcp' || raw === 'api' || raw === 'api-keys') {
    return { route: 'mcp', songId: null, communitySongId: null };
  }
  if (raw.startsWith('studio/')) {
    const id = decodeURIComponent(raw.slice('studio/'.length).split('?')[0]);
    return { route: 'studio', songId: id || null, communitySongId: null };
  }
  if (raw === 'studio') {
    return { route: 'studio', songId: null, communitySongId: null };
  }
  return { route: 'community', songId: null, communitySongId: null };
}

const INITIAL_SCORE: PlayScoreState = {
  score: 0,
  combo: 0,
  maxCombo: 0,
  perfect: 0,
  good: 0,
  miss: 0,
  lastJudgment: null,
};

export default function App() {
  const initialParsed = parseHashRoute();
  const [route, setRoute] = useState<AppRoute>(initialParsed.route);
  const [activeCommunitySongId, setActiveCommunitySongId] = useState<string | null>(initialParsed.songId);
  const [selectedSongPageId, setSelectedSongPageId] = useState<string | null>(initialParsed.communitySongId);
  const [selectedSongPageMeta, setSelectedSongPageMeta] = useState<CommunitySongMeta | null>(null);
  const [selectedSongPageTab, setSelectedSongPageTab] = useState<'comments' | 'versions'>('comments');
  const [loadingRemoteSong, setLoadingRemoteSong] = useState(false);

  const [user, setUser] = useState<User | null>(null);
  const [, setProfileVersionTick] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => initialParsed.route === 'studio' || (typeof window !== 'undefined' && window.innerWidth < 900),
  );
  const [authOpen, setAuthOpen] = useState(false);
  const [authReason, setAuthReason] = useState<string | undefined>(undefined);
  const [pendingPublishAfterAuth, setPendingPublishAfterAuth] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [editingSong, setEditingSong] = useState<CommunitySongMeta | null>(null);
  const [editIncludesChart, setEditIncludesChart] = useState(true);
  const [questMissingSong, setQuestMissingSong] = useState<CommunitySongMeta | null>(null);
  const [communityRefreshToken, setCommunityRefreshToken] = useState(0);
  const questLaunchCleanupRef = useRef<(() => void) | null>(null);

  const [project, setProject] = useState<ProjectData>(() => structuredClone(DEMO_PROJECTS[0]));
  const [difficulty, setDifficulty] = useState<DifficultyName>('Expert');
  const [kitPreset, setKitPreset] = useState<DrumKitPreset>('pearl');
  const [kitLoaded, setKitLoaded] = useState(false);
  const [stemsLoading, setStemsLoading] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [displayTime, setDisplayTime] = useState(0);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [mutedLanes, setMutedLanes] = useState<Set<CanonicalDrumId>>(() => new Set());
  const [loopRange, setLoopRange] = useState<[number, number] | null>(null);
  const [stageView, setStageView] = useState<'3d' | 'sheet'>('3d');

  const [playMode, setPlayMode] = useState(false);
  const [playScore, setPlayScore] = useState<PlayScoreState>(INITIAL_SCORE);
  const [isRecording, setIsRecording] = useState(false);
  const [recordCountIn, setRecordCountIn] = useState<number | null>(null);
  const [recordQuantize, setRecordQuantize] = useState<0 | 8 | 16>(16);
  const [recordOverdub, setRecordOverdub] = useState(true);
  const [recordedHitsCount, setRecordedHitsCount] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [importInitialTab, setImportInitialTab] = useState<ImportTab>('audio');
  const [exportOpen, setExportOpen] = useState(false);
  const [youtubeOpen, setYoutubeOpen] = useState(false);
  const [backendDevice, setBackendDevice] = useState('cpu');
  const [backendOnline, setBackendOnline] = useState(false);
  const [retranscribing, setRetranscribing] = useState(false);
  const [midiDevices, setMidiDevices] = useState<string[]>([]);
  const [midiTracks, setMidiTracks] = useState<MidiTrackInfo[]>([]);

  const [mixer, setMixer] = useState<MixerState>({
    songVolume: 0.85,
    songMuted: false,
    drumsVolume: 0.25,
    drumsMuted: false,
    synthVolume: 0.9,
    synthMuted: false,
    metronomeVolume: 0.45,
    metronomeEnabled: false,
    reverbWet: 0.16,
  });

  const stageRef = useRef<DrumStage3DHandle | null>(null);
  const audioTimeRef = useRef(0);
  const visualTimeRef = useRef(0);
  const isPlayingRef = useRef(false);
  const lastScheduledAudioIdxRef = useRef(-1);
  const lastVisualHitIdxRef = useRef(-1);
  const lastBeatNumRef = useRef(-1);
  const hitNoteIdsRef = useRef<Set<string>>(new Set());
  const missedNoteIdsRef = useRef<Set<string>>(new Set());

  const activeEvents = useMemo(
    () => filterDifficultyShared(project.events, difficulty),
    [project.events, difficulty],
  );
  const activeEventsRef = useRef(activeEvents);
  activeEventsRef.current = activeEvents;
  const mixerRef = useRef(mixer);
  mixerRef.current = mixer;
  const playModeRef = useRef(playMode);
  playModeRef.current = playMode;
  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;
  const recordQuantizeRef = useRef(recordQuantize);
  recordQuantizeRef.current = recordQuantize;
  const countInTimerRef = useRef<number | null>(null);
  const mutedLanesRef = useRef(mutedLanes);
  mutedLanesRef.current = mutedLanes;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const loopRangeRef = useRef(loopRange);
  loopRangeRef.current = loopRange;
  const projectRef = useRef(project);
  projectRef.current = project;
  const routeRef = useRef(route);
  routeRef.current = route;

  // Resync playback cursors whenever activeEvents changes (switching difficulty live or editing notes)
  useEffect(() => {
    const curAudio = audioTimeRef.current;
    const curVisual = visualTimeRef.current;
    let aIdx = -1;
    let vIdx = -1;
    for (let i = 0; i < activeEvents.length; i++) {
      if (activeEvents[i].time <= curAudio + 0.002) aIdx = i;
      if (activeEvents[i].time <= curVisual + 0.002) vIdx = i;
      if (activeEvents[i].time > Math.max(curAudio, curVisual) + 0.01) break;
    }
    lastScheduledAudioIdxRef.current = aIdx;
    lastVisualHitIdxRef.current = vIdx;
  }, [activeEvents]);

  // Firebase Auth listener
  useEffect(() => {
    return onAuthStateChanged(auth, (u) => {
      setUser(u);
      if (!u) {
        setEditingSong(null);
      }
      if (u && pendingPublishAfterAuth) {
        setPendingPublishAfterAuth(false);
        setAuthOpen(false);
        setPublishOpen(true);
      }
    });
  }, [pendingPublishAfterAuth]);

  // Hash router listener
  useEffect(() => {
    const onHash = () => {
      const parsed = parseHashRoute();
      setRoute(parsed.route);
      setSelectedSongPageId(parsed.communitySongId);
      if (!parsed.communitySongId) {
        setSelectedSongPageMeta(null);
      }
      if (parsed.songId && parsed.songId !== activeCommunitySongId) {
        setActiveCommunitySongId(parsed.songId);
      }
      if (parsed.route !== 'studio' && isPlayingRef.current) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        stemPlayer.pause();
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [activeCommunitySongId]);

  const navigate = useCallback((nextRoute: AppRoute, songId?: string) => {
    if (nextRoute !== 'studio' && isPlayingRef.current) {
      isPlayingRef.current = false;
      setIsPlaying(false);
      stemPlayer.pause();
    }
    if (nextRoute === 'studio' && songId) {
      window.location.hash = `#/studio/${encodeURIComponent(songId)}`;
      setActiveCommunitySongId(songId);
      setSelectedSongPageId(null);
    } else if (nextRoute === 'community' && songId) {
      window.location.hash = `#/song/${encodeURIComponent(songId)}`;
      setSelectedSongPageId(songId);
    } else {
      window.location.hash = `#/${nextRoute}`;
      if (nextRoute === 'community') {
        setSelectedSongPageId(null);
        setSelectedSongPageMeta(null);
      }
    }
    if (nextRoute === 'studio') {
      setSidebarCollapsed(true);
    }
    setRoute(nextRoute);
  }, []);

  // Load community song directly if opened via deep-link #/studio/:songId
  useEffect(() => {
    if (route !== 'studio' || !activeCommunitySongId) return;
    if (projectRef.current.project_id === `community_${activeCommunitySongId}`) return;
    let cancelled = false;
    setLoadingRemoteSong(true);
    loadCommunitySongFull(activeCommunitySongId)
      .then(({ project: loaded, meta }) => {
        if (cancelled) return;
        setProject(loaded);
        setSelectedNoteId(null);
        setLoopRange(null);
        if (user && meta.authorUid === user.uid) {
          setEditingSong(meta);
          setEditIncludesChart(true);
        } else {
          setEditingSong(null);
        }
        if (loaded.metadata.youtube_url) setYoutubeOpen(true);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingRemoteSong(false);
      });
    return () => {
      cancelled = true;
    };
  }, [route, activeCommunitySongId, user]);

  // Auto-discover AI backend (same-origin OR local 127.0.0.1:8765 Demucs bridge) + preload acoustic kit
  useEffect(() => {
    void discoverAiBackend().then(({ online, device }) => {
      setBackendOnline(online);
      setBackendDevice(device);
    });

    const unsubKit = drumSynth.subscribeLoaded(() => setKitLoaded(drumSynth.isKitLoaded()));
    void drumSynth.preloadKit('pearl').then(() => setKitLoaded(drumSynth.isKitLoaded()));
    const unsubStem = stemPlayer.subscribe(() => setStemsLoading(stemPlayer.isLoading()));
    return () => {
      unsubKit();
      unsubStem();
    };
  }, []);

  useEffect(() => {
    void stemPlayer.loadStems(resolveStemUrl(project.stems?.song), resolveStemUrl(project.stems?.drums));
    return () => {
      stemPlayer.pause();
    };
  }, [project.project_id, project.stems?.song, project.stems?.drums]);

  useEffect(() => {
    drumSynth.setVolume(mixer.synthVolume, mixer.synthMuted);
    drumSynth.setReverb(mixer.reverbWet);
    stemPlayer.setVolumes(mixer.songVolume, mixer.songMuted, mixer.drumsVolume, mixer.drumsMuted);
  }, [mixer]);

  useEffect(() => {
    drumSynth.setPreset(kitPreset);
    setKitLoaded(drumSynth.isKitLoaded(kitPreset));
  }, [kitPreset]);

  useEffect(() => {
    stemPlayer.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  const handleUserPadHit = useCallback((instrument: CanonicalDrumId, velocity = 114) => {
    drumSynth.trigger(instrument, velocity);
    stageRef.current?.triggerHitVisual(instrument, velocity, true);

    // Live Self-Recording Mode (Keyboard, Touch/Mouse Pads, or Web MIDI Electronic Drum Kit)
    if (isRecordingRef.current && isPlayingRef.current) {
      const proj = projectRef.current;
      const rawT = Math.max(0, visualTimeRef.current);
      const qDiv = recordQuantizeRef.current;
      let hitTime = rawT;
      if (qDiv > 0) {
        const safeBpm = Math.max(40, Math.min(260, proj.metadata.bpm || 120));
        const step = 60 / safeBpm / (qDiv / 4);
        hitTime = Math.max(0, Math.round(rawT / step) * step);
      }
      hitTime = Number(Math.min(MAX_SONG_DURATION_SEC, hitTime).toFixed(4));
      const hitId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const newHit: DrumHit = {
        id: hitId,
        time: hitTime,
        instrument,
        velocity: Math.max(1, Math.min(127, Math.round(velocity))),
        loc: instrument === 'hihat_open' ? 1 : 0,
        confidence: 1.0,
      };
      hitNoteIdsRef.current.add(hitId);
      setRecordedHitsCount((c) => c + 1);
      setProject((prev) => {
        if (prev.events.length >= 12_000) return prev;
        const events = [...prev.events, newHit].sort((a, b) => a.time - b.time);
        const nextLen =
          hitTime + 2 > prev.metadata.length
            ? Math.min(MAX_SONG_DURATION_SEC, Math.ceil(hitTime + 4))
            : prev.metadata.length;
        return {
          ...prev,
          metadata: { ...prev.metadata, length: nextLen },
          events,
          stats: { ...prev.stats, total: events.length },
        };
      });
      return;
    }

    if (!playModeRef.current || !isPlayingRef.current) return;

    const curT = visualTimeRef.current;
    const evs = activeEventsRef.current;
    let bestNote: DrumHit | null = null;
    let bestDelta = Infinity;

    for (const ev of evs) {
      if (hitNoteIdsRef.current.has(ev.id)) continue;
      const sameInst =
        ev.instrument === instrument ||
        (instrument === 'hihat' && ev.instrument === 'hihat_open') ||
        (instrument === 'hihat_open' && ev.instrument === 'hihat');
      if (!sameInst) continue;
      const d = Math.abs(ev.time - curT);
      if (d < 0.145 && d < bestDelta) {
        bestDelta = d;
        bestNote = ev;
      }
    }

    if (bestNote) {
      hitNoteIdsRef.current.add(bestNote.id);
      const isPerfect = bestDelta <= 0.068;
      setPlayScore((prev) => {
        const nextCombo = prev.combo + 1;
        return {
          score: prev.score + (isPerfect ? 100 : 60) * Math.min(4, 1 + Math.floor(nextCombo / 10)),
          combo: nextCombo,
          maxCombo: Math.max(prev.maxCombo, nextCombo),
          perfect: prev.perfect + (isPerfect ? 1 : 0),
          good: prev.good + (isPerfect ? 0 : 1),
          miss: prev.miss,
          lastJudgment: {
            text: isPerfect ? 'PERFECT' : 'GOOD',
            color: isPerfect ? '#34d399' : '#f4f4f5',
            instrument,
            timestamp: Date.now(),
          },
        };
      });
    }
  }, []);

  // Web MIDI API
  useEffect(() => {
    if (!('requestMIDIAccess' in navigator)) return;
    let midiAccess: MIDIAccess | null = null;

    const handleMidiMessage = (msg: MIDIMessageEvent) => {
      if (!msg.data || msg.data.length < 3) return;
      const status = msg.data[0] & 0xf0;
      const note = msg.data[1];
      const vel = msg.data[2];
      if (status === 0x90 && vel > 0) {
        const mapped = MIDI_NOTE_TO_DRUM[note];
        if (mapped) handleUserPadHit(mapped, vel);
      }
    };

    const bindInputs = (access: MIDIAccess) => {
      const names: string[] = [];
      access.inputs.forEach((input) => {
        names.push(input.name || 'MIDI Device');
        input.onmidimessage = handleMidiMessage;
      });
      setMidiDevices(names);
    };

    navigator
      .requestMIDIAccess()
      .then((access) => {
        midiAccess = access;
        bindInputs(access);
        access.onstatechange = () => bindInputs(access);
      })
      .catch(() => {});

    return () => {
      if (midiAccess) {
        midiAccess.inputs.forEach((inp) => {
          inp.onmidimessage = null;
        });
      }
    };
  }, [handleUserPadHit]);

  const resetCursorsForTime = useCallback((sec: number) => {
    const evs = activeEventsRef.current;
    let idx = -1;
    for (let i = 0; i < evs.length; i++) {
      if (evs[i].time < sec - 0.002) idx = i;
      else break;
    }
    lastScheduledAudioIdxRef.current = idx;
    lastVisualHitIdxRef.current = idx;
    const beatSec = 60 / Math.max(40, projectRef.current.metadata.bpm || 120);
    lastBeatNumRef.current = Math.floor(sec / beatSec) - 1;
    hitNoteIdsRef.current.clear();
    missedNoteIdsRef.current.clear();
  }, []);

  const seekTo = useCallback(
    (sec: number) => {
      const dur = Math.max(4, projectRef.current.metadata.length || 20);
      const clamped = Math.max(0, Math.min(dur, sec));
      audioTimeRef.current = clamped;
      visualTimeRef.current = clamped;
      setDisplayTime(clamped);
      resetCursorsForTime(clamped);

      const offsetSec = (projectRef.current.metadata.calibration_offset_ms || 0) / 1000;
      if (isPlayingRef.current) {
        stemPlayer.playAt(Math.max(0, clamped + offsetSec));
      } else {
        stemPlayer.seek(Math.max(0, clamped + offsetSec));
      }
    },
    [resetCursorsForTime],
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
        const startPos = loopRangeRef.current ? loopRangeRef.current[0] : 0;
        audioTimeRef.current = startPos;
        visualTimeRef.current = startPos;
        setDisplayTime(startPos);
      }
      resetCursorsForTime(audioTimeRef.current);
      const offsetSec = (projectRef.current.metadata.calibration_offset_ms || 0) / 1000;
      stemPlayer.playAt(Math.max(0, audioTimeRef.current + offsetSec));
      isPlayingRef.current = true;
      setIsPlaying(true);
    }
  }, [resetCursorsForTime]);

  const cancelCountIn = useCallback(() => {
    if (countInTimerRef.current !== null) {
      window.clearInterval(countInTimerRef.current);
      countInTimerRef.current = null;
    }
    setRecordCountIn(null);
  }, []);

  const stopRecording = useCallback(() => {
    cancelCountIn();
    isRecordingRef.current = false;
    setIsRecording(false);
    isPlayingRef.current = false;
    setIsPlaying(false);
    stemPlayer.pause();
  }, [cancelCountIn]);

  const startLiveRecording = useCallback(() => {
    drumSynth.ensureContext();
    if (isRecordingRef.current || recordCountIn !== null) {
      stopRecording();
      return;
    }
    setPlayMode(false);
    setRecordedHitsCount(0);

    // If Replace mode, clear existing notes from current playhead forward
    const startSec = Math.max(0, audioTimeRef.current);
    if (!recordOverdub) {
      setProject((prev) => ({
        ...prev,
        events: prev.events.filter((e) => e.time < startSec - 0.02),
      }));
    }

    // 4-beat audible & visual count-in before recording begins
    const safeBpm = Math.max(40, Math.min(260, projectRef.current.metadata.bpm || 120));
    const beatMs = Math.round((60 / safeBpm) * 1000);
    let beatsLeft = 4;
    setRecordCountIn(4);
    drumSynth.triggerMetronome(true, Math.max(0.55, mixerRef.current.metronomeVolume));

    if (countInTimerRef.current !== null) window.clearInterval(countInTimerRef.current);
    countInTimerRef.current = window.setInterval(() => {
      beatsLeft -= 1;
      if (beatsLeft > 0) {
        setRecordCountIn(beatsLeft);
        drumSynth.triggerMetronome(false, Math.max(0.55, mixerRef.current.metronomeVolume));
      } else {
        cancelCountIn();
        isRecordingRef.current = true;
        setIsRecording(true);
        resetCursorsForTime(startSec);
        const offsetSec = (projectRef.current.metadata.calibration_offset_ms || 0) / 1000;
        stemPlayer.playAt(Math.max(0, startSec + offsetSec));
        isPlayingRef.current = true;
        setIsPlaying(true);
      }
    }, beatMs);
  }, [recordCountIn, recordOverdub, stopRecording, cancelCountIn, resetCursorsForTime]);

  const stopPlayback = useCallback(() => {
    cancelCountIn();
    isRecordingRef.current = false;
    setIsRecording(false);
    isPlayingRef.current = false;
    setIsPlaying(false);
    stemPlayer.pause();
    seekTo(loopRangeRef.current ? loopRangeRef.current[0] : 0);
    if (playModeRef.current) setPlayScore(INITIAL_SCORE);
  }, [seekTo, cancelCountIn]);

  // Global keyboard handler (only active in Studio view!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (routeRef.current !== 'studio') return;
      if (e.repeat) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape' && isRecordingRef.current) {
        e.preventDefault();
        stopRecording();
        return;
      }

      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        if (playModeRef.current || isRecordingRef.current) handleUserPadHit('kick', 118);
        else togglePlay();
        return;
      }
      if (key === 'p' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        togglePlay();
        return;
      }
      const mapped = KEY_TO_DRUM[key];
      if (mapped) {
        e.preventDefault();
        handleUserPadHit(mapped, 114);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUserPadHit, togglePlay, stopRecording]);

  // Sample-accurate unified WebAudio + visual scheduler loop
  useEffect(() => {
    let raf = 0;
    let uiClockAcc = 0;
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

      const lr = loopRangeRef.current;
      if (lr && songAudioTime >= lr[1]) {
        seekTo(lr[0]);
        return;
      }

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
      const muted = mutedLanesRef.current;

      const LOOKAHEAD_SEC = 0.035;
      if (!playModeRef.current) {
        while (lastScheduledAudioIdxRef.current + 1 < evs.length) {
          const nextEv = evs[lastScheduledAudioIdxRef.current + 1];
          if (nextEv.time <= songAudioTime + LOOKAHEAD_SEC) {
            lastScheduledAudioIdxRef.current++;
            if (!muted.has(nextEv.instrument) && !mixerRef.current.synthMuted) {
              const exactCtxWhen = stemPlayer.songTimeToContextTime(nextEv.time + offsetSec);
              drumSynth.trigger(nextEv.instrument, nextEv.velocity, exactCtxWhen);
            }
          } else {
            break;
          }
        }
      }

      while (lastVisualHitIdxRef.current + 1 < evs.length) {
        const nextEv = evs[lastVisualHitIdxRef.current + 1];
        if (nextEv.time <= songVisualTime) {
          lastVisualHitIdxRef.current++;
          if (!muted.has(nextEv.instrument) && !playModeRef.current) {
            stageRef.current?.triggerHitVisual(nextEv.instrument, nextEv.velocity, false);
          }
        } else {
          break;
        }
      }

      if (playModeRef.current) {
        for (let i = Math.max(0, lastVisualHitIdxRef.current - 12); i <= lastVisualHitIdxRef.current; i++) {
          const ev = evs[i];
          if (!ev || muted.has(ev.instrument)) continue;
          if (
            songVisualTime - ev.time > 0.145 &&
            !hitNoteIdsRef.current.has(ev.id) &&
            !missedNoteIdsRef.current.has(ev.id)
          ) {
            missedNoteIdsRef.current.add(ev.id);
            setPlayScore((prev) => ({
              ...prev,
              combo: 0,
              miss: prev.miss + 1,
              lastJudgment: {
                text: 'MISS',
                color: '#fb7185',
                instrument: ev.instrument,
                timestamp: Date.now(),
              },
            }));
          }
        }
      }

      if (mixerRef.current.metronomeEnabled) {
        const beatSec = 60 / Math.max(40, proj.metadata.bpm || 120);
        const nextBeatIdx = Math.floor((songAudioTime + LOOKAHEAD_SEC) / beatSec);
        if (nextBeatIdx > lastBeatNumRef.current) {
          lastBeatNumRef.current = nextBeatIdx;
          const beatTime = nextBeatIdx * beatSec;
          const when = stemPlayer.songTimeToContextTime(beatTime + offsetSec);
          drumSynth.triggerMetronome(nextBeatIdx % 4 === 0, mixerRef.current.metronomeVolume, when);
        }
      }

      uiClockAcc += dt;
      if (uiClockAcc >= 0.05) {
        uiClockAcc = 0;
        setDisplayTime(songVisualTime);
      }
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [seekTo]);

  const persistProjectIfRemote = useCallback(
    (updated: ProjectData) => {
      if (
        !backendOnline ||
        updated.source_type === 'demo' ||
        updated.project_id.startsWith('community_') ||
        updated.project_id.startsWith('local_') ||
        updated.project_id.startsWith('browser_') ||
        updated.project_id.startsWith('neural_web_')
      ) {
        return;
      }
      void fetch(apiUrl(`/api/projects/${updated.project_id}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          metadata: updated.metadata,
          events: updated.events,
          bpm_events: updated.bpm_events,
        }),
      }).catch(() => {});
    },
    [backendOnline],
  );

  const handleProjectLoaded = (
    loaded: ProjectData,
    tracks?: MidiTrackInfo[],
    communityId?: string,
    ownerMeta?: CommunitySongMeta | null,
    loadOpts?: { armRecord?: boolean; enableMetronome?: boolean },
  ) => {
    stopPlayback();
    setProject(loaded);
    setMidiTracks(tracks || []);
    setSelectedNoteId(null);
    setLoopRange(null);
    setPlayScore(INITIAL_SCORE);
    if (ownerMeta && user && ownerMeta.authorUid === user.uid) {
      setEditingSong(ownerMeta);
      setEditIncludesChart(true);
    } else {
      setEditingSong(null);
      setEditIncludesChart(true);
    }
    if (loaded.stems?.song || loaded.stems?.drums) {
      setMixer((m) => ({
        ...m,
        songVolume: 0.88,
        songMuted: false,
        drumsVolume: 0.22,
        drumsMuted: false,
        synthVolume: 0.88,
        synthMuted: false,
        metronomeEnabled: loadOpts?.enableMetronome ?? m.metronomeEnabled,
      }));
    } else if (loadOpts?.enableMetronome !== undefined) {
      setMixer((m) => ({ ...m, metronomeEnabled: Boolean(loadOpts.enableMetronome) }));
    }
    if (loaded.metadata.youtube_url) {
      setYoutubeOpen(true);
    }
    seekTo(0);
    navigate('studio', communityId);
  };

  const handleOpenAuthPrompt = (reason?: string) => {
    setAuthReason(reason);
    setPendingPublishAfterAuth(false);
    setAuthOpen(true);
  };

  const handleRequestPublish = () => {
    if (!user) {
      setAuthReason('Entre com Google ou e-mail para publicar sua música na comunidade.');
      setPendingPublishAfterAuth(true);
      setAuthOpen(true);
      return;
    }
    if (route === 'studio' && editingSong && editingSong.authorUid === user.uid) {
      setEditIncludesChart(true);
    } else {
      setEditingSong(null);
      setEditIncludesChart(true);
    }
    setPublishOpen(true);
  };

  const handleEditDetailsOnly = (meta: CommunitySongMeta) => {
    if (!user) {
      handleOpenAuthPrompt('Entre na sua conta para editar sua música.');
      return;
    }
    setEditingSong(meta);
    setEditIncludesChart(false);
    setPublishOpen(true);
  };

  const handleOpenSongPage = (
    meta: CommunitySongMeta,
    initialTab: 'comments' | 'versions' = 'comments',
  ) => {
    setSelectedSongPageMeta(meta);
    setSelectedSongPageTab(initialTab);
    navigate('community', meta.id);
  };

  /**
   * Attempts to launch the local Paradiddle Studio Quest 3 Desktop app via custom protocol.
   * If the browser window never loses focus / hides within ~1.4s (meaning no protocol handler
   * is installed on the OS), opens QuestAppLaunchModal explaining the app with download links.
   */
  const handleSendToQuestApp = useCallback((song: CommunitySongMeta) => {
    questLaunchCleanupRef.current?.();
    setQuestMissingSong(null);

    let appOpened = false;
    let blurredAt = 0;

    const cleanup = () => {
      window.clearTimeout(fallbackTimer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
      questLaunchCleanupRef.current = null;
    };

    const onBlur = () => {
      blurredAt = Date.now();
      appOpened = true;
    };

    const onFocus = () => {
      // If blur lasted < 350ms, the OS/browser immediately rejected the unknown protocol
      if (blurredAt > 0 && Date.now() - blurredAt < 350) {
        appOpened = false;
      }
    };

    const onHide = () => {
      appOpened = true;
      cleanup();
    };

    const onVis = () => {
      if (document.hidden) {
        appOpened = true;
        cleanup();
      }
    };

    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);

    const fallbackTimer = window.setTimeout(() => {
      cleanup();
      if (!appOpened && document.visibilityState === 'visible') {
        setQuestMissingSong(song);
      }
    }, 1400);

    questLaunchCleanupRef.current = cleanup;

    const protocolUrl = `paradiddle-studio://install?songId=${encodeURIComponent(song.id)}`;
    const link = document.createElement('a');
    link.href = protocolUrl;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, []);

  useEffect(() => {
    return () => {
      questLaunchCleanupRef.current?.();
    };
  }, []);

  const handleUpdateMetadata = (patch: Partial<SongMetadata>) => {
    setProject((prev) => {
      const next = { ...prev, metadata: { ...prev.metadata, ...patch } };
      persistProjectIfRemote(next);
      return next;
    });
  };

  const handleAddNote = useCallback(
    (time: number, instrument: CanonicalDrumId, velocity = 108) => {
      const newHit: DrumHit = {
        id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        time,
        instrument,
        velocity,
        loc: 0,
        confidence: 1.0,
      };
      setProject((prev) => {
        const events = [...prev.events, newHit].sort((a, b) => a.time - b.time);
        const next = { ...prev, events };
        persistProjectIfRemote(next);
        return next;
      });
      setSelectedNoteId(newHit.id);
    },
    [persistProjectIfRemote],
  );

  const handleDeleteNote = useCallback(
    (id: string) => {
      setProject((prev) => {
        const next = { ...prev, events: prev.events.filter((e) => e.id !== id) };
        persistProjectIfRemote(next);
        return next;
      });
    },
    [persistProjectIfRemote],
  );

  const handleUpdateNote = useCallback(
    (id: string, patch: Partial<DrumHit>) => {
      setProject((prev) => {
        const events = prev.events
          .map((e) => (e.id === id ? { ...e, ...patch } : e))
          .sort((a, b) => a.time - b.time);
        const next = { ...prev, events };
        persistProjectIfRemote(next);
        return next;
      });
    },
    [persistProjectIfRemote],
  );

  const handleRetranscribe = async (
    options: TranscriptionOptions,
  ): Promise<{ ok: boolean; noteCount?: number; error?: string }> => {
    setRetranscribing(true);
    const clonedOptions: TranscriptionOptions = {
      ...options,
      thresholds: { ...options.thresholds },
    };
    try {
      // Allow UI spinner frame to paint before synchronous ONNX activation re-decoding
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

      // Instant client-side neural re-decoding when transcribed via ADTOF ONNX in browser!
      if (hasBrowserActivations(project.project_id)) {
        const decoded = retranscribeBrowserProject(
          project.project_id,
          clonedOptions,
          project.metadata.bpm,
        );
        if (decoded) {
          setProject((prev) => ({
            ...prev,
            events: decoded.events,
            stats: decoded.stats,
            bpm_events: decoded.bpmEvents,
            options: clonedOptions,
          }));
          return { ok: true, noteCount: decoded.events.length };
        }
      }

      if (!backendOnline) {
        return {
          ok: false,
          error: 'Ativações neurais indisponíveis nesta sessão. Reimporte o MP3/WAV no Studio.',
        };
      }

      const res = await fetch(apiUrl(`/api/projects/${project.project_id}/retranscribe`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ options: clonedOptions }),
      });
      if (!res.ok) {
        return { ok: false, error: `Falha ao re-detectar no servidor (HTTP ${res.status}).` };
      }
      const updated: ProjectData = await res.json();
      setProject(updated);
      return { ok: true, noteCount: updated.events.length };
    } catch {
      return { ok: false, error: 'Erro ao recalcular detecção da IA.' };
    } finally {
      setRetranscribing(false);
    }
  };

  const handleSwitchMidiTrack = async (trackIndex: number) => {
    const localMidi = getProjectMedia(project.project_id)?.midiBlob;
    if (localMidi || !backendOnline) {
      if (!localMidi) return;
      try {
        const parsed = parseMidiClient(
          await localMidi.arrayBuffer(),
          project.metadata.title,
          trackIndex,
          project.metadata.artist,
        );
        setProject((prev) => ({
          ...prev,
          events: parsed.events,
          bpm_events: parsed.bpm_events,
          stats: parsed.stats,
          metadata: {
            ...prev.metadata,
            bpm: parsed.metadata.bpm,
            length: Math.max(prev.metadata.length, parsed.metadata.length),
          },
        }));
      } catch {
        // ignore invalid track
      }
      return;
    }
    const res = await fetch(apiUrl(`/api/projects/${project.project_id}/midi-track?track_index=${trackIndex}`), {
      method: 'POST',
    });
    if (res.ok) {
      const data = await res.json();
      setProject(data.project);
      setMidiTracks(data.tracks || []);
    }
  };

  const toggleMuteLane = (inst: CanonicalDrumId) => {
    setMutedLanes((prev) => {
      const next = new Set(prev);
      if (next.has(inst)) next.delete(inst);
      else next.add(inst);
      return next;
    });
  };

  const handleTogglePlayMode = () => {
    setPlayMode((prev) => {
      const next = !prev;
      setPlayScore(INITIAL_SCORE);
      hitNoteIdsRef.current.clear();
      missedNoteIdsRef.current.clear();
      if (next && (project.stems?.song || project.stems?.drums)) {
        setMixer((m) => ({ ...m, songMuted: false, drumsMuted: true, synthMuted: false, synthVolume: 0.95 }));
      }
      return next;
    });
  };

  const isEditingOwnSong = Boolean(
    route === 'studio' && editingSong && user && editingSong.authorUid === user.uid,
  );

  return (
    <div className="h-screen w-screen flex bg-[#09090b] text-zinc-100 overflow-hidden">
      {/* Left Navigation Sidebar (Collapsible Icon Rail <-> Expanded Pro Sidebar) */}
      <aside
        className={`h-full shrink-0 bg-[#111114] border-r border-white/[0.07] flex flex-col justify-between transition-[width] duration-200 z-30 ${
          sidebarCollapsed ? 'w-[60px]' : 'w-[216px]'
        }`}
      >
        <div className="flex flex-col min-h-0">
          {/* Brand Header + Collapse Toggle */}
          <div
            className={`h-12 flex items-center border-b border-white/[0.07] shrink-0 ${
              sidebarCollapsed ? 'justify-center px-1.5' : 'justify-between px-3.5'
            }`}
          >
            {!sidebarCollapsed && (
              <button
                onClick={() => navigate('community')}
                className="flex items-center gap-2 min-w-0 text-left"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" className="text-zinc-100 shrink-0">
                  <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.75" />
                  <circle cx="12" cy="12" r="3.5" fill="#ff4d2e" />
                  <path
                    d="M5.5 6.5L18.5 17.5M18.5 6.5L5.5 17.5"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    opacity="0.45"
                  />
                </svg>
                <span className="text-[13px] font-semibold tracking-tight text-zinc-100 truncate">
                  Paradiddle <span className="text-zinc-500 font-normal">Studio</span>
                </span>
              </button>
            )}

            <button
              onClick={() => setSidebarCollapsed((v) => !v)}
              className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition"
              title={sidebarCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          {/* Primary Publish / Save Version Action */}
          <div className="p-2.5 border-b border-white/[0.06]">
            <button
              onClick={handleRequestPublish}
              title={isEditingOwnSong && editingSong ? `Salvar v${editingSong.version + 1}` : 'Publicar música'}
              className={`w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition ${
                sidebarCollapsed ? 'px-0' : 'px-3'
              }`}
            >
              {isEditingOwnSong && editingSong ? (
                <>
                  <History className="w-4 h-4 shrink-0" />
                  {!sidebarCollapsed && <span>Salvar v{editingSong.version + 1}</span>}
                </>
              ) : (
                <>
                  <Globe className="w-4 h-4 shrink-0" />
                  {!sidebarCollapsed && <span>Publicar música</span>}
                </>
              )}
            </button>
          </div>

          {/* Sidebar Menu Items */}
          <nav className="p-2 space-y-1">
            {(
              [
                ['community', 'Comunidade', Compass],
                ['studio', 'Studio 3D', Drum],
                ['desktop', 'Instalar no Quest', HardDriveDownload],
                ['mcp', 'MCP / API', Cpu],
                ['profile', 'Meu Perfil', UserCircle2],
              ] as const
            ).map(([id, label, Icon]) => {
              const active = route === id;
              return (
                <button
                  key={id}
                  onClick={() => navigate(id)}
                  title={label}
                  className={`relative w-full flex items-center gap-2.5 rounded-lg text-xs transition ${
                    sidebarCollapsed ? 'justify-center py-2.5 px-0' : 'px-3 py-2'
                  } ${
                    active
                      ? 'bg-white/[0.09] text-zinc-100 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] font-medium'
                  }`}
                >
                  {active && (
                    <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r bg-[#ff4d2e]" />
                  )}
                  <Icon
                    className={`w-[18px] h-[18px] shrink-0 ${
                      active ? 'text-[#ff6448]' : 'text-zinc-400'
                    }`}
                  />
                  {!sidebarCollapsed && <span className="truncate">{label}</span>}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Account Panel */}
        <div className="p-2.5 border-t border-white/[0.07] shrink-0">
          {user ? (
            <div
              className={`flex items-center gap-2 ${
                sidebarCollapsed ? 'flex-col' : 'justify-between'
              }`}
            >
              <button
                onClick={() => navigate('profile')}
                className={`flex items-center gap-2.5 rounded-lg hover:bg-white/[0.06] transition min-w-0 ${
                  sidebarCollapsed ? 'p-1 justify-center' : 'p-1.5 flex-1 text-left'
                }`}
                title="Abrir meu perfil e gerenciar minhas músicas"
              >
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Avatar'}
                    className="w-7 h-7 rounded-full border border-white/15 object-cover shrink-0"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-zinc-800 border border-white/15 flex items-center justify-center text-[11px] font-semibold text-zinc-200 shrink-0">
                    {(user.displayName || user.email || 'U').slice(0, 1).toUpperCase()}
                  </div>
                )}
                {!sidebarCollapsed && (
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100 truncate">
                      {user.displayName || user.email?.split('@')[0]}
                    </div>
                    <div className="text-[10px] text-zinc-500 truncate">Meu perfil</div>
                  </div>
                )}
              </button>
              <button
                onClick={() => void signOut(auth)}
                className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-100 hover:bg-white/[0.06] shrink-0"
                title="Sair da conta"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              onClick={() => {
                setAuthReason(undefined);
                setPendingPublishAfterAuth(false);
                setAuthOpen(true);
              }}
              title="Entrar na conta"
              className={`w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-[#18181c] hover:bg-[#222228] border border-white/[0.1] text-zinc-200 text-xs font-medium transition ${
                sidebarCollapsed ? 'px-0' : 'px-3'
              }`}
            >
              <LogIn className="w-4 h-4 shrink-0" />
              {!sidebarCollapsed && <span>Entrar</span>}
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Shell */}
      <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">

      {/* ROUTE 1: COMMUNITY HUB & IN-TAB SONG PAGE (WITH EMBEDDED SOFT 3D STUDIO) */}
      {route === 'community' && (
        selectedSongPageId ? (
          <SongPageView
            songId={selectedSongPageId}
            initialMeta={selectedSongPageMeta}
            initialTab={selectedSongPageTab}
            user={user}
            onBack={() => navigate('community')}
            onRequireAuth={handleOpenAuthPrompt}
            onOpenInFullStudio={(proj, meta, isOwner) =>
              handleProjectLoaded(proj, undefined, meta.id, isOwner ? meta : null)
            }
            onDownloadZip={async (song) => {
              const res = await downloadCommunitySongZip(song);
              if (res) {
                setSelectedSongPageMeta((prev) =>
                  prev && prev.id === song.id ? { ...prev, downloads: res.downloads } : prev,
                );
                setCommunityRefreshToken((n) => n + 1);
              }
            }}
            onSendToQuestApp={handleSendToQuestApp}
            onEditDetails={handleEditDetailsOnly}
            onSongMutated={(patch) => {
              setSelectedSongPageMeta((prev) => (prev && prev.id === patch.id ? { ...prev, ...patch } : prev));
              if (editingSong && editingSong.id === patch.id) {
                setEditingSong((prev) => (prev ? { ...prev, ...patch } : prev));
              }
              setCommunityRefreshToken((n) => n + 1);
            }}
          />
        ) : (
          <CommunityView
            user={user}
            onOpenSongPage={handleOpenSongPage}
            onSendToQuestApp={handleSendToQuestApp}
            refreshToken={communityRefreshToken}
          />
        )
      )}

      {/* ROUTE 1B: CREATOR PROFILE & SONG MANAGEMENT */}
      {route === 'profile' && (
        <MySongsView
          user={user}
          refreshToken={communityRefreshToken}
          onRequireAuth={handleOpenAuthPrompt}
          onOpenSongPage={handleOpenSongPage}
          onEditInStudio={(proj, meta) => handleProjectLoaded(proj, undefined, meta.id, meta)}
          onEditDetailsOnly={handleEditDetailsOnly}
          onSongDeleted={(deletedId) => {
            if (editingSong?.id === deletedId) setEditingSong(null);
            if (selectedSongPageId === deletedId) {
              setSelectedSongPageId(null);
              setSelectedSongPageMeta(null);
            }
            setCommunityRefreshToken((n) => n + 1);
          }}
          onProfileUpdated={() => {
            setUser(auth.currentUser);
            setProfileVersionTick((t) => t + 1);
            setCommunityRefreshToken((n) => n + 1);
          }}
        />
      )}

      {/* ROUTE 2: DESKTOP QUEST 3 APP DOWNLOAD & GUIDE */}
      {route === 'desktop' && <DesktopAppView />}

      {/* ROUTE 2B: MCP SERVER & API KEYS (LOGGED-IN ONLY) */}
      {route === 'mcp' && (
        <McpView user={user} onRequireAuth={handleOpenAuthPrompt} />
      )}

      {/* ROUTE 3: INTEGRATED 3D DRUM STUDIO */}
      {route === 'studio' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* Compact Studio Transport Sub-Bar (42px) */}
          <div className="h-11 px-3.5 flex items-center justify-between gap-2 bg-[#0d0d10] border-b border-white/[0.07] shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              {loadingRemoteSong && <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-400 shrink-0" />}
              <span className="text-xs font-medium text-zinc-100 truncate max-w-[160px] lg:max-w-[230px]">
                {project.metadata.title}
              </span>
              <span className="text-[11px] font-mono tabular-nums text-zinc-500 shrink-0">
                {Math.round(project.metadata.bpm)} BPM
              </span>
              {editingSong && user && editingSong.authorUid === user.uid && (
                <span
                  className="hidden md:inline-flex items-center gap-1.5 pl-2 pr-1 py-0.5 rounded bg-[#18181c] border border-[#ff4d2e]/35 text-[10px] font-mono text-zinc-200 shrink-0"
                  title="Editando sua música publicada — salve como nova versão mantendo o áudio original travado"
                >
                  <Lock className="w-2.5 h-2.5 text-[#ff6f55]" />
                  <span>Editando v{editingSong.version} · áudio travado</span>
                  <button
                    onClick={() => setEditingSong(null)}
                    className="p-0.5 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
                    title="Desvincular para publicar como música nova"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </span>
              )}
              {stemsLoading && (
                <span className="flex items-center gap-1 text-[10px] font-mono text-zinc-400">
                  <Loader2 className="w-3 h-3 animate-spin" /> áudio
                </span>
              )}

              {/* Primary Stage View Switcher: Bateria Virtual | Partitura */}
              <div className="inline-flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5 ml-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setStageView('3d')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition ${
                    stageView === '3d'
                      ? 'bg-zinc-100 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <Drum className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Bateria Virtual</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStageView('sheet')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition ${
                    stageView === 'sheet'
                      ? 'bg-zinc-100 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <FileMusic className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Partitura</span>
                </button>
              </div>
            </div>

            {/* Studio File & Live Recording Actions */}
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Live Self-Recording Controls (Keyboard / Pads / Web MIDI e-drums) */}
              <div className="flex items-center gap-1">
                <button
                  onClick={startLiveRecording}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border transition ${
                    isRecording || recordCountIn !== null
                      ? 'bg-rose-600 hover:bg-rose-500 border-rose-400/50 text-white animate-pulse'
                      : 'bg-[#18181c] hover:bg-[#222228] border-white/[0.12] text-zinc-100'
                  }`}
                  title="Gravar bateria ao vivo com teclado, pads ou bateria eletrônica MIDI (Esc para parar)"
                >
                  {isRecording ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span>Parar REC ({recordedHitsCount})</span>
                    </>
                  ) : recordCountIn !== null ? (
                    <>
                      <Mic className="w-3.5 h-3.5" />
                      <span>Contagem {recordCountIn}...</span>
                    </>
                  ) : (
                    <>
                      <span className="w-2 h-2 rounded-full bg-rose-500" />
                      <span>Gravar</span>
                    </>
                  )}
                </button>

                <button
                  onClick={() => setRecordOverdub((v) => !v)}
                  className="hidden lg:inline-flex px-2 py-1 rounded-md bg-[#111114] hover:bg-[#18181c] border border-white/[0.08] text-[10px] font-mono text-zinc-400 hover:text-zinc-200 transition"
                  title={
                    recordOverdub
                      ? 'Modo Overdub: adiciona novas batidas sem apagar as existentes'
                      : 'Modo Substituir: apaga batidas à frente da agulha ao gravar'
                  }
                >
                  {recordOverdub ? 'Overdub' : 'Substituir'}
                </button>

                <select
                  value={recordQuantize}
                  onChange={(e) => setRecordQuantize(Number(e.target.value) as 0 | 8 | 16)}
                  className="hidden xl:block px-2 py-1 rounded-md bg-[#111114] border border-white/[0.08] text-[10px] font-mono text-zinc-400 focus:outline-none whitespace-nowrap shrink-0"
                  title="Quantização automática ao gravar ao vivo"
                >
                  <option value={0}>REC Livre</option>
                  <option value={8}>REC 1/8</option>
                  <option value={16}>REC 1/16</option>
                </select>
              </div>

              <button
                onClick={() => {
                  setImportInitialTab('audio');
                  setImportOpen(true);
                }}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold transition"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Criar / Importar</span>
              </button>

              <button
                onClick={() => setYoutubeOpen((v) => !v)}
                className={`p-1.5 rounded-md border transition ${
                  youtubeOpen
                    ? 'bg-zinc-800 border-white/20 text-white'
                    : 'bg-transparent border-white/[0.08] text-zinc-400 hover:text-zinc-100'
                }`}
                title="YouTube Sync"
              >
                <Youtube className="w-3.5 h-3.5" />
              </button>

              {/* Hide Export button for built-in "Studio Rock Showcase" demo */}
              {project.project_id !== 'demo_rock_anthem' &&
                project.project_id !== 'demo_rock_groove' &&
                project.metadata.title.trim().toLowerCase() !== 'studio rock showcase' && (
                  <button
                    onClick={() => setExportOpen(true)}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.12] text-zinc-100 text-[11px] font-medium transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Exportar</span>
                  </button>
                )}

              <button
                onClick={handleRequestPublish}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-[11px] font-semibold transition cursor-pointer"
                title={
                  isEditingOwnSong && editingSong
                    ? `Salvar nova versão v${editingSong.version + 1}`
                    : 'Publicar música na comunidade'
                }
              >
                {isEditingOwnSong && editingSong ? (
                  <>
                    <History className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Salvar v{editingSong.version + 1}</span>
                  </>
                ) : (
                  <>
                    <Globe className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Publicar</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Studio 3D Stage + Sequencer + Inspector */}
          <div className="flex flex-1 min-h-0 overflow-hidden">
            <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
              <div className="flex-[60] min-h-[260px] relative">
                {/* Live Recording Count-In & Active REC HUD Overlay */}
                {recordCountIn !== null && (
                  <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/35">
                    <div className="w-24 h-24 rounded-2xl bg-[#111114]/95 border border-rose-500/50 flex flex-col items-center justify-center shadow-2xl">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-rose-400">
                        Prepare-se
                      </span>
                      <span className="text-4xl font-bold font-mono text-white leading-none mt-1">
                        {recordCountIn}
                      </span>
                    </div>
                  </div>
                )}
                {isRecording && (
                  <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1 rounded-full bg-rose-600/90 border border-rose-300/40 text-[11px] font-mono text-white shadow-lg">
                    <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                    <span>
                      GRAVANDO · {recordedHitsCount} notas · Espaço = Bumbo · Esc = Parar
                    </span>
                  </div>
                )}
                <div className={stageView === '3d' ? 'w-full h-full relative' : 'hidden'}>
                  <DrumStage3D
                    ref={stageRef}
                    events={activeEvents}
                    bpm={project.metadata.bpm}
                    visualTimeRef={visualTimeRef}
                    hitNoteIdsRef={hitNoteIdsRef}
                    isPlaying={isPlaying}
                    displayTime={displayTime}
                    duration={project.metadata.length}
                    stemsLoading={stemsLoading}
                    playbackRate={playbackRate}
                    difficulty={difficulty}
                    onSeekStart={() => seekTo(0)}
                    onTogglePlay={togglePlay}
                    onStop={stopPlayback}
                    onChangePlaybackRate={setPlaybackRate}
                    onChangeDifficulty={setDifficulty}
                    playMode={playMode}
                    onTogglePlayMode={handleTogglePlayMode}
                    onPadHit={handleUserPadHit}
                    playScore={playScore}
                    mutedLanes={mutedLanes}
                  />
                </div>
                {stageView === 'sheet' && (
                  <div className="w-full h-full flex flex-col">
                    <div className="flex-1 min-h-0">
                      <DrumSheetMusic
                        events={activeEvents}
                        metadata={project.metadata}
                        difficulty={difficulty}
                        currentTimeRef={visualTimeRef}
                        isPlaying={isPlaying}
                        variant="editor"
                        embedded
                        onSeek={seekTo}
                        selectedNoteId={selectedNoteId}
                        onSelectNote={setSelectedNoteId}
                        onAddNote={handleAddNote}
                        onDeleteNote={handleDeleteNote}
                        onUpdateNote={handleUpdateNote}
                        onPreviewHit={handleUserPadHit}
                      />
                    </div>
                    {/* Compact Transport Bar inside Sheet Music Tab */}
                    <div className="px-3 py-1.5 bg-[#111114] border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 shrink-0">
                      <div className="flex items-center gap-2">
                        <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5 gap-0.5">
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
                            title="Play / Pause (Espaço ou P)"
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

                        <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md px-2.5 py-1 font-mono tabular-nums text-[11px] text-zinc-200">
                          <span>
                            {String(Math.floor(Math.max(0, displayTime) / 60)).padStart(2, '0')}:
                            {(Math.max(0, displayTime) % 60).toFixed(2).padStart(5, '0')}
                          </span>
                          <span className="text-zinc-600 mx-1">/</span>
                          <span className="text-zinc-500">
                            {String(Math.floor(Math.max(0, project.metadata.length) / 60)).padStart(2, '0')}:
                            {(Math.max(0, project.metadata.length) % 60).toFixed(2).padStart(5, '0')}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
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

                        <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5">
                          {(['Easy', 'Medium', 'Hard', 'Expert'] as DifficultyName[]).map((d) => (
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
                  </div>
                )}
              </div>
              <div className="flex-[40] min-h-[200px]">
                <TimelineEditor
                  events={activeEvents}
                  duration={project.metadata.length}
                  bpm={project.metadata.bpm}
                  currentTimeRef={visualTimeRef}
                  isPlaying={isPlaying}
                  waveform={project.waveform}
                  selectedNoteId={selectedNoteId}
                  onSelectNote={setSelectedNoteId}
                  onSeek={seekTo}
                  onAddNote={handleAddNote}
                  onDeleteNote={handleDeleteNote}
                  onUpdateNote={handleUpdateNote}
                  onPreviewHit={handleUserPadHit}
                  mutedLanes={mutedLanes}
                  onToggleMuteLane={toggleMuteLane}
                  loopRange={loopRange}
                  onSetLoopRange={setLoopRange}
                />
              </div>
            </div>

            <StudioSidebar
              project={project}
              mixer={mixer}
              onChangeMixer={(patch) => setMixer((m) => ({ ...m, ...patch }))}
              kitPreset={kitPreset}
              kitLoaded={kitLoaded}
              onChangeKitPreset={setKitPreset}
              onUpdateMetadata={handleUpdateMetadata}
              onRetranscribe={handleRetranscribe}
              retranscribing={retranscribing}
              midiDevices={midiDevices}
              midiTracks={midiTracks}
              onSwitchMidiTrack={handleSwitchMidiTrack}
              backendOnline={backendOnline}
              backendDevice={backendDevice}
            />
          </div>
        </div>
      )}

      {/* Modals */}
      </main>

      <AuthModal
        isOpen={authOpen}
        onClose={() => {
          setAuthOpen(false);
          setPendingPublishAfterAuth(false);
        }}
        reason={authReason}
      />

      <PublishModal
        isOpen={publishOpen}
        onClose={() => setPublishOpen(false)}
        user={user}
        project={project}
        activeDifficulty={difficulty}
        editingSong={editingSong}
        includeChartOnEdit={editIncludesChart}
        onSaveDraftMetadata={handleUpdateMetadata}
        onRequireAuth={() => {
          setPublishOpen(false);
          setPendingPublishAfterAuth(true);
          setAuthOpen(true);
        }}
        onPublished={(songId, newVersion) => {
          setCommunityRefreshToken((n) => n + 1);
          if (editingSong && editingSong.id === songId && newVersion) {
            setEditingSong((prev) =>
              prev
                ? {
                    ...prev,
                    version: newVersion,
                    title: project.metadata.title || prev.title,
                    artist: project.metadata.artist || prev.artist,
                  }
                : null,
            );
          }
        }}
      />

      <QuestAppLaunchModal
        song={questMissingSong}
        onClose={() => setQuestMissingSong(null)}
        onRetryOpen={(song) => handleSendToQuestApp(song)}
        onGoToDesktopPage={() => {
          navigate('desktop');
        }}
        onDownloadZip={(song) => {
          void downloadCommunitySongZip(song).then((res) => {
            if (res) {
              setSelectedSongPageMeta((prev) =>
                prev && prev.id === song.id ? { ...prev, downloads: res.downloads } : prev,
              );
              setCommunityRefreshToken((n) => n + 1);
            }
          });
        }}
      />

      <ImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onProjectLoaded={(p, tr, opts) => handleProjectLoaded(p, tr, undefined, null, opts)}
        backendOnline={backendOnline}
        backendDevice={backendDevice}
        midiDevices={midiDevices}
        initialTab={importInitialTab}
      />

      <ExportModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        project={project}
        activeDifficulty={difficulty}
        backendOnline={backendOnline}
      />

      <YouTubeSyncPanel
        isOpen={youtubeOpen && route === 'studio'}
        onClose={() => setYoutubeOpen(false)}
        youtubeUrl={project.metadata.youtube_url}
        offsetMs={project.metadata.youtube_offset_ms}
        onUpdateUrl={(url) => handleUpdateMetadata({ youtube_url: url })}
        onUpdateOffset={(ms) => handleUpdateMetadata({ youtube_offset_ms: ms })}
        isPlaying={isPlaying}
        currentTimeRef={visualTimeRef}
      />
    </div>
  );
}
