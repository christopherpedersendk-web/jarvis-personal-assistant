# JARVIS Current Status (`v5.5.4+`)

This file is the single current-state summary of JARVIS. Historical milestone logs and raw evidence remain in [`docs/next/acceptance-register.md`](next/acceptance-register.md) and [`docs/next/security-review.md`](next/security-review.md).

## Architecture & Core Invariants
- **Runtime**: Node.js `>=22.6.0` ESM, **0 runtime npm dependencies** in `jarvis-starter/`.
- **State & Schema**: `jarvisSchemaVersion: 1` (`readableFrom: 0`), serialized transactions via `durable-state.mjs`, crash-recovery bundling via `state-bundle.mjs`, `0600` `private-settings.json`.
- **HTTP & Auth**: Modular route handlers under `jarvis-starter/routes/`, `HttpOnly; SameSite=Strict` browser session cookies (`/api/auth/login`, `/api/auth/logout`, `/api/auth/session`) with Bearer fallback for automated tests, `ETag` caching for static JS/CSS, and graceful shutdown draining `stateStore.tail` and `semanticProvider`.
- **Commerce (M16)**: Generalized multi-store registry (`commerce-stores.mjs`, `commerce.mjs`, `generic-store-product.mjs`) supporting Proshop, Amazon DE, Elgiganten, POWER, Komplett, Matas, IKEA, and persistent owner-added HTTPS stores (`POST/DELETE /api/commerce/stores`). Manual-only checkout handoff; zero automatic ordering or payment.
- **Self-Development (M18)**: Isolated worktree + networkless Docker tests creating draft PRs. **M18.4 agent auto-approval is permanently disabled (`403`)**; all merges/releases require manual owner review.

## Open Owner / Live Acceptance Gates
The following cannot be verified by offline unit tests and require live owner/host verification:
- **M1**: Automated coordinated offline backup schedule + physical iPhone acceptance.
- **M4 / M17**: Owner end-to-end edit of the same meal plan across web + Discord and explicit Nemlig cart transfer.
- **M6 / M10**: Human rubric scoring of the 30 Danish evaluation tasks (`docs/next/language-review.md`, target `>=27/30`) and instrumentation of 7 unknown hybrid token entries.
- **M16**: Live multi-store/Proshop guest contact acceptance, 2900 postal-code freight, and checkout handoff.
- **M18**: Full owner phone-to-draft-PR run via Codex Bridge on the live host.
- **Sub-Runtime Dependency Audits**: Update pinned `ws` (`<=8.22.2`) and `node-tar` dependencies in isolated sub-runtimes (`discord-voice-runtime`, `openclaw-runtime`, `local-semantic-runtime`) to clear newly published `npm audit --audit-level=high` advisories.
