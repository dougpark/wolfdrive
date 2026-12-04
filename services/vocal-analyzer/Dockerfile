FROM python:3.11-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    TF_CPP_MIN_LOG_LEVEL=2 \
    MODEL_DIR=/app/models \
    VOCAL_ANALYZER_PORT=8090

RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Pre-download official Essentia MTG Discogs-EffNet + Voice/Instrumental models
RUN mkdir -p "${MODEL_DIR}" && \
    curl -fsSL -o "${MODEL_DIR}/discogs-effnet-bs64-1.pb" \
      "https://essentia.upf.edu/models/feature-extractors/discogs-effnet/discogs-effnet-bs64-1.pb" && \
    curl -fsSL -o "${MODEL_DIR}/voice_instrumental-discogs-effnet-1.pb" \
      "https://essentia.upf.edu/models/classification-heads/voice_instrumental/voice_instrumental-discogs-effnet-1.pb" && \
    curl -fsSL -o "${MODEL_DIR}/voice_instrumental-discogs-effnet-1.json" \
      "https://essentia.upf.edu/models/classification-heads/voice_instrumental/voice_instrumental-discogs-effnet-1.json"

COPY server.py ./

EXPOSE 8090

CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port ${VOCAL_ANALYZER_PORT}"]
