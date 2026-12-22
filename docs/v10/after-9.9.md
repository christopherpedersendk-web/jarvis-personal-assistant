# ASTINUS after v9.9.0

22 December 2026 · Proposed milestones · [Acceptance evidence](acceptance-register.md)

## 9.10.0 work in review

The package on [main at 1fd0005](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/tree/1fd00055bac13023fc03f84be13bf3850904b897) reports 9.9.1 following [Antigravity #153](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/153). The earlier release targets below describe the original review. Verify the installed build separately.

- [C8 #154](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/154) adds snooze, dismiss and undo in Hjem. Check the two supported kinds of recommendation in staging.
- [C9 #155](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/155) adds operator-selected local models, shared recovery and a synthetic benchmark. Hardware results remain open. No automatic selection.
- [C10 #156](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/156) adds opt-in reply length in the owner review queue. [Check editing, confirmation, rejection and removal](c10-reviewed-learning.md).
- [Setup and smoke checks](c8-c9.md) · [Test evidence](acceptance-register.md). Run full regression on the integrated candidate before release.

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
