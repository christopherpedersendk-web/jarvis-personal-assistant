# Owner decision · 30 December 2026 · ASTINUS
Status: accepted by Christopher on 30 December 2026. Shared source of truth
for Codex and Antigravity. Read with the [working agreement](../v10/parallel-development.md).

## Product and interface
- Keep familiar, classic navigation with a dedicated AI-first home/start page,
  rather than making all functionality a chat interface. The home page should
  surface the owner's relevant next actions; durable workflows remain directly
  reachable in their own views. The existing Danish experience is the default.
- Keep the hallway kiosk a separate, glanceable, dynamic touchscreen experience,
  not a scaled-down administration UI. Overview, Musik and Hjem are distinct
  modes; retain clock/weather, near-term transit and actionable household-safe
  notices. Music may take focus when playing, return on pause/stop, and be
  dismissed manually; respect the selected display's capabilities and scopes.
- Use named Sonos/HA selectors, grouped field palette, visual selection,
  draft-first templates, persistent Save/Cancel and explicit per-screen settings.
  Inventory is owner-only; the preview reflects the selected screen's projection.
  Designer and simulation must never actuate equipment. See
  [KUX-01–06](../v10.5.1/kiosk-ux-review.md).
- Maintain compatible snapshot v:1, existing TLS/mDNS, device authentication,
  precise scopes, explicit allowed actions and bounded stale state. The browser
  preview is not proof of installed firmware or physical behavior. No scope
  changes or flashing without separate owner action.

## Data architecture
- Continue SQLite, not PostgreSQL. Gradually consolidate through one validated,
  transactional data access layer, with bounded migrations, revision checks,
  schema versioning, backup/restore and rollback tests.
- Keep the encrypted secret vault separate from ordinary domain data; documents,
  attachments and backups remain file-backed. No secret values in database
  diagnostics, model context or UI logs. Maintain existing privacy boundaries.
- No big-bang conversion and no data migration in 10.5.1. Existing schema and
  data remain compatible. Inventory storage paths and ownership before
  proposing individual migrations; prove recovery before switching.

## Release sequencing
| Version | Scope | Owner / evidence |
| --- | --- | --- |
| 10.5.1 | P0 reliability, mobile navigation, intuitive kiosk design, Sonos/HA, deployment diagnostics | Codex backend/integration; Antigravity UI and separate firmware review. Exact candidate CI and explicit physical/live gates. |
| 10.6.0 | Classic navigation + AI start page, broader UX redesign | Antigravity design and browser checks; Codex contracts. No unrelated migrations. |
| 10.7.0 | Incremental SQLite consolidation | Codex migration/data layer, rollback and restore; Antigravity only relevant UI. |
| 10.8.0 | Agent intelligence, tool reliability and Pulse | Codex routing, proactive logic and verified outcomes; Antigravity experience. Existing v11 roadmap remains a planning backlog, not release acceptance. |

Release approval does not mean authorization to deploy, modify production
scopes, run a physical action or flash. Separate source/build, staged and
live acceptance. Keep integration work in a reviewed candidate branch.
