# ASTINUS v10 development

## Active v10.0.0 cycle · 24 December 2026

[Coordination and acceptance](coordination.md) · [ChatGPT C24–C26](chatgpt-v10.md) · [Antigravity A6–A8](antigravity-v10.md)

Released baseline [v9.12.0](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/162) at `4595f5255b4633c6bedbb43c44d132055a1bae57` includes the observer. Both workstreams target `release/v10.0.0`. All v10 release checks start pending. Earlier assignments and candidate evidence below are historical.

## v10 acceptance preparation

[9.12.0 PR #160](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/160) passed all five workflows at d6daf28803630d0a0f98466c75f25aa652159d95, including [1,583 Node tests](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/51189673146/job/158105213809) with zero skips. A separate [staging observer and review checklist](staging-evidence.md) adds seven-day sampling, gap detection and a one-line report. Five synthetic tests exercise the helper. No Ubuntu observation, rollback or release approval is recorded. Recheck CI for any later release commit.

## 9.12.0 · Integrated development candidate

22 December 2026 · Based on PR #159 (9.11.0) over main at c2baafa. [One combined staging pass](v9.12-staging.md) covers C15–C23. Older baselines below are historical.

| Work | Implemented | Remaining evidence |
| --- | --- | --- |
| C20 | Persistent read-only research plans with separate start and result review | Ubuntu owner flow and restart |
| C21 | Per-role timings, blocked and failed counts, optional shared concurrency limit | Actual host timings and capacity |
| C22 | Update diagnostics and digest-bound temporary backup restore | Staging boot and rollback to a compatible prior build |
| C23 | Task policy validation and step decisions extracted from the scheduler | Full candidate CI and staging regression |

Local selection passed 99 tests including five new synthetic checks. Use GitHub checks for the exact combined head. No production deployment, paid provider call or hardware verification is recorded here.

22 December 2026 · [v9.9.0](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/tree/v9.9.0) and main both resolved to `858a1f6` at review. See [the next release plan](after-9.9.md) and [acceptance evidence](acceptance-register.md). The earlier candidate notes below are historical. The installed Ubuntu build needs separate verification.

## 9.11.0 · One candidate for C15–C19

[Combined staging checklist](v9.11-staging.md) · [Acceptance evidence](acceptance-register.md)

The owner day plan connects local context and deadline estimates (C15–16). Review detected commitments and choose local follow-up in Hjem (C17). Review planning focus and reminder preferences in Agent Hub (C18). Pulse applies priority, channel limits, deduplication and quiet hours (C19). One release candidate covers all five. No schema migration or new external service is required. Stage once and verify actual host recovery before promotion.

## 9.10.0 baseline


[PR #158](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/158) builds on merged C8–C10 and Antigravity's capability discovery through #157. Merged into main. Verify the running build separately.

- C8–C10 · [Check recommendation controls and local routing](c8-c9.md) and [review reply preferences](c10-reviewed-learning.md).
- C11 · Ordinary shared Discord text uses channel history only. Owner instructions and model tools are excluded. Use owner DMs for private requests. Dedicated voice, administration and development commands have their own policies.
- C12 · Daily briefings record a durable attempt before dispatch and preserve each known channel outcome across restart. Unknown deliveries require reconciliation. Manual sends stay independent.
- C13 · Check schedule overlap by mode and local generation health. An installed model alone does not establish a successful inference.
- C14 · [Candidate acceptance](acceptance-register.md) covers the combined checks and remaining Ubuntu, privacy and hardware work. Package and shell cache advance together.

### Proposed path to v10

| Target | Work remaining | Completion check |
| --- | --- | --- |
| 9.11 | C15–19 implemented for integrated review | Each recommendation has an attributable source and expiry. Revocation and quiet hours survive restart. |
| 9.12 | C20–23 persistent task execution, local model measurements, deployment diagnostics and modularisation | Resume a stopped task safely, verify its outcome, and demonstrate update rollback on staging. |
| 10.0 RC | Cross-channel acceptance, installation and recovery evidence | Full regression on the release commit, independent local-only traffic checks, restore rehearsal and seven days of staging observation. Keep unverified integrations disabled. |

## Historical parallel development

[C6–C7 candidate #151](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/151) extends #146 with proactive conflict and stock warnings plus local model recovery. At `1bfc658` the exact candidate passed 1,519 Node tests with no skips and the runtime audit reported zero vulnerabilities. See [behavior and isolated staging checks](c6-c7-reliability.md). The earlier candidate is included in #151.

Use the [Codex and Antigravity work queues](parallel-development.md) for proposed assignments, acceptance checks and handoffs. [C1 recovery #139](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/139) passed four synthetic restore checks. [C2 privacy #140](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/140) passed 26 targeted checks, including six new privacy cases. Both are open for review. [Runtime remediation #141](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/141) passed the pinned OpenClaw contract and reported zero npm audit findings. The separate feature heads still have the original dependencies. The combined candidate below includes #141. Host restore and independent network observation remain open.

- [C3 delivery #143](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/143) passed five local window tests. The daily briefing API exposes scheduleOverlap for A5. Both report types remain independently configurable.
- [C4 local mail #144](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/144) passed five local preview tests. POST /api/email-triage/preview requires explicit opt-in. Test accuracy separately with a trusted local model. No real mailbox access.
- [Combined candidate #146](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/146) at `62a376d` includes the runtime fix and C1–C5. All five workflows passed, including 1,508 Node tests and zero reported runtime audit findings. Retain as the C1–C5 baseline.
- [C5 meal review #148](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/148) is included. Six focused tests and 50 combined local checks passed. Approval only records the owner decision.
- Antigravity has separate reviews for [A1 inventory](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/142), [A2 settings search](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/145) and [A3 decisions](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/147). See [A1–A3 review and reproductions](a1-a3-review.md) before UI integration. Address lost inventory edits, incorrect decision links and search scope.

Keep the v9.8.0 candidate pinned during separate host and Movia acceptance.

## Delivered in the repository

| Change | Evidence | Rollout status |
|---|---|---|
| Optional Ubuntu HTTPS and mDNS display profile | #126 | Portable profile awaits device acceptance |
| Private text routing, request limits, daily delivery claims and shared counts | #127 | Timed staging and full network isolation checks open |
| Danish inbox, filters, read actions, schedule editing and delivery history | #128 | Browser automation passed |
| Transactional Home Assistant approvals, price and reminder deduplication | #129 | Simulated devices only |
| Partial LAN outage reporting and opt-in aggregate presence | #130 | Synthetic LAN only |
| Verified HTTPS exports, local-only model and audio controls | #131 | See the acceptance register for remaining checks |
| Briefing recovery and local provider checks | #132 | Staging checks remain open |

## M3 and M6 · [PR #134](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/134)

| Milestone | Implemented | Remaining acceptance |
|---|---|---|
| M3 decisions | Shared identifiers, channel, expiry and outcomes in the web history and private !beslutninger command. Existing handlers still authorise writes. | Check a private Discord card against a web decision on staging. Confirm stale buttons cannot execute again. |
| M6 commitments | Owner-created follow-ups, opt-in inbox reminders, optional Discord notices, snooze, completion and dismissal. Settings and deadline claims survive restart. | Verify a real timed reminder and private DM on staging, including a stop and restart. |

## Previous increment

- **M1** adds an isolated server test for local chat, streaming, local model failure and cloud voice refusal. The test records outbound fetch and TCP attempts in the disposable process.
- **M2** adds opt-in Web Push recovery for briefings, Danish recovery advice in delivery history and protection for renewed subscriptions. See [recovery settings](architecture.md#briefing-recovery).

## Remaining work in priority order

| Priority | Milestone | Next outcome and completion check |
|---|---|---|
| P0 | M0 recovery | Identify the installed build and prove backup restoration on staging before rollout. |
| P0 | M1 privacy | Repeat network checks outside the Node process on isolated staging during local chat, Discord, documents, voice and background work. Verify no cloud model requests, including on failure. |
| P0 | M1 kiosk | Build both generated profiles with a test CA. Reject invalid certificates and redirects. Migrate one display, rotate its old token and verify cold boot, refresh and outage recovery. |
| P1 | M2 reliability | Extend recovery advice to other integrations. Require a confirmed rejection before considering any Discord retry. Reconcile digest and briefing schedules. Verify restart and daylight saving transitions. |
| P1 | M11–14 operations | Rehearse approval through activation, health check, failed update and rollback on staging. Record the running build and last successful restore. |
| P1 | M7–10 assistant features | Inventory, transport, local routing and controlled planning. Preserve opt-in follow-up and owner review. |
| P2 | M4–5 navigation | Extract domains, preserve deep links and simplify settings. Test keyboard access and small-screen navigation. |
| P2 | M11–14 acceptance | Complete comparison, deployment evidence and release review. |

Keep external actions owner-controlled. A passing build alone does not establish hardware or production readiness.

## P0 · Movia single-stop departures · 18 December 2026

[Setup and smoke test](movia.md). Implemented the opt-in dataset 242 cache, dataset 788 replay adapter and shared bus/train kiosk tile. Nine local Node tests passed including five Python replay cases. **Live acceptance open** — validate a current national ZIP, physical quay and service calendar, authorized AMQP delivery, dated call mapping, cancellation and reconnection on staging. Keep live disabled until a real Movia prediction matches. No deployment or firmware change.

### P0.1 · Movia owner settings

[Web setup](movia.md#web-setup-recommended) covers encrypted credentials, subscription test, ZIP import and stop search, kiosk preview and activation after a fresh mapped broker prediction. Run `node --test test/movia*.test.mjs test/v78-esp32-kiosk.test.mjs` and the GUI visual smoke suite. Local fixture checks passed. Live validation and hardware acceptance remain open. No deployment or firmware change.

## v9.8.0 candidate · 19 December 2026

[Candidate runbook](../releases/v9.8.0-candidate.md). Guided Movia call selection, per-row verification, opt-in Python provisioning, Python-capable staging and read-only deployment checks. The local rehearsal used simulated Git, Docker and health responses with temporary state. Host acceptance, live mapping, backup restore and actual rollback remain open. No tag, deployment or device change.
