#!/usr/bin/env bash
# ASTINUS v8.8.0 — Idempotent Local Home-Server Bootstrap (Ubuntu 24.04 / Debian 12+)
# Hardens non-root user, 0700/0600 data & .env permissions, Ollama model pull,
# systemd core + weekly doctor timer, UFW LAN-only kiosk rule, and Tailscale HTTPS.
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Kør scriptet med sudo: sudo bash $0" >&2
  exit 1
fi

INSTALL_DIR="${ASTINUS_INSTALL_DIR:-/opt/astinus/current}"
SHARED_DIR="${ASTINUS_SHARED_DIR:-/opt/astinus/shared}"
DATA_DIR="${SHARED_DIR}/data"
ENV_FILE="${SHARED_DIR}/.env"
OLLAMA_MODEL="${OLLAMA_MODEL:-llama3.2:3b}"
KIOSK_SUBNET="${ASTINUS_KIOSK_SUBNET:-192.168.1.0/24}"

echo "[1/7] Verificerer Node.js >= 22.6 ..."
if ! command -v node >/dev/null 2>&1; then
  echo "FEJL: Node.js >= 22.6.0 skal være installeret først." >&2
  exit 1
fi
node -e 'const [maj,min]=process.versions.node.split(".").map(Number); if (maj<22 || (maj===22 && min<6)) process.exit(1);'

echo "[2/7] Opretter dedikeret non-root bruger (astinus) og private mapper (0700) ..."
if ! id -u astinus >/dev/null 2>&1; then
  useradd --system --home-dir /opt/astinus --shell /usr/sbin/nologin astinus
fi
mkdir -p "${SHARED_DIR}" "${DATA_DIR}"
chown -R astinus:astinus /opt/astinus
chmod 700 "${SHARED_DIR}" "${DATA_DIR}"

echo "[3/7] Klargør hærdet 0600 .env + lokal LAN-agent nøgler (overskriver ikke eksisterende) ..."
sudo -u astinus node "${INSTALL_DIR}/jarvis-starter/scripts/provision-local-server.mjs" \
  --env-out "${ENV_FILE}" \
  --lan-env-out "${SHARED_DIR}/lan-agent.env" \
  --data-dir "${DATA_DIR}" \
  --ollama-model "${OLLAMA_MODEL}"
chmod 600 "${ENV_FILE}" "${SHARED_DIR}/lan-agent.env"
chown astinus:astinus "${ENV_FILE}" "${SHARED_DIR}/lan-agent.env"

echo "[4/7] Installerer hærdede systemd-tjenester (astinus + lokal LAN-agent + ugentlig doctor-timer) ..."
cp "${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus.service" /etc/systemd/system/astinus.service
cp "${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus-lan-agent.service" /etc/systemd/system/astinus-lan-agent.service
cp "${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus-doctor.service" /etc/systemd/system/astinus-doctor.service
cp "${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus-doctor.timer" /etc/systemd/system/astinus-doctor.timer
# Opt in only on hosts using HandleMCP with the standard uv cache.
# Leave existing operator drop-ins untouched. Never make the whole home writable.
if [[ "${ASTINUS_HANDLE_MCP_CACHE:-no}" == yes ]]; then
  cache=/opt/astinus/.cache/uv
  dropin=/etc/systemd/system/astinus.service.d/31-handlemcp-cache.conf
  if [[ ! -d "$cache" || "$(realpath -e "$cache")" != "$cache" ]]; then
    echo "UV-cache mangler eller er et symbolsk link. Kontrollér HandleMCP-installationen." >&2
    exit 1
  fi
  if [[ ! -e "$dropin" && ! -L "$dropin" ]]; then
    mkdir -p /etc/systemd/system/astinus.service.d
    ( set -C; printf '[Service]\nReadWritePaths=%s\n' "$cache" > "$dropin" )
  fi
fi
systemctl daemon-reload
systemctl enable --now astinus-lan-agent.service
systemctl enable --now astinus.service
systemctl restart astinus.service || true
systemctl enable --now astinus-doctor.timer

echo "[5/7] Tjekker lokal Ollama Privacy Firewall (${OLLAMA_MODEL}) ..."
if command -v ollama >/dev/null 2>&1; then
  systemctl enable --now ollama >/dev/null 2>&1 || true
  ollama pull "${OLLAMA_MODEL}" || echo "WARN: Kunne ikke hente ${OLLAMA_MODEL} endnu — kør 'ollama pull ${OLLAMA_MODEL}' manuelt."
else
  echo "INFO: Ollama ikke fundet endnu. Installér fra https://ollama.com og kør: ollama pull ${OLLAMA_MODEL}"
fi

echo "[6/7] Konfigurerer Tailscale HTTPS og UFW LAN-kiosk regel ..."
if command -v tailscale >/dev/null 2>&1; then
  tailscale funnel --bg 8787 || echo "WARN: Kør 'sudo tailscale funnel --bg 8787' efter 'tailscale up' for ChatGPT OAuth 2.1 MCP Connector."
else
  echo "INFO: Tailscale ikke fundet endnu. Installér Tailscale for nul-port-åbning HTTPS + ChatGPT OAuth 2.1 Connector."
fi
if command -v ufw >/dev/null 2>&1; then
  ufw allow from "${KIOSK_SUBNET}" to any port 8788 proto tcp comment "ASTINUS ESP32 Kiosk LAN" || true
fi

echo "[7/7] Kører ASTINUS Deployment Doctor ..."
sleep 2
sudo -u astinus node --env-file-if-exists="${ENV_FILE}" "${INSTALL_DIR}/jarvis-starter/scripts/doctor.mjs" || true
echo "Færdig! Find din engangs-loginadgangskode i ${ENV_FILE} (JARVIS_ACCESS_TOKEN)."
