import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Upload,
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
import { drumSynth } from './audio/DrumSynthEngine';
import { stemPlayer } from './audio/StemPlayer';
import { DrumStage3D, DrumStage3DHandle } from './components/DrumStage3D';
import { TimelineEditor } from './components/TimelineEditor';
import { StudioSidebar } from './components/StudioSidebar';
import { ImportModal } from './components/ImportModal';
import { ExportModal } from './components/ExportModal';
import { YouTubeSyncPanel } from './components/YouTubeSyncPanel';

function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

function filterDifficulty(events: DrumHit[], difficulty: DifficultyName): DrumHit[] {
  if (difficulty === 'Expert') return events;
  const sorted = [...events].sort((a, b) => a.time - b.time);
  const lastTime: Record<string, number> = {};
  let lastHand = -1;
  const out: DrumHit[] = [];

  for (const ev of sorted) {
    if (difficulty === 'Hard') {
      if (
        ev.velocity < 56 &&
        (ev.instrument === 'snare' || ev.instrument === 'hihat' || ev.instrument === 'hihat_open')
      ) {
        continue;
      }
      const gap = ev.instrument === 'kick' ? 0.12 : 0.1;
      if (ev.time - (lastTime[ev.instrument] ?? -1) < gap) continue;
      lastTime[ev.instrument] = ev.time;
      out.push(ev);
    } else if (difficulty === 'Medium') {
      if (
        ev.velocity < 66 &&
        (ev.instrument === 'snare' || ev.instrument === 'hihat' || ev.instrument === 'hihat_open')
      ) {
        continue;
      }
      const gap = ev.instrument.startsWith('crash')
        ? 0.35
        : ev.instrument === 'snare'
          ? 0.2
          : ev.instrument === 'kick'
            ? 0.24
            : 0.26;
      if (ev.time - (lastTime[ev.instrument] ?? -1) < gap) continue;
      if (ev.instrument !== 'kick') {
        if (ev.time - lastHand < 0.14 && ev.instrument !== 'snare' && !ev.instrument.startsWith('crash')) {
          continue;
        }
        lastHand = ev.time;
      }
      lastTime[ev.instrument] = ev.time;
      out.push(ev);
    } else {
      // Easy: comfortable groove for beginners (core kick + snare + steady quarter-note hats/ride + main crashes)
      if (ev.instrument === 'tom1' || ev.instrument === 'tom2' || ev.instrument === 'floortom') {
        if (ev.velocity < 96) continue;
      }
      const gap = ev.instrument.startsWith('crash')
        ? 0.85
        : ev.instrument === 'kick'
          ? 0.44
          : ev.instrument === 'snare'
            ? 0.4
            : 0.52;
      if (ev.time - (lastTime[ev.instrument] ?? -1) < gap) continue;
      if (ev.instrument !== 'kick') {
        if (ev.time - lastHand < 0.26 && ev.instrument !== 'snare' && ev.instrument !== 'crash15') {
          continue;
        }
        lastHand = ev.time;
      }
      lastTime[ev.instrument] = ev.time;
      out.push(ev);
    }
  }
  return out;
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

  const [playMode, setPlayMode] = useState(false);
  const [playScore, setPlayScore] = useState<PlayScoreState>(INITIAL_SCORE);
  const [importOpen, setImportOpen] = useState(false);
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

  // Two synchronized clocks derived from the SAME AudioContext:
  //  - audioTimeRef: exact hardware schedule time (used for lookahead audio scheduling)
  //  - visualTimeRef: output-latency compensated visual time (so gems hit white bar + flames at exact ear arrival!)
  const audioTimeRef = useRef(0);
  const visualTimeRef = useRef(0);
  const isPlayingRef = useRef(false);

  // Separate cursors: audio schedules 35ms ahead on ctx.currentTime; visuals fire right at visualTime!
  const lastScheduledAudioIdxRef = useRef(-1);
  const lastVisualHitIdxRef = useRef(-1);
  const lastBeatNumRef = useRef(-1);
  const hitNoteIdsRef = useRef<Set<string>>(new Set());
  const missedNoteIdsRef = useRef<Set<string>>(new Set());

  const activeEvents = useMemo(
    () => filterDifficulty(project.events, difficulty),
    [project.events, difficulty],
  );
  const activeEventsRef = useRef(activeEvents);
  activeEventsRef.current = activeEvents;

  // Whenever activeEvents changes (e.g., switching Expert -> Easy/Medium live, editing notes, or re-transcribing),
  // immediately resync the audio lookahead & visual hit cursors to the new array indices!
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
  const mixerRef = useRef(mixer);
  mixerRef.current = mixer;
  const playModeRef = useRef(playMode);
  playModeRef.current = playMode;
  const mutedLanesRef = useRef(mutedLanes);
  mutedLanesRef.current = mutedLanes;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const loopRangeRef = useRef(loopRange);
  loopRangeRef.current = loopRange;
  const projectRef = useRef(project);
  projectRef.current = project;

  // Health check + preload real studio Black Pearl acoustic kit immediately
  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.status === 'ok') {
          setBackendOnline(true);
          setBackendDevice(d.device || 'cpu');
        }
      })
      .catch(() => setBackendOnline(false));

    const unsubKit = drumSynth.subscribeLoaded(() => setKitLoaded(drumSynth.isKitLoaded()));
    void drumSynth.preloadKit('pearl').then(() => setKitLoaded(drumSynth.isKitLoaded()));

    const unsubStem = stemPlayer.subscribe(() => setStemsLoading(stemPlayer.isLoading()));
    return () => {
      unsubKit();
      unsubStem();
    };
  }, []);

  // Load & decode WebAudio stems when project changes
  useEffect(() => {
    void stemPlayer.loadStems(project.stems?.song, project.stems?.drums);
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

  // User hits a drum (mouse click on 3D kit, bottom pad, keyboard, or Web MIDI E-Drum)
  const handleUserPadHit = useCallback((instrument: CanonicalDrumId, velocity = 114) => {
    drumSynth.trigger(instrument, velocity);
    stageRef.current?.triggerHitVisual(instrument, velocity, true);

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

  // Web MIDI API support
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
      // Start unified AudioContext master clock (even for MIDI/Demo without OGG stems!)
      stemPlayer.playAt(Math.max(0, audioTimeRef.current + offsetSec));
      isPlayingRef.current = true;
      setIsPlaying(true);
    }
  }, [resetCursorsForTime]);

  const stopPlayback = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    stemPlayer.pause();
    seekTo(loopRangeRef.current ? loopRangeRef.current[0] : 0);
    if (playModeRef.current) setPlayScore(INITIAL_SCORE);
  }, [seekTo]);

  // Global keyboard handler
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        if (playModeRef.current) {
          handleUserPadHit('kick', 118);
        } else {
          togglePlay();
        }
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
  }, [handleUserPadHit, togglePlay]);

  // --- SAMPLE-ACCURATE UNIFIED AUDIO + VISUAL SCHEDULER LOOP ---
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

      // Master hardware AudioContext clock!
      const rawAudioTime = stemPlayer.getAudioTime();
      if (rawAudioTime === null) return;

      const songAudioTime = Math.max(0, rawAudioTime - offsetSec);
      // Compensate visual clock by AudioContext hardware outputLatency so visual impact === sound arrival!
      const outputLatency = drumSynth.getOutputLatencySec();
      const songVisualTime = Math.max(0, songAudioTime - outputLatency * rate);

      audioTimeRef.current = songAudioTime;
      visualTimeRef.current = songVisualTime;

      // A-B Loop
      const lr = loopRangeRef.current;
      if (lr && songAudioTime >= lr[1]) {
        seekTo(lr[0]);
        return;
      }

      // End of Song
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

      // 1) ZERO-LATENCY LOOKAHEAD AUDIO SCHEDULER (35ms ahead directly on AudioContext timeline!)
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

      // 2) VISUAL HIT EXPLOSION & DRUMSTICK IMPACT (fires right at visualTime === ev.time!)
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

      // 3) Play Mode Missed Note Detector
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

      // 4) Sample-Accurate Metronome Lookahead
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

  const persistProjectIfRemote = useCallback((updated: ProjectData) => {
    if (updated.source_type === 'demo') return;
    void fetch(`/api/projects/${updated.project_id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: updated.metadata,
        events: updated.events,
        bpm_events: updated.bpm_events,
      }),
    }).catch(() => {});
  }, []);

  const handleProjectLoaded = (loaded: ProjectData, tracks?: MidiTrackInfo[]) => {
    stopPlayback();
    setProject(loaded);
    setMidiTracks(tracks || []);
    setSelectedNoteId(null);
    setLoopRange(null);
    setPlayScore(INITIAL_SCORE);
    if (loaded.stems?.song || loaded.stems?.drums) {
      setMixer((m) => ({
        ...m,
        songVolume: 0.88,
        songMuted: false,
        drumsVolume: 0.22,
        drumsMuted: false,
        synthVolume: 0.88,
        synthMuted: false,
      }));
    }
    seekTo(0);
  };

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

  const handleRetranscribe = async (options: TranscriptionOptions) => {
    setRetranscribing(true);
    try {
      const res = await fetch(`/api/projects/${project.project_id}/retranscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ options }),
      });
      if (res.ok) {
        const updated: ProjectData = await res.json();
        setProject(updated);
        resetCursorsForTime(visualTimeRef.current);
      }
    } finally {
      setRetranscribing(false);
    }
  };

  const handleSwitchMidiTrack = async (trackIndex: number) => {
    const res = await fetch(`/api/projects/${project.project_id}/midi-track?track_index=${trackIndex}`, {
      method: 'POST',
    });
    if (res.ok) {
      const data = await res.json();
      setProject(data.project);
      setMidiTracks(data.tracks || []);
      resetCursorsForTime(visualTimeRef.current);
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

  return (
    <div className="h-screen w-screen flex flex-col bg-[#09090b] text-zinc-100 overflow-hidden">
      {/* Slim Matte Pro-Audio Top Transport Header (48px) */}
      <header className="h-12 px-3.5 flex items-center justify-between gap-3 bg-[#111114] border-b border-white/[0.07] shrink-0 z-30">
        {/* Left: Crisp Minimal Brand & Active Song */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" className="text-zinc-100">
              <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.75" />
              <circle cx="12" cy="12" r="3.5" fill="#ff4d2e" />
              <path d="M5.5 6.5L18.5 17.5M18.5 6.5L5.5 17.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.45" />
            </svg>
            <span className="text-[13px] font-semibold tracking-tight text-zinc-100 hidden md:inline">
              Paradidle<span className="text-zinc-500 font-normal">Studio</span>
            </span>
          </div>

          <div className="h-4 w-px bg-white/[0.1] hidden md:block" />

          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-medium text-zinc-100 truncate max-w-[180px] lg:max-w-[260px]">
              {project.metadata.title}
            </span>
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 shrink-0">
              {Math.round(project.metadata.bpm)} BPM
            </span>
            {stemsLoading && (
              <span className="flex items-center gap-1 text-[10px] font-mono text-zinc-400">
                <Loader2 className="w-3 h-3 animate-spin" /> áudio
              </span>
            )}
          </div>
        </div>

        {/* Center: Precision Transport Cluster */}
        <div className="flex items-center gap-2">
          <div className="flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5 gap-0.5">
            <button
              onClick={() => seekTo(0)}
              className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition"
              title="Voltar ao início"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={togglePlay}
              disabled={stemsLoading}
              className={`px-3 py-1 rounded flex items-center gap-1.5 text-[11px] font-semibold transition disabled:opacity-40 ${
                isPlaying
                  ? 'bg-[#ff4d2e] text-white'
                  : 'bg-zinc-100 text-zinc-950 hover:bg-white'
              }`}
              title="Play / Pause (Espaço ou P)"
            >
              {isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
              <span className="hidden sm:inline">{isPlaying ? 'Pausar' : 'Tocar'}</span>
            </button>
            <button
              onClick={stopPlayback}
              className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition"
              title="Parar"
            >
              <Square className="w-3 h-3 fill-current" />
            </button>
          </div>

          <div className="hidden lg:flex items-center bg-[#09090b] border border-white/[0.08] rounded-md px-2.5 py-1 font-mono tabular-nums text-[11px] text-zinc-200">
            <span>{formatTime(displayTime)}</span>
            <span className="text-zinc-600 mx-1">/</span>
            <span className="text-zinc-500">{formatTime(project.metadata.length)}</span>
          </div>

          <select
            value={playbackRate}
            onChange={(e) => setPlaybackRate(parseFloat(e.target.value))}
            className="hidden sm:block bg-[#09090b] border border-white/[0.08] rounded-md px-2 py-1 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-white/25"
            title="Velocidade"
          >
            <option value={0.5}>0.50×</option>
            <option value={0.75}>0.75×</option>
            <option value={0.9}>0.90×</option>
            <option value={1.0}>1.00×</option>
            <option value={1.15}>1.15×</option>
            <option value={1.25}>1.25×</option>
          </select>

          <div className="hidden xl:flex items-center bg-[#09090b] border border-white/[0.08] rounded-md p-0.5">
            {(['Easy', 'Medium', 'Hard', 'Expert'] as DifficultyName[]).map((d) => (
              <button
                key={d}
                onClick={() => setDifficulty(d)}
                className={`px-2 py-0.5 rounded text-[10px] font-medium transition ${
                  difficulty === d ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {d}
              </button>
            ))}
          </div>
        </div>

        {/* Right: Clean Utility Actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setImportOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-semibold transition"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Importar MP3 / MIDI</span>
          </button>

          <button
            onClick={() => setYoutubeOpen((v) => !v)}
            className={`p-1.5 rounded-md border transition ${
              youtubeOpen
                ? 'bg-zinc-800 border-white/20 text-white'
                : 'bg-transparent border-white/[0.08] text-zinc-400 hover:text-zinc-100 hover:border-white/20'
            }`}
            title="YouTube Sync"
          >
            <Youtube className="w-4 h-4" />
          </button>

          <button
            onClick={() => setExportOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.12] text-zinc-100 text-[11px] font-medium transition"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Exportar</span>
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <div className="flex-[60] min-h-[280px] relative">
            <DrumStage3D
              ref={stageRef}
              events={activeEvents}
              bpm={project.metadata.bpm}
              visualTimeRef={visualTimeRef}
              hitNoteIdsRef={hitNoteIdsRef}
              isPlaying={isPlaying}
              playMode={playMode}
              onTogglePlayMode={handleTogglePlayMode}
              onPadHit={handleUserPadHit}
              playScore={playScore}
              mutedLanes={mutedLanes}
            />
          </div>
          <div className="flex-[40] min-h-[210px]">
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

      <ImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onProjectLoaded={handleProjectLoaded}
        backendOnline={backendOnline}
        backendDevice={backendDevice}
      />

      <ExportModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        project={project}
        activeDifficulty={difficulty}
        backendOnline={backendOnline}
      />

      <YouTubeSyncPanel
        isOpen={youtubeOpen}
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
