# WolfDrive Phase 7.1 — Vocal / Instrumental Analyzer Sidecar

Self-contained Docker sidecar running **Essentia (`essentia-tensorflow`)** with the MTG **`voice_instrumental-discogs-effnet-1`** model.

## On-Demand Usage (Docker Compose Profile)

This container uses the `vocal-analysis` Docker Compose profile so it does **not** start during normal `docker compose up -d` runs. Start it only when you want to classify new tracks:

```bash
# Build & start the sidecar on demand
docker compose --profile vocal-analysis up -d --build

# Run "Analyze Vocals / Instrumental" in WolfDrive -> Settings -> Music (Phase 7.1)

# Stop the sidecar when finished (0 RAM / 0 CPU when stopped)
docker compose --profile vocal-analysis stop vocal-analyzer
```

## How It Works
- Mounts the same read-only media volume (`/media:ro`) as `wolfdrive-prod`, so WolfDrive sends file paths rather than uploading audio bytes.
- Decodes the full track in a single `ffmpeg` pass at 16 kHz mono for tracks up to 6 minutes (or five 45-second windows across 10%–90% for longer tracks).
- Scores all ~2-second patches with `discogs-effnet-bs64-1` + `voice_instrumental-discogs-effnet-1` and takes the **90th percentile** vocal probability (`0.0` = purely instrumental, `1.0` = strong vocals), so instrumental intros/breaks don't dilute real vocals while isolated single-patch blips are ignored. `isInstrumental` is `vocalScore < 0.5`.
