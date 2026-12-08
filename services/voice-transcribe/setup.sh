#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="${SCRIPT_DIR}/.venv"

echo "==> Creating Python virtual environment at ${VENV_DIR}"
python3 -m venv "${VENV_DIR}"
source "${VENV_DIR}/bin/activate"

echo "==> Upgrading pip and wheel"
pip install --upgrade pip wheel setuptools

echo "==> Installing PyTorch + Torchaudio with CUDA 12.8 (RTX 5060 Ti Blackwell / sm_120)"
pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128

echo "==> Installing FastAPI, PyAV, NVIDIA NeMo ASR (Parakeet TDT), and pyannote.audio"
pip install -r "${SCRIPT_DIR}/requirements.txt"

echo ""
echo "Setup complete!"
echo "Start the voice transcription service with:"
echo "  ${VENV_DIR}/bin/python ${SCRIPT_DIR}/server.py"
echo ""
echo "Environment variables:"
echo "  HF_TOKEN=hf_...                           (required once for pyannote/speaker-diarization-community-1)"
echo "  VOICE_ASR_MODEL=nvidia/parakeet-tdt-0.6b-v2"
echo "  VOICE_DIARIZE_MODEL=pyannote/speaker-diarization-community-1"
echo "  VOICE_TRANSCRIBE_IDLE_UNLOAD_SECONDS=300  (auto-releases VRAM after 5 min idle)"
echo "  VOICE_TRANSCRIBE_PORT=7866"
