# Release roadmap

22 December 2026 · [v9.9.0](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/tree/v9.9.0) and main both resolved to `858a1f6` at review. See [the next release plan](after-9.9.md) and [acceptance evidence](acceptance-register.md). The earlier candidate notes below are historical. The installed Ubuntu build needs separate verification.

## 9.10.0 work in review

The package on [main at 1fd0005](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/tree/1fd00055bac13023fc03f84be13bf3850904b897) reports 9.9.1 following [Antigravity #153](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/153). The earlier release targets below describe the original review. Verify the installed build separately.

- [C8 #154](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/154) adds snooze, dismiss and undo in Hjem. Check the two supported kinds of recommendation in staging.
- [C9 #155](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/155) adds operator-selected local models, shared recovery and a synthetic benchmark. Hardware results remain open. No automatic selection.
- [C10 #156](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/156) adds opt-in reply length in the owner review queue. [Check editing, confirmation, rejection and removal](c10-reviewed-learning.md).
- [Setup and smoke checks](c8-c9.md) · [Test evidence](acceptance-register.md). Run full regression on the integrated candidate before release.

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
