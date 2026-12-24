from __future__ import annotations

import json
import shutil
import tempfile
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from .jobs import studio_manager
from .models import (
    ExportRequest,
    ProjectData,
    RetranscribeRequest,
    TranscriptionOptions,
    UpdateProjectRequest,
)
from .rlrr import (
    build_paradiddle_song_zip,
    build_rlrr_dict,
    compute_stats,
    events_to_midi_bytes,
    parse_midi_bytes,
    parse_rlrr_bytes,
    reduce_difficulty,
    safe_filename,
)
from .separator import get_best_device

app = FastAPI(
    title="ParadidleCreator AI Studio API",
    version="2.0.0",
    description="Open-source AI Drum Separation (Demucs) + Neural Drum Transcription (ADTOF) + Paradiddle .rlrr Creator",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_private_network_cors_header(request, call_next):
    """Allow https://madmax-dev-br.github.io to bridge to local 127.0.0.1:8765 Demucs engine."""
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "device": get_best_device(),
        "models": {
            "separator": ["htdemucs", "htdemucs_ft"],
            "transcriber": "ADTOF-PyTorch Frame_RNN + Acoustic Sub-Classifier",
        },
    }


@app.get("/api/projects")
def list_projects():
    return {"projects": studio_manager.list_projects()}


@app.get("/api/projects/{project_id}", response_model=ProjectData)
def get_project(project_id: str):
    proj = studio_manager.load_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    return proj


@app.put("/api/projects/{project_id}", response_model=ProjectData)
def update_project(project_id: str, payload: UpdateProjectRequest):
    proj = studio_manager.load_project(project_id)
    if not proj:
        proj = ProjectData(
            project_id=project_id,
            source_type="demo",
            metadata=payload.metadata,
            events=payload.events,
            bpm_events=payload.bpm_events,
        )
    else:
        proj.metadata = payload.metadata
        proj.events = payload.events
        proj.bpm_events = payload.bpm_events
    return studio_manager.save_project(proj)


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str):
    ok = studio_manager.delete_project(project_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"deleted": True, "project_id": project_id}


@app.post("/api/upload/audio")
async def upload_audio(
    file: UploadFile = File(...),
    title: str = Form(""),
    artist: str = Form(""),
    options_json: str = Form("{}"),
):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Missing audio filename")
    try:
        opts_raw = json.loads(options_json) if options_json else {}
        options = TranscriptionOptions.model_validate(opts_raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid options_json: {exc}")

    suffix = Path(file.filename).suffix or ".mp3"
    tmp_dir = Path(tempfile.gettempdir()) / "paradidle_uploads"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = tmp_dir / f"{uuid.uuid4().hex}{suffix}"

    with tmp_path.open("wb") as out:
        shutil.copyfileobj(file.file, out)

    job = studio_manager.start_audio_pipeline(
        uploaded_file_path=tmp_path,
        original_filename=file.filename,
        title=title,
        artist=artist,
        options=options,
    )
    return job


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str):
    job = studio_manager.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.post("/api/projects/{project_id}/retranscribe", response_model=ProjectData)
def retranscribe(project_id: str, payload: RetranscribeRequest):
    try:
        return studio_manager.retranscribe_project(project_id, payload.options)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Project not found")
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/upload/midi")
async def upload_midi(
    file: UploadFile = File(...),
    track_index: Optional[int] = Form(None),
):
    raw = await file.read()
    title = Path(file.filename or "Imported_MIDI").stem.replace("_", " ")
    try:
        metadata, hits, bpm_events, tracks = parse_midi_bytes(raw, fallback_title=title, track_index=track_index)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not parse MIDI: {exc}")

    project_id = f"midi_{uuid.uuid4().hex[:10]}"
    project = ProjectData(
        project_id=project_id,
        source_type="midi",
        metadata=metadata,
        events=hits,
        bpm_events=bpm_events,
        stats=compute_stats(hits),
    )
    studio_manager.save_project(project)
    # Persist raw midi for track switching
    (studio_manager.project_dir(project_id) / "source.mid").write_bytes(raw)
    return {"project": project, "tracks": tracks}


@app.post("/api/projects/{project_id}/midi-track")
def switch_midi_track(project_id: str, track_index: int):
    pdir = studio_manager.project_dir(project_id)
    mid_path = pdir / "source.mid"
    existing = studio_manager.load_project(project_id)
    if not existing or not mid_path.exists():
        raise HTTPException(status_code=404, detail="Source MIDI not found")
    metadata, hits, bpm_events, tracks = parse_midi_bytes(
        mid_path.read_bytes(),
        fallback_title=existing.metadata.title,
        track_index=track_index,
    )
    existing.events = hits
    existing.bpm_events = bpm_events
    existing.metadata.length = metadata.length
    existing.metadata.bpm = metadata.bpm
    studio_manager.save_project(existing)
    return {"project": existing, "tracks": tracks}


@app.post("/api/upload/rlrr")
async def upload_rlrr(file: UploadFile = File(...)):
    raw = await file.read()
    title = Path(file.filename or "Imported_RLRR").stem.replace("_", " ")
    try:
        metadata, hits, bpm_events = parse_rlrr_bytes(raw, fallback_title=title)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not parse .rlrr: {exc}")

    project_id = f"rlrr_{uuid.uuid4().hex[:10]}"
    project = ProjectData(
        project_id=project_id,
        source_type="rlrr",
        metadata=metadata,
        events=hits,
        bpm_events=bpm_events,
        stats=compute_stats(hits),
    )
    studio_manager.save_project(project)
    return {"project": project}


@app.get("/api/projects/{project_id}/audio/{stem}")
def serve_stem_audio(project_id: str, stem: str):
    allowed = {
        "song": "song.ogg",
        "drums": "drums.ogg",
        "original": "original.ogg",
        "preview": "preview.ogg",
    }
    if stem not in allowed:
        raise HTTPException(status_code=400, detail="Invalid stem name")
    file_path = studio_manager.project_dir(project_id) / allowed[stem]
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Audio stem not found")
    return FileResponse(
        path=str(file_path),
        media_type="audio/ogg",
        filename=allowed[stem],
    )


@app.post("/api/export/rlrr")
def export_single_rlrr(payload: ExportRequest):
    diff_events = reduce_difficulty(payload.events, payload.difficulty)
    rlrr = build_rlrr_dict(
        metadata=payload.metadata,
        events=diff_events,
        bpm_events=payload.bpm_events,
        song_tracks=["song.ogg"] if payload.include_audio_stems else [],
        drum_tracks=["drums.ogg"] if payload.include_audio_stems else [],
        song_preview="preview.ogg" if payload.include_audio_stems else "",
    )
    fname = f"{safe_filename(payload.metadata.title)}_{payload.difficulty}.rlrr"
    return Response(
        content=json.dumps(rlrr, indent=4, ensure_ascii=False).encode("utf-8"),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.post("/api/export/midi")
def export_midi(payload: ExportRequest):
    diff_events = reduce_difficulty(payload.events, payload.difficulty)
    midi_bytes = events_to_midi_bytes(payload.metadata, diff_events, payload.bpm_events)
    fname = f"{safe_filename(payload.metadata.title)}_{payload.difficulty}.mid"
    return Response(
        content=midi_bytes,
        media_type="audio/midi",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.post("/api/projects/{project_id}/export/zip")
def export_project_zip(project_id: str, payload: ExportRequest):
    pdir = studio_manager.project_dir(project_id)
    song_ogg = pdir / "song.ogg"
    drums_ogg = pdir / "drums.ogg"
    preview_ogg = pdir / "preview.ogg"

    zip_bytes = build_paradiddle_song_zip(
        metadata=payload.metadata,
        events=payload.events,
        bpm_events=payload.bpm_events,
        song_ogg_path=song_ogg if song_ogg.exists() else None,
        drums_ogg_path=drums_ogg if drums_ogg.exists() else None,
        preview_ogg_path=preview_ogg if preview_ogg.exists() else None,
        difficulty=payload.difficulty,
        include_all_difficulties=payload.include_all_difficulties,
        include_audio_stems=payload.include_audio_stems,
        include_midi=payload.include_midi,
    )
    fname = f"{safe_filename(payload.metadata.title)}_Paradiddle.zip"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


# Serve built React frontend in production if present
FRONTEND_DIST = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")
    if (FRONTEND_DIST / "samples").exists():
        app.mount("/samples", StaticFiles(directory=str(FRONTEND_DIST / "samples")), name="samples")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        candidate = FRONTEND_DIST / full_path
        if candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"))
