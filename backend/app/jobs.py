from __future__ import annotations

import json
import shutil
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional

from .models import (
    BpmPoint,
    DrumHit,
    JobStatus,
    ProjectData,
    SongMetadata,
    StemUrls,
    TranscriptionOptions,
    WaveformData,
)
from .rlrr import compute_stats
from .separator import get_best_device, separate_drums_and_backing
from .transcriber import decode_activations_to_events, run_neural_activations

DATA_ROOT = Path(__file__).resolve().parent.parent / "data" / "projects"
DATA_ROOT.mkdir(parents=True, exist_ok=True)


class StudioManager:
    def __init__(self) -> None:
        self._jobs: Dict[str, JobStatus] = {}
        self._lock = threading.Lock()
        self._executor = ThreadPoolExecutor(max_workers=2)

    def project_dir(self, project_id: str) -> Path:
        safe_id = "".join(c for c in project_id if c.isalnum() or c in ("-", "_"))
        return DATA_ROOT / safe_id

    def save_project(self, project: ProjectData) -> ProjectData:
        pdir = self.project_dir(project.project_id)
        pdir.mkdir(parents=True, exist_ok=True)
        project.stats = compute_stats(project.events)
        (pdir / "project.json").write_text(
            project.model_dump_json(indent=2),
            encoding="utf-8",
        )
        return project

    def load_project(self, project_id: str) -> Optional[ProjectData]:
        pfile = self.project_dir(project_id) / "project.json"
        if not pfile.exists():
            return None
        return ProjectData.model_validate_json(pfile.read_text(encoding="utf-8"))

    def list_projects(self) -> List[Dict[str, object]]:
        items: List[Dict[str, object]] = []
        if not DATA_ROOT.exists():
            return items
        for pdir in sorted(DATA_ROOT.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            pfile = pdir / "project.json"
            if not pfile.is_file():
                continue
            try:
                data = json.loads(pfile.read_text(encoding="utf-8"))
                meta = data.get("metadata", {})
                items.append(
                    {
                        "project_id": data.get("project_id", pdir.name),
                        "source_type": data.get("source_type", "audio"),
                        "title": meta.get("title", "Untitled"),
                        "artist": meta.get("artist", "Unknown"),
                        "bpm": meta.get("bpm", 120),
                        "length": meta.get("length", 0),
                        "note_count": len(data.get("events", [])),
                        "has_stems": bool(data.get("stems", {}).get("drums")),
                    }
                )
            except Exception:
                continue
        return items

    def delete_project(self, project_id: str) -> bool:
        pdir = self.project_dir(project_id)
        if pdir.exists() and pdir.is_dir():
            shutil.rmtree(pdir)
            return True
        return False

    def get_job(self, job_id: str) -> Optional[JobStatus]:
        with self._lock:
            return self._jobs.get(job_id)

    def _update_job(self, job_id: str, **kwargs) -> None:
        with self._lock:
            if job_id in self._jobs:
                current = self._jobs[job_id]
                self._jobs[job_id] = current.model_copy(update=kwargs)

    def start_audio_pipeline(
        self,
        uploaded_file_path: Path,
        original_filename: str,
        title: str,
        artist: str,
        options: TranscriptionOptions,
    ) -> JobStatus:
        job_id = str(uuid.uuid4())[:12]
        project_id = f"proj_{uuid.uuid4().hex[:10]}"
        device = get_best_device()
        status = JobStatus(
            job_id=job_id,
            status="queued",
            progress=2.0,
            stage="queued",
            message="Na fila para separação de bateria por IA...",
            device=device,
            project_id=project_id,
        )
        with self._lock:
            self._jobs[job_id] = status

        self._executor.submit(
            self._run_audio_job,
            job_id,
            project_id,
            uploaded_file_path,
            original_filename,
            title,
            artist,
            options,
        )
        return status

    def _run_audio_job(
        self,
        job_id: str,
        project_id: str,
        uploaded_file_path: Path,
        original_filename: str,
        title: str,
        artist: str,
        options: TranscriptionOptions,
    ) -> None:
        pdir = self.project_dir(project_id)
        pdir.mkdir(parents=True, exist_ok=True)
        try:
            self._update_job(job_id, status="running", progress=4.0, stage="separating")

            def _cb(pct: float, msg: str) -> None:
                stage = "separating" if pct < 74 else "transcribing"
                self._update_job(job_id, progress=pct, stage=stage, message=msg)

            sep_res = separate_drums_and_backing(
                uploaded_file_path,
                pdir,
                model_name=options.model,
                progress_cb=_cb,
            )

            drums_wav: Path = sep_res["drums_wav"]  # type: ignore[assignment]
            cache_npz = pdir / "activations.npz"

            run_neural_activations(drums_wav, cache_npz, progress_cb=_cb)

            self._update_job(
                job_id,
                progress=92.0,
                stage="classifying",
                message="Classificando bumbo, caixa, chimbal (aberto/fechado), tons e pratos...",
            )

            events, bpm_events, bpm, duration = decode_activations_to_events(
                drums_wav,
                cache_npz,
                options,
            )

            clean_title = title.strip() or Path(original_filename).stem.replace("_", " ").strip() or "AI Drum Chart"
            clean_artist = artist.strip() or "Unknown Artist"

            # Estimate complexity 1-5 from note density (notes/sec)
            nps = len(events) / max(duration, 1.0)
            complexity = 1 if nps < 2.2 else (2 if nps < 3.8 else (3 if nps < 5.5 else (4 if nps < 7.5 else 5)))

            project = ProjectData(
                project_id=project_id,
                source_type="audio",
                metadata=SongMetadata(
                    title=clean_title,
                    artist=clean_artist,
                    creator="ParadidleCreator AI",
                    description=f"Auto-transcribed from {original_filename} via Demucs ({options.model}) + ADTOF Frame_RNN",
                    length=round(float(sep_res["duration"]), 4),
                    complexity=complexity,
                    bpm=bpm,
                    calibration_offset_ms=0,
                ),
                events=events,
                bpm_events=bpm_events,
                stems=StemUrls(
                    original=f"/api/projects/{project_id}/audio/original",
                    song=f"/api/projects/{project_id}/audio/song",
                    drums=f"/api/projects/{project_id}/audio/drums",
                    preview=f"/api/projects/{project_id}/audio/preview",
                ),
                waveform=WaveformData(
                    drums=sep_res["drums_peaks"],  # type: ignore[arg-type]
                    song=sep_res["song_peaks"],    # type: ignore[arg-type]
                    duration=round(float(sep_res["duration"]), 4),
                    peaks_per_second=20,
                ),
                options=options,
                has_activations=True,
                stats=compute_stats(events),
            )
            self.save_project(project)

            self._update_job(
                job_id,
                status="completed",
                progress=100.0,
                stage="done",
                message=f"Concluído! {len(events)} notas de bateria detectadas ({bpm} BPM).",
                device=str(sep_res["device"]),
                project_id=project_id,
            )
        except Exception as exc:
            self._update_job(
                job_id,
                status="failed",
                stage="failed",
                message=f"Erro ao processar áudio: {exc}",
                error=str(exc),
            )
        finally:
            try:
                uploaded_file_path.unlink(missing_ok=True)
            except Exception:
                pass

    def retranscribe_project(self, project_id: str, options: TranscriptionOptions) -> ProjectData:
        project = self.load_project(project_id)
        if not project:
            raise FileNotFoundError("Project not found")
        pdir = self.project_dir(project_id)
        drums_wav = pdir / "drums.wav"
        cache_npz = pdir / "activations.npz"
        if not drums_wav.exists() or not cache_npz.exists():
            raise RuntimeError("Cached neural activations not available for this project.")

        events, bpm_events, bpm, _ = decode_activations_to_events(drums_wav, cache_npz, options)
        project.events = events
        project.bpm_events = bpm_events
        project.metadata.bpm = bpm
        project.options = options
        return self.save_project(project)


studio_manager = StudioManager()
