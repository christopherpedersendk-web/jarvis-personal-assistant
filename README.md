# ASTINUS Personal Assistant

Formerly JARVIS. Existing installations continue to use the same repository, data directory and `JARVIS_*` environment variables.

A Danish-first, security-hardened personal AI assistant built on Node.js (`>=22.6.0` ESM) with **zero runtime npm dependencies** in the core server.

[v10 development roadmap](docs/v10/development-tracker.md) · [Release roadmap](docs/v10/release-plan.md) · [Candidate acceptance](docs/v10/acceptance-register.md)

## Core Capabilities

The v8.20.0 feature baseline below predates v9.6.0, which added Copenhagen briefing windows and presence synchronisation. For current rollout limits and opt-in settings, see the [architecture notes](docs/v10/architecture.md).

- **Chat, Voice & Discord**: Unified Obsidian & Vellum web UI, OpenAI/Anthropic/Gemini/local Ollama multi-provider routing with fail-closed Local Privacy Firewall, OpenAI Realtime voice sessions, and owner-gated Discord bot.
- **Email Assistant, Password Sentinel & Household Radar**: Dual IMAPS/SMTPS batch sorting with approval preview, AES-256-GCM Password Vault + HIBP breach surveillance + containerized rotation, Danish Finance/Subscription Radar, and Danish Deadline Scanner.
- **Reviewed Personal Memory & Knowledge**: Versioned personal memory, notes/lists, important dates, proactive daily/weekly briefings, and local lexical + optional local semantic search.
- **Household Meal Planning & Groceries**: Editable household meal plans, recipe inbox (text/links/Discord images), ingredient normalization, and owner-gated Nemlig/HandleMCP cart proposals.
- **Multi-Store Commerce, Kiosk & Home Network**: Pluggable store registry (`commerce-stores.mjs` / `commerce.mjs`) with manual checkout handoff, ESP32-S3 4" Kiosk (`480×320` & `480×480`), local LAN agent (Home Assistant + Pi-hole v6 + MAC OUI/port audit), and structured `/api/metrics` observability.
- **Self-Development & Codex Bridge**: Isolated worktree + networkless Docker test execution producing draft PRs for manual owner review (M18.4 agent auto-approval is permanently disabled).

## Architecture Overview

- `jarvis-starter/server.mjs` — Composition root, `HttpOnly; SameSite=Strict` session cookie + Bearer auth, static asset serving with `ETag`, and graceful shutdown.
- `jarvis-starter/routes/` — Domain HTTP route modules (`assistant.mjs`, `commerce.mjs`, `meals.mjs`, `self-development.mjs`, `settings-and-integrations.mjs`).
- `jarvis-starter/durable-state.mjs` & `state-bundle.mjs` — Serialized transactional state (`jarvisSchemaVersion: 1`) with crash-recovery journaling and `0600` private settings.
- Isolated optional runtimes:
  - `jarvis-starter/browser-runtime/` — Network-isolated Playwright/Chromium container
  - `jarvis-starter/media-runtime/` — Signature-verified FFmpeg decoder container
  - `jarvis-starter/openclaw-runtime/` — Pinned OpenClaw research & contained browser reader
  - `jarvis-starter/discord-voice-runtime/` — Optional Discord voice adapter
  - `jarvis-starter/local-semantic-runtime/` — Opt-in local embeddings worker

## Quick Start & Testing

```bash
cd jarvis-starter
npm run setup   # First-time local .env setup
npm start       # Start on 127.0.0.1:8787 (use private HTTPS tunnel such as Tailscale)
npm test        # Run full offline Node test suite
```

## Documentation & Operations

- Current acceptance status & evidence: [`docs/next/acceptance-register.md`](docs/next/acceptance-register.md)
- Security review & boundaries: [`docs/next/security-review.md`](docs/next/security-review.md)
- Operations & backup/restore: [`docs/next/operations.md`](docs/next/operations.md), [`jarvis-starter/deployment/backup/README.md`](jarvis-starter/deployment/backup/README.md)
- Historical v4.x notes: [`jarvis-starter/README.md`](jarvis-starter/README.md)
