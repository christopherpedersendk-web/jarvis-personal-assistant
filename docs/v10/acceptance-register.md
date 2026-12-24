# Candidate acceptance

## Active v10.0.0 cycle · 24 December 2026

[Coordination and acceptance](coordination.md) · [ChatGPT C24–C26](chatgpt-v10.md) · [Antigravity A6–A8](antigravity-v10.md)

Integrated `release/v10.0.0` candidate (`#163`) combines `#164` (`codex/v10-reliability`, C24–C26 + V10-D1–D4) and `#165` (`antigravity/v10-experience`, A6–A7) on top of `v9.12.0` (`4595f5255b4633c6bedbb43c44d132055a1bae57`), bumps version metadata to `10.0.0` (`package.json`, `public/sw.js` `astinus-shell-v10-0-0`, `system-health.mjs`), wires `V10-D2` `localOnly`/`ollamaConfigured` UI readiness, and extends A8 browser smoke on the combined disposable server (Chromium + WebKit). Full GitHub Actions CI (`#163`) verifies exact candidate regression, security audit, performance, semantic retrieval, and cross-browser A8 flows. Ubuntu host observation, live Movia verification, and physical hardware checks remain host-side operational checks outside CI fixtures. Earlier assignments and candidate evidence below are historical.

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

## 9.11.0 · C15–C19

Ten new synthetic checks in test/v10-owner-day.test.mjs cover owner scope, combined rankings, deadline estimates, stale data, commitment review, durable storage failure, restart, duplicate actions, preferences, notification controls and a simulated Danish button interaction. Check the integrated PR workflows for final counts. [One Ubuntu acceptance pass](v9.11-staging.md) remains outstanding. No live mailbox, provider, hardware, backup restore or deployment result is implied.

## 9.10.0 consolidated candidate

[PR #158 checks](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/158/checks) apply to the 9.10.0 candidate. A local subset of 84 tests passed on Node 24, including six new synthetic checks in test/v10-release-readiness.test.mjs. Earlier branch totals below describe separate commits.

1. With disposable owner data, compare owner web and DM chat with a guild. Verify a guild request cannot retrieve private information or submit model tools. Check dedicated command and voice permissions separately.
2. Interrupt a simulated scheduled delivery after one provider accepts. Restart with the saved state. Confirm the same attempt ID, known channel result and unknown remaining outcomes. Verify no second send, including during the repeated Copenhagen hour. A manual send should have its own ID.
3. Set briefing times to 07:00 and 20:30. A noon digest should show no overlap. A 20:15 digest overlaps the evening only. Disable the schedule and check again.
4. Test Ollama absent, reachable with missing model, installed without generation, successful generation, failed generation and cooldown. Keep network traffic observation separate from these fixtures.
5. Before promotion record the installed version, staged restore, failed activation and rollback. Validate both kiosk profiles, Movia mapping and live provider behavior independently. No production deployment is part of these checks.

## 9.10.0 development candidates · 22 December 2026

| Candidate | Exact head | GitHub Node regression | Browser regression |
| --- | --- | --- | --- |
| C8 #154 | `94beee0b6adfb1e173ac623fff6b00cc3d9337dd` | [1,535 passed, zero skipped](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/51110510486) | Passed |
| C9 #155 | `7565d1d37f577acc28ac06def0acf40716dc9436` | [1,538 passed, zero skipped](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/51111530081) | Passed |

Both branches started at v9.9.0. Their server changes combined cleanly with main at 1fd0005 in a local syntax check. The focused set passed 72/72 on Node 24.24.0 with that combined server and selected dependencies. A simulated Hjem interaction exercised snooze, undo, dismiss and undo. The routing checks used injected responses. Run the full suite on the final merge and [verify on the target host](c8-c9.md) before reporting hardware performance or live readiness.

### C10 · Reviewable reply length

Head `b9cc78366d62278cfb01367c4d05a9ff40427734` from 9.9.1 passed [1,542 Node checks with zero skips and browser regression](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/51113361466). Six new tests include simulated Danish UI actions, rejection, revision conflicts, owner authorization, save rollback and revocation during delayed retrieval.

The combined C8–C10 server passed a local syntax check and 78 focused tests with selected dependencies. A separate simulated provider check on the combined textReply function found the dedicated style instruction only in confirmed owner chat, absent when pending, deleted or scoped to a guild. Run [the staging checklist](c10-reviewed-learning.md) and full regression on the eventual integrated release. No live model or installed server was tested.

## v9.9.0 · 22 December 2026

Exact tag `858a1f61721b6b17d71261a88653136cad563530`. Tagged files passed 61 checks from 15 test files on Node 24.24.0 locally. The GitHub connector returned no workflow runs on this exact SHA at review time. Prior candidate totals are separate evidence. No live host, hardware, provider or private mailbox was tested.

```bash
cd jarvis-starter
node --test test/a[1-5]-*-ui.test.mjs test/v10-{delivery-windows,mail-preview,meal-review,ollama-recovery,private-work,proactive-insights,restore-rehearsal,owner-review,transport,boundaries}.test.mjs
```

- With 07:00 and 20:30 scheduled briefings and a 12:00 digest, scheduleOverlap returned no overlap. classifyDeliveryRow flagged morning. With a 20:15 digest the server returned evening and the client flagged morning. Both checks called the tagged helpers directly.
- A simulated reachable Ollama server with no installed model returned modelInstalled false and lastSuccessAt null. The settings view currently uses configured and reachable alone to show readiness. This is a source review of rendering logic.

See [next release checks](after-9.9.md).

## Earlier candidate evidence

Run from jarvis-starter with Node 22.6 or newer.

`node --test test/v10-*.test.mjs test/v9.6-scheduled-briefings-presence.test.mjs test/v9.2-cross-module-intelligence.test.mjs test/v9.1-track2-briefing.test.mjs`

On 18 December 2026 the combined #130 candidate passed 1,452 Node tests with zero skipped and all five workflows. [Candidate run](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/50267336017). This evidence ends at #130.

For [#131](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/131/checks), run `node --test test/v10-transport.test.mjs`. Six synthetic cases passed locally. Both display sizes parsed as YAML. The chat transport suite separately exercises the raw OpenAI request guard. The [62644bd unit job](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/50269933760/job/155049413587) passed 1,459 tests with none skipped. Its browser job exposed a timing issue when an earlier briefing was already visible. The revised check waits for the current send, refresh and unread state before marking the message read. Use the linked PR checks for the final candidate result.

| Finding | Evidence | Pending |
|---|---|---|
| SEC-01 | v10-boundaries tests both message routes, missing Ollama and history | Cloud egress capture, voice device |
| SEC-01 | #131 blocks cloud dispatch, tests queued transcription, local web routing, redirects and status redaction | Isolated traffic capture, existing sessions and real local transcription |
| SEC-02 | #131 tests generated TLS settings, invalid origins, forwarded hosts and rejected overrides | Build both profiles, test CA failure, redirects, cold boot and rotation on hardware |
| REL-06 | #128 schedule revision and inbox, #129 concurrent claims, #130 partial failures and opt-in polling | Simulated staging replay, cross-device state and live LAN |
| SEC-03, REL-04 | v10-reliability covers stale and unavailable data | Live LAN sync |
| REL-01–03 | Summer and winter windows, concurrent ticks, failed storage, restart and channel failures | Timed staging delivery |
| REL-05 | Six review categories and expired items | Cross-device display |
| SEC-04 | Server guard changed | Full endpoint load tests |

No deployment, physical action or real outbound notification is part of these fixtures.

## Provider isolation and delivery recovery

Run `node --test test/v10-push-recovery.test.mjs` for the five synthetic push cases. The tests exercise encrypted sends with a simulated provider, a bounded delay, disabled recovery, uncertain and partial outcomes, cancellation and subscription renewal. All five passed locally.

Run `node --test --test-name-pattern="local-only server" test/v5-server.test.mjs` for the isolated process. The [initial isolated test](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/50271682112/job/155055383156) recorded two local answers and one local failure, with zero cloud fallback attempts and both cloud voice routes refused. The same run flagged the fixture setup, so the local-only flag now comes from the shared synthetic environment helper. See [PR checks](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/132/checks) for the combined result. This check covers Node fetch and TCP in a disposable server process. Independent packet capture, real provider responses, hardware and staging recovery remain open.

## M3 and M6

[Candidate checks for #134](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/134/checks) cover the following cases.

| Check | Evidence sought |
|---|---|
| test/v10-owner-review.test.mjs | Race two channels against a mock calendar and observe one write after the durable claim. Verify expiry, read independence, no duplicate reminder after failed storage or restart, and stale command rejection. |
| test/v5-server.test.mjs | Owner authentication, shared web and command identifiers, cross-channel completion, stale revision refusal and history after server restart. |
| scripts/gui-visual-smoke.mjs | Open the inbox, create a future local case, snooze it and dismiss it using Chromium and WebKit across the viewport matrix. |

Live Discord, actual calendar writes, production activation and long-running staging checks are outside these tests.

## P0 · Movia single-stop departures · 18 December 2026

[Setup and smoke test](movia.md). Implemented the opt-in dataset 242 cache, dataset 788 replay adapter and shared bus/train kiosk tile. Nine local Node tests passed including five Python replay cases. **Live acceptance open** — validate a current national ZIP, physical quay and service calendar, authorized AMQP delivery, dated call mapping, cancellation and reconnection on staging. Keep live disabled until a real Movia prediction matches. No deployment or firmware change.

### P0.1 · Movia owner settings

[Web setup](movia.md#web-setup-recommended) covers encrypted credentials, subscription test, ZIP import and stop search, kiosk preview and activation after a fresh mapped broker prediction. Run `node --test test/movia*.test.mjs test/v78-esp32-kiosk.test.mjs` and the GUI visual smoke suite. Local fixture checks passed. Live validation and hardware acceptance remain open. No deployment or firmware change.

## v9.8.0 candidate · 19 December 2026

[Candidate runbook](../releases/v9.8.0-candidate.md). Guided Movia call selection, per-row verification, opt-in Python provisioning, Python-capable staging and read-only deployment checks. The local rehearsal used simulated Git, Docker and health responses with temporary state. Host acceptance, live mapping, backup restore and actual rollback remain open. No tag, deployment or device change.

## C2 · Local-only work · 22 December 2026

Run `node --test test/v10-private-work.test.mjs test/v5-chat-errors.test.mjs test/v10-transport.test.mjs test/v10-boundaries.test.mjs` from jarvis-starter. All 26 targeted tests passed locally. Synthetic tests cover a local document outage, private Discord failure, guild isolation, queued chat, scheduled topic research and delayed agent/media approval. Local-only skips online topic research, even for forced refreshes. Privacy changes apply at dispatch boundaries and do not recall requests already sent. Discord still transports messages. Independent network observation and host acceptance remain open. No live credentials or deployment.
