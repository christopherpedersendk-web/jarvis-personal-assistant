# JARVIS Local LAN Agent (Raspberry Pi)

A zero-dependency Node.js (`>=22.6.0`) agent running on your Raspberry Pi to bridge **home network security (Pi-hole + LAN device monitoring)** and **Home Automation (Philips Hue, Sonos, Google Home, IKEA sensors/bridge via Home Assistant)** privately to your JARVIS server over **Tailscale**.

## Security Model
- **Zero router port-forwarding**: Binds strictly to your Pi's Tailscale IP (`100.x.y.z:8790`).
- **Split read/write tokens**: `JARVIS_LAN_READ_TOKEN` for read-only telemetry; `JARVIS_LAN_WRITE_TOKEN` (disabled by default) required for allowlisted Home Assistant or Pi-hole writes.
- **No remote shell**: Only typed, allowlisted endpoints (`/health`, `/lan/devices`, `/security/pihole`, `/home/state`, and opt-in `/home/action`, `/security/pihole/block`).

## Clean Raspberry Pi Setup
1. Flash **Raspberry Pi OS Lite (64-bit)** using Raspberry Pi Imager (enable SSH key login).
2. Copy the `jarvis-lan-agent/` folder to the Pi and run:
   ```bash
   sudo bash setup-pi.sh
   sudo tailscale up
   ```
3. Run `tailscale ip -4`, set `JARVIS_LAN_HOST=<pi-tailscale-ip>` in `/etc/jarvis-lan-agent/agent.env`, and restart:
   ```bash
   sudo systemctl restart jarvis-lan-agent
   ```
4. Install Pi-hole (`curl -sSL https://install.pi-hole.net | sudo bash`) and point your router's LAN DNS to the Pi's LAN IP.
5. Open Home Assistant at `http://<pi-lan-ip>:8123`, pair your **IKEA bridge/sensors**, **Philips Hue Bridge**, **Sonos**, and **Google Home**, create a Long-Lived Access Token, and add it to `HOME_ASSISTANT_TOKEN` in `/etc/jarvis-lan-agent/agent.env`.
6. On your JARVIS server `.env`, add:
   ```env
   JARVIS_LAN_AGENT_URL=http://<pi-tailscale-ip>:8790
   JARVIS_LAN_READ_TOKEN=<token-from-agent.env>
   ```
