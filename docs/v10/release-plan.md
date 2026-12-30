# Release roadmap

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

Use the [Codex and Antigravity work queues](parallel-development.md) for proposed assignments, acceptance checks and handoffs. [Candidate #146](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/146) combines the audited runtime and C1–C5. Five workflows passed at `62a376d` with 1,508 Node tests and zero runtime audit findings. Resolve the [UI review findings](a1-a3-review.md) before including A1–A3. Repeat full checks on any later combined head. Keep the v9.8.0 candidate pinned during separate host and Movia acceptance.

## 1. Security and recovery gate before a patch candidate

- Require green CI on the exact candidate and review the [security findings](security-findings.md). Record the installed build and rehearse a restore.
- Verify local-only traffic on isolated staging, including unavailable Ollama and queued voice requests. Disable cloud sessions already in progress before switching modes.
- Validate both exported kiosk layouts and complete the [display migration](../../jarvis-starter/deploy/esp32/README.md) on a test device. Check certificate rejection, token rotation and recovery after power loss. Keep the upstream HTTP port private.
- Review enabled electricity rules before upgrading. The approval repair in #129 can make previously failed actions work. Start with simulated targets. Keep presence and daily deliveries disabled unless explicitly enabled.

## 2. Reliability and shared decisions

Keep ASTINUS_BRIEFING_PUSH_RETRY unset by default. In staging, simulate HTTP 429 on every push destination, then verify one retry and a single inbox entry. Repeat with partial acceptance, a timeout and an owner stop. None should retry. Disable recovery by removing the setting and restarting. No queued send survives a restart.

### M3 and M6 acceptance

- Use an owner-only test account. Review the same non-executing proposal on web and Discord. Compare the ID, outcome and channel in both histories. Attempt a second review and verify the outcome stays unchanged. Test an expired item and check that marking an inbox message read never approves a proposal.
- Create a synthetic follow-up under I dag → Indbakke → Opfølgninger with Discord off. Confirm one inbox reminder after the deadline and none after restarting with the same state. Snooze, confirm a single reminder at the next deadline, then dismiss it.
- Separately enable Discord alerts and opt one test case into private notices. Check one DM for that deadline. Verify that a stale command, a guild message or a stopped assistant cannot produce an extra notification. No external actions or live sends are part of CI.
- Existing cases have reminders off. The new 24-hour expiry applies to newly created secretary proposals. Approval does not execute them. The other domains keep their own rules.

Rehearse update activation and rollback in staging with a deliberately unsuccessful health check.

## 3. Usability and controlled expansion

Simplify settings and navigation, then verify inventory, transport and planning against the same privacy and owner-approval rules. Require explicit review for software releases, checkout and physical actions.

## Rollback

Stop new scheduled and device work before restoring the previous build. Preserve the durable claims and reconcile uncertain deliveries before retrying. Disable saved briefing schedules in the web UI and clear ASTINUS_PRESENCE_MEMBERS if needed. Keep the HTTPS proxy and CA intact. Never revert to forwarding bearer tokens over HTTP. Disable commitment reminders before rollback. Retain the follow-up records and their remindedFor markers. No schema migration is required for #134.

## P0 · Movia single-stop departures · 18 December 2026

[Setup and smoke test](movia.md). Implemented the opt-in dataset 242 cache, dataset 788 replay adapter and shared bus/train kiosk tile. Nine local Node tests passed including five Python replay cases. **Live acceptance open** — validate a current national ZIP, physical quay and service calendar, authorized AMQP delivery, dated call mapping, cancellation and reconnection on staging. Keep live disabled until a real Movia prediction matches. No deployment or firmware change.

### P0.1 · Movia owner settings

[Web setup](movia.md#web-setup-recommended) covers encrypted credentials, subscription test, ZIP import and stop search, kiosk preview and activation after a fresh mapped broker prediction. Run `node --test test/movia*.test.mjs test/v78-esp32-kiosk.test.mjs` and the GUI visual smoke suite. Local fixture checks passed. Live validation and hardware acceptance remain open. No deployment or firmware change.

## v9.8.0 candidate · 19 December 2026

[Candidate runbook](../releases/v9.8.0-candidate.md). Guided Movia call selection, per-row verification, opt-in Python provisioning, Python-capable staging and read-only deployment checks. The local rehearsal used simulated Git, Docker and health responses with temporary state. Host acceptance, live mapping, backup restore and actual rollback remain open. No tag, deployment or device change.

## v10.5.1 follow-up — 30 December 2026

[Home Assistant & dynamic kiosk coordination](../v10.5.1/kiosk-home.md):
opt-in shared Sonos metadata, scoped fresh HA actions, media focus hints,
mobile Safari navigation, and deployment receipt visibility. Physical display
and live Movia acceptance remain independent; no firmware flash or release.
