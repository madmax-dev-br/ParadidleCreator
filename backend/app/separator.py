from __future__ import annotations

import os
import subprocess
import threading
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf
import torch

# Allow PyTorch MPS graceful fallback for any unsupported op
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

_MODEL_LOCK = threading.Lock()
_LOADED_MODELS: Dict[str, object] = {}


def get_best_device() -> str:
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def get_demucs_model(model_name: str = "htdemucs_ft"):
    from demucs.pretrained import get_model

    with _MODEL_LOCK:
        if model_name not in _LOADED_MODELS:
            model = get_model(model_name)
            model.eval()
            _LOADED_MODELS[model_name] = model
        return _LOADED_MODELS[model_name]


def _run_ffmpeg(args: List[str]) -> None:
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {res.stderr.strip() or res.stdout.strip()}")


def decode_to_wav_44k_stereo(input_path: Path, output_wav: Path) -> float:
    """Decode any audio file (MP3/WAV/OGG/FLAC/M4A/etc.) into 44.1kHz stereo float32 WAV."""
    _run_ffmpeg(
        [
            "-i",
            str(input_path),
            "-vn",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "pcm_f32le",
            str(output_wav),
        ]
    )
    info = sf.info(str(output_wav))
    return float(info.frames) / float(info.samplerate)


def encode_wav_to_ogg(input_wav: Path, output_ogg: Path, quality: float = 0.65) -> None:
    """Stream-encode WAV to Paradiddle-compatible OGG Vorbis in 64k-frame blocks (safe for long 10+ min songs)."""
    with sf.SoundFile(str(input_wav), "r") as fin, sf.SoundFile(
        str(output_ogg),
        "w",
        samplerate=fin.samplerate,
        channels=fin.channels,
        format="OGG",
        subtype="VORBIS",
    ) as fout:
        while True:
            block = fin.read(65536, dtype="float32", always_2d=True)
            if len(block) == 0:
                break
            fout.write(block)


def create_preview_ogg(input_wav: Path, output_ogg: Path, total_duration: float) -> None:
    """Create a 20s preview clip with smooth fade-in/out using streamed reads (no huge full-file load)."""
    with sf.SoundFile(str(input_wav), "r") as fin:
        sr = fin.samplerate
        start_sec = min(max(0.0, total_duration * 0.22), max(0.0, total_duration - 20.0))
        clip_sec = min(20.0, max(2.0, total_duration - start_sec))
        start_frame = min(max(0, int(start_sec * sr)), max(0, fin.frames - 1))
        n_frames = min(int(clip_sec * sr), max(1, fin.frames - start_frame))
        fin.seek(start_frame)
        seg = fin.read(n_frames, dtype="float32", always_2d=True).copy()

    fade_in = min(int(1.0 * sr), len(seg) // 4)
    fade_out = min(int(1.5 * sr), len(seg) // 4)
    if fade_in > 0:
        seg[:fade_in] *= np.linspace(0.0, 1.0, fade_in, dtype=np.float32)[:, None]
    if fade_out > 0:
        seg[-fade_out:] *= np.linspace(1.0, 0.0, fade_out, dtype=np.float32)[:, None]

    with sf.SoundFile(
        str(output_ogg),
        "w",
        samplerate=sr,
        channels=seg.shape[1],
        format="OGG",
        subtype="VORBIS",
    ) as fout:
        for i in range(0, len(seg), 65536):
            fout.write(seg[i : i + 65536])


def extract_waveform_peaks(wav_path: Path, peaks_per_second: int = 20) -> Tuple[List[float], float]:
    """Stream-compute lightweight normalized amplitude peaks for timeline waveform visualization."""
    info = sf.info(str(wav_path))
    sr = info.samplerate
    total_frames = info.frames
    duration = float(total_frames) / float(sr)
    total_bins = max(1, min(12000, int(round(duration * peaks_per_second))))
    chunk_size = max(1, total_frames // total_bins)

    peaks: List[float] = []
    with sf.SoundFile(str(wav_path), "r") as fin:
        for _ in range(total_bins):
            block = fin.read(chunk_size, dtype="float32", always_2d=True)
            if len(block) == 0:
                break
            peaks.append(float(np.max(np.mean(np.abs(block), axis=1))))

    arr = np.array(peaks, dtype=np.float32)
    max_val = float(np.max(arr)) if len(arr) else 1.0
    if max_val > 1e-6:
        arr = arr / max_val
    return [round(float(v), 3) for v in arr], round(duration, 4)


def separate_drums_and_backing(
    input_audio_path: Path,
    work_dir: Path,
    model_name: str = "htdemucs_ft",
    progress_cb: Optional[Callable[[float, str], None]] = None,
) -> Dict[str, object]:
    """
    Separate full-mix audio into isolated drums and drumless backing track using Meta Demucs.
    Runs on Apple Silicon MPS (or CUDA) when available, with clean CPU fallback.
    """
    from demucs.apply import apply_model

    work_dir.mkdir(parents=True, exist_ok=True)
    decoded_wav = work_dir / "original_44k.wav"
    drums_wav = work_dir / "drums.wav"
    song_wav = work_dir / "song_no_drums.wav"
    drums_ogg = work_dir / "drums.ogg"
    song_ogg = work_dir / "song.ogg"
    original_ogg = work_dir / "original.ogg"
    preview_ogg = work_dir / "preview.ogg"

    if progress_cb:
        progress_cb(6.0, "Decodificando áudio com FFmpeg (44.1 kHz estéreo)...")

    duration = decode_to_wav_44k_stereo(input_audio_path, decoded_wav)

    if progress_cb:
        progress_cb(14.0, f"Carregando modelo open-source Demucs ({model_name})...")

    device = get_best_device()
    loaded_model = get_demucs_model(model_name)

    # For htdemucs_ft (4-model BagOfModels), model[0] has weight [1, 0, 0, 0] — it IS the
    # dedicated fine-tuned Drums specialist! Running only the drums specialist + phase-exact
    # residual (mix - drums) gives identical Ultra drum quality in 1/4 the time!
    source_names: List[str] = list(loaded_model.sources)
    drums_idx = source_names.index("drums")
    use_residual_backing = False
    active_model = loaded_model
    if (
        model_name == "htdemucs_ft"
        and hasattr(loaded_model, "models")
        and hasattr(loaded_model, "weights")
        and len(loaded_model.models) == 4
    ):
        # Find the sub-model whose drums weight is non-zero
        drums_sub_idx = next(
            (i for i, w in enumerate(loaded_model.weights) if w[drums_idx] > 0),
            0,
        )
        active_model = loaded_model.models[drums_sub_idx]
        use_residual_backing = True

    # Load stereo audio tensor [2, samples] on CPU (Demucs moves only 7.8s chunks to MPS!)
    audio_np, sr = sf.read(str(decoded_wav), dtype="float32", always_2d=True)
    wav_tensor = torch.from_numpy(audio_np.T)  # [C, T]

    # Normalize as Demucs expects
    ref = wav_tensor.mean(0)
    mean = ref.mean()
    std = ref.std() + 1e-8
    wav_norm = (wav_tensor - mean) / std
    mix_batch = wav_norm.unsqueeze(0)  # [1, 2, T] kept on CPU to avoid MPS OOM on long songs

    # Estimate exact chunk count for smooth live progress (22% -> 62%)
    seg_sec = float(getattr(active_model, "segment", 7.8) or 7.8)
    overlap = 0.25
    stride_samples = max(1, int((1.0 - overlap) * seg_sec * sr))
    num_sub_models = len(active_model.models) if hasattr(active_model, "models") else 1
    shifts = 1
    total_chunks = max(
        1,
        ((wav_tensor.shape[-1] + stride_samples - 1) // stride_samples) * num_sub_models * shifts,
    )

    device_label = "Apple Silicon GPU (MPS)" if device == "mps" else device.upper()
    model_label = "HTDemucs FT (Drums Ultra)" if use_residual_backing else model_name
    if progress_cb:
        progress_cb(22.0, f"Separando bateria com {model_label} em {device_label} (0/{total_chunks} blocos)...")

    def _run_apply(target_device: str) -> torch.Tensor:
        import time as _time

        t_start = _time.monotonic()
        done_chunks = 0

        def _chunk_cb(info: Dict[str, object]) -> None:
            nonlocal done_chunks
            if info.get("state") != "end":
                return
            done_chunks += 1
            frac = min(1.0, done_chunks / float(total_chunks))
            pct = 22.0 + frac * 40.0
            elapsed = _time.monotonic() - t_start
            eta_str = ""
            if done_chunks >= 2 and frac < 0.99:
                rem = max(0.0, elapsed * (1.0 - frac) / max(frac, 1e-4))
                eta_str = f" · ~{int(round(rem))}s restantes"
            if progress_cb:
                progress_cb(
                    round(pct, 1),
                    f"Separando bateria ({model_label}) · bloco {done_chunks}/{total_chunks}{eta_str}",
                )

        with torch.no_grad():
            return apply_model(
                active_model,
                mix_batch,
                device=target_device,
                shifts=shifts,
                split=True,
                overlap=overlap,
                progress=False,
                callback=_chunk_cb,
            )

    try:
        estimates = _run_apply(device)
    except Exception as exc:
        if device != "cpu":
            if progress_cb:
                progress_cb(24.0, f"Fallback seguro para CPU após aviso em {device}: {exc}")
            device = "cpu"
            estimates = _run_apply("cpu")
        else:
            raise

    # Denormalize [sources, 2, T]
    sources_tensor = (estimates[0].cpu() * std + mean).clamp(-1.0, 1.0)
    drums_tensor = sources_tensor[drums_idx]
    drums_audio = drums_tensor.numpy().T  # [T, 2]

    if use_residual_backing:
        # Phase-exact drumless backing track (mix - fine-tuned drums)
        no_drums_audio = (wav_tensor - drums_tensor).clamp(-1.0, 1.0).numpy().T
    else:
        no_drums_tensor = sum(
            sources_tensor[i] for i in range(len(source_names)) if i != drums_idx
        )
        no_drums_audio = no_drums_tensor.clamp(-1.0, 1.0).numpy().T  # [T, 2]

    if progress_cb:
        progress_cb(62.0, "Salvando stems separados (drums.wav + song_no_drums.wav)...")

    sf.write(str(drums_wav), drums_audio, sr, subtype="PCM_16")
    sf.write(str(song_wav), no_drums_audio, sr, subtype="PCM_16")

    if progress_cb:
        progress_cb(68.0, "Codificando stems em OGG Vorbis (formato nativo Paradiddle)...")

    encode_wav_to_ogg(song_wav, song_ogg, quality=6)
    encode_wav_to_ogg(drums_wav, drums_ogg, quality=6)
    encode_wav_to_ogg(decoded_wav, original_ogg, quality=6)
    create_preview_ogg(decoded_wav, preview_ogg, duration)

    # Extract lightweight waveforms for frontend editor
    drums_peaks, _ = extract_waveform_peaks(drums_wav, peaks_per_second=20)
    song_peaks, _ = extract_waveform_peaks(song_wav, peaks_per_second=20)

    # Clean up huge float32 intermediate wav (keep 16-bit drums_wav for fast re-transcription!)
    try:
        decoded_wav.unlink(missing_ok=True)
        song_wav.unlink(missing_ok=True)
    except Exception:
        pass

    return {
        "duration": round(duration, 4),
        "device": device,
        "drums_wav": drums_wav,
        "drums_ogg": drums_ogg,
        "song_ogg": song_ogg,
        "original_ogg": original_ogg,
        "preview_ogg": preview_ogg,
        "drums_peaks": drums_peaks,
        "song_peaks": song_peaks,
    }
