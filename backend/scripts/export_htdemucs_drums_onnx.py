#!/usr/bin/env python3
"""
Exports ONLY the fine-tuned drums specialist submodel (index 0) from `htdemucs_ft`
to an optimized ONNX model with FP16-compressed weights (float32 I/O & compute
for universal WebGPU + WASM compatibility and zero GroupNorm/Softmax overflow),
then validates numerical equivalence against original PyTorch `htdemucs_ft` drums output.
"""

import math
import os
import sys
import time
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort
import torch
import torch.nn as nn
import torch.nn.functional as F
from einops import rearrange
from demucs.pretrained import get_model


class HTDemucsDrumsCore(nn.Module):
    """
    Wraps the real-valued neural core of HTDemucs (model 0 of htdemucs_ft),
    taking (mix [1, 2, 343980], spec [1, 4, 2048, 336]) and returning ONLY
    source 0 (drums): (drums_time [1, 2, 343980], drums_spec [1, 4, 2048, 336]).
    STFT/ISTFT live outside ONNX in pure JS/Float32 to avoid complex-tensor ONNX issues.
    """

    def __init__(self, htdemucs_model: nn.Module):
        super().__init__()
        self.m = htdemucs_model
        assert self.m.cac, "Expected cac=True on htdemucs_ft"
        assert self.m.sources[0] == "drums", f"Expected source 0 to be drums, got {self.m.sources}"

    def forward(self, mix: torch.Tensor, spec: torch.Tensor):
        m = self.m
        B, C, Fq, T = spec.shape
        length = mix.shape[-1]

        # Frequency branch normalization
        mean = spec.mean(dim=(1, 2, 3), keepdim=True)
        std = spec.std(dim=(1, 2, 3), keepdim=True)
        x = (spec - mean) / (1e-5 + std)

        # Time branch normalization
        meant = mix.mean(dim=(1, 2), keepdim=True)
        stdt = mix.std(dim=(1, 2), keepdim=True)
        xt = (mix - meant) / (1e-5 + stdt)

        saved = []
        saved_t = []
        lengths = []
        lengths_t = []

        for idx, encode in enumerate(m.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(m.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = m.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and m.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)

        if m.crosstransformer:
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = rearrange(x, "b c f t -> b c (f t)")
                x = m.channel_upsampler(x)
                x = rearrange(x, "b c (f t) -> b c f t", f=f)
                xt = m.channel_upsampler_t(xt)

            x, xt = m.crosstransformer(x, xt)

            if m.bottom_channels:
                x = rearrange(x, "b c f t -> b c (f t)")
                x = m.channel_downsampler(x)
                x = rearrange(x, "b c (f t) -> b c f t", f=f)
                xt = m.channel_downsampler_t(xt)

        for idx, decode in enumerate(m.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = m.depth - len(m.tdecoder)
            if idx >= offset:
                tdec = m.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip_t = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip_t, length_t)

        S = len(m.sources)
        # Slice ONLY source 0 (drums) inside ONNX!
        x = x.view(B, S, -1, Fq, T)[:, 0]
        drums_spec = x * std + mean

        xt = xt.view(B, S, -1, length)[:, 0]
        drums_time = xt * stdt + meant

        return drums_time, drums_spec


def compress_weights_to_fp16(model_fp32: onnx.ModelProto, min_elements: int = 1024) -> onnx.ModelProto:
    """
    Compresses large FLOAT32 initializers (>= min_elements) to FLOAT16 and inserts a
    standard ONNX Cast(FLOAT16 -> FLOAT32) node right before each consumer.
    Result: ~50% smaller binary (~80 MB), universal WebGPU + WASM support, zero FP16 NaN risk.
    """
    graph = model_fp32.graph
    converted_names = {}
    new_inits = []
    saved_bytes = 0
    converted_count = 0

    for init in graph.initializer:
        if init.data_type == TensorProto.FLOAT:
            arr = numpy_helper.to_array(init)
            if arr.size >= min_elements and np.all(np.isfinite(arr)) and np.max(np.abs(arr)) < 60000.0:
                arr16 = arr.astype(np.float16)
                fp16_name = f"{init.name}__fp16"
                new_inits.append(numpy_helper.from_array(arr16, name=fp16_name))
                converted_names[init.name] = fp16_name
                saved_bytes += arr.size * 2
                converted_count += 1
                continue
        new_inits.append(init)

    del graph.initializer[:]
    graph.initializer.extend(new_inits)

    cast_nodes = []
    for orig_name, fp16_name in converted_names.items():
        cast_nodes.append(
            helper.make_node(
                "Cast",
                inputs=[fp16_name],
                outputs=[orig_name],
                to=TensorProto.FLOAT,
                name=f"Cast_{orig_name}",
            )
        )

    existing_nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(cast_nodes)
    graph.node.extend(existing_nodes)

    print(
        f"[compress] Converted {converted_count} weight tensors to FP16 "
        f"(saved {saved_bytes / (1024 * 1024):.1f} MB)"
    )
    return model_fp32


def main():
    out_dir = Path("/Users/raphaelcastro/.gemini/antigravity/brain/bd658a94-b88c-4b60-aa0d-1d7d0efd16a0/scratch/onnx-export")
    out_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = out_dir / "htdemucs_ft_drums_fp32.onnx"
    fp16_path = out_dir / "htdemucs_ft_drums_fp16.onnx"

    print("[1/5] Loading htdemucs_ft drums submodel (model 0)...")
    bag = get_model("htdemucs_ft")
    drums_model = bag.models[0].eval().cpu()

    training_length = int(drums_model.segment * drums_model.samplerate)
    le = int(math.ceil(training_length / drums_model.hop_length))
    print(f"      training_length={training_length}, nfft={drums_model.nfft}, hop={drums_model.hop_length}, frames={le}")

    core = HTDemucsDrumsCore(drums_model).eval().cpu()

    # Deterministic synthetic audio mix (kick + snare + guitar harmonics + noise)
    torch.manual_seed(42)
    t_axis = torch.linspace(0, training_length / 44100.0, training_length)
    sig_l = 0.35 * torch.sin(2 * math.pi * 65.0 * t_axis) + 0.15 * torch.sin(2 * math.pi * 440.0 * t_axis) + 0.05 * torch.randn(training_length)
    sig_r = 0.35 * torch.sin(2 * math.pi * 65.0 * t_axis) + 0.15 * torch.sin(2 * math.pi * 660.0 * t_axis) + 0.05 * torch.randn(training_length)
    test_mix = torch.stack([sig_l, sig_r], dim=0).unsqueeze(0).float()

    with torch.no_grad():
        z_in = drums_model._spec(test_mix)
        spec_in = drums_model._magnitude(z_in)
        print(f"      test_mix={tuple(test_mix.shape)}, spec_in={tuple(spec_in.shape)}")

        t0 = time.time()
        ref_full = drums_model(test_mix)[:, 0]  # [1, 2, 343980]
        print(f"      PyTorch full drums forward: {time.time() - t0:.2f}s, shape={tuple(ref_full.shape)}")

        ref_time, ref_spec = core(test_mix, spec_in)
        ref_z = drums_model._mask(z_in, ref_spec.unsqueeze(1))
        ref_from_spec = drums_model._ispec(ref_z, training_length)[:, 0]
        ref_reconstructed = ref_time + ref_from_spec
        wrap_diff = (ref_full - ref_reconstructed).abs().max().item()
        print(f"      Wrapper vs original PyTorch max_abs_diff = {wrap_diff:.2e}")
        assert wrap_diff < 1e-5, f"Wrapper mismatch: {wrap_diff}"

    print("[2/5] Exporting HTDemucsDrumsCore to ONNX (opset 17, legacy TorchScript exporter)...")
    t0 = time.time()
    torch.onnx.export(
        core,
        (test_mix, spec_in),
        str(fp32_path),
        opset_version=17,
        do_constant_folding=True,
        input_names=["mix", "spec"],
        output_names=["drums_time", "drums_spec"],
        dynamo=False,
    )
    print(f"      Exported FP32 ONNX in {time.time() - t0:.1f}s ({fp32_path.stat().st_size / (1024*1024):.1f} MB)")

    print("[3/5] Compressing weights to FP16 (universal WebGPU/WASM Cast-on-load)...")
    onnx_model = onnx.load(str(fp32_path))
    onnx_fp16 = compress_weights_to_fp16(onnx_model, min_elements=512)
    onnx.save(onnx_fp16, str(fp16_path))
    fp16_mb = fp16_path.stat().st_size / (1024 * 1024)
    print(f"      Saved FP16 ONNX: {fp16_path} ({fp16_mb:.2f} MB)")

    print("[4/5] Checking ONNX model graph integrity...")
    onnx.checker.check_model(str(fp16_path))
    print("      onnx.checker.check_model PASSED!")

    print("[5/5] Numerical validation: ONNX Runtime FP16 vs original PyTorch htdemucs_ft...")
    sess = ort.InferenceSession(str(fp16_path), providers=["CPUExecutionProvider"])
    t0 = time.time()
    ort_time, ort_spec = sess.run(
        None,
        {"mix": test_mix.numpy(), "spec": spec_in.numpy()},
    )
    print(f"      ORT CPU inference time: {time.time() - t0:.2f}s")

    ort_spec_t = torch.from_numpy(ort_spec)
    ort_time_t = torch.from_numpy(ort_time)
    ort_z = drums_model._mask(z_in, ort_spec_t.unsqueeze(1))
    ort_drums = ort_time_t + drums_model._ispec(ort_z, training_length)[:, 0]

    diff = (ref_full - ort_drums).abs()
    max_err = diff.max().item()
    mean_err = diff.mean().item()
    cos_sim = F.cosine_similarity(ref_full.flatten(), ort_drums.flatten(), dim=0).item()
    sig_power = (ref_full ** 2).mean().item()
    err_power = ((ref_full - ort_drums) ** 2).mean().item()
    snr_db = 10.0 * math.log10(max(sig_power, 1e-12) / max(err_power, 1e-12))

    print(f"      max_abs_err = {max_err:.6f}")
    print(f"      mean_abs_err = {mean_err:.6f}")
    print(f"      cosine_similarity = {cos_sim:.7f}")
    print(f"      SNR vs PyTorch FP32 = {snr_db:.2f} dB")

    assert cos_sim > 0.9999, f"Cosine similarity too low: {cos_sim}"
    assert snr_db > 45.0, f"SNR too low: {snr_db}"
    print("SUCCESS! FP16 ONNX model matches PyTorch htdemucs_ft drums submodel!")


if __name__ == "__main__":
    main()
