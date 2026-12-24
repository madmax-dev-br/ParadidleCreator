from __future__ import annotations

import threading
import uuid
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import librosa
import numpy as np
import soundfile as sf
import torch
from scipy.signal import butter, sosfiltfilt

from adtof_pytorch import (
    LABELS_5,
    PeakPicker,
    calculate_n_bins,
    create_frame_rnn_model,
    get_default_weights_path,
    load_audio_for_model,
    load_pytorch_weights,
)

from .models import BpmPoint, CanonicalDrumId, DrumHit, TranscriptionOptions

_ADTOF_LOCK = threading.Lock()
_ADTOF_MODEL: Optional[torch.nn.Module] = None

# ADTOF LABELS_5 order: [35=Kick, 38=Snare, 47=Toms, 42=HiHat, 49=Cymbals]
CLASS_KEYS = ["kick", "snare", "toms", "hihat", "cymbals"]


def _get_adtof_model(device: str = "cpu") -> torch.nn.Module:
    global _ADTOF_MODEL
    with _ADTOF_LOCK:
        if _ADTOF_MODEL is None:
            n_bins = calculate_n_bins()
            model = create_frame_rnn_model(n_bins)
            weights_path = get_default_weights_path()
            if weights_path and Path(weights_path).exists():
                model = load_pytorch_weights(model, weights_path, strict=False)
            model.eval()
            _ADTOF_MODEL = model
        _ADTOF_MODEL.to(device)
        return _ADTOF_MODEL


def _bandpass(audio: np.ndarray, sr: int, low_hz: float, high_hz: float, order: int = 3) -> np.ndarray:
    nyq = 0.5 * sr
    lo = max(15.0, min(low_hz, nyq - 100.0)) / nyq
    hi = max(lo + 0.01, min(high_hz, nyq - 50.0) / nyq)
    sos = butter(order, [lo, hi], btype="band", output="sos")
    return sosfiltfilt(sos, audio).astype(np.float32)


def _highpass(audio: np.ndarray, sr: int, cutoff_hz: float, order: int = 3) -> np.ndarray:
    nyq = 0.5 * sr
    wn = max(0.005, min(0.95, cutoff_hz / nyq))
    sos = butter(order, wn, btype="high", output="sos")
    return sosfiltfilt(sos, audio).astype(np.float32)


def run_neural_activations(
    drums_wav_path: Path,
    cache_npz_path: Path,
    progress_cb: Optional[Callable[[float, str], None]] = None,
) -> Dict[str, object]:
    """
    Run ADTOF Frame_RNN neural network on the isolated drums.wav stem and cache activations + tempo grid.
    """
    if progress_cb:
        progress_cb(75.0, "Rodando rede neural ADTOF-PyTorch no stem isolado de bateria...")

    # ADTOF Frame_RNN is tiny and super fast (~1-2s for 3min) on CPU without MPS GRU quirks
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = _get_adtof_model(device)

    x = load_audio_for_model(str(drums_wav_path)).to(device)
    with torch.no_grad():
        activations = model(x).cpu().numpy()[0].astype(np.float32)  # [T, 5] at 100 fps

    if progress_cb:
        progress_cb(85.0, "Analisando BPM, grade rítmica e características acústicas das peças...")

    # Load mono audio for tempo/beat analysis
    mono, sr = librosa.load(str(drums_wav_path), sr=22050, mono=True)
    duration = float(len(mono)) / float(sr)

    # Beat tracking using onset strength from isolated drums (very crisp!)
    onset_env = librosa.onset.onset_strength(y=mono, sr=sr)
    tempo_raw, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_env,
        sr=sr,
        start_bpm=120.0,
        tightness=100,
    )
    bpm = float(np.atleast_1d(tempo_raw)[0]) if np.size(tempo_raw) else 120.0
    if not np.isfinite(bpm) or bpm < 45.0 or bpm > 240.0:
        bpm = 120.0
    # Normalize half/double time extremes into comfortable drumming range [70..185]
    while bpm < 68.0:
        bpm *= 2.0
    while bpm > 192.0:
        bpm /= 2.0
    bpm = round(bpm, 2)

    beat_times = librosa.frames_to_time(beat_frames, sr=sr).astype(np.float32)

    np.savez_compressed(
        str(cache_npz_path),
        activations=activations,
        bpm=np.array([bpm], dtype=np.float32),
        beat_times=beat_times,
        duration=np.array([duration], dtype=np.float32),
    )

    return {
        "activations": activations,
        "bpm": bpm,
        "beat_times": beat_times,
        "duration": duration,
    }


def _estimate_hit_peak_rms(band_signal: np.ndarray, sr: int, t: float, win_ms: float = 45.0) -> float:
    i0 = max(0, int((t - 0.008) * sr))
    i1 = min(len(band_signal), int((t + win_ms / 1000.0) * sr))
    if i1 <= i0:
        return 0.0
    seg = band_signal[i0:i1]
    return float(np.sqrt(np.mean(seg * seg) + 1e-12))


def _estimate_tom_fundamental(tom_band: np.ndarray, sr: int, t: float) -> float:
    """Estimate dominant pitch (Hz) of a tom hit within 55-320 Hz."""
    i0 = max(0, int((t - 0.005) * sr))
    i1 = min(len(tom_band), int((t + 0.110) * sr))
    if i1 - i0 < 256:
        return 135.0
    seg = tom_band[i0:i1] * np.hanning(i1 - i0)
    n_fft = 4096
    spec = np.abs(np.fft.rfft(seg, n=n_fft))
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    mask = (freqs >= 55.0) & (freqs <= 320.0)
    sub_spec = spec[mask]
    sub_freqs = freqs[mask]
    if len(sub_spec) == 0 or float(np.max(sub_spec)) < 1e-6:
        return 135.0
    # Weighted spectral centroid around top peaks for robustness
    peak_idx = int(np.argmax(sub_spec))
    peak_hz = float(sub_freqs[peak_idx])
    return peak_hz


def _classify_toms(tom_times: List[float], tom_band: np.ndarray, sr: int, split_toms: bool) -> List[CanonicalDrumId]:
    if not tom_times:
        return []
    if not split_toms:
        return ["tom2"] * len(tom_times)

    pitches = np.array([_estimate_tom_fundamental(tom_band, sr, t) for t in tom_times], dtype=np.float32)

    # Adaptive thresholds blending physical acoustic pitch ranges with song distribution
    if len(pitches) >= 6:
        q33 = float(np.percentile(pitches, 33))
        q66 = float(np.percentile(pitches, 66))
        # Blend song quantiles with physical tom bands (Floor < 108Hz, Mid 108-162Hz, High > 162Hz)
        low_cut = 0.55 * q33 + 0.45 * 105.0
        high_cut = 0.55 * q66 + 0.45 * 165.0
        if high_cut - low_cut < 20.0:
            low_cut, high_cut = 105.0, 165.0
    else:
        low_cut, high_cut = 105.0, 165.0

    labels: List[CanonicalDrumId] = []
    for hz in pitches:
        if hz >= high_cut:
            labels.append("tom1")
        elif hz >= low_cut:
            labels.append("tom2")
        else:
            labels.append("floortom")
    return labels


def _classify_hihats(
    hh_times: List[float],
    hh_band: np.ndarray,
    sr: int,
    detect_open: bool,
) -> List[CanonicalDrumId]:
    if not hh_times:
        return []
    if not detect_open:
        return ["hihat"] * len(hh_times)

    ratios: List[float] = []
    for idx, t in enumerate(hh_times):
        # Attack 0..45ms vs sustain tail 85..220ms
        a0, a1 = max(0, int(t * sr)), min(len(hh_band), int((t + 0.045) * sr))
        s0, s1 = max(0, int((t + 0.085) * sr)), min(len(hh_band), int((t + 0.220) * sr))
        # If another hi-hat hit happens quickly (<180ms), truncate sustain window
        if idx + 1 < len(hh_times) and (hh_times[idx + 1] - t) < 0.18:
            s1 = min(s1, max(s0, int((hh_times[idx + 1] - 0.015) * sr)))
        if a1 <= a0 or s1 <= s0 + 64:
            ratios.append(0.0)
            continue
        atk_rms = float(np.sqrt(np.mean(hh_band[a0:a1] ** 2) + 1e-12))
        sus_rms = float(np.sqrt(np.mean(hh_band[s0:s1] ** 2) + 1e-12))
        ratios.append(sus_rms / (atk_rms + 1e-8))

    if not ratios:
        return ["hihat"] * len(hh_times)

    arr = np.array(ratios, dtype=np.float32)
    med = float(np.median(arr))
    open_thresh = max(0.36, med * 1.65)
    return ["hihat_open" if r > open_thresh else "hihat" for r in ratios]


def _classify_cymbals(
    cym_times: List[float],
    cym_band: np.ndarray,
    body_band: np.ndarray,
    sr: int,
    split_cymbals: bool,
) -> List[CanonicalDrumId]:
    """
    Distinguish Crash15 / Crash17 vs Ride17 / Ride20 using:
    1) Rhythmic cadence (steady repeating patterns = Ride; isolated accents = Crash)
    2) Spectral body + wash energy (heavy broadband sustain + low-mid body = Crash; crisp metallic ping = Ride)
    """
    if not cym_times:
        return []
    if not split_cymbals:
        return ["crash15"] * len(cym_times)

    n = len(cym_times)
    # 1. Detect steady ride runs (at least 3 consecutive hits with regular IOI 0.12s..0.72s)
    is_ride_run = [False] * n
    if n >= 3:
        iois = np.diff(cym_times)
        run_start = 0
        for i in range(len(iois)):
            cur = iois[i]
            in_range = 0.12 <= cur <= 0.72
            consistent = (
                i > run_start
                and in_range
                and abs(cur - iois[i - 1]) / max(cur, iois[i - 1], 1e-3) < 0.24
            )
            if not in_range:
                if i - run_start >= 2:
                    for k in range(run_start, i + 1):
                        is_ride_run[k] = True
                run_start = i + 1
            elif i > run_start and not consistent:
                if i - run_start >= 2:
                    for k in range(run_start, i + 1):
                        is_ride_run[k] = True
                run_start = i
        if len(iois) - run_start >= 2:
            for k in range(run_start, n):
                is_ride_run[k] = True

    # 2. Compute wash + body loudness & spectral brightness per hit
    wash_scores: List[float] = []
    brightness_scores: List[float] = []
    for t in cym_times:
        w0, w1 = max(0, int(t * sr)), min(len(cym_band), int((t + 0.30) * sr))
        b0, b1 = max(0, int(t * sr)), min(len(body_band), int((t + 0.18) * sr))
        wash_rms = float(np.sqrt(np.mean(cym_band[w0:w1] ** 2) + 1e-12)) if w1 > w0 else 0.0
        body_rms = float(np.sqrt(np.mean(body_band[b0:b1] ** 2) + 1e-12)) if b1 > b0 else 0.0
        wash_scores.append(wash_rms * 0.65 + body_rms * 0.35)
        brightness_scores.append(wash_rms / (body_rms + 1e-6))

    wash_arr = np.array(wash_scores, dtype=np.float32)
    bright_med = float(np.median(brightness_scores)) if brightness_scores else 1.0
    crash_energy_cut = float(np.percentile(wash_arr, 72)) if len(wash_arr) >= 4 else 0.0

    labels: List[CanonicalDrumId] = []
    crash_toggle = 0
    for idx in range(n):
        if is_ride_run[idx] and wash_scores[idx] < crash_energy_cut * 1.35:
            # Bright bell ping vs warm bow
            if brightness_scores[idx] > bright_med * 1.25:
                labels.append("ride20")
            else:
                labels.append("ride17")
        else:
            # Alternate Crash15 (brighter/left) and Crash17 (deeper/right)
            if crash_toggle % 2 == 0:
                labels.append("crash15")
            else:
                labels.append("crash17")
            crash_toggle += 1
    return labels


def _apply_quantization(
    t: float,
    beat_times: np.ndarray,
    bpm: float,
    subdivision: int,
    strength: float,
) -> float:
    if subdivision <= 0 or strength <= 0.0:
        return t
    steps_per_beat = max(1, subdivision // 4)  # 8 -> 2, 16 -> 4, 32 -> 8
    if len(beat_times) >= 2:
        idx = int(np.searchsorted(beat_times, t)) - 1
        idx = max(0, min(idx, len(beat_times) - 2))
        b0 = float(beat_times[idx])
        b1 = float(beat_times[idx + 1])
        beat_dur = b1 - b0
        if 0.2 <= beat_dur <= 1.5:
            step = beat_dur / steps_per_beat
            grid_pos = round((t - b0) / step)
            target = b0 + grid_pos * step
            return max(0.0, t + (target - t) * strength)
    # Fallback uniform grid
    step = (60.0 / max(40.0, bpm)) / steps_per_beat
    target = round(t / step) * step
    return max(0.0, t + (target - t) * strength)


def _enforce_min_gap(
    times: List[float],
    confs: List[float],
    min_gap_sec: float,
) -> Tuple[List[float], List[float]]:
    if not times:
        return [], []
    kept_t: List[float] = []
    kept_c: List[float] = []
    for t, c in sorted(zip(times, confs), key=lambda x: x[0]):
        if kept_t and (t - kept_t[-1]) < min_gap_sec:
            if c > kept_c[-1]:
                kept_t[-1] = t
                kept_c[-1] = c
        else:
            kept_t.append(t)
            kept_c.append(c)
    return kept_t, kept_c


def decode_activations_to_events(
    drums_wav_path: Path,
    cache_npz_path: Path,
    options: TranscriptionOptions,
) -> Tuple[List[DrumHit], List[BpmPoint], float, float]:
    """
    Fast (<0.3s) peak picking + acoustic velocity & sub-piece classification from cached ADTOF activations.
    Allows instant threshold / quantization tuning in the UI without re-running Demucs!
    """
    npz = np.load(str(cache_npz_path))
    activations: np.ndarray = npz["activations"]  # [T, 5] at 100fps
    bpm = float(npz["bpm"][0])
    beat_times: np.ndarray = npz["beat_times"]
    duration = float(npz["duration"][0])

    thresholds = [
        options.thresholds.kick,
        options.thresholds.snare,
        options.thresholds.toms,
        options.thresholds.hihat,
        options.thresholds.cymbals,
    ]

    fps = 100
    picker = PeakPicker(thresholds=thresholds, fps=fps)
    picked = picker.pick(activations[np.newaxis, ...], labels=LABELS_5, label_offset=0)[0]

    # Load isolated drums audio for acoustic velocity & sub-piece classification
    audio_np, sr = sf.read(str(drums_wav_path), dtype="float32", always_2d=True)
    mono = np.mean(audio_np, axis=1).astype(np.float32)

    kick_band = _bandpass(mono, sr, 40.0, 165.0)
    snare_band = _bandpass(mono, sr, 180.0, 4200.0)
    tom_band = _bandpass(mono, sr, 55.0, 340.0)
    hh_band = _highpass(mono, sr, 5200.0)
    cym_band = _highpass(mono, sr, 2400.0)
    cym_body_band = _bandpass(mono, sr, 600.0, 2600.0)

    min_gap_sec = options.min_gap_ms / 1000.0

    def _get_confs(times: List[float], col_idx: int) -> List[float]:
        out: List[float] = []
        n_frames = activations.shape[0]
        for t in times:
            f = int(round(t * fps))
            f0 = max(0, f - 2)
            f1 = min(n_frames, f + 3)
            out.append(float(np.max(activations[f0:f1, col_idx])) if f1 > f0 else 0.5)
        return out

    def _compute_velocities(times: List[float], sig: np.ndarray, win_ms: float = 45.0) -> List[int]:
        if not times:
            return []
        rms_vals = np.array([_estimate_hit_peak_rms(sig, sr, t, win_ms=win_ms) for t in times], dtype=np.float32)
        p10 = float(np.percentile(rms_vals, 10))
        p95 = float(np.percentile(rms_vals, 95))
        span = max(p95 - p10, 1e-5)
        vels: List[int] = []
        for r in rms_vals:
            norm = float(np.clip((r - p10) / span, 0.0, 1.0))
            vel = int(round(52 + norm * 72))  # Musical range 52..124
            vels.append(max(25, min(127, vel)))
        return vels

    all_hits: List[DrumHit] = []

    # 0: Kick (35)
    k_raw = picked.get(35, [])
    k_times, k_confs = _enforce_min_gap(k_raw, _get_confs(k_raw, 0), min_gap_sec)
    k_vels = _compute_velocities(k_times, kick_band, 55.0)
    for t, c, v in zip(k_times, k_confs, k_vels):
        qt = _apply_quantization(t, beat_times, bpm, options.quantize_subdivision, options.quantize_strength)
        all_hits.append(DrumHit(id=str(uuid.uuid4())[:10], time=round(qt, 4), instrument="kick", velocity=v, loc=0, confidence=round(min(1.0, c), 3)))

    # 1: Snare (38)
    s_raw = picked.get(38, [])
    s_times, s_confs = _enforce_min_gap(s_raw, _get_confs(s_raw, 1), min_gap_sec)
    s_vels = _compute_velocities(s_times, snare_band, 45.0)
    for t, c, v in zip(s_times, s_confs, s_vels):
        qt = _apply_quantization(t, beat_times, bpm, options.quantize_subdivision, options.quantize_strength)
        all_hits.append(DrumHit(id=str(uuid.uuid4())[:10], time=round(qt, 4), instrument="snare", velocity=v, loc=0, confidence=round(min(1.0, c), 3)))

    # 2: Toms (47) -> tom1 / tom2 / floortom
    t_raw = picked.get(47, [])
    t_times, t_confs = _enforce_min_gap(t_raw, _get_confs(t_raw, 2), min_gap_sec)
    t_vels = _compute_velocities(t_times, tom_band, 65.0)
    t_labels = _classify_toms(t_times, tom_band, sr, options.split_toms)
    for t, c, v, lab in zip(t_times, t_confs, t_vels, t_labels):
        qt = _apply_quantization(t, beat_times, bpm, options.quantize_subdivision, options.quantize_strength)
        all_hits.append(DrumHit(id=str(uuid.uuid4())[:10], time=round(qt, 4), instrument=lab, velocity=v, loc=0, confidence=round(min(1.0, c), 3)))

    # 3: Hi-Hat (42) -> hihat / hihat_open
    h_raw = picked.get(42, [])
    h_times, h_confs = _enforce_min_gap(h_raw, _get_confs(h_raw, 3), min_gap_sec)
    h_vels = _compute_velocities(h_times, hh_band, 35.0)
    h_labels = _classify_hihats(h_times, hh_band, sr, options.detect_open_hihat)
    for t, c, v, lab in zip(h_times, h_confs, h_vels, h_labels):
        qt = _apply_quantization(t, beat_times, bpm, options.quantize_subdivision, options.quantize_strength)
        all_hits.append(DrumHit(id=str(uuid.uuid4())[:10], time=round(qt, 4), instrument=lab, velocity=v, loc=0, confidence=round(min(1.0, c), 3)))

    # 4: Cymbals (49) -> crash15 / crash17 / ride17 / ride20
    c_raw = picked.get(49, [])
    c_times, c_confs = _enforce_min_gap(c_raw, _get_confs(c_raw, 4), max(min_gap_sec, 0.055))
    c_vels = _compute_velocities(c_times, cym_band, 75.0)
    c_labels = _classify_cymbals(c_times, cym_band, cym_body_band, sr, options.split_cymbals)
    for t, c, v, lab in zip(c_times, c_confs, c_vels, c_labels):
        qt = _apply_quantization(t, beat_times, bpm, options.quantize_subdivision, options.quantize_strength)
        all_hits.append(DrumHit(id=str(uuid.uuid4())[:10], time=round(qt, 4), instrument=lab, velocity=v, loc=0, confidence=round(min(1.0, c), 3)))

    all_hits.sort(key=lambda h: (h.time, h.instrument))
    bpm_events = [BpmPoint(time=0.0, bpm=bpm)]
    return all_hits, bpm_events, bpm, duration
