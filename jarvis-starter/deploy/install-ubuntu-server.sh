#!/usr/bin/env bash
# ASTINUS v8.10.0 — Complete Fresh Ubuntu Server (24.04 LTS) One-Command Installer
#
# Installs & configures everything from a clean Ubuntu Server:
#   1. System updates + UFW firewall (OpenSSH allowed first, deny incoming by default)
#   2. Node.js 22 LTS (system-wide at /usr/bin/node)
#   3. Ollama (local Privacy Firewall LLM)
#   4. Tailscale (interactive login + HTTPS Funnel/Serve)
#   5. Clones/updates ASTINUS into /opt/astinus/current
#   6. Runs ASTINUS hardened bootstrap (non-root user, 0600 .env, systemd + doctor timer, Ollama pull)
#   7. Prints live /health, HTTPS URL, and login token location
#
# Usage:
#   sudo bash install-ubuntu-server.sh
#
# Optional overrides:
#   sudo OLLAMA_MODEL=qwen2.5:7b ASTINUS_KIOSK_SUBNET=192.168.0.0/24 bash install-ubuntu-server.sh
#   sudo ASTINUS_TAILSCALE_MODE=serve bash install-ubuntu-server.sh   # Tailnet-private only (no ChatGPT Funnel)

set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Please run with sudo: sudo bash $0" >&2
  exit 1
fi

REPO_SLUG="${ASTINUS_REPO_SLUG:-christopherpedersendk-web/jarvis-personal-assistant}"
REPO_URL="${ASTINUS_REPO_URL:-https://github.com/${REPO_SLUG}.git}"
INSTALL_DIR="${ASTINUS_INSTALL_DIR:-/opt/astinus/current}"
OLLAMA_MODEL="${OLLAMA_MODEL:-llama3.2:3b}"
KIOSK_SUBNET="${ASTINUS_KIOSK_SUBNET:-192.168.1.0/24}"
TAILSCALE_MODE="${ASTINUS_TAILSCALE_MODE:-funnel}"

echo "============================================================"
echo " ASTINUS Local Server Installer (Ubuntu 24.04 LTS)"
echo "  Install dir:    ${INSTALL_DIR}"
echo "  Ollama model:   ${OLLAMA_MODEL}"
echo "  LAN Kiosk CIDR: ${KIOSK_SUBNET}"
echo "  Tailscale mode: ${TAILSCALE_MODE}"
echo "============================================================"

echo ""
echo "[1/7] Updating Ubuntu packages & configuring UFW firewall ..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y curl git ca-certificates gnupg ufw

ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw --force enable

echo ""
echo "[2/7] Checking Node.js >= 22.6 (system /usr/bin/node) ..."
NEED_NODE=1
if [[ -x /usr/bin/node ]]; then
  if /usr/bin/node -e 'const [maj,min]=process.versions.node.split(".").map(Number); process.exit((maj>22 || (maj===22 && min>=6)) ? 0 : 1)'; then
    NEED_NODE=0
    echo "Node.js already ready: $(/usr/bin/node -v)"
  fi
fi
if [[ "${NEED_NODE}" -eq 1 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  echo "Installed Node.js: $(/usr/bin/node -v)"
fi

echo ""
echo "[3/7] Installing / enabling Ollama (Local Privacy Firewall) ..."
if ! command -v ollama >/dev/null 2>&1; then
  curl -fsSL https://ollama.com/install.sh | sh
fi
systemctl enable --now ollama || true

echo ""
echo "[4/7] Installing & connecting Tailscale ..."
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi
systemctl enable --now tailscaled || true
if ! tailscale status >/dev/null 2>&1; then
  echo ">> Open the Tailscale login URL printed below in your browser to connect this server:"
  tailscale up
else
  echo "Tailscale already connected."
fi

echo ""
echo "[5/7] Cloning / updating ASTINUS repository into ${INSTALL_DIR} ..."
mkdir -p "$(dirname "${INSTALL_DIR}")"
if [[ -d "${INSTALL_DIR}/.git" ]]; then
  git -C "${INSTALL_DIR}" fetch --tags origin
  git -C "${INSTALL_DIR}" checkout main
  git -C "${INSTALL_DIR}" pull --ff-only origin main
else
  if ! git clone "${REPO_URL}" "${INSTALL_DIR}"; then
    echo ""
    echo "Repository clone failed (if private, authenticating with GitHub CLI 'gh') ..."
    if ! command -v gh >/dev/null 2>&1; then
      apt-get install -y gh
    fi
    gh auth login
    gh repo clone "${REPO_SLUG}" "${INSTALL_DIR}"
  fi
fi

echo ""
echo "[6/7] Running ASTINUS hardened bootstrap (non-root user, 0600 .env, systemd, Ollama pull) ..."
ASTINUS_INSTALL_DIR="${INSTALL_DIR}" \
OLLAMA_MODEL="${OLLAMA_MODEL}" \
ASTINUS_KIOSK_SUBNET="${KIOSK_SUBNET}" \
  bash "${INSTALL_DIR}/jarvis-starter/deploy/bootstrap-local-server.sh"

if [[ "${TAILSCALE_MODE}" == "serve" ]]; then
  echo "Switching Tailscale to private tailnet-only Serve mode ..."
  tailscale funnel --bg off >/dev/null 2>&1 || true
  tailscale serve --bg http://127.0.0.1:8787 || true
fi

echo ""
echo "[7/7] Final verification ..."
echo "Service status:"
systemctl is-active astinus.service || true
echo "Health check:"
curl -fsS http://127.0.0.1:8787/health || echo "WARN: /health not responding yet — check: sudo journalctl -u astinus.service -n 50"
echo ""
echo ""
echo "Tailscale HTTPS endpoint:"
if [[ "${TAILSCALE_MODE}" == "serve" ]]; then
  tailscale serve status || true
else
  tailscale funnel status || true
fi
echo ""
echo "============================================================"
echo " ASTINUS installation complete!"
echo " 1. Show your one-time master login token:"
echo "      sudo grep '^JARVIS_ACCESS_TOKEN=' /opt/astinus/shared/.env"
echo " 2. Open your Tailscale HTTPS URL in your browser and log in."
echo " 3. Go to: Agenter -> Sikkerhed & Backup -> Live Server-diagnose"
echo "    to confirm all v8 checks are green."
echo "============================================================"
