#!/usr/bin/env bash
# ASTINUS v8.17.0 — Turnkey Isolated Browser Rotation Builder & Activator
# Builds browser-runtime locally on the Ubuntu server, pins its exact sha256 image ID
# into /opt/astinus/shared/.env (0600), and enables JARVIS_PASSWORD_ROTATION_BROWSER=yes.
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Kør scriptet med sudo: sudo bash $0" >&2
  exit 1
fi

INSTALL_DIR="${ASTINUS_INSTALL_DIR:-/opt/astinus/current}"
ENV_FILE="${ASTINUS_ENV_FILE:-/opt/astinus/shared/.env}"
RUNTIME_DIR="${INSTALL_DIR}/jarvis-starter/browser-runtime"
IMAGE_TAG="astinus-browser-rotation:latest"

if ! command -v docker >/dev/null 2>&1; then
  echo "FEJL: Docker er ikke installeret. Installér Docker først." >&2
  exit 1
fi

if [[ ! -d "${RUNTIME_DIR}" ]]; then
  echo "FEJL: Fandt ikke ${RUNTIME_DIR}." >&2
  exit 1
fi

echo "[1/4] Sikrer at brugeren 'astinus' har Docker-adgang ..."
if id -u astinus >/dev/null 2>&1; then
  usermod -aG docker astinus
fi

echo "[2/4] Bygger isoleret browser-runtime image (${IMAGE_TAG}) ..."
docker build -t "${IMAGE_TAG}" "${RUNTIME_DIR}"

IMAGE_ID="$(docker image inspect "${IMAGE_TAG}" --format '{{.Id}}')"
if [[ ! "${IMAGE_ID}" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  echo "FEJL: Uventet image-ID: ${IMAGE_ID}" >&2
  exit 1
fi
echo "      Pinnet image-ID: ${IMAGE_ID}"

echo "[3/4] Opdaterer ${ENV_FILE} (bevarer 0600-rettigheder) ..."
mkdir -p "$(dirname "${ENV_FILE}")"
touch "${ENV_FILE}"

upsert_env() {
  local key="$1"
  local val="$2"
  if grep -q "^${key}=" "${ENV_FILE}"; then
    sed -i "s|^${key}=.*|${key}=${val}|" "${ENV_FILE}"
  else
    printf '%s=%s\n' "${key}" "${val}" >> "${ENV_FILE}"
  fi
}

upsert_env "JARVIS_BROWSER_IMAGE" "${IMAGE_ID}"
upsert_env "JARVIS_PASSWORD_ROTATION_BROWSER" "yes"
chmod 600 "${ENV_FILE}"
if id -u astinus >/dev/null 2>&1; then
  chown astinus:astinus "${ENV_FILE}"
fi

echo "[4/4] Genstarter astinus.service ..."
if systemctl list-unit-files astinus.service >/dev/null 2>&1; then
  systemctl restart astinus
fi

echo "Klar! Isoleret browser-rotation er aktiveret med ${IMAGE_ID}."
