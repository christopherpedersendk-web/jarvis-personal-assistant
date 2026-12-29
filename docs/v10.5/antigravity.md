# A12 · ASTINUS v10.5 · Private Pulse

Start now in christopherpedersendk-web/jarvis-personal-assistant. Base both workstreams on v10.4.0 at a3b84ad28b9b73e1f8db1c7c6d56179109e06075. Inspect the open Pulse PRs, planning PR #172 and main before starting and resuming. Work on antigravity/v10.5-pulse from this base. Preserve other branches. Target main with a draft PR. Do not merge the planning branch or backend into your development branch.

Own Danish frontend, persona wording only if necessary, browser tests and mobile accessibility. ChatGPT owns server selection, feedback persistence, privacy, scheduling, release coordination and the roadmap.

Extend the existing owner Pulse preview in jarvis-starter/public/view-command.js. Reuse the current controls, owner API and styles. Keep it distinct from the separate existing Pulse check-in settings. No new automatic refresh, storage, notifications, kiosk output or external requests.

GET /api/assistant/pulse-preview and existing decision responses add optional selection alongside shadow, stopped, checkedAt, nextCheckAt, items and hidden. Example:

```json
{"selection":{"status":"suggestion","deferredCount":2}}
```

- suggestion means one eligible private item. Show the actionable suggestion, reason, observation or approved routine, Copenhagen expiry and next check. A nonzero deferredCount may be described as “Andre forslag vurderes igen senere”. Never imply a notification queue. Never invent deferred titles.
- handled means relevant suggestions are currently hidden by owner decisions. Keep undo available. For kind newYear explain that Udført and Ikke relevant cover Dec 28–30 and Senere postpones for up to two hours. Keep the existing POST {id, action} and 409 refresh.
- quiet_hours means between 22 and 06 local time. stopped means checks are paused. no_suggestion means no eligible suggestion. Never promise that all sources were checked. No prompt is a valid result.
- With missing selection on v10.4.0 preserve the existing preview. Unknown or inconsistent data must not fabricate reasons or enable extra actions. Clear private data on logout, denial and mode changes. Reject stale, out-of-order results.

Use intercepted browser fixtures for mobile and desktop. Cover rain before school, D&D vs laundry, completed New Year reminder, snooze, quiet hours, pause, failure, stale response, legacy 10.4.0 and zero outbound notices. Never use real calendar entries or store credentials. The seven-day evaluation API is still pending. Do not fake it or add a new endpoint.

No release, deployment, firmware, backend, or changes to credentials. Provide a five-line PR handoff with base/head, surfaces, tests, limits and next owner. Avoid duplicating full CI.
