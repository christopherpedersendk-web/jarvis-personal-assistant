# ASTINUS 10.3 · private professional briefing

29 December 2026 · [Combined 10.2 candidate #178](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/178) · [Watchlist milestone #172](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/172)

**Outcome** — Open the private watchlist and see what changed for the owner's clients and what changed in Nordic audit and assurance. Each item must explain why it matters, when the evidence was checked and what remains uncertain.

## Start together

1. Read this plan and [the contract](contract.md) from `codex/v10.3-plan`. Both models use [the same synthetic fixture](example.json). Read only your own prompt, [ChatGPT](chatgpt.md) or [Antigravity](antigravity.md).
2. Inspect #176, #177, #178 and both 10.3 development PRs on start and resume. #178 already includes #176 and #177. Never reapply them. The 10.2 candidate is `67ed54d66c1f3a1cecd5aeab1ff9a41eb329e010`. Its five workflows passed. It is still a draft. No release or deployment is authorized by this plan.
3. Before 10.2 lands, branch both worktrees from that exact candidate and target `codex/v10.2-integration` in **draft** PRs for comparison only. Never merge 10.3 work into the release candidate. If main contains the candidate or its verified release equivalent, coordinate the same main SHA for both worktrees and target main instead. If #178 changes, ChatGPT checks the delta once and records the new common base. Preserve local changes, existing branches and history.
4. Only ChatGPT changes the API and fixture on this planning branch. Additive fields are allowed. Coordinate incompatible changes before editing either consumer. Fixture data stays in tests. No development branch should require this planning branch at runtime.

## Sequence and ownership

| Gate | ChatGPT · backend | Antigravity · interface | Pass condition |
|---|---|---|---|
| 0 · first | Verify storage, owner authentication and leakage boundaries. Implement read-only v1 using replayed evidence. | Build the private view with intercepted responses. | One fixture, two independent sections and no network request until opened. |
| 1 · in parallel | C30-W source cache, incident lifecycle, local matching, coverage and separate Nordic feed budget. | A12-W Danish briefing, evidence, client relevance, source status and mobile access. | Fresh, partial, missing, corrected and resolved states are distinguishable. |
| 2 · integration | Combine the exact reviewed heads in a disposable worktree. Run backend and privacy checks. | Run Chromium and WebKit against that server, with synthetic records. | No client data reaches shared outputs. Both sections work on the same build. |
| 3 · decision | Report remaining coverage gaps, evidence and release recommendation. | Submit visual evidence and accessibility findings. | Owner reviews before release, external monitoring or delivery. |

Keep 10.3 focused on a **read-only owner preview**. Defer bulk onboarding, chat writes, alert delivery, follow-up actions and kiosk controls. Existing Pulse, shopping and transport behavior stay intact. Future C33-W/A15-W can add delivery after the privacy and coverage gates pass.

## Token and test discipline

ChatGPT owns server and cross-channel tests. Antigravity owns UI, accessibility and browser tests. Use changed-file tests locally. Let required CI run. Reuse passing evidence for unchanged heads. Run the combined full suite once per final candidate. Do not copy logs or entire files into chat.

Use five lines in each PR handoff.

1. Segment, state, base and head.
2. Changed files and contract version.
3. Tests, evidence and skipped cases.
4. Dependencies, safety gaps and blockers.
5. Next owner and action.
