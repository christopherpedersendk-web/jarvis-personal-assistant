#!/usr/bin/env bash
# Clean Raspberry Pi OS Lite (64-bit) bootstrap for JARVIS Local Agent:
# Installs UFW, Fail2Ban, Tailscale, Pi-hole, Docker + Home Assistant (for
# Philips Hue, Sonos, Google Home, and IKEA sensors/bridge), Node.js 22,
# and jarvis-lan-agent as a Tailscale-only systemd service.
#
# Review this script before running on your Raspberry Pi:
#   sudo bash setup-pi.sh
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Please run as root (sudo bash setup-pi.sh)." >&2
  exit 1
fi

echo "=== 1/6 System update & security baseline (UFW + Fail2Ban) ==="
apt-get update
apt-get upgrade -y
apt-get install -y curl ca-certificates gnupg ufw fail2ban iproute2 unattended-upgrades

ufw default deny incoming
ufw default allow outgoing
ufw allow ssh
# Allow local LAN DNS & Pi-hole web UI (adjust subnet if not 192.168.0.0/16)
ufw allow from 192.168.0.0/16 to any port 53
ufw allow from 192.168.0.0/16 to any port 80 proto tcp
ufw allow from 192.168.0.0/16 to any port 8123 proto tcp
# Allow Tailscale interface for JARVIS VPS -> jarvis-lan-agent
ufw allow in on tailscale0 to any port 8790 proto tcp
ufw --force enable
systemctl enable --now fail2ban

echo "=== 2/6 Install Tailscale ==="
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi
echo "Run 'sudo tailscale up' after this script if not already joined to your tailnet."

echo "=== 3/6 Install Node.js 22 ==="
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "=== 4/6 Install Docker & Home Assistant Container (Hue, Sonos, Google Home, IKEA) ==="
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
mkdir -p /opt/homeassistant/config
if ! docker ps -a --format '{{.Names}}' | grep -qx 'homeassistant'; then
  docker run -d \
    --name homeassistant \
    --restart=unless-stopped \
    --network=host \
    -e TZ=Europe/Copenhagen \
    -v /opt/homeassistant/config:/config \
    ghcr.io/home-assistant/home-assistant:stable
fi

echo "=== 5/6 Install Pi-hole (interactive installer) ==="
echo "When ready, run: curl -sSL https://install.pi-hole.net | sudo bash"

echo "=== 6/6 Install jarvis-lan-agent systemd service ==="
id -u jarvis-lan >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin jarvis-lan
mkdir -p /opt/jarvis-lan-agent /etc/jarvis-lan-agent
cp -f "$(dirname "$0")/server.mjs" "$(dirname "$0")/security-monitor.mjs" "$(dirname "$0")/package.json" /opt/jarvis-lan-agent/
chown -R root:jarvis-lan /opt/jarvis-lan-agent
chmod 750 /opt/jarvis-lan-agent

if [[ ! -f /etc/jarvis-lan-agent/agent.env ]]; then
  READ_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
  cat >/etc/jarvis-lan-agent/agent.env <<EOF
# Bind strictly to your Pi's Tailscale IP (replace 127.0.0.1 after running 'tailscale ip -4')
JARVIS_LAN_HOST=127.0.0.1
JARVIS_LAN_PORT=8790
JARVIS_LAN_READ_TOKEN=${READ_TOKEN}
# Leave write token empty until you explicitly enable Home Automation / Pi-hole writes:
JARVIS_LAN_WRITE_TOKEN=
JARVIS_LAN_ALLOW_HOME_WRITES=no
JARVIS_LAN_ALLOW_PIHOLE_WRITES=no
JARVIS_LAN_ALLOWED_ENTITIES=
PIHOLE_API_URL=http://127.0.0.1/api/stats/summary
PIHOLE_API_TOKEN=
HOME_ASSISTANT_URL=http://127.0.0.1:8123
HOME_ASSISTANT_TOKEN=
JARVIS_LAN_KNOWN_DEVICES=/etc/jarvis-lan-agent/known-devices.json
EOF
  echo '{}' >/etc/jarvis-lan-agent/known-devices.json
  chown -R root:jarvis-lan /etc/jarvis-lan-agent
  chmod 640 /etc/jarvis-lan-agent/agent.env /etc/jarvis-lan-agent/known-devices.json
  echo "Generated /etc/jarvis-lan-agent/agent.env (0640)."
fi

cp -f "$(dirname "$0")/jarvis-lan-agent.service" /etc/systemd/system/jarvis-lan-agent.service
systemctl daemon-reload
systemctl enable --now jarvis-lan-agent.service
echo "Setup complete! Next steps: 1) sudo tailscale up  2) set JARVIS_LAN_HOST to 'tailscale ip -4' in /etc/jarvis-lan-agent/agent.env  3) install Pi-hole  4) pair Hue/Sonos/Google Home/IKEA in Home Assistant (http://<pi-lan-ip>:8123)."
