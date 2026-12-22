# ASTINUS after v9.9.0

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

22 December 2026 · Proposed milestones · [Acceptance evidence](acceptance-register.md)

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

## Follow-up from the 9.9.0 review · Correct misleading status and verify recovery

| Priority | Work | Acceptance |
| --- | --- | --- |
| P0 | Establish release evidence | Run full regression, browser checks, dependency audit and kiosk compatibility on the exact candidate. Verify the installed build separately. Rehearse restore, failed activation and rollback with disposable state. Check local-only traffic externally during outages. |
| P1 | Show actual overlap | Consume scheduleOverlap per mode in view-command.js. Separate actual delivery history from current settings. Show unknown when overlap data is missing. Test the two examples in the acceptance register and a disabled schedule. |
| P1 | Show Ollama readiness | Distinguish untested, unreachable, model missing, cooldown and verified generation in view-agents.js. Show lastSuccessAt and retryAt. Never infer successful generation from a tags response. |
| P1 | Preserve delivery evidence | Persist an attempt with stable window, source and channel before dispatch. Record the outcome under the same ID. Restart after a claim or before an outcome must preserve uncertainty and avoid duplicate delivery. Keep manual sends independent. |

## Antigravity · Persona and chat tools

Antigravity handled persona.md, chat discovery and tool presentation. Use the existing tool registry and server policy. Produce one matrix covering owner web, Discord owner DM and guild, privacy mode, prerequisites, read or write, required decision, stop behavior and result. A persona instruction cannot authorize execution. Codex owns backend behavior and fixtures.

- List a capability, then invoke its read-only preview. Verify actual dispatch and an accurate explanation when unavailable.
- Use local email preview and meal review as end-to-end examples. Confirm per-message local opt-in, no mailbox changes, inventory revision checks and approved_not_executed. Require separate authorization for subsequent writes.
- Exercise rejected, stale, expired and repeated approvals, changes while queued, owner DM versus guild isolation, untrusted document instructions, local outage and global stop. Count external calls. Blocked requests must cause zero unauthorized effects.

## 9.10.0 · Useful, owner-controlled assistance

1. **C8 · Recommendation controls.** Start with calendar conflicts and expiring inventory. Return stable identity, evidence revision, reason, urgency and expiry. Allow snooze, dismiss and undo. Suppress identical evidence across restart. Reconsider material changes such as changed time, quantity or expiry. Keep incident warnings and pending approvals outside suppression. No unsolicited messages.
2. **C9 · Local AI routing.** Use explicit owner-selected models per task and observed availability. Share failure handling across local chat and generation while retaining tool validation. Compare success rate, latency and resource use on Danish and English fixtures before enabling automatic selection. Never route a private request to the cloud on failure.
3. **C10 · Reviewed learning.** Reuse AgentLearningBridge and the existing owner memory review queue. Offer an opt-in preference proposal with a source and reason. A dismissal alone must never create a personal fact. Verify editing, rejection, deletion and no future retrieval after revocation. Keep raw correspondence and credentials out of learning records.

Ship C8 first if C9 or C10 needs further work. Keep live Movia mapping, ESP32 cold boot and host recovery as separately tracked evidence. No live Movia claim until an authorized dated trip and physical stop call match.
