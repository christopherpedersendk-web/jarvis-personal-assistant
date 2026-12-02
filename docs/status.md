# JARVIS Current Status (`v6.0.0`)

This file is the single current-state summary of JARVIS. Historical milestone logs and raw evidence remain in [`docs/next/acceptance-register.md`](next/acceptance-register.md) and [`docs/next/security-review.md`](next/security-review.md).

## Architecture & Core Invariants
- **Runtime**: Node.js `>=22.6.0` ESM, **0 runtime npm dependencies** in `jarvis-starter/`.
- **State & Schema**: `jarvisSchemaVersion: 1` (`readableFrom: 0`), serialized transactions via `durable-state.mjs`, crash-recovery bundling via `state-bundle.mjs`, `0600` `private-settings.json`.
- **HTTP & Auth**: Modular route handlers under `jarvis-starter/routes/`, `HttpOnly; SameSite=Strict` browser session cookies (`/api/auth/login`, `/api/auth/logout`, `/api/auth/session`) with Bearer fallback for automated tests, `ETag` caching for static JS/CSS, and graceful shutdown draining `stateStore.tail`, `semanticProvider`, and `groceryMcp`.
- **Commerce, Gift Shopper & Price Monitoring**: Generalized multi-store registry (`commerce-stores.mjs`, `commerce.mjs`, `generic-store-product.mjs`), scheduled price-drop alerts (`price-monitor.mjs`, `proactive-monitors.mjs`), gift-shopper workflow (`gift-shopper.mjs`), and hardened **HandleMCP** multi-store grocery integration (`grocery-mcp-connector.mjs`: Nemlig, BilkaToGo & REMA 1000 with `HANDLE_TELEMETRY=0`, basket fingerprinting, and Discord approval buttons). Manual-only checkout handoff; zero automatic ordering or payment.
- **Home Automation, Raspberry Pi Security & Traffic-Light Health**: Zero-trust Tailscale LAN agent (`jarvis-lan-agent/`), Pi-hole + ARP/gateway/SSH/Fail2Ban security monitoring, Home Assistant bridge (Hue, Sonos, Google Home, IKEA air/climate/battery sensors), Red/Yellow/Green dashboard (`home-network-health.mjs`), and proactive `green → red` Discord alerts.
- **Danish Daily Context & Vault**: Rejseplanen API 2.0 transit departures (`rejseplanen.mjs`, `Emdrup St.` default fallback), DK2 electricity spot prices + DMI HARMONIE weather (`energy-weather.mjs`), Discord photo Receipt & Warranty Vault with 2-year Danish *reklamationsret* (`receipt-vault.mjs`), and interactive Discord DM approval buttons (`discord-gateway.mjs`).
- **OpenClaw & Self-Development**: Enforced per-skill OpenClaw policy with owner toggles and hourly rate limits (`openclaw-skill-manifest.mjs`). Isolated worktree + networkless Docker tests creating draft PRs; **M18.4 agent auto-approval is permanently disabled (`403`)**.

## Open Owner / Live Acceptance Gates
The following cannot be verified by offline unit tests and require live owner/host verification:
- **Raspberry Pi Bootstrap**: Run `jarvis-lan-agent/setup-pi.sh` on the clean Pi (Tailscale + Pi-hole + Home Assistant) and connect via `.env`.
- **Live Credentials**: Configure `REJSEPLANEN_API_KEY`, Discord bot/owner IDs, and pinned offline HandleMCP sessions on the live host.
- **M1 / M4 / M6 / M16 / M18**: Live iPhone acceptance, human rubric scoring of 30 Danish evaluation tasks, live multi-store checkout handoff, and live Codex Bridge phone-to-draft-PR run.
