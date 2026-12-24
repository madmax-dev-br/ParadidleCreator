export type CanonicalDrumId =
  | 'kick'
  | 'snare'
  | 'hihat'
  | 'hihat_open'
  | 'tom1'
  | 'tom2'
  | 'floortom'
  | 'crash15'
  | 'crash17'
  | 'ride17'
  | 'ride20';

export type DifficultyName = 'Easy' | 'Medium' | 'Hard' | 'Expert';
export type DrumKitPreset = 'pearl' | 'zeppelin' | 'metal' | 'tr808';
export type CameraPreset = 'pov' | 'overhead' | 'front' | 'orbit';

export interface DrumHit {
  id: string;
  time: number;
  instrument: CanonicalDrumId;
  velocity: number;
  loc: number;
  confidence: number;
}

export interface BpmPoint {
  time: number;
  bpm: number;
}

export interface ThresholdSettings {
  kick: number;
  snare: number;
  toms: number;
  hihat: number;
  cymbals: number;
}

export interface TranscriptionOptions {
  model: 'htdemucs' | 'htdemucs_ft';
  thresholds: ThresholdSettings;
  quantize_subdivision: 0 | 8 | 16 | 32;
  quantize_strength: number;
  min_gap_ms: number;
  split_toms: boolean;
  split_cymbals: boolean;
  detect_open_hihat: boolean;
}

export interface SongMetadata {
  title: string;
  artist: string;
  creator: string;
  description: string;
  length: number;
  complexity: number;
  bpm: number;
  calibration_offset_ms: number;
  youtube_url: string;
  youtube_offset_ms: number;
}

export interface StemUrls {
  original?: string | null;
  song?: string | null;
  drums?: string | null;
  preview?: string | null;
  midi?: string | null;
  songFileName?: string;
  drumsFileName?: string;
  midiFileName?: string;
}

export interface WaveformData {
  drums: number[];
  song: number[];
  duration: number;
  peaks_per_second: number;
}

export interface ProjectData {
  project_id: string;
  source_type: 'audio' | 'midi' | 'rlrr' | 'demo';
  metadata: SongMetadata;
  events: DrumHit[];
  bpm_events: BpmPoint[];
  stems: StemUrls;
  waveform: WaveformData;
  options: TranscriptionOptions;
  has_activations: boolean;
  stats: Record<string, number>;
}

export interface ProjectSummary {
  project_id: string;
  source_type: string;
  title: string;
  artist: string;
  bpm: number;
  length: number;
  note_count: number;
  has_stems: boolean;
}

export interface JobStatus {
  job_id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: number;
  stage: string;
  message: string;
  device: string;
  project_id?: string | null;
  error?: string | null;
}

export interface MidiTrackInfo {
  index: number;
  name: string;
  total_notes: number;
  drum_notes: number;
  is_channel_10: boolean;
}

export interface MixerState {
  songVolume: number;
  songMuted: boolean;
  drumsVolume: number;
  drumsMuted: boolean;
  synthVolume: number;
  synthMuted: boolean;
  metronomeVolume: number;
  metronomeEnabled: boolean;
  reverbWet: number;
}

export interface PlayScoreState {
  score: number;
  combo: number;
  maxCombo: number;
  perfect: number;
  good: number;
  miss: number;
  lastJudgment: {
    text: 'PERFECT' | 'GOOD' | 'MISS';
    color: string;
    instrument: CanonicalDrumId;
    timestamp: number;
  } | null;
}
