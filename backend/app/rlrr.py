from __future__ import annotations

import copy
import io
import json
import math
import re
import uuid
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import mido
from mido import MidiFile, MidiTrack, Message, MetaMessage, bpm2tempo, tempo2bpm
from PIL import Image, ImageDraw, ImageFont

from .models import (
    BpmPoint,
    CanonicalDrumId,
    DifficultyName,
    DrumHit,
    SongMetadata,
)

# Official Paradiddle VR Default 10-Piece Kit (from ParadiddleUtilities defaultset.rlrr)
DEFAULT_PARADIDDLE_KIT: List[Dict[str, Any]] = [
    {
        "name": "BP_HiHat_C_1",
        "class": "BP_HiHat_C",
        "location": [17.22353, -34.08699, 94.211975],
        "rotation": [15.416171, 19.771341, 6.125736],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_Kick_C_1",
        "class": "BP_Kick_C",
        "location": [-69.758492, 60.319191, 34.294422],
        "rotation": [-96.766594, 2.265444, 38.000126],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_Crash15_C_1",
        "class": "BP_Crash15_C",
        "location": [27.7938, -37.487892, 132.343323],
        "rotation": [17.085356, 39.032425, -19.564053],
        "scale": [1.000001, 1.000001, 1.0],
    },
    {
        "name": "BP_Crash17_C_1",
        "class": "BP_Crash17_C",
        "location": [26.813931, 52.215088, 135.513931],
        "rotation": [-10.405132, 44.075054, 25.513369],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_FloorTom_C_1",
        "class": "BP_FloorTom_C",
        "location": [-1.75137, 42.720551, 61.630424],
        "rotation": [1.261108, 28.997799, 73.703827],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_Ride17_C_1",
        "class": "BP_Ride17_C",
        "location": [-14.226593, 61.129753, 105.472443],
        "rotation": [-27.074295, 19.200071, 15.730481],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_Ride20_C_1",
        "class": "BP_Ride20_C",
        "location": [-13.356556, 77.818153, 138.67569],
        "rotation": [18.895599, 42.784584, 101.073982],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_Snare_C_1",
        "class": "BP_Snare_C",
        "location": [17.106194, -1.370838, 68.553436],
        "rotation": [3.194685, 15.114579, 1.082093],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_Tom1_C_1",
        "class": "BP_Tom1_C",
        "location": [40.340771, -2.559204, 95.154297],
        "rotation": [-40.931034, 37.27087, -55.179005],
        "scale": [1.0, 1.0, 1.0],
    },
    {
        "name": "BP_Tom2_C_2",
        "class": "BP_Tom2_C",
        "location": [30.543972, 33.849445, 93.909325],
        "rotation": [14.762558, 52.847816, 50.355915],
        "scale": [1.0, 1.0, 1.0],
    },
]

CANONICAL_TO_PARADIDDLE: Dict[CanonicalDrumId, str] = {
    "kick": "BP_Kick_C_1",
    "snare": "BP_Snare_C_1",
    "hihat": "BP_HiHat_C_1",
    "hihat_open": "BP_HiHat_C_1",
    "tom1": "BP_Tom1_C_1",
    "tom2": "BP_Tom2_C_2",
    "floortom": "BP_FloorTom_C_1",
    "crash15": "BP_Crash15_C_1",
    "crash17": "BP_Crash17_C_1",
    "ride17": "BP_Ride17_C_1",
    "ride20": "BP_Ride20_C_1",
}

CANONICAL_TO_MIDI: Dict[CanonicalDrumId, int] = {
    "kick": 36,
    "snare": 38,
    "hihat": 42,
    "hihat_open": 46,
    "tom1": 48,
    "tom2": 47,
    "floortom": 43,
    "crash15": 49,
    "crash17": 57,
    "ride17": 51,
    "ride20": 59,
}

# General MIDI + Clone Hero / Rock Band drum note mappings
GM_MIDI_TO_CANONICAL: Dict[int, CanonicalDrumId] = {
    35: "kick",
    36: "kick",
    37: "snare",  # Side stick
    38: "snare",
    39: "snare",  # Hand clap -> snare
    40: "snare",  # Electric snare
    41: "floortom",
    42: "hihat",
    43: "floortom",
    44: "hihat",  # Pedal hi-hat
    45: "tom2",
    46: "hihat_open",
    47: "tom2",
    48: "tom1",
    49: "crash15",
    50: "tom1",
    51: "ride17",
    52: "crash17",  # Chinese cymbal
    53: "ride17",   # Ride bell
    55: "crash15",  # Splash cymbal
    57: "crash17",
    59: "ride20",
}

ROCK_BAND_EXPERT_MIDI_TO_CANONICAL: Dict[int, CanonicalDrumId] = {
    96: "kick",
    95: "kick",
    97: "snare",
    98: "hihat",
    99: "ride17",
    100: "crash15",
}


def _paradiddle_name_to_canonical(name: str, cls: str = "", loc: int = 0) -> Optional[CanonicalDrumId]:
    target = (cls or name).lower()
    if "kick" in target or "bass" in target:
        return "kick"
    if "snare" in target:
        return "snare"
    if "hihat" in target or "hi_hat" in target:
        return "hihat_open" if loc == 1 else "hihat"
    if "floortom" in target or "floor_tom" in target or "tom3" in target:
        return "floortom"
    if "tom2" in target or "midtom" in target:
        return "tom2"
    if "tom1" in target or "hitom" in target or "tom" in target:
        return "tom1"
    if "crash17" in target or "china" in target:
        return "crash17"
    if "crash" in target:
        return "crash15"
    if "ride20" in target:
        return "ride20"
    if "ride" in target:
        return "ride17"
    return None


def safe_filename(name: str) -> str:
    cleaned = re.sub(r"[^\w\s\-\.]", "", name, flags=re.UNICODE).strip()
    cleaned = re.sub(r"\s+", "_", cleaned)
    return cleaned[:64] or "Paradiddle_Song"


def compute_stats(events: List[DrumHit]) -> Dict[str, int]:
    counts: Dict[str, int] = {"total": len(events)}
    for ev in events:
        counts[ev.instrument] = counts.get(ev.instrument, 0) + 1
    return counts


def reduce_difficulty(events: List[DrumHit], difficulty: DifficultyName) -> List[DrumHit]:
    """Generate musical Easy / Medium / Hard / Expert reductions from an Expert chart."""
    sorted_events = sorted(events, key=lambda e: (e.time, e.instrument))
    if difficulty == "Expert":
        return copy.deepcopy(sorted_events)

    if difficulty == "Hard":
        last_time: Dict[str, float] = {}
        out: List[DrumHit] = []
        for ev in sorted_events:
            if ev.velocity < 56 and ev.instrument in ("snare", "hihat", "hihat_open"):
                continue
            prev = last_time.get(ev.instrument, -1.0)
            gap = 0.12 if ev.instrument == "kick" else 0.10
            if ev.time - prev < gap:
                continue
            last_time[ev.instrument] = ev.time
            out.append(ev.model_copy())
        return out

    if difficulty == "Medium":
        last_time = {}
        last_hand = -1.0
        out = []
        for ev in sorted_events:
            if ev.velocity < 66 and ev.instrument in ("snare", "hihat", "hihat_open"):
                continue
            min_gap = (
                0.35
                if ev.instrument.startswith("crash")
                else 0.20
                if ev.instrument == "snare"
                else 0.24
                if ev.instrument == "kick"
                else 0.26
            )
            if ev.time - last_time.get(ev.instrument, -1.0) < min_gap:
                continue
            if ev.instrument != "kick":
                if ev.time - last_hand < 0.14 and ev.instrument not in ("snare", "crash15", "crash17"):
                    continue
                last_hand = ev.time
            last_time[ev.instrument] = ev.time
            out.append(ev.model_copy())
        return out

    # Easy: Beginner-friendly core groove
    last_time = {}
    last_non_kick = -1.0
    out = []
    for ev in sorted_events:
        if ev.instrument in ("tom1", "tom2", "floortom") and ev.velocity < 96:
            continue
        min_gap = (
            0.85
            if ev.instrument.startswith("crash")
            else 0.44
            if ev.instrument == "kick"
            else 0.40
            if ev.instrument == "snare"
            else 0.52
        )
        if ev.time - last_time.get(ev.instrument, -1.0) < min_gap:
            continue
        if ev.instrument != "kick":
            if ev.time - last_non_kick < 0.26 and ev.instrument not in ("snare", "crash15"):
                continue
            last_non_kick = ev.time
        last_time[ev.instrument] = ev.time
        out.append(ev.model_copy())
    return out


def build_rlrr_dict(
    metadata: SongMetadata,
    events: List[DrumHit],
    bpm_events: List[BpmPoint],
    *,
    song_tracks: Optional[List[str]] = None,
    drum_tracks: Optional[List[str]] = None,
    song_preview: str = "",
    cover_image_name: str = "cover.png",
    complexity_override: Optional[int] = None,
) -> Dict[str, Any]:
    """Serialize into 100% official Paradiddle VR v0.7 .rlrr JSON structure."""
    sorted_events = sorted(events, key=lambda e: e.time)
    last_event_time = sorted_events[-1].time if sorted_events else 0.0
    song_length = round(max(float(metadata.length or 0.0), last_event_time + 1.0), 4)

    rlrr_events: List[Dict[str, Any]] = []
    for ev in sorted_events:
        pd_name = CANONICAL_TO_PARADIDDLE.get(ev.instrument, "BP_Snare_C_1")
        # In Paradiddle v0.7 default converter, loc=0 is center/standard zone
        rlrr_events.append(
            {
                "name": pd_name,
                "vel": int(max(1, min(127, ev.velocity))),
                "loc": int(ev.loc),
                "time": f"{max(0.0, float(ev.time)):.4f}",
            }
        )

    rlrr_bpm_events: List[Dict[str, Any]] = []
    if bpm_events:
        for bp in sorted(bpm_events, key=lambda b: b.time):
            rlrr_bpm_events.append({"bpm": round(float(bp.bpm), 2), "time": round(float(bp.time), 4)})
    else:
        rlrr_bpm_events.append({"bpm": round(float(metadata.bpm or 120.0), 2), "time": 0.0})

    complexity = complexity_override if complexity_override is not None else metadata.complexity

    return {
        "version": 0.7,
        "authoringTool": "ParadidleCreator AI Studio 2.0",
        "recordingMetadata": {
            "title": metadata.title or "Untitled Song",
            "description": metadata.description or "Generated with ParadidleCreator AI",
            "coverImagePath": cover_image_name,
            "artist": metadata.artist or "Unknown Artist",
            "creator": metadata.creator or "ParadidleCreator AI",
            "length": song_length,
            "complexity": int(max(1, min(5, complexity))),
        },
        "audioFileData": {
            "songTracks": song_tracks or [],
            "drumTracks": drum_tracks or [],
            "songPreview": song_preview,
            "calibrationOffset": int(metadata.calibration_offset_ms or 0),
        },
        "instruments": copy.deepcopy(DEFAULT_PARADIDDLE_KIT),
        "events": rlrr_events,
        "bpmEvents": rlrr_bpm_events,
    }


def parse_rlrr_bytes(raw: bytes, fallback_title: str = "Imported RLRR") -> Tuple[SongMetadata, List[DrumHit], List[BpmPoint]]:
    """Parse an existing Paradiddle .rlrr file into studio structures."""
    data = json.loads(raw.decode("utf-8"))
    rec = data.get("recordingMetadata") or {}
    audio_data = data.get("audioFileData") or {}

    # Build lookup from instrument name -> class
    inst_class_map: Dict[str, str] = {}
    for inst in data.get("instruments") or []:
        if "name" in inst:
            inst_class_map[inst["name"]] = inst.get("class", "")

    bpm_points: List[BpmPoint] = []
    for bp in data.get("bpmEvents") or []:
        try:
            bpm_points.append(BpmPoint(time=float(bp.get("time", 0.0)), bpm=float(bp.get("bpm", 120.0))))
        except Exception:
            continue

    hits: List[DrumHit] = []
    for raw_ev in data.get("events") or []:
        if "bpm" in raw_ev and "name" not in raw_ev:
            try:
                bpm_points.append(BpmPoint(time=float(raw_ev["time"]), bpm=float(raw_ev["bpm"])))
            except Exception:
                continue
            continue
        name = str(raw_ev.get("name", ""))
        cls = inst_class_map.get(name, "")
        loc = int(raw_ev.get("loc", 0))
        canonical = _paradiddle_name_to_canonical(name, cls, loc)
        if not canonical:
            continue
        try:
            t = float(raw_ev.get("time", 0.0))
        except Exception:
            continue
        vel = int(max(1, min(127, int(raw_ev.get("vel", 100)))))
        hits.append(
            DrumHit(
                id=str(uuid.uuid4())[:10],
                time=round(max(0.0, t), 4),
                instrument=canonical,
                velocity=vel,
                loc=loc,
                confidence=1.0,
            )
        )

    hits.sort(key=lambda h: h.time)
    if not bpm_points:
        bpm_points = [BpmPoint(time=0.0, bpm=120.0)]

    length = float(rec.get("length") or (hits[-1].time + 2.0 if hits else 0.0))
    metadata = SongMetadata(
        title=str(rec.get("title") or fallback_title),
        artist=str(rec.get("artist") or "Unknown Artist"),
        creator=str(rec.get("creator") or "Paradiddle"),
        description=str(rec.get("description") or "Imported from .rlrr"),
        length=round(length, 4),
        complexity=int(max(1, min(5, int(rec.get("complexity", 3))))),
        bpm=round(bpm_points[0].bpm, 2),
        calibration_offset_ms=int(audio_data.get("calibrationOffset", 0)),
    )
    return metadata, hits, bpm_points


def parse_midi_bytes(
    raw: bytes,
    fallback_title: str = "Imported MIDI",
    track_index: Optional[int] = None,
) -> Tuple[SongMetadata, List[DrumHit], List[BpmPoint], List[Dict[str, Any]]]:
    """Parse a MIDI file (.mid) into drum events, BPM events, and track metadata."""
    mid = MidiFile(file=io.BytesIO(raw), clip=True)

    # Extract tempo map across all tracks
    tempo_changes: List[Tuple[int, int]] = []  # (abs_tick, tempo_us)
    for track in mid.tracks:
        abs_tick = 0
        for msg in track:
            abs_tick += msg.time
            if msg.is_meta and msg.type == "set_tempo":
                tempo_changes.append((abs_tick, msg.tempo))

    tempo_changes.sort(key=lambda x: x[0])
    # Deduplicate same tick (keep latest)
    dedup_tempos: List[Tuple[int, float, int]] = []  # (tick, sec, tempo)
    cur_tempo = 500000
    cur_tick = 0
    cur_sec = 0.0
    if not tempo_changes or tempo_changes[0][0] > 0:
        dedup_tempos.append((0, 0.0, cur_tempo))
    for tick, tempo in tempo_changes:
        dt = tick - cur_tick
        cur_sec += mido.tick2second(dt, mid.ticks_per_beat, cur_tempo)
        cur_tick = tick
        cur_tempo = tempo
        if dedup_tempos and dedup_tempos[-1][0] == tick:
            dedup_tempos[-1] = (tick, cur_sec, tempo)
        else:
            dedup_tempos.append((tick, cur_sec, tempo))

    def tick_to_sec(t: int) -> float:
        idx = 0
        for i in range(len(dedup_tempos) - 1):
            if t >= dedup_tempos[i + 1][0]:
                idx = i + 1
            else:
                break
        base_tick, base_sec, base_tempo = dedup_tempos[idx]
        return base_sec + mido.tick2second(t - base_tick, mid.ticks_per_beat, base_tempo)

    # Analyze tracks to pick best drum track
    tracks_info: List[Dict[str, Any]] = []
    best_track_idx = 0
    best_score = -1

    for idx, track in enumerate(mid.tracks):
        drum_notes = 0
        ch9_notes = 0
        rb_notes = 0
        total_notes = 0
        t_name = track.name or f"Track {idx}"
        for msg in track:
            if not msg.is_meta and msg.type == "note_on" and msg.velocity > 0:
                total_notes += 1
                if getattr(msg, "channel", -1) == 9:
                    ch9_notes += 1
                if msg.note in GM_MIDI_TO_CANONICAL:
                    drum_notes += 1
                if msg.note in ROCK_BAND_EXPERT_MIDI_TO_CANONICAL:
                    rb_notes += 1
        score = ch9_notes * 4 + drum_notes * 2 + rb_notes * 2
        if "drum" in t_name.lower() or "perc" in t_name.lower():
            score += 5000
        tracks_info.append(
            {
                "index": idx,
                "name": t_name,
                "total_notes": total_notes,
                "drum_notes": drum_notes + rb_notes,
                "is_channel_10": ch9_notes > 0,
            }
        )
        if total_notes > 0 and score > best_score:
            best_score = score
            best_track_idx = idx

    chosen_idx = track_index if (track_index is not None and 0 <= track_index < len(mid.tracks)) else best_track_idx
    chosen_track = mid.tracks[chosen_idx]

    # Detect whether track uses Rock Band/Clone Hero mapping (notes 95-100 + toggle notes 110-112)
    note_set = {
        msg.note
        for msg in chosen_track
        if not msg.is_meta and msg.type == "note_on" and msg.velocity > 0
    }
    is_rock_band = bool(note_set & {96, 97, 98, 99, 100}) and not bool(note_set & {35, 36, 38, 42})

    hits: List[DrumHit] = []
    abs_tick = 0
    active_toggles: set[int] = set()
    for msg in chosen_track:
        abs_tick += msg.time
        if msg.is_meta:
            continue
        if is_rock_band:
            if msg.type == "note_on" and msg.velocity > 0 and msg.note in (110, 111, 112):
                active_toggles.add(msg.note)
                continue
            if (msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0)) and msg.note in (110, 111, 112):
                active_toggles.discard(msg.note)
                continue

        if msg.type == "note_on" and msg.velocity > 0:
            # For Type 0 MIDI with multiple channels, prefer channel 10 (idx 9) if present
            if mid.type == 0 and any(t["is_channel_10"] for t in tracks_info):
                if getattr(msg, "channel", 9) != 9:
                    continue
            canonical: Optional[CanonicalDrumId] = None
            if is_rock_band:
                if msg.note == 98 and 110 in active_toggles:
                    canonical = "tom1"
                elif msg.note == 99 and 111 in active_toggles:
                    canonical = "tom2"
                elif msg.note == 100 and 112 in active_toggles:
                    canonical = "floortom"
                else:
                    canonical = ROCK_BAND_EXPERT_MIDI_TO_CANONICAL.get(msg.note)
            else:
                canonical = GM_MIDI_TO_CANONICAL.get(msg.note)

            if canonical:
                sec = tick_to_sec(abs_tick)
                hits.append(
                    DrumHit(
                        id=str(uuid.uuid4())[:10],
                        time=round(sec, 4),
                        instrument=canonical,
                        velocity=int(max(1, min(127, msg.velocity))),
                        loc=0,
                        confidence=1.0,
                    )
                )

    hits.sort(key=lambda h: h.time)
    bpm_points = [BpmPoint(time=round(sec, 4), bpm=round(tempo2bpm(tempo), 2)) for _, sec, tempo in dedup_tempos]
    try:
        midi_len = float(mid.length)
    except Exception:
        midi_len = hits[-1].time + 2.0 if hits else 0.0

    metadata = SongMetadata(
        title=fallback_title,
        artist="MIDI Import",
        creator="ParadidleCreator AI",
        description=f"Imported from MIDI track '{chosen_track.name or chosen_idx}'",
        length=round(max(midi_len, (hits[-1].time + 1.0) if hits else 0.0), 4),
        complexity=3,
        bpm=round(bpm_points[0].bpm if bpm_points else 120.0, 2),
    )
    return metadata, hits, bpm_points, tracks_info


def events_to_midi_bytes(metadata: SongMetadata, events: List[DrumHit], bpm_events: List[BpmPoint]) -> bytes:
    """Export drum events to a clean General MIDI Channel 10 .mid file."""
    mid = MidiFile(ticks_per_beat=480)
    track = MidiTrack()
    mid.tracks.append(track)

    track.append(MetaMessage("track_name", name=f"{metadata.title} - Drums", time=0))
    initial_bpm = bpm_events[0].bpm if bpm_events else (metadata.bpm or 120.0)
    tempo = bpm2tempo(max(30.0, min(300.0, initial_bpm)))
    track.append(MetaMessage("set_tempo", tempo=tempo, time=0))

    # Build raw timed events (tick, priority, message)
    raw_msgs: List[Tuple[int, int, Message]] = []
    for ev in sorted(events, key=lambda e: e.time):
        midi_note = CANONICAL_TO_MIDI.get(ev.instrument, 38)
        start_tick = int(round(mido.second2tick(max(0.0, ev.time), mid.ticks_per_beat, tempo)))
        end_tick = start_tick + int(round(mid.ticks_per_beat * 0.125))  # 32nd note duration
        vel = int(max(1, min(127, ev.velocity)))
        raw_msgs.append((start_tick, 1, Message("note_on", channel=9, note=midi_note, velocity=vel, time=0)))
        raw_msgs.append((end_tick, 0, Message("note_off", channel=9, note=midi_note, velocity=0, time=0)))

    raw_msgs.sort(key=lambda x: (x[0], x[1]))
    prev_tick = 0
    for tick, _, msg in raw_msgs:
        delta = max(0, tick - prev_tick)
        track.append(msg.copy(time=delta))
        prev_tick = tick

    track.append(MetaMessage("end_of_track", time=0))
    buf = io.BytesIO()
    mid.save(file=buf)
    return buf.getvalue()


def generate_cover_art_png(title: str, artist: str, bpm: float) -> bytes:
    """Generate a vibrant 512x512 studio cover art PNG for Paradiddle."""
    size = 512
    img = Image.new("RGB", (size, size), (12, 14, 24))
    draw = ImageDraw.Draw(img)

    # Radial/diagonal neon studio gradient
    for y in range(size):
        t = y / size
        r = int(14 + 34 * (1 - t) + 18 * math.sin(t * math.pi))
        g = int(16 + 18 * (1 - t))
        b = int(32 + 54 * t)
        draw.line([(0, y), (size, y)], fill=(r, g, b))

    # Concentric drumhead rings
    cx, cy = size // 2, int(size * 0.44)
    ring_colors = [
        (249, 115, 22),   # Amber/Kick
        (239, 68, 68),    # Red/Snare
        (56, 189, 248),   # Cyan/Hi-Hat
        (168, 85, 247),   # Violet/Tom
    ]
    for i, radius in enumerate([170, 134, 98, 62]):
        col = ring_colors[i % len(ring_colors)]
        draw.ellipse(
            [(cx - radius, cy - radius), (cx + radius, cy + radius)],
            outline=col,
            width=6 if i == 0 else 4,
        )

    # Crossed drumsticks graphic
    draw.line([(cx - 115, cy + 95), (cx + 100, cy - 100)], fill=(248, 250, 252), width=8)
    draw.line([(cx + 115, cy + 95), (cx - 100, cy - 100)], fill=(226, 232, 240), width=8)
    draw.ellipse([(cx + 92, cy - 108), (cx + 110, cy - 90)], fill=(250, 204, 21))
    draw.ellipse([(cx - 110, cy - 108), (cx - 92, cy - 90)], fill=(250, 204, 21))

    # Bottom metadata banner
    draw.rectangle([(0, 355), (size, size)], fill=(9, 11, 20))
    draw.line([(0, 355), (size, 355)], fill=(56, 189, 248), width=3)

    try:
        font_title = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 30)
        font_sub = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 20)
        font_badge = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 15)
    except Exception:
        font_title = ImageFont.load_default()
        font_sub = ImageFont.load_default()
        font_badge = ImageFont.load_default()

    short_title = (title[:26] + "…") if len(title) > 27 else title
    short_artist = (artist[:34] + "…") if len(artist) > 35 else artist

    draw.text((28, 376), short_title, fill=(248, 250, 252), font=font_title)
    draw.text((28, 420), short_artist, fill=(148, 163, 184), font=font_sub)
    draw.text((28, 462), f"PARADIDLECREATOR AI  •  {int(round(bpm))} BPM", fill=(56, 189, 248), font=font_badge)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def build_paradiddle_song_zip(
    metadata: SongMetadata,
    events: List[DrumHit],
    bpm_events: List[BpmPoint],
    *,
    song_ogg_path: Optional[Path] = None,
    drums_ogg_path: Optional[Path] = None,
    preview_ogg_path: Optional[Path] = None,
    difficulty: DifficultyName = "Expert",
    include_all_difficulties: bool = True,
    include_audio_stems: bool = True,
    include_midi: bool = True,
) -> bytes:
    """Package a complete, drag-and-drop Paradiddle VR Song Folder (.zip)."""
    folder = safe_filename(metadata.title or "Paradiddle_Song")
    song_tracks = ["song.ogg"] if (include_audio_stems and song_ogg_path and song_ogg_path.exists()) else []
    drum_tracks = ["drums.ogg"] if (include_audio_stems and drums_ogg_path and drums_ogg_path.exists()) else []
    preview_name = "preview.ogg" if (include_audio_stems and preview_ogg_path and preview_ogg_path.exists()) else ""

    difficulties_to_write: List[Tuple[DifficultyName, int]]
    if include_all_difficulties:
        difficulties_to_write = [("Easy", 1), ("Medium", 2), ("Hard", 4), ("Expert", 5)]
    else:
        comp_map = {"Easy": 1, "Medium": 2, "Hard": 4, "Expert": 5}
        difficulties_to_write = [(difficulty, comp_map.get(difficulty, metadata.complexity))]

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for diff_name, comp in difficulties_to_write:
            diff_events = reduce_difficulty(events, diff_name)
            rlrr_dict = build_rlrr_dict(
                metadata=metadata,
                events=diff_events,
                bpm_events=bpm_events,
                song_tracks=song_tracks,
                drum_tracks=drum_tracks,
                song_preview=preview_name,
                cover_image_name="cover.png",
                complexity_override=comp,
            )
            zf.writestr(
                f"{folder}/{folder}_{diff_name}.rlrr",
                json.dumps(rlrr_dict, indent=4, ensure_ascii=False),
            )

        # Cover art
        cover_png = generate_cover_art_png(metadata.title, metadata.artist, metadata.bpm)
        zf.writestr(f"{folder}/cover.png", cover_png)

        # Audio stems (store uncompressed/fast since OGG is already compressed)
        if include_audio_stems:
            if song_ogg_path and song_ogg_path.exists():
                zf.write(song_ogg_path, f"{folder}/song.ogg", compress_type=zipfile.ZIP_STORED)
            if drums_ogg_path and drums_ogg_path.exists():
                zf.write(drums_ogg_path, f"{folder}/drums.ogg", compress_type=zipfile.ZIP_STORED)
            if preview_ogg_path and preview_ogg_path.exists():
                zf.write(preview_ogg_path, f"{folder}/preview.ogg", compress_type=zipfile.ZIP_STORED)

        if include_midi:
            midi_bytes = events_to_midi_bytes(metadata, events, bpm_events)
            zf.writestr(f"{folder}/{folder}_drums.mid", midi_bytes)

    return buf.getvalue()
