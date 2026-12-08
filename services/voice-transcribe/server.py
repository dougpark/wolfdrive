#!/usr/bin/env python3
"""
WolfDrive Voice-to-Text — Local GPU Transcription & Speaker Diarization Service.

Runs on the Ubuntu host with NVIDIA RTX 5060 Ti (16GB VRAM) and serves
WolfDrive (running in Docker or locally) via http://host.docker.internal:7866.

Models:
  - ASR:         nvidia/parakeet-tdt-0.6b-v2 (FastConformer + TDT, native word timestamps)
  - Diarization: pyannote/speaker-diarization-community-1 (speaker turns)

Endpoints:
  GET  /health     — GPU/model readiness and configuration
  POST /transcribe — Multipart audio upload -> diarized segments + speaker stats
  POST /unload     — Unloads ASR & diarization models from VRAM immediately
"""

from __future__ import annotations

import gc
import io
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Optional

# Reduce CUDA memory fragmentation across long audio files
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

# Load HF_TOKEN and optional overrides from WolfDrive root .env if present
try:
    from dotenv import load_dotenv

    _repo_env = Path(__file__).resolve().parents[2] / ".env"
    if _repo_env.exists():
        load_dotenv(_repo_env, override=False)
except Exception:
    pass

import av
import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

DEFAULT_ASR_MODEL = os.environ.get("VOICE_ASR_MODEL", "nvidia/parakeet-tdt-0.6b-v2")
DEFAULT_DIARIZE_MODEL = os.environ.get(
    "VOICE_DIARIZE_MODEL", "pyannote/speaker-diarization-community-1"
)
DEFAULT_HOST = os.environ.get("VOICE_TRANSCRIBE_HOST", "0.0.0.0")
DEFAULT_PORT = int(os.environ.get("VOICE_TRANSCRIBE_PORT", "7866"))
IDLE_UNLOAD_SECONDS = int(os.environ.get("VOICE_TRANSCRIBE_IDLE_UNLOAD_SECONDS", "300"))
TARGET_SAMPLE_RATE = 16000
MAX_CHUNK_SECONDS = int(os.environ.get("VOICE_MAX_CHUNK_SECONDS", "180"))  # 3-min chunks keep FastConformer attention well under 16GB VRAM

app = FastAPI(title="WolfDrive Voice Transcription Service", version="1.0.0")

_asr_model = None
_diarize_pipeline = None
_model_lock = threading.Lock()
_last_used_monotonic: float = 0.0


def _get_hf_token() -> Optional[str]:
    token = os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN")
    return token.strip() if token and token.strip() else None


def _decode_audio_to_mono_16k(raw_bytes: bytes) -> tuple[np.ndarray, float]:
    """Decode any audio container (.m4a, .mp3, .wav, .ogg, .flac) to 16kHz mono float32."""
    with av.open(io.BytesIO(raw_bytes)) as container:
        audio_stream = next((s for s in container.streams if s.type == "audio"), None)
        if audio_stream is None:
            raise ValueError("No audio stream found in uploaded file")

        resampler = av.AudioResampler(
            format="fltp", layout="mono", rate=TARGET_SAMPLE_RATE
        )
        chunks: list[np.ndarray] = []
        for frame in container.decode(audio_stream):
            for resampled in resampler.resample(frame):
                arr = resampled.to_ndarray()
                if arr.ndim > 1:
                    arr = arr[0]
                chunks.append(arr.astype(np.float32, copy=False))

        for resampled in resampler.resample(None):
            arr = resampled.to_ndarray()
            if arr.ndim > 1:
                arr = arr[0]
            chunks.append(arr.astype(np.float32, copy=False))

    if not chunks:
        raise ValueError("Decoded audio contains zero samples")

    waveform = np.concatenate(chunks)
    waveform = np.clip(waveform, -1.0, 1.0)
    duration_sec = float(len(waveform)) / float(TARGET_SAMPLE_RATE)
    return waveform, duration_sec


def _find_chunk_boundaries(waveform: np.ndarray, sample_rate: int) -> list[tuple[int, int]]:
    """Split long audio into <=MAX_CHUNK_SECONDS chunks at local low-energy pauses."""
    total_samples = len(waveform)
    max_samples = MAX_CHUNK_SECONDS * sample_rate
    if total_samples <= max_samples:
        return [(0, total_samples)]

    boundaries: list[tuple[int, int]] = []
    start = 0
    search_window = 15 * sample_rate
    rms_frame = int(0.25 * sample_rate)

    while start < total_samples:
        target_end = start + max_samples
        if target_end >= total_samples:
            boundaries.append((start, total_samples))
            break

        win_start = max(start + sample_rate * 30, target_end - search_window)
        win_end = min(total_samples, target_end + search_window)
        best_split = target_end
        best_energy = float("inf")

        for pos in range(win_start, win_end - rms_frame, rms_frame):
            segment = waveform[pos : pos + rms_frame]
            energy = float(np.mean(segment * segment))
            if energy < best_energy:
                best_energy = energy
                best_split = pos + rms_frame // 2

        boundaries.append((start, best_split))
        start = best_split

    return boundaries


def _clear_cuda_cache() -> None:
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def _load_asr_model():
    global _asr_model
    if _asr_model is not None:
        return _asr_model

    import torch
    from omegaconf import open_dict
    import nemo.collections.asr as nemo_asr

    model = nemo_asr.models.ASRModel.from_pretrained(model_name=DEFAULT_ASR_MODEL)
    # Disable CUDA graphs in TDT greedy decoding to prevent Blackwell/multi-chunk
    # illegal memory access errors when chunk lengths vary across recordings.
    with open_dict(model.cfg.decoding):
        model.cfg.decoding.compute_timestamps = True
        model.cfg.decoding.greedy.use_cuda_graph_decoder = False
    model.change_decoding_strategy(model.cfg.decoding)

    if torch.cuda.is_available():
        model = model.to(torch.device("cuda"))
    model.eval()
    _asr_model = model
    return _asr_model


def _load_diarize_pipeline():
    global _diarize_pipeline
    if _diarize_pipeline is not None:
        return _diarize_pipeline

    token = _get_hf_token()
    if not token:
        raise RuntimeError(
            "HF_TOKEN is not set. Set HF_TOKEN in .env to enable pyannote speaker diarization."
        )

    import torch
    from pyannote.audio import Pipeline

    try:
        pipeline = Pipeline.from_pretrained(DEFAULT_DIARIZE_MODEL, token=token)
    except TypeError:
        pipeline = Pipeline.from_pretrained(DEFAULT_DIARIZE_MODEL, use_auth_token=token)

    if torch.cuda.is_available():
        pipeline.to(torch.device("cuda"))

    _diarize_pipeline = pipeline
    return _diarize_pipeline


def _unload_models() -> bool:
    global _asr_model, _diarize_pipeline
    with _model_lock:
        had_models = _asr_model is not None or _diarize_pipeline is not None
        _asr_model = None
        _diarize_pipeline = None
    if had_models:
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
                torch.cuda.ipc_collect()
        except Exception:
            pass
    return had_models


def _idle_reaper_loop():
    while True:
        time.sleep(30)
        if IDLE_UNLOAD_SECONDS <= 0:
            continue
        if _asr_model is None and _diarize_pipeline is None:
            continue
        if _last_used_monotonic > 0 and (time.monotonic() - _last_used_monotonic) >= IDLE_UNLOAD_SECONDS:
            _unload_models()


def _transcribe_words(waveform: np.ndarray) -> tuple[list[dict[str, Any]], str]:
    """Run Parakeet TDT 0.6B v2 and return word-level timestamps across all chunks."""
    import torch

    asr_model = _load_asr_model()
    boundaries = _find_chunk_boundaries(waveform, TARGET_SAMPLE_RATE)
    all_words: list[dict[str, Any]] = []
    full_texts: list[str] = []

    with tempfile.TemporaryDirectory(prefix="wolfdrive-asr-") as tmpdir:
        for idx, (start_sample, end_sample) in enumerate(boundaries):
            offset_sec = float(start_sample) / float(TARGET_SAMPLE_RATE)
            chunk_path = Path(tmpdir) / f"chunk_{idx:03d}.wav"
            sf.write(chunk_path, waveform[start_sample:end_sample], TARGET_SAMPLE_RATE, subtype="PCM_16")

            try:
                with torch.inference_mode():
                    outputs = asr_model.transcribe([str(chunk_path)], timestamps=True, batch_size=1)
                if not outputs:
                    continue
                hyp = outputs[0]
                text = getattr(hyp, "text", None) or (hyp if isinstance(hyp, str) else "")
                if text:
                    full_texts.append(text.strip())

                ts = getattr(hyp, "timestamp", None) or {}
                word_stamps = ts.get("word") or []
                for w in word_stamps:
                    word_text = str(w.get("word") or w.get("char") or "").strip()
                    if not word_text:
                        continue
                    w_start = float(w.get("start", 0.0)) + offset_sec
                    w_end = float(w.get("end", w_start)) + offset_sec
                    all_words.append(
                        {
                            "word": word_text,
                            "start": round(w_start, 3),
                            "end": round(max(w_end, w_start), 3),
                        }
                    )
            finally:
                _clear_cuda_cache()

    return all_words, " ".join(t for t in full_texts if t).strip()


def _run_diarization(
    waveform: np.ndarray,
    min_speakers: Optional[int] = None,
    max_speakers: Optional[int] = None,
) -> list[dict[str, Any]]:
    """Run pyannote speaker-diarization-community-1 and return sorted speaker turns."""
    import torch

    pipeline = _load_diarize_pipeline()
    tensor = torch.from_numpy(waveform).unsqueeze(0)
    kwargs: dict[str, Any] = {}
    if min_speakers is not None and min_speakers > 0:
        kwargs["min_speakers"] = min_speakers
    if max_speakers is not None and max_speakers > 0:
        kwargs["max_speakers"] = max_speakers

    output = pipeline({"waveform": tensor, "sample_rate": TARGET_SAMPLE_RATE}, **kwargs)

    # pyannote.audio 4.x exposes exclusive_speaker_diarization (ideal for ASR alignment)
    annotation = getattr(output, "exclusive_speaker_diarization", None) or getattr(
        output, "speaker_diarization", None
    ) or output

    turns: list[dict[str, Any]] = []
    if hasattr(annotation, "itertracks"):
        for segment, _, speaker in annotation.itertracks(yield_label=True):
            turns.append(
                {
                    "start": float(segment.start),
                    "end": float(segment.end),
                    "speaker": str(speaker),
                }
            )
    else:
        for segment, speaker in annotation:
            turns.append(
                {
                    "start": float(segment.start),
                    "end": float(segment.end),
                    "speaker": str(speaker),
                }
            )

    turns.sort(key=lambda t: (t["start"], t["end"]))
    return turns


def _assign_speaker_to_word(
    word_start: float, word_end: float, turns: list[dict[str, Any]]
) -> str:
    if not turns:
        return "SPEAKER_00"

    best_speaker: Optional[str] = None
    best_overlap = 0.0
    nearest_speaker = turns[0]["speaker"]
    nearest_dist = float("inf")
    word_mid = 0.5 * (word_start + word_end)

    for turn in turns:
        overlap = min(word_end, turn["end"]) - max(word_start, turn["start"])
        if overlap > best_overlap:
            best_overlap = overlap
            best_speaker = turn["speaker"]

        if word_mid < turn["start"]:
            dist = turn["start"] - word_mid
        elif word_mid > turn["end"]:
            dist = word_mid - turn["end"]
        else:
            dist = 0.0
        if dist < nearest_dist:
            nearest_dist = dist
            nearest_speaker = turn["speaker"]

    if best_speaker is not None and best_overlap > 0:
        return best_speaker
    return nearest_speaker


def _build_segments(
    words: list[dict[str, Any]],
    turns: list[dict[str, Any]],
    fallback_text: str,
    duration_sec: float,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Merge speaker-labeled words into clean conversational turns + speaker summary stats."""
    if not words:
        if not fallback_text:
            return [], []
        seg = {
            "id": 0,
            "start": 0.0,
            "end": round(duration_sec, 3),
            "speaker": "SPEAKER_00",
            "text": fallback_text,
        }
        stats = [
            {
                "speaker": "SPEAKER_00",
                "segmentCount": 1,
                "totalSeconds": round(duration_sec, 2),
                "sampleStart": 0.0,
                "sampleEnd": round(min(duration_sec, 8.0), 2),
            }
        ]
        return [seg], stats

    segments: list[dict[str, Any]] = []
    pause_split_sec = 2.5

    for w in words:
        speaker = _assign_speaker_to_word(w["start"], w["end"], turns)
        if (
            segments
            and segments[-1]["speaker"] == speaker
            and (w["start"] - segments[-1]["end"]) <= pause_split_sec
        ):
            segments[-1]["end"] = w["end"]
            segments[-1]["_words"].append(w["word"])
        else:
            segments.append(
                {
                    "id": len(segments),
                    "start": w["start"],
                    "end": w["end"],
                    "speaker": speaker,
                    "_words": [w["word"]],
                }
            )

    clean_segments: list[dict[str, Any]] = []
    speaker_acc: dict[str, dict[str, Any]] = {}

    for seg in segments:
        text = " ".join(seg["_words"]).strip()
        if not text:
            continue
        start = round(float(seg["start"]), 3)
        end = round(float(seg["end"]), 3)
        dur = max(0.0, end - start)
        speaker = seg["speaker"]

        clean_segments.append(
            {
                "id": len(clean_segments),
                "start": start,
                "end": end,
                "speaker": speaker,
                "text": text,
            }
        )

        info = speaker_acc.get(speaker)
        if info is None:
            speaker_acc[speaker] = {
                "speaker": speaker,
                "segmentCount": 1,
                "totalSeconds": dur,
                "sampleStart": start,
                "sampleEnd": min(end, start + 8.0),
                "_bestDur": dur,
            }
        else:
            info["segmentCount"] += 1
            info["totalSeconds"] += dur
            if (dur > info["_bestDur"] and info["_bestDur"] < 6.0) or (
                3.0 <= dur <= 12.0 and not (3.0 <= info["_bestDur"] <= 12.0)
            ):
                info["_bestDur"] = dur
                info["sampleStart"] = start
                info["sampleEnd"] = min(end, start + 8.0)

    speakers = sorted(
        [
            {
                "speaker": info["speaker"],
                "segmentCount": info["segmentCount"],
                "totalSeconds": round(info["totalSeconds"], 2),
                "sampleStart": round(info["sampleStart"], 3),
                "sampleEnd": round(info["sampleEnd"], 3),
            }
            for info in speaker_acc.values()
        ],
        key=lambda item: item["speaker"],
    )
    return clean_segments, speakers


@app.on_event("startup")
def _start_reaper():
    t = threading.Thread(target=_idle_reaper_loop, daemon=True)
    t.start()


@app.get("/health")
def health():
    gpu_name = None
    cuda_available = False
    vram_free_mb = None
    vram_total_mb = None
    try:
        import torch

        cuda_available = torch.cuda.is_available()
        if cuda_available:
            gpu_name = torch.cuda.get_device_name(0)
            free_b, total_b = torch.cuda.mem_get_info(0)
            vram_free_mb = round(free_b / (1024 * 1024))
            vram_total_mb = round(total_b / (1024 * 1024))
    except Exception:
        pass

    return {
        "ok": True,
        "asrModel": DEFAULT_ASR_MODEL,
        "diarizeModel": DEFAULT_DIARIZE_MODEL,
        "asrLoaded": _asr_model is not None,
        "diarizeLoaded": _diarize_pipeline is not None,
        "hfTokenConfigured": _get_hf_token() is not None,
        "cudaAvailable": cuda_available,
        "gpuName": gpu_name,
        "vramFreeMb": vram_free_mb,
        "vramTotalMb": vram_total_mb,
        "idleUnloadSeconds": IDLE_UNLOAD_SECONDS,
    }


@app.post("/unload")
def unload():
    unloaded = _unload_models()
    return {"ok": True, "unloaded": unloaded}


@app.post("/transcribe")
async def transcribe(
    file: UploadFile = File(...),
    diarize: bool = Form(True),
    min_speakers: Optional[int] = Form(None),
    max_speakers: Optional[int] = Form(None),
):
    global _last_used_monotonic
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty audio upload")

    t0 = time.monotonic()
    try:
        waveform, duration_sec = _decode_audio_to_mono_16k(raw_bytes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to decode audio: {exc}") from exc

    with _model_lock:
        _last_used_monotonic = time.monotonic()
        try:
            words, full_text = _transcribe_words(waveform)
        except Exception as exc:
            _clear_cuda_cache()
            raise HTTPException(status_code=500, detail=f"ASR transcription failed: {exc}") from exc

        turns: list[dict[str, Any]] = []
        diarization_warning: Optional[str] = None
        if diarize:
            try:
                turns = _run_diarization(
                    waveform, min_speakers=min_speakers, max_speakers=max_speakers
                )
            except Exception as exc:
                diarization_warning = f"Speaker diarization skipped: {exc}"
            finally:
                _clear_cuda_cache()

        _last_used_monotonic = time.monotonic()

    segments, speakers = _build_segments(words, turns, full_text, duration_sec)
    elapsed_sec = round(time.monotonic() - t0, 2)

    return JSONResponse(
        {
            "ok": True,
            "engine": DEFAULT_ASR_MODEL,
            "diarizeModel": DEFAULT_DIARIZE_MODEL if (diarize and not diarization_warning) else None,
            "diarizationWarning": diarization_warning,
            "durationSec": round(duration_sec, 3),
            "elapsedSec": elapsed_sec,
            "segments": segments,
            "speakers": speakers,
        }
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=DEFAULT_HOST, port=DEFAULT_PORT)
