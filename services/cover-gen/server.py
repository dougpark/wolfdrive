#!/usr/bin/env python3
"""
WolfDrive Phase 5.5 — Local AI Album Cover Generator & Pillow Compositor.

Runs on the Ubuntu host with NVIDIA RTX 5060 Ti (16GB VRAM) and serves
WolfDrive (running in Docker) via http://host.docker.internal:7865.

Endpoints:
  GET  /health   — GPU/model readiness and configuration
  POST /generate — Diffusion render + Pillow typography + subtle corner AI badge + EXIF provenance
  POST /unload   — Unloads diffusion model from VRAM so Ollama can reclaim full GPU memory
"""

from __future__ import annotations

import gc
import io
import json
import os
import random
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

# Reduce CUDA memory fragmentation across long multi-album batches
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from PIL import Image, ImageDraw, ImageFont
from pydantic import BaseModel, Field

DEFAULT_MODEL = os.environ.get("COVER_GEN_MODEL", "Tongyi-MAI/Z-Image-Turbo")
DEFAULT_HOST = os.environ.get("COVER_GEN_HOST", "0.0.0.0")
DEFAULT_PORT = int(os.environ.get("COVER_GEN_PORT", "7865"))
IDLE_UNLOAD_SECONDS = int(os.environ.get("COVER_GEN_IDLE_UNLOAD_SECONDS", "300"))
IPTC_AI_SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"

app = FastAPI(title="WolfDrive Cover Art Generator", version="1.1.0")

_pipe = None
_pipe_model_id: Optional[str] = None
_pipe_lock = threading.Lock()
_last_used_monotonic: float = 0.0


class GenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=3, max_length=2000)
    negative_prompt: Optional[str] = Field(
        default=(
            "text, letters, words, watermark, signature, logo, typography, "
            "deformed, mutated, extra limbs, duplicate object, broken instrument, "
            "bad anatomy, fused objects, blurry, low quality"
        )
    )
    title: str = Field(default="", max_length=200)
    artist: str = Field(default="", max_length=200)
    year: Optional[int] = None
    style: Literal["editorial", "vintage", "modern", "minimal", "cinematic"] = "editorial"
    seed: Optional[int] = None
    width: int = Field(default=1024, ge=512, le=1024)
    height: int = Field(default=1024, ge=512, le=1024)
    steps: Optional[int] = Field(default=None, ge=1, le=50)
    guidance_scale: Optional[float] = Field(default=None, ge=0.0, le=15.0)
    overlay_text: bool = True
    watermark: bool = True


def _is_flux_model(model_id: str) -> bool:
    return "flux" in model_id.lower()


def _is_zimage_model(model_id: str) -> bool:
    return "z-image" in model_id.lower()


def _is_fast_distilled_model(model_id: str) -> bool:
    lower = model_id.lower()
    return any(tok in lower for tok in ("lightning", "turbo", "lcm", "hyper", "schnell"))


def _load_pipeline():
    global _pipe, _pipe_model_id
    if _pipe is not None and _pipe_model_id == DEFAULT_MODEL:
        return _pipe

    import torch
    from diffusers import AutoPipelineForText2Image, DPMSolverSinglestepScheduler

    if _is_zimage_model(DEFAULT_MODEL):
        from diffusers import ZImagePipeline

        pipe = ZImagePipeline.from_pretrained(
            DEFAULT_MODEL,
            dtype=torch.bfloat16 if torch.cuda.is_available() else torch.float32,
        )
        if torch.cuda.is_available():
            pipe.enable_model_cpu_offload()
            if hasattr(pipe, "enable_vae_slicing"):
                pipe.enable_vae_slicing()
            if hasattr(pipe, "enable_vae_tiling"):
                pipe.enable_vae_tiling()
    elif _is_flux_model(DEFAULT_MODEL):
        from diffusers import FluxPipeline

        pipe = FluxPipeline.from_pretrained(
            DEFAULT_MODEL,
            dtype=torch.bfloat16,
        )
        # Model CPU offload keeps peak VRAM well under 16GB on RTX 5060 Ti
        pipe.enable_model_cpu_offload()
    else:
        pipe = AutoPipelineForText2Image.from_pretrained(
            DEFAULT_MODEL,
            dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
        )
        if _is_fast_distilled_model(DEFAULT_MODEL) and hasattr(pipe, "scheduler"):
            # SG161222 recommends DPM++ SDE Karras for RealVisXL Lightning to minimize doubled geometry
            pipe.scheduler = DPMSolverSinglestepScheduler.from_config(
                pipe.scheduler.config,
                use_karras_sigmas=True,
            )
        if torch.cuda.is_available():
            # Offload inactive sub-models (text encoders / UNet / VAE) to CPU RAM so peak VRAM
            # stays ~5-6 GB even if Ollama or another host process is holding GPU memory.
            pipe.enable_model_cpu_offload()
            if hasattr(pipe, "enable_vae_slicing"):
                pipe.enable_vae_slicing()
            if hasattr(pipe, "enable_vae_tiling"):
                pipe.enable_vae_tiling()

    _pipe = pipe
    _pipe_model_id = DEFAULT_MODEL
    return _pipe


def _unload_pipeline() -> bool:
    global _pipe, _pipe_model_id
    was_loaded = _pipe is not None
    _pipe = None
    _pipe_model_id = None
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass
    return was_loaded


def _find_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def _select_fonts(style: str, title_size: int, artist_size: int, badge_size: int):
    serif_bold = [
        "/usr/share/fonts/truetype/noto/NotoSerif-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
    ]
    serif_reg = [
        "/usr/share/fonts/truetype/noto/NotoSerif-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
    ]
    sans_bold = [
        "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ]
    sans_reg = [
        "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ]

    use_serif = style in ("vintage", "editorial")
    title_font = _find_font(serif_bold if use_serif else sans_bold, title_size)
    artist_font = _find_font(serif_reg if use_serif else sans_reg, artist_size)
    badge_font = _find_font(sans_bold, badge_size)
    return title_font, artist_font, badge_font


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font, max_width: int, max_lines: int = 2) -> list[str]:
    words = text.strip().split()
    if not words:
        return []
    lines: list[str] = []
    current = words[0]
    for word in words[1:]:
        candidate = f"{current} {word}"
        bbox = draw.textbbox((0, 0), candidate, font=font)
        if (bbox[2] - bbox[0]) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = word
            if len(lines) == max_lines - 1:
                break
    remaining_idx = sum(len(line.split()) for line in lines)
    tail = " ".join(words[remaining_idx:])
    if tail:
        # Truncate tail cleanly with ellipsis if still wider than max_width
        while len(tail) > 4:
            bbox = draw.textbbox((0, 0), tail, font=font)
            if (bbox[2] - bbox[0]) <= max_width:
                break
            tail = tail[:-2].rstrip() + "…"
        lines.append(tail)
    return lines[:max_lines]


def _draw_sparkle(draw: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill: tuple[int, int, int, int]):
    """Draws a crisp 4-point vector star so the AI badge never depends on Unicode font glyphs."""
    inner = r * 0.28
    points = [
        (cx, cy - r),
        (cx + inner, cy - inner),
        (cx + r, cy),
        (cx + inner, cy + inner),
        (cx, cy + r),
        (cx - inner, cy + inner),
        (cx - r, cy),
        (cx - inner, cy - inner),
    ]
    draw.polygon(points, fill=fill)


def compose_cover(
    base_image: Image.Image,
    *,
    title: str,
    artist: str,
    style: str,
    overlay_text: bool,
    watermark: bool,
) -> Image.Image:
    img = base_image.convert("RGBA")
    w, h = img.size
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    margin = int(w * 0.055)

    if overlay_text and (title.strip() or artist.strip()):
        # Smooth bottom gradient scrim for clean readability across any artwork brightness
        scrim_height = int(h * 0.36)
        scrim_top = h - scrim_height
        for row in range(scrim_height):
            t = row / max(1, scrim_height - 1)
            alpha = int((t ** 1.65) * 185)
            draw.line([(0, scrim_top + row), (w, scrim_top + row)], fill=(10, 10, 14, alpha))

        # Reserve space on the bottom-right if watermark is enabled
        text_max_width = w - (margin * 2) - (int(w * 0.14) if watermark else 0)
        title_size = max(28, int(w * (0.054 if len(title) <= 22 else 0.044)))
        artist_size = max(20, int(w * 0.031))
        badge_size = max(12, int(w * 0.017))
        title_font, artist_font, _ = _select_fonts(style, title_size, artist_size, badge_size)

        title_lines = _wrap_text(draw, title, title_font, text_max_width, max_lines=2) if title.strip() else []
        artist_lines = _wrap_text(draw, artist, artist_font, text_max_width, max_lines=1) if artist.strip() else []

        line_gap = int(title_size * 0.18)
        artist_gap = int(title_size * 0.28) if title_lines and artist_lines else 0

        title_heights = [draw.textbbox((0, 0), ln, font=title_font)[3] - draw.textbbox((0, 0), ln, font=title_font)[1] for ln in title_lines]
        artist_heights = [draw.textbbox((0, 0), ln, font=artist_font)[3] - draw.textbbox((0, 0), ln, font=artist_font)[1] for ln in artist_lines]

        total_block_h = (
            sum(title_heights)
            + max(0, len(title_lines) - 1) * line_gap
            + artist_gap
            + sum(artist_heights)
        )
        y = h - margin - total_block_h

        for i, line in enumerate(title_lines):
            draw.text((margin + 2, y + 2), line, font=title_font, fill=(0, 0, 0, 140))
            draw.text((margin, y), line, font=title_font, fill=(250, 250, 252, 245))
            y += title_heights[i] + line_gap

        if artist_lines:
            y += artist_gap - (line_gap if title_lines else 0)
            for i, line in enumerate(artist_lines):
                draw.text((margin + 1, y + 1), line, font=artist_font, fill=(0, 0, 0, 130))
                draw.text((margin, y), line, font=artist_font, fill=(224, 226, 232, 225))
                y += artist_heights[i] + line_gap

    if watermark:
        # Tiny, subtle corner pill badge in bottom-right: [✦ AI]
        badge_size = max(12, int(w * 0.017))
        _, _, badge_font = _select_fonts(style, 32, 20, badge_size)
        label = "AI"
        tb = draw.textbbox((0, 0), label, font=badge_font)
        text_w = tb[2] - tb[0]
        text_h = tb[3] - tb[1]

        pad_x = int(badge_size * 0.65)
        pad_y = int(badge_size * 0.38)
        star_r = badge_size * 0.36
        star_gap = int(badge_size * 0.38)

        pill_w = int(pad_x * 2 + star_r * 2 + star_gap + text_w)
        pill_h = int(max(text_h, star_r * 2) + pad_y * 2)
        inset = int(w * 0.026)
        x1 = w - inset - pill_w
        y1 = h - inset - pill_h
        x2 = w - inset
        y2 = h - inset

        draw.rounded_rectangle(
            [(x1, y1), (x2, y2)],
            radius=pill_h // 2,
            fill=(14, 16, 22, 115),
            outline=(255, 255, 255, 85),
            width=max(1, w // 700),
        )
        star_cx = x1 + pad_x + star_r
        star_cy = (y1 + y2) / 2
        _draw_sparkle(draw, star_cx, star_cy, star_r, (255, 255, 255, 190))

        tx = int(x1 + pad_x + star_r * 2 + star_gap - tb[0])
        ty = int((y1 + y2 - text_h) / 2 - tb[1])
        draw.text((tx, ty), label, font=badge_font, fill=(255, 255, 255, 195))

    return Image.alpha_composite(img, overlay).convert("RGB")


def encode_jpeg_with_provenance(
    image: Image.Image,
    *,
    prompt: str,
    model: str,
    seed: int,
    artist: str,
    title: str,
) -> bytes:
    exif = Image.Exif()
    provenance = {
        "generator": "WolfDrive Phase 5.5 AI Cover Generator",
        "digitalSourceType": IPTC_AI_SOURCE_TYPE,
        "aiGenerated": True,
        "model": model,
        "seed": seed,
        "artist": artist,
        "album": title,
        "prompt": prompt,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
    }
    # Standard EXIF tags: 0x0131 Software, 0x010E ImageDescription, 0x013B Artist
    exif[0x0131] = f"WolfDrive AI Cover Generator ({model})"
    exif[0x010E] = json.dumps(provenance, ensure_ascii=False)
    if artist:
        exif[0x013B] = artist

    buf = io.BytesIO()
    image.save(
        buf,
        format="JPEG",
        quality=92,
        subsampling=0,
        optimize=True,
        exif=exif.tobytes(),
    )
    return buf.getvalue()


@app.get("/health")
def health():
    gpu_name = None
    vram_total_mb = None
    cuda_available = False
    try:
        import torch

        cuda_available = bool(torch.cuda.is_available())
        if cuda_available:
            gpu_name = torch.cuda.get_device_name(0)
            vram_total_mb = int(torch.cuda.get_device_properties(0).total_memory / (1024 * 1024))
    except Exception:
        pass

    return {
        "status": "ok",
        "model": DEFAULT_MODEL,
        "modelLoaded": _pipe is not None,
        "cudaAvailable": cuda_available,
        "gpuName": gpu_name,
        "vramTotalMb": vram_total_mb,
    }


@app.post("/unload")
def unload():
    with _pipe_lock:
        unloaded = _unload_pipeline()
    return {"unloaded": unloaded}


def _idle_watchdog_loop():
    while True:
        time.sleep(30)
        if IDLE_UNLOAD_SECONDS <= 0:
            continue
        if _pipe is None or _last_used_monotonic <= 0:
            continue
        if (time.monotonic() - _last_used_monotonic) < IDLE_UNLOAD_SECONDS:
            continue
        if _pipe_lock.acquire(blocking=False):
            try:
                if _pipe is not None and (time.monotonic() - _last_used_monotonic) >= IDLE_UNLOAD_SECONDS:
                    _unload_pipeline()
            finally:
                _pipe_lock.release()


_watchdog_thread = threading.Thread(target=_idle_watchdog_loop, daemon=True)
_watchdog_thread.start()


@app.post("/generate")
def generate(req: GenerateRequest):
    global _last_used_monotonic
    seed = req.seed if req.seed is not None else random.randint(1, 2_147_483_647)
    started = time.monotonic()

    try:
        import torch
    except ImportError as exc:
        raise HTTPException(status_code=500, detail=f"PyTorch is not installed: {exc}") from exc

    with _pipe_lock:
        pipe = _load_pipeline()
        generator = torch.Generator(device="cpu").manual_seed(seed)

        try:
            if _is_zimage_model(DEFAULT_MODEL):
                steps = req.steps if req.steps is not None else 9
                guidance = req.guidance_scale if req.guidance_scale is not None else 0.0
                result = pipe(
                    prompt=req.prompt,
                    width=req.width,
                    height=req.height,
                    num_inference_steps=steps,
                    guidance_scale=guidance,
                    generator=generator,
                )
            elif _is_flux_model(DEFAULT_MODEL):
                steps = req.steps if req.steps is not None else 4
                guidance = req.guidance_scale if req.guidance_scale is not None else 0.0
                result = pipe(
                    prompt=req.prompt,
                    width=req.width,
                    height=req.height,
                    num_inference_steps=steps,
                    guidance_scale=guidance,
                    max_sequence_length=256,
                    generator=generator,
                )
            else:
                fast = _is_fast_distilled_model(DEFAULT_MODEL)
                steps = req.steps if req.steps is not None else (6 if fast else 22)
                guidance = req.guidance_scale if req.guidance_scale is not None else (1.8 if fast else 5.5)
                kwargs = {
                    "prompt": req.prompt,
                    "width": req.width,
                    "height": req.height,
                    "num_inference_steps": steps,
                    "guidance_scale": guidance,
                    "generator": generator,
                }
                if req.negative_prompt:
                    kwargs["negative_prompt"] = req.negative_prompt
                result = pipe(**kwargs)

            raw_img: Image.Image = result.images[0]
        finally:
            _last_used_monotonic = time.monotonic()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

    composed = compose_cover(
        raw_img,
        title=req.title,
        artist=req.artist,
        style=req.style,
        overlay_text=req.overlay_text,
        watermark=req.watermark,
    )
    jpeg_bytes = encode_jpeg_with_provenance(
        composed,
        prompt=req.prompt,
        model=DEFAULT_MODEL,
        seed=seed,
        artist=req.artist,
        title=req.title,
    )
    elapsed_ms = int((time.monotonic() - started) * 1000)

    return Response(
        content=jpeg_bytes,
        media_type="image/jpeg",
        headers={
            "X-Seed": str(seed),
            "X-Model": DEFAULT_MODEL,
            "X-Generation-Ms": str(elapsed_ms),
        },
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=DEFAULT_HOST, port=DEFAULT_PORT)
