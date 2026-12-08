#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_SRC="${SCRIPT_DIR}/wolf-services.service"
USER_UNIT_DIR="${HOME}/.config/systemd/user"
UNIT_DEST="${USER_UNIT_DIR}/wolf-services.service"

mkdir -p "${USER_UNIT_DIR}"
cp "${UNIT_SRC}" "${UNIT_DEST}"

echo "Installed ${UNIT_DEST}"

# Ensure user services start at boot even when not logged in
if command -v loginctl >/dev/null 2>&1; then
  loginctl enable-linger "${USER}" || true
fi

systemctl --user daemon-reload
systemctl --user enable --now wolf-services.service
systemctl --user status --no-pager wolf-services.service
