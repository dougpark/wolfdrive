#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="${SCRIPT_DIR}/.venv"

echo "==> Creating Python virtual environment at ${VENV_DIR}"
python3 -m venv "${VENV_DIR}"
source "${VENV_DIR}/bin/activate"

echo "==> Upgrading pip"
pip install --upgrade pip

echo "==> Installing PyTorch with CUDA 12.8 (required for RTX 5060 Ti Blackwell / sm_120)"
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128

echo "==> Installing FastAPI, Diffusers, and Pillow dependencies"
pip install -r "${SCRIPT_DIR}/requirements.txt"

echo ""
echo "Setup complete!"
echo "Start the cover generator service with:"
echo "  ${VENV_DIR}/bin/python ${SCRIPT_DIR}/server.py"
echo ""
echo "Optional env vars:"
echo "  COVER_GEN_MODEL=SG161222/RealVisXL_V5.0_Lightning  (default, ungated, 6 steps, 1024x1024)"
echo "  COVER_GEN_PORT=7865"
