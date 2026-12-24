from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field


CanonicalDrumId = Literal[
    "kick",
    "snare",
    "hihat",
    "hihat_open",
    "tom1",
    "tom2",
    "floortom",
    "crash15",
    "crash17",
    "ride17",
    "ride20",
]

DifficultyName = Literal["Easy", "Medium", "Hard", "Expert"]


class DrumHit(BaseModel):
    id: str
    time: float = Field(..., ge=0.0)
    instrument: CanonicalDrumId
    velocity: int = Field(default=100, ge=1, le=127)
    loc: int = Field(default=0, ge=0)
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)


class BpmPoint(BaseModel):
    time: float = Field(default=0.0, ge=0.0)
    bpm: float = Field(default=120.0, gt=20.0, lt=400.0)


class ThresholdSettings(BaseModel):
    kick: float = Field(default=0.22, ge=0.05, le=0.95)
    snare: float = Field(default=0.24, ge=0.05, le=0.95)
    toms: float = Field(default=0.30, ge=0.05, le=0.95)
    hihat: float = Field(default=0.22, ge=0.05, le=0.95)
    cymbals: float = Field(default=0.28, ge=0.05, le=0.95)


class TranscriptionOptions(BaseModel):
    model: Literal["htdemucs", "htdemucs_ft"] = "htdemucs_ft"
    thresholds: ThresholdSettings = Field(default_factory=ThresholdSettings)
    quantize_subdivision: Literal[0, 8, 16, 32] = 0
    quantize_strength: float = Field(default=0.65, ge=0.0, le=1.0)
    min_gap_ms: int = Field(default=42, ge=15, le=200)
    split_toms: bool = True
    split_cymbals: bool = True
    detect_open_hihat: bool = True


class SongMetadata(BaseModel):
    title: str = "Untitled Song"
    artist: str = "Unknown Artist"
    creator: str = "ParadidleCreator AI"
    description: str = "Generated with ParadidleCreator AI (Demucs + ADTOF)"
    length: float = 0.0
    complexity: int = Field(default=3, ge=1, le=5)
    bpm: float = 120.0
    calibration_offset_ms: int = 0
    youtube_url: str = ""
    youtube_offset_ms: int = 0


class StemUrls(BaseModel):
    original: Optional[str] = None
    song: Optional[str] = None
    drums: Optional[str] = None
    preview: Optional[str] = None


class WaveformData(BaseModel):
    drums: List[float] = Field(default_factory=list)
    song: List[float] = Field(default_factory=list)
    duration: float = 0.0
    peaks_per_second: int = 20


class ProjectData(BaseModel):
    project_id: str
    source_type: Literal["audio", "midi", "rlrr", "demo"] = "audio"
    metadata: SongMetadata
    events: List[DrumHit] = Field(default_factory=list)
    bpm_events: List[BpmPoint] = Field(default_factory=list)
    stems: StemUrls = Field(default_factory=StemUrls)
    waveform: WaveformData = Field(default_factory=WaveformData)
    options: TranscriptionOptions = Field(default_factory=TranscriptionOptions)
    has_activations: bool = False
    stats: Dict[str, int] = Field(default_factory=dict)


class JobStatus(BaseModel):
    job_id: str
    status: Literal["queued", "running", "completed", "failed"]
    progress: float = Field(default=0.0, ge=0.0, le=100.0)
    stage: str = "queued"
    message: str = ""
    device: str = "cpu"
    project_id: Optional[str] = None
    error: Optional[str] = None


class RetranscribeRequest(BaseModel):
    options: TranscriptionOptions


class ExportRequest(BaseModel):
    metadata: SongMetadata
    events: List[DrumHit]
    bpm_events: List[BpmPoint] = Field(default_factory=list)
    difficulty: DifficultyName = "Expert"
    include_all_difficulties: bool = True
    include_audio_stems: bool = True
    include_midi: bool = True


class UpdateProjectRequest(BaseModel):
    metadata: SongMetadata
    events: List[DrumHit]
    bpm_events: List[BpmPoint] = Field(default_factory=list)
