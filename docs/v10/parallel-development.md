# ASTINUS parallel development plan

## Active v10.0.0 cycle · 24 December 2026

[Coordination and acceptance](coordination.md) · [ChatGPT C24–C26](chatgpt-v10.md) · [Antigravity A6–A8](antigravity-v10.md)

Released baseline [v9.12.0](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/162) at `4595f5255b4633c6bedbb43c44d132055a1bae57` includes the observer. Both workstreams target `release/v10.0.0`. All v10 release checks start pending. Earlier assignments and candidate evidence below are historical.

22 December 2026 · [v9.9.0](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/tree/v9.9.0) and main both resolved to `858a1f6` at review. See [the next release plan](after-9.9.md) and [acceptance evidence](acceptance-register.md). The earlier candidate notes below are historical. The installed Ubuntu build needs separate verification.

## Historical C1–C7 and A1–A5 queue

22 December 2026 · Proposed work queue · [Development tracker](development-tracker.md) · [Release gates](release-plan.md)

Keep v9.8.0 acceptance pinned to [2b1b891](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/commit/2b1b891a6754821475ef7d09435fcd111f6c4fe3). The operator reported a successful staging health response on 19 December. That establishes the version at that time only. The existing Ubuntu helper clones the tip of main and checks it against that SHA. After main advances, use a detached checkout of the recorded SHA for any new rehearsal. Do not overwrite the existing staging tree.

## Review status · 22 December

[C6–C7 candidate #151](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/151) extends #146 with proactive conflict and stock warnings plus local model recovery. At `1bfc658` the exact candidate passed 1,519 Node tests with no skips and the runtime audit reported zero vulnerabilities. See [behavior and isolated staging checks](c6-c7-reliability.md). The earlier candidate is included in #151.

[C1 recovery #139](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/139) passed four synthetic restore checks. [C2 privacy #140](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/140) passed 26 targeted checks, including six new privacy cases. Both are open for review. [Runtime remediation #141](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/141) passed the pinned OpenClaw contract and reported zero npm audit findings. The separate feature heads still have the original dependencies. The combined candidate below includes #141. Host restore and independent network observation remain open.

- [C3 delivery #143](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/143) passed five local window tests. The daily briefing API exposes scheduleOverlap for A5. Both report types remain independently configurable.
- [C4 local mail #144](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/144) passed five local preview tests. POST /api/email-triage/preview requires explicit opt-in. Test accuracy separately with a trusted local model. No real mailbox access.
- [Combined candidate #146](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/146) at `62a376d` includes the runtime fix and C1–C5. All five workflows passed, including 1,508 Node tests and zero reported runtime audit findings. Retain as the C1–C5 baseline.
- [C5 meal review #148](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/148) is included. Six focused tests and 50 combined local checks passed. Approval only records the owner decision.
- Antigravity has separate reviews for [A1 inventory](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/142), [A2 settings search](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/145) and [A3 decisions](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/147). See [A1–A3 review and reproductions](a1-a3-review.md) before UI integration. Address lost inventory edits, incorrect decision links and search scope.

## Working agreement

- Start C1 and A1 together. The M7–10 assignments below are proposed subdivisions of the existing grouped roadmap. See the development tracker for current status. The rows are priorities within each queue. Neither person needs to wait for the other to finish a row.
- Codex owns server modules, routes, persistence, release tooling, focused Node tests and shared roadmap updates. Antigravity owns the Danish browser UI, styles, keyboard behavior and browser smoke scripts. Keep new UI code in existing modules where practical. Both may read everything.
- Use separate clones or worktrees. Start each independent PR from current main. Assign a short ID in the PR title and branch, for example `codex/c1-restore` or `antigravity/a1-lager`. Check for a matching open PR before starting. Keep one task in progress per tool. If pending review, park the PR and start an independent task from main.
- The PR description is the handoff. Record base and head SHA, changed behavior, tests and results, remaining risk, next ID. Include one screenshot per changed viewport class for UI work. Codex only updates the tracker after reviewing evidence. Do not paste raw logs, credentials or full diffs into the other tool.
- When blocked by an API change, record one minimal request and response example on the task PR. Codex owns the API change. Antigravity can continue with fixtures but must verify against the real local route before calling integration complete. Move to the next independent task if the dependency persists.
- Leave Movia live mode, firmware, releases, host configuration and production untouched. Use synthetic data, fake clocks, loopback providers and disposable storage. No external notifications, purchases or physical actions. No automatic merging or release tagging under this plan.

## Work in priority order

| Pair | Codex | Antigravity |
|---|---|---|
| 1 | C1 · M0 recovery | A1 · M7 household inventory |
| 2 | C2 · M1 privacy | A2 · M4–5 settings navigation |
| 3 | C3 · M2 delivery reliability | A3 · M3 and M6 decision history |
| 4 | C4 · M9 local email | A4 · M8 hallway preview |
| 5 | C5 · M10 controlled planning | A5 · M2 delivery history |

### C1 · Restore evidence

Start with `encrypted-backup.mjs`, `state-schema.mjs`, `secret-vault.mjs` and existing restore tests. Inventory the actual backup allowlist. Create synthetic state, an encrypted configuration and follow-ups, restore into a fresh temporary directory, reopen and compare expected values. Check wrong keys, damaged archives and a failed write. Ensure a failed restore never modifies the source. Identify data that must be rebuilt or separately provisioned, including update approvals, timetable files and keys. Never replay a previous deployment approval. Provide a repeatable command and redacted pass/fail report. Keep actual host recovery open.

### A1 · Mad & Indkøb → Lager

Start in `public/view-food.js`, `public/index.html` and existing food styles. Read `routes/meals.mjs` and `meal-planner.mjs`. Reuse GET and PUT `/api/meals/inventory`. Submit the complete editable list with `expectedRevision`. Show quantity, unit, expiry, reservedQuantity and availableQuantity. Distinguish an unconfigured pantry from an empty one. Explain that editing stock may require recalculating the shopping list. Show the proposed change before saving. Keep the draft and offer reload on a concurrent edit. Never silently replace a newer list. Test add, edit, remove, expired stock, reserved stock, two tabs and failed save. Do not change basket or checkout behavior.

### C2 · Local privacy under failure

Extend the existing local-only fixtures around `privacy.mjs`, `llm-router.mjs` and the provider boundaries. Exercise document work, scheduled summaries and Discord-originated model prompts with an unavailable local provider. Assert zero cloud model calls, no sensitive log content and no unauthorized retries. Test a mode change while work is queued. Retain the distinction between in-process tests and independent traffic capture.

### A2 · Find settings quickly

Use `public/view-agents.js` and the existing settings screens. Add a searchable Danish index for connections, privacy, backups, kiosk and transport. Search labels and descriptions only. Preserve deep links and focus on return. Do not copy secret input values or add a second settings store. Test keyboard navigation and 320, 390 and desktop widths with synthetic accounts.

### C3 · One delivery per intended window

Trace the digest and daily briefing schedulers before changing them. Test simultaneous ticks, restart, Copenhagen daylight saving boundaries, explicit opt-out, provider stop and uncertain delivery. Surface overlap before changing user schedules. Keep manual sends independent. Never retry an unknown or partially successful delivery automatically. Use a mocked transport to count attempts.

### A3 · Decisions and follow-ups

In `public/view-command.js`, make it possible to find the original request, current outcome, channel and next follow-up from the inbox. Use the existing M3 and M6 endpoints. Make expired or already handled actions visibly unavailable. Test that reading a message cannot approve it, stale views refresh and keyboard focus survives snooze or dismissal. No real Discord messages.

### C4 · Local email triage

Build an opt-in preview using existing local routing and synthetic mail. Return a proposed category, reason and uncertainty. On local provider failure show unavailable. No cloud fallback, mailbox write, message send or persistence of raw mail in diagnostics. Test Danish and English examples and instructions embedded in message bodies.

### A4 · Hallway preview

Use existing snapshot fields in `public/agents-kiosk.js`. Replay bus plus train, cancellation, stale predictions, service outage and no data at both supported resolutions. Check long Danish labels and preserve accessible status text. Keep the ESP32 payload unchanged. Label all simulated data explicitly in test tools. Leave physical acceptance open.

### C5 · Plan without executing

Use the existing planner and approval mechanisms to preview a meal, inventory check, missing ingredients and proposed shopping list. Prove that a changed inventory revision invalidates the plan. No external writes before the appropriate owner decision. Stop, expiration and repeated approval must be safe.

### A5 · Explain delivery history

Use existing delivery history fields to distinguish attempted, accepted, partial, unknown and failed outcomes where supported. Show one safe Danish recovery action per outcome. Simulate restart, overlap and unknown delivery. Avoid claiming receipt on provider acceptance. If C3 needs new fields, record the contract and finish the other states first.

## Token and review discipline

1. Read the assigned card, relevant modules and tests only. Use path-limited diffs. Spend the first short session finding and reproducing one gap, then implement it in the same session if possible.
2. Run focused tests during edits. Use the repository-required CI on the review commit. Reuse passing evidence only for the exact revision tested. Recheck the combined revision before release. Avoid duplicate full local runs and idle polling.
3. At a session boundary leave five lines in the PR description. Include ID and SHA, completed behavior, exact test command and result, blocker or risk, next action. Resume from that record. If one tool runs out of budget, the other may take an unclaimed card after checking file ownership.
4. Review the other tool's changes only for the shared boundary, security issues or regressions. Keep ordinary implementation reviews short. Use a deeper review for privacy, approvals and recovery.

## Start prompts

### Codex

> Work in christopherpedersendk-web/jarvis-personal-assistant. Start C1 from the parallel development plan. Verify current main and open PRs. Implement the smallest complete restore rehearsal, test it with synthetic data, repair confirmed defects and open a reviewable PR. Follow the file ownership and evidence rules. If blocked by a live dependency, document it and continue with C2. No live services, deploy, tag or merge.

### Antigravity

> Work in christopherpedersendk-web/jarvis-personal-assistant. Start A1 from this plan on antigravity/a1-lager in a clean worktree off current main. Implement the Danish inventory editor against the existing API. Exercise the actual local server with disposable data and test phone and desktop layouts. Keep server files and shared roadmaps untouched. Open a PR with tests, screenshots and a short handoff. If waiting for a backend change or review, continue independently with A2. No live integrations, deploy, tag or merge.

## Separate acceptance session

Resume when the necessary environment is available. The coding queues do not depend on these checks.

- Recheck Ubuntu /health and /ready, the staged build, restore coverage, Docker test image, active timer and actual rollback. Keep the tested candidate separate from ongoing changes.
- Import the current authorized dataset 242 archive. Confirm a physical quay, direction and service day. Check the actual dataset 788 transport and subscription. Verify a fresh dated prediction against the planned stop call before enabling live status. Check skips, cancellations, outage and reconnect.
- Verify ESP32 cold boot and outage recovery, private Discord review and reminders, and independent local-only traffic capture. Record evidence separately in the [acceptance register](acceptance-register.md). A failed check blocks its rollout, while independent development continues.

## Owner-approved direction · 30 December 2026

[Shared design, SQLite and kiosk decision](../decisions/2026-12-30-design-data-kiosk.md)
governs the 10.5.1–10.8.0 sequence. Both agents should read it before starting
new work; keep this release focused on P0 rather than the larger redesign.
