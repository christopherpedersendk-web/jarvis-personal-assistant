# ASTINUS v8.8.0 — Home Server Deployment Guide (Mini-PC / Raspberry Pi 5)

This guide covers the recommended **Topology A (Home Server)** setup: running ASTINUS Core on a local **Intel N100 Mini-PC** or **Raspberry Pi 5 (8 GB)** on your home LAN, with:
- **Zero open router ports** — HTTPS via **Tailscale Funnel** (for ChatGPT Web/Mobile Custom MCP Connector via OAuth 2.1 + PKCE, PWA, Web Push, Siri) or **Tailscale Serve** (private tailnet only).
- **Local Ollama Privacy Firewall (`v8.5.0` / `v8.6.0`)** — 100% local email screening, document/receipt redaction, and `Privat (Lokal)` chat with zero cloud leakage.
- **Dedicated LAN-Only Kiosk Port (`8788`)** — local sub-5ms access for **ESP32-S3 4" 480×480** Wi-Fi touchscreens (exposes **only** `/api/kiosk/snapshot`, `/api/kiosk/action`, and `/health` with scoped device tokens; zero owner routes exposed on LAN!).

---

## Quickstart (Turnkey 1-Command Linux Bootstrap — `v8.8.0`)

On a fresh Ubuntu 24.04 / Debian 12+ home server with Node.js >= 22.6 cloned to `/opt/astinus/current`:

```bash
sudo bash /opt/astinus/current/jarvis-starter/deploy/bootstrap-local-server.sh
```

Or generate a hardened `0600` `.env` locally first (never overwrites an existing `.env`):

```bash
cd jarvis-starter
npm run provision
npm run doctor
```

The bootstrap script automatically creates the non-root `astinus` user, `0700` data directory, `0600` `.env` with 3 separated high-entropy keys + `JARVIS_TRUST_PROXY=yes`, installs `astinus.service` + weekly `astinus-doctor.timer`, pulls your local Ollama model (`llama3.2:3b`), enables `tailscale funnel --bg 8787`, configures UFW for LAN kiosk port `8788`, and runs the extended `npm run doctor`.

---

## 1. Prerequisites
- Ubuntu 24.04 / Debian 12+ (x86_64 or arm64) with **Node.js >= 22.6.0**
- **Tailscale** installed and joined to your private tailnet
- **Ollama** installed locally (`https://ollama.com`) for Privacy Firewall & Private Local Chat
- **UFW** firewall enabled (`ufw default deny incoming`)

---

## 2. Directory Layout & Key Separation

Create a dedicated non-root user and private directories:

```bash
sudo useradd --system --home-dir /opt/astinus --shell /usr/sbin/nologin astinus
sudo mkdir -p /opt/astinus/{releases,shared/data}
sudo chown -R astinus:astinus /opt/astinus
sudo chmod 700 /opt/astinus/shared /opt/astinus/shared/data
```

Generate three **separate** strong random keys in `/opt/astinus/shared/.env` (`chmod 600`):

```bash
openssl rand -base64 32  # -> JARVIS_ACCESS_TOKEN
openssl rand -base64 32  # -> ASTINUS_SECRETS_KEY
openssl rand -base64 32  # -> ASTINUS_BACKUP_KEY
```

Minimal `/opt/astinus/shared/.env`:

```env
JARVIS_HOST=127.0.0.1
JARVIS_PORT=8787
JARVIS_DATA_DIR=/opt/astinus/shared/data

# Strong separated keys (never commit!)
JARVIS_ACCESS_TOKEN=<32+ random chars>
ASTINUS_SECRETS_KEY=<32+ random chars>
ASTINUS_BACKUP_KEY=<32+ random chars>

# Enable ONLY behind Tailscale Serve / loopback reverse proxy
JARVIS_TRUST_PROXY=yes

# Dedicated LAN-Only Kiosk listener for ESP32-S3 4" displays (zero owner routes exposed)
ASTINUS_KIOSK_LAN_HOST=0.0.0.0
ASTINUS_KIOSK_LAN_PORT=8788

# Nightly AES-256-GCM encrypted backups (03:00 Copenhagen time, retain 7)
ASTINUS_BACKUP_KEEP=7
ASTINUS_BACKUP_HOUR=3
```

> Everything else (LLM keys, Personal + ASTINUS email accounts, custom sort rules, STT/Whisper, Siri token, Google Calendar OAuth, 4" display layout & device tokens) can be configured live in the **Encrypted Web Config Center** — no further SSH edits required.

---

## 3. Start Hardened `systemd` Service & Tailscale HTTPS

```bash
sudo cp /opt/astinus/current/jarvis-starter/deploy/systemd/astinus.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now astinus.service

# Expose private HTTPS on your Tailnet (valid cert for PWA, Web Push & Siri)
sudo tailscale serve --bg http://127.0.0.1:8787

# Allow ONLY your home LAN subnet to reach the scoped ESP32 Kiosk port
sudo ufw allow from 192.168.1.0/24 to any port 8788 proto tcp comment "ASTINUS ESP32 Kiosk LAN"
```

### Alternative: Rootless Docker Compose (with optional local Ollama)
```bash
cd jarvis-starter
docker compose -f deploy/compose.yaml up -d
# Or include local Ollama fallback:
docker compose -f deploy/compose.yaml --profile local-ai up -d
```

---

## 4. Verify Deployment with Deployment Doctor

```bash
cd /opt/astinus/current/jarvis-starter
sudo -u astinus node --env-file-if-exists=/opt/astinus/shared/.env scripts/doctor.mjs
```

`npm run doctor` checks Node version, `.env` and `data/` `0600` permissions, key separation, `AES-256-GCM` vault decryption, latest `.astbak` SHA-256 verification + isolated restore dry-run, network topology, and live `/health`.

---

## 5. Connecting 4" ESP32-S3 Touchscreens
1. Open ASTINUS in your browser → **Agenter → 4" ESP32 Hus-display & Layout**.
2. Register your display (e.g. `Køkken 4"`) with least-privilege scopes (`Smart Home`, `Opgaver`) and copy the one-time `astk_...` token into ESPHome's `secrets.yaml`.
3. Select your exact hardware board profile (**Guition 4848S040**, **Waveshare 4" S3**, **Sunton 4" RGB**, or **Generisk**) and click **Vis ESPHome YAML**.
4. Point `astinus_url` to `http://<home-server-lan-ip>:8788` and flash once. All future layout changes (presets, themes, pages, tiles, night dimming) update live on the display with zero re-flashing.

---

## 6. Disaster Recovery & Offsite Backups
- Nightly encrypted `.astbak` archives are stored in `/opt/astinus/shared/data/backups/` (`0600`, `AES-256-GCM` + `gzip` + per-file `SHA-256`).
- Sync `/opt/astinus/shared/data/backups/` off-box nightly using `rclone` or `restic` (remote storage never sees plaintext).
- Test a restore safely at any time without touching live data:
  ```bash
  npm run restore-backup -- astinus-backup-YYYYMMDD-HHMMSS-xxxxxxxx.astbak
  ```
- Perform an actual restore (stop `astinus.service` first; automatically creates a `pre-restore` safety backup):
  ```bash
  sudo systemctl stop astinus.service
  npm run restore-backup -- astinus-backup-YYYYMMDD-HHMMSS-xxxxxxxx.astbak --apply
  sudo systemctl start astinus.service
  ```
