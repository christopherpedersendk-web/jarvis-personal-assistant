# ASTINUS 10.6 · AI-first start page (C31/A11)

Status: **C31 implementation / A11 handoff**. Baseline: application release
main `5f8a3d5c2fe3de22526ea94ec12a9c6815e4b0b3`, version 10.5.1.
[Accepted direction](../decisions/2026-12-30-design-data-kiosk.md).
Whole-application desktop/mobile scope: [UX programme and acceptance](whole-app-ux.md).
Firmware [#194](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/194)
is independent. No version bump, schema migration, new permissions, deployment,
live provider test or firmware change in this work.

## Product direction for Antigravity (A11)

Use the existing Danish design system as a starting point, with **classic
navigation and one AI-first start page**, not a chat-only redesign. Prioritize
clear workflows over decorative metrics. Proposed labels are not new routes;
map them to existing canonical paths first, preserving every legacy alias,
deep link, original source reference, history entry and settings destination.

| Navigation | First destination | Purpose |
| --- | --- | --- |
| Start | proposed `?view=start` (new UI route) | Owner's current priorities, next action, assistant entry |
| Planlægning | Existing `?view=home` (I dag) panels | Calendar, tasks, projects, follow-ups |
| Beslutninger | `?view=home&attention=1` | Pending review, receipts, unknown outcomes |
| Mad & indkøb | `?view=food&tab=meals` | Meal plan, shopping, inventory; other existing tabs |
| Hjem & netværk | `?view=home-network` | Existing control and status screens |
| Agenter & indstillinger | `?view=agents` | Existing agent hub, integrations, kiosk, security, settings |

Proposed layouts:
- Desktop: persistent compact left menu with text labels, one primary content
  column and optional companion column for today/decisions. Use existing
  typography and theme; no redundant dashboard grid or duplicate menu bars.
- Mobile 320/390 px: stable persistent navigation with at most a few primary
  destinations plus an accessible More menu. Show one column and keep the
  composer reachable without covering content or fighting Safari safe areas.
  Preserve focus, Back/Forward, deep-link and scroll behavior.
- Start reading order: current date, stop status (only when relevant),
  **Det vigtigste nu** (up to five grounded priorities, normally first three),
  prominent **Spørg Astinus** using the existing authenticated chat composer,
  pending decisions count, quick access to the daily plan and existing views.
  Do not auto-send a prompt when selecting a suggestion or opening Start.
- Start is an overview. Existing dedicated workflows remain the place where
  the owner reviews, approves, adjusts or executes. Never show provider action
  buttons directly from summary cards and never invent an action.
- Source freshness: show source, confidence and expiry on each card. Distinguish
  unverified/unavailable/stale from zero/empty; no "alt OK" based on no cards.
  A summary that expires must be refreshed or hidden, never silently retained
  as current. Logout clears all start-page content, pending requests and timers.
- Kiosk configuration remains in its existing scope. Do not copy the admin
  UI into hallway firmware, change its API, or touch #194.

## C31 API contract (implemented)

Authenticated owner-only `GET /api/assistant/start`. No body or query parameters;
all other methods return 405. A kiosk bearer and unauthenticated requests are
denied. Owner success is `Cache-Control: private, no-store`. Do not cache it
in the service worker or persist responses in browser storage.

It is a deterministic rendering projection of existing local `ownerDay` and
`approvalSummary`, not another scheduler, LLM or database. No external
provider request, approval, tool invocation, persisted state or history write
is introduced. It does not duplicate pending decisions in focus cards.
Independent local projection failures are reported without raw errors.

Illustrative response (synthetic data):

```json
{
  "version": 1,
  "day": "2026-12-30",
  "generatedAt": "2026-12-30T09:00:00.000Z",
  "assistant": {"state": "not_stopped"},
  "focus": {
    "state": "ready",
    "cards": [
      {
        "source": "Opgave",
        "title": "Gennemgå en opgave",
        "reason": "Fristen nærmer sig.",
        "priority": "important",
        "confidence": "recorded",
        "observedAt": "2026-12-30T09:00:00.000Z",
        "expiresAt": "2026-12-30T09:20:00.000Z",
        "href": "?view=home"
      }
    ],
    "sources": {"calendar": "ready", "weather": "unknown", "transit": "unknown"},
    "href": "?view=home-network"
  },
  "approvals": {"state": "ready", "pending": 2, "href": "?view=home&attention=1"}
}
```

- `assistant.state` = `stopped | not_stopped | unknown`. Not stopped is **not**
  proof that an external model or provider works.
- `focus.state` = `ready | unavailable`. Ready means local plan computed,
  not all sources verified. Source states include `ready | unknown | stale |
  unavailable | expired_login | outside_coverage`. Weather and transit use
  previously obtained local observations only; opening Start never fetches
  them. Card order inherits existing owner-day ranking, filters invalid,
  duplicate, expired and future observations, maximum five.
- `confidence` = `recorded | observed | predicted | planned`.
  `priority` = `important | relevant | information`. Respect expiry against
  the current timestamp, including the minimum expiry when refreshing.
- `approvals.state` = `ready | unavailable`; `pending: null` means unknown,
  not zero. Use the existing decision workflows and read again on navigation.
- Links are fixed internal browser destinations, not external URLs, provider
  identifiers or execution instructions. Render text with textContent.
  `focus.href` currently opens the existing daily-plan card in Hjem & netværk;
  `?view=home` is the current I dag view. A11 should preserve these legacy
  destinations when splitting Start from planning. Reserve a distinct proposed
  `?view=start` route for the AI-first overview; explicit old `?view=home` links
  and source/attention deep links must continue to open the existing workflow.
- No raw mail/document contents, raw calendar event titles or action payloads,
  secrets, new scopes or source IDs in the contract. Personal task summaries
  are still private owner content. No kiosk or shared Discord projection.

## Parallel work and acceptance

| ID | Owner | Deliverable / gate |
| --- | --- | --- |
| C31 | Codex | Local summary contract, owner auth, no-store, focused tests |
| A11 | Antigravity | Start page layout and classic navigation with existing chat |
| C32 | Codex | Review actual request count, freshness and privacy boundary; fix concrete integration issues |
| A12 | Antigravity | Whole-app navigation and responsive layout, keyboard, deep links, logout and no duplicate actions |
| A13–A14 | Antigravity | Remaining workflow and admin views; complete responsive evidence matrix in whole-app-ux.md |
| Gate | Both | Exact combined CI; Chromium/WebKit 320/390/1280 with real local route, synthetic data |
| Release | Christopher | Separate explicit approval after completed integration; no deploy implied |

A11 can start with this schema and use the exact C31 route once the independent
PRs are assembled on a 10.6 integration branch. Keep current application
version/cache until integration. Do not merge or modify main from the design
workstream. Do not start SQLite consolidation (10.7) or new agent logic (10.8).

Tests for C31:
`node --test test/v10-6-owner-start.test.mjs test/v10-owner-day.test.mjs`
and `node --test --test-name-pattern='V10.6 start HTTP' test/v5-server.test.mjs`
from jarvis-starter. Browser/UI, real device and provider acceptance remain open.
