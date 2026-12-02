# WolfDrive Phase 5.5 — Local AI Cover Art Generator

Self-contained Python FastAPI service (`diffusers` + `Pillow`) that runs on the Ubuntu host GPU (RTX 5060 Ti 16GB) and is called by WolfDrive (in Docker) via `http://host.docker.internal:7865`.

## Setup (Ubuntu Host)

```bash
cd services/cover-gen
chmod +x setup.sh
./setup.sh
```

> **RTX 5060 Ti (Blackwell `sm_120`) note:** `setup.sh` installs PyTorch with CUDA 12.8 (`cu128`), which is required for Blackwell GPUs.

## Running

```bash
./.venv/bin/python server.py
```

Default model is `SG161222/RealVisXL_V5.0_Lightning` (ungated, no HuggingFace token required, 6 steps, native 1024×1024, ~2s per cover on RTX 5060 Ti). You can swap to any SDXL/Flux model via `COVER_GEN_MODEL` (set `HF_TOKEN` if using a gated model like `black-forest-labs/FLUX.1-schnell`):

```bash
COVER_GEN_MODEL="Freepik/flux.1-lite-8B" ./.venv/bin/python server.py
```

## Optional: Run as a systemd user service

Create `~/.config/systemd/user/wolfdrive-cover-gen.service`:

```ini
[Unit]
Description=WolfDrive AI Cover Art Generator
After=network.target

[Service]
WorkingDirectory=/mnt/world/Production/Projects/wolfdrive/services/cover-gen
ExecStart=/mnt/world/Production/Projects/wolfdrive/services/cover-gen/.venv/bin/python server.py
Restart=on-failure
Environment=COVER_GEN_MODEL=black-forest-labs/FLUX.1-schnell
Environment=COVER_GEN_PORT=7865

[Install]
WantedBy=default.target
```

Then enable and start:

```bash
systemctl --user daemon-reload
systemctl --user enable --now wolfdrive-cover-gen.service
```

## Provenance & Watermarking

Every generated cover includes:
1. A tiny subtle bottom-right `✦ AI` corner badge (vector-drawn sparkle + pill).
2. Embedded EXIF metadata (`Software`, `Artist`, and JSON `ImageDescription` with `digitalSourceType: http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia`, prompt, model, seed, and timestamp).
