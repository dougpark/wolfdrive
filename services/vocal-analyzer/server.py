import json
import os
import subprocess
from pathlib import Path
from typing import List, Optional

import numpy as np
from essentia.standard import TensorflowPredict2D, TensorflowPredictEffnetDiscogs
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

MODEL_DIR = Path(os.environ.get("MODEL_DIR", "/app/models"))
EMBEDDING_GRAPH = MODEL_DIR / "discogs-effnet-bs64-1.pb"
CLASSIFIER_GRAPH = MODEL_DIR / "voice_instrumental-discogs-effnet-1.pb"
CLASSIFIER_META = MODEL_DIR / "voice_instrumental-discogs-effnet-1.json"

MODEL_NAME = "voice_instrumental-discogs-effnet-1"
SAMPLE_RATE = 16000
FULL_DECODE_MAX_SECONDS = 360.0
LONG_TRACK_WINDOW_SECONDS = 45.0
SCORE_PERCENTILE = 90.0
DEFAULT_THRESHOLD = float(os.environ.get("VOCAL_THRESHOLD", "0.5"))

app = FastAPI(title="WolfDrive Vocal/Instrumental Analyzer", version="1.0.0")

embedding_model = None
classifier_model = None
voice_class_index = 1


def load_models() -> None:
    global embedding_model, classifier_model, voice_class_index

    if CLASSIFIER_META.exists():
        meta = json.loads(CLASSIFIER_META.read_text(encoding="utf-8"))
        classes = meta.get("classes", [])
        if "voice" in classes:
            voice_class_index = classes.index("voice")

    embedding_model = TensorflowPredictEffnetDiscogs(
        graphFilename=str(EMBEDDING_GRAPH),
        output="PartitionedCall:1",
    )
    classifier_model = TensorflowPredict2D(
        graphFilename=str(CLASSIFIER_GRAPH),
        input="model/Placeholder",
        output="model/Softmax",
    )


@app.on_event("startup")
def startup_event() -> None:
    load_models()


class AnalyzeRequest(BaseModel):
    path: str
    durationSec: Optional[float] = None
    threshold: Optional[float] = None


class AnalyzeResponse(BaseModel):
    vocalScore: float
    isInstrumental: bool
    windows: List[float]
    model: str


def probe_duration(file_path: str) -> Optional[float]:
    try:
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                file_path,
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if proc.returncode != 0:
            return None
        val = float(proc.stdout.strip())
        return val if np.isfinite(val) and val > 0 else None
    except Exception:
        return None


def decode_window(file_path: str, start_sec: float, duration_sec: Optional[float]) -> np.ndarray:
    cmd = ["ffmpeg", "-v", "error"]
    if start_sec > 0:
        cmd.extend(["-ss", f"{start_sec:.2f}"])
    cmd.extend(["-i", file_path])
    if duration_sec is not None and duration_sec > 0:
        cmd.extend(["-t", f"{duration_sec:.2f}"])
    cmd.extend(["-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "f32le", "pipe:1"])

    proc = subprocess.run(cmd, capture_output=True, timeout=60, check=False)
    if proc.returncode != 0 or not proc.stdout:
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(stderr or "ffmpeg returned empty audio buffer")

    audio = np.frombuffer(proc.stdout, dtype=np.float32)
    return np.ascontiguousarray(audio, dtype=np.float32)


def compute_sample_windows(duration_sec: Optional[float]) -> List[tuple[float, Optional[float]]]:
    if duration_sec is None or duration_sec <= 0 or duration_sec <= FULL_DECODE_MAX_SECONDS:
        # Single-pass full-track decode for normal tracks (<= 6 min): faster than multiple spawns and no blind spots.
        return [(0.0, None)]

    # For very long tracks (> 6 min), sample five 45s windows across the full span.
    windows: List[tuple[float, Optional[float]]] = []
    for frac in (0.10, 0.30, 0.50, 0.70, 0.90):
        start = max(
            0.0,
            min(duration_sec - LONG_TRACK_WINDOW_SECONDS, duration_sec * frac - LONG_TRACK_WINDOW_SECONDS / 2.0),
        )
        windows.append((round(start, 2), LONG_TRACK_WINDOW_SECONDS))
    return windows


def extract_voice_patch_probs(audio: np.ndarray) -> Optional[np.ndarray]:
    if audio.size < SAMPLE_RATE:  # Need at least ~1s of audio for EffNet patches
        return None
    embeddings = embedding_model(audio)
    if embeddings is None or len(embeddings) == 0:
        return None
    predictions = classifier_model(embeddings)
    if predictions is None or len(predictions) == 0:
        return None
    probs = np.asarray(predictions, dtype=np.float32)
    if probs.ndim == 2 and probs.shape[1] > voice_class_index:
        return np.clip(probs[:, voice_class_index], 0.0, 1.0)
    return None


@app.get("/health")
def health():
    loaded = embedding_model is not None and classifier_model is not None
    return {
        "ok": loaded,
        "model": MODEL_NAME,
        "modelsLoaded": loaded,
        "threshold": DEFAULT_THRESHOLD,
    }


@app.post("/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest):
    if embedding_model is None or classifier_model is None:
        raise HTTPException(status_code=503, detail="Essentia models are not loaded")

    file_path = req.path.strip()
    if not file_path or not os.path.isfile(file_path):
        raise HTTPException(status_code=404, detail=f"Audio file not found: {file_path}")

    threshold = req.threshold if req.threshold is not None else DEFAULT_THRESHOLD
    duration = req.durationSec if (req.durationSec is not None and req.durationSec > 0) else probe_duration(file_path)

    all_patch_probs: List[np.ndarray] = []
    window_scores: List[float] = []
    last_error: Optional[str] = None

    for start_sec, length_sec in compute_sample_windows(duration):
        try:
            audio = decode_window(file_path, start_sec, length_sec)
            patch_probs = extract_voice_patch_probs(audio)
            if patch_probs is not None and patch_probs.size > 0:
                all_patch_probs.append(patch_probs)
                win_score = float(np.percentile(patch_probs, SCORE_PERCENTILE))
                window_scores.append(round(win_score, 4))
        except Exception as exc:
            last_error = str(exc)

    if not all_patch_probs:
        raise HTTPException(
            status_code=422,
            detail=last_error or "Could not extract audio features from track",
        )

    # 90th percentile across all ~2s patches captures real vocal sections without being diluted by
    # instrumental intros/breaks/solos, while still ignoring isolated single-patch false positives.
    combined = np.concatenate(all_patch_probs)
    vocal_score = round(float(np.percentile(combined, SCORE_PERCENTILE)), 4)
    return AnalyzeResponse(
        vocalScore=vocal_score,
        isInstrumental=vocal_score < threshold,
        windows=window_scores,
        model=MODEL_NAME,
    )
