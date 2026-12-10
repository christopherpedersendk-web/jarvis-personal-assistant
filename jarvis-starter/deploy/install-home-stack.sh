#!/usr/bin/env bash
# ASTINUS v8.12.0 — One-Command Local Home Automation (Home Assistant) & Pi-hole Installer
#
# Installs & configures on Ubuntu Server 24.04 alongside ASTINUS:
#   1. Installs Docker + Compose v2 (if missing)
#   2. Safely frees port 53 from Ubuntu systemd-resolved (so Pi-hole can serve LAN DNS)
#   3. Opens UFW firewall ports 53 (DNS), 8088 (Pi-hole UI), 8123 (Home Assistant) ONLY for your LAN subnet
#   4. Generates a strong random Pi-hole password in /opt/astinus/shared/home-stack.env (0600, idempotent)
#   5. Starts Home Assistant (:8123) + Pi-hole v6 (:53 & :8088) via Docker Compose
#   6. Automatically connects Pi-hole & Home Assistant URL into ASTINUS Local LAN Agent (no manual .env editing!)
#
# Usage:
#   sudo bash /opt/astinus/current/jarvis-starter/deploy/install-home-stack.sh
#
# Optional overrides:
#   sudo ASTINUS_LAN_SUBNET=192.168.0.0/24 bash /opt/astinus/current/jarvis-starter/deploy/install-home-stack.sh

set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Please run with sudo: sudo bash $0" >&2
  exit 1
fi

INSTALL_DIR="${ASTINUS_INSTALL_DIR:-/opt/astinus/current}"
SHARED_DIR="${ASTINUS_SHARED_DIR:-/opt/astinus/shared}"
HOME_ENV="${SHARED_DIR}/home-stack.env"
LAN_ENV="${SHARED_DIR}/lan-agent.env"
COMPOSE_FILE="${INSTALL_DIR}/jarvis-starter/deploy/compose.home-stack.yaml"
LAN_SUBNET="${ASTINUS_LAN_SUBNET:-${ASTINUS_KIOSK_SUBNET:-192.168.1.0/24}}"

echo "============================================================"
echo " ASTINUS Home Automation & Pi-hole Installer (v8.12.0)"
echo "  LAN Subnet:     ${LAN_SUBNET}"
echo "  Home Assistant: http://<server-lan-ip>:8123"
echo "  Pi-hole Admin:  http://<server-lan-ip>:8088/admin"
echo "============================================================"

echo ""
echo "[1/6] Checking Docker & Compose v2 ..."
export DEBIAN_FRONTEND=noninteractive
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y docker.io docker-compose-v2
fi
systemctl enable --now docker

echo ""
echo "[2/6] Preparing persistent directories & 0600 Pi-hole credentials ..."
mkdir -p "${SHARED_DIR}/homeassistant/config" "${SHARED_DIR}/pihole/etc-pihole" "${SHARED_DIR}/pihole/etc-dnsmasq.d"
if [[ ! -f "${HOME_ENV}" ]]; then
  PIHOLE_PASS="$(node -e "console.log(require('node:crypto').randomBytes(18).toString('hex'))")"
  cat > "${HOME_ENV}" <<EOF
# ASTINUS v8.12.0 — Home Stack Secrets (0600 — never commit!)
FTLCONF_webserver_api_password=${PIHOLE_PASS}
EOF
  chmod 600 "${HOME_ENV}"
  echo "Generated new Pi-hole admin/API password in ${HOME_ENV}."
else
  PIHOLE_PASS="$(grep '^FTLCONF_webserver_api_password=' "${HOME_ENV}" | head -n1 | cut -d= -f2-)"
  echo "Preserved existing ${HOME_ENV}."
fi

echo ""
echo "[3/6] Freeing port 53 from systemd-resolved (so Pi-hole can bind DNS) ..."
if grep -qE '^#?DNSStubListener=' /etc/systemd/resolved.conf 2>/dev/null; then
  sed -i 's/^#\?DNSStubListener=.*/DNSStubListener=no/' /etc/systemd/resolved.conf
else
  printf '\nDNSStubListener=no\n' >> /etc/systemd/resolved.conf
fi
if ! grep -qE '^DNS=' /etc/systemd/resolved.conf 2>/dev/null; then
  printf 'DNS=1.1.1.1 9.9.9.9\n' >> /etc/systemd/resolved.conf
fi
ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf
systemctl restart systemd-resolved || true

echo ""
echo "[4/6] Configuring UFW firewall (LAN-only for DNS 53, Pi-hole 8088, Home Assistant 8123) ..."
if command -v ufw >/dev/null 2>&1; then
  ufw allow from "${LAN_SUBNET}" to any port 53 comment "ASTINUS Pi-hole DNS LAN" || true
  ufw allow from "${LAN_SUBNET}" to any port 8088 proto tcp comment "ASTINUS Pi-hole UI LAN" || true
  ufw allow from "${LAN_SUBNET}" to any port 8123 proto tcp comment "ASTINUS Home Assistant LAN" || true
fi

echo ""
echo "[5/6] Starting Home Assistant + Pi-hole containers ..."
docker compose -f "${COMPOSE_FILE}" pull
docker compose -f "${COMPOSE_FILE}" up -d

echo ""
echo "[6/6] Auto-linking Pi-hole & Home Assistant into ASTINUS Local LAN Agent ..."
if [[ -f "${LAN_ENV}" ]]; then
  LAN_WRITE_TOKEN="$(grep '^JARVIS_LAN_WRITE_TOKEN=' "${LAN_ENV}" | head -n1 | cut -d= -f2- || true)"
  if [[ -n "${LAN_WRITE_TOKEN}" ]]; then
    sleep 3
    node -e '
      const [writeToken, piholePass] = process.argv.slice(1);
      fetch("http://127.0.0.1:8790/config", {
        method: "POST",
        headers: { Authorization: "Bearer " + writeToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          homeAssistantUrl: "http://127.0.0.1:8123",
          piholeApiUrl: "http://127.0.0.1:8088/api/stats/summary",
          piholeApiToken: piholePass,
          allowHomeWrites: true,
          allowPiholeWrites: true,
        }),
      }).then(async r => {
        console.log("ASTINUS LAN Agent live config update:", r.status, await r.text());
      }).catch(err => console.log("WARN: Could not push live config to LAN agent:", err.message));
    ' "${LAN_WRITE_TOKEN}" "${PIHOLE_PASS}" || true
  fi
fi

LAN_IP="$(hostname -I | awk '{print $1}')"
echo ""
echo "============================================================"
echo " Home Assistant + Pi-hole stack is running!"
echo ""
echo " 1. Pi-hole Admin UI (already auto-linked to ASTINUS!):"
echo "      http://${LAN_IP}:8088/admin"
echo "    Password:"
echo "      sudo grep '^FTLCONF_webserver_api_password=' ${HOME_ENV}"
echo "    Tip: Set ${LAN_IP} as Primary DNS in your router's DHCP settings."
echo ""
echo " 2. Home Assistant Setup (1-time onboarding):"
echo "      http://${LAN_IP}:8123"
echo "    After creating your HA user & pairing Hue/Sonos/IKEA:"
echo "      HA Profile -> Security -> Long-Lived Access Tokens -> Create Token"
echo "    Then paste that token directly inside ASTINUS Web UI:"
echo "      Hjem & Netværk -> Home Assistant & Pi-hole Opsætning -> Gem HA & Pi-hole"
echo "    (No SSH needed ever again!)"
echo "============================================================"
