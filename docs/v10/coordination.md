# ASTINUS v10.0.0 coordination

24 December 2026 · **Development open. Release on hold.** [ChatGPT brief](chatgpt-v10.md) · [Antigravity brief](antigravity-v10.md) · [Open work](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pulls)

The released [v9.12.0](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/tree/v9.12.0) and main both pointed to `4595f5255b4633c6bedbb43c44d132055a1bae57` at setup. [#162](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/162) includes C15–C23 and the staging observer from #161. Package 9.12.0, schema 1, readable from 0. No deployment or staging result follows from a tag. Older work queues below the links in the roadmaps are historical.

## Working agreement

The goal is reliable completion of everyday requests across Danish web chat and Discord with explicit owner decisions, safe local operation and recoverable updates. Finish the existing v10 gates first. Defer unrelated integrations. The following assignments replace older branch instructions for this cycle.

| Owner | Existing branch | Target | Exclusive changes |
| --- | --- | --- | --- |
| ChatGPT / Codex | `codex/v10-reliability` | `release/v10.0.0` | Server, routes, tool definitions and dispatch, permissions, Discord, storage, local provider controls, backend tests and staging scripts |
| Antigravity | `antigravity/v10-experience` | `release/v10.0.0` | jarvis-starter/persona.md, public UI except sw.js, browser tests and synthetic UI fixtures |
| ChatGPT as coordinator | `release/v10.0.0` | main, draft | Shared roadmap, acceptance register, release notes, package version, system-health fallback, public/sw.js and release assembly |

Use separate worktrees. Both work branches start at the same coordination commit. Preserve existing work. No direct pushes to main, force pushes, shared branch edits or duplicate PRs. Keep each workstream in one PR. Shared files outside these assignments, workflow changes and schema changes require an agreed owner before editing. The coordinator owns any approved changes to the common API. Runtime tool policy always takes precedence over persona text.

## Work and definition of done

| ID | Owner | Deliverable and check |
| --- | --- | --- |
| C24 | ChatGPT | Trace tool registration through actual web and Discord dispatch. Test owner DM, shared channel, denied, stopped and local-only cases. Cover duplicate and expired decisions, read versus approve, and approval versus execution. Repair confirmed server gaps. |
| A6 | Antigravity | Compare persona and visible chat capabilities with tool definitions and actual behavior. Document every discrepancy in the PR. Demonstrate representative read, draft, pending approval, denial and unavailable flows in Danish without exposing private data. |
| C25 | ChatGPT | Test local-only behavior under failed Ollama, queued work and restart. Verify a saved research response resumes once and an unknown paid outcome cannot be replayed. Test isolated restore failures, safe cleanup and evidence invalidation. |
| A7 | Antigravity | Verify owner decision history, stale and duplicate actions, plan review, failed local AI, recovery states and logout on phone and desktop. Fix confirmed issues. Check bus and train coexistence, cancelled and stale cases in preview with fixtures. Preserve ESP32 payload compatibility. |
| C26 | ChatGPT | Reconcile both heads, errors and remaining host checks. Prepare release notes, rollback instructions and one immutable candidate for owner review after integration approval. |
| A8 | Antigravity | On the combined build verify each changed UI flow against the real disposable server, including keyboard navigation and a narrow viewport. Attach only sanitized differences and evidence. |

Start C24 and A6 independently. Start C25 and A7 when their own first item is reviewable. A8 depends on the integrated build. C26 preparation can proceed while waiting. No live credentials are needed. A confirmed gap needs a failing example, a focused fix and a passing regression. If a behavior already works, record evidence and avoid rewriting it.

## Synchronization protocol

1. On start and resume fetch origin, read this file from the integration branch, inspect the release draft and both work PRs. Compare base and head SHAs. If main advances, the coordinator assesses the delta before changing the baseline. Never overwrite another session's work.
2. Open a draft work PR at the first coherent commit. Use its body as the live checkpoint. Each session updates only its own PR. Start with READY, then ACTIVE, BLOCKED, REVIEW or VERIFIED. VERIFIED requires evidence for that SHA. The coordinator tracks the combined result in the release draft. No automated agent-to-agent messaging is assumed.
3. For a cross-owner issue, put the same short ID in both handoffs. Include channel, synthetic input, expected and actual output, smallest sanitized request/response, owning file and dependency. Continue independent work. ChatGPT supplies the server contract and test. Antigravity tests the real route after integration and closes the discrepancy in its handoff. A fixture alone cannot close an integration issue.
4. Use this five-line handoff at every stopping point. Read the other PR's latest handoff before resuming.

```text
ID | status | base SHA | head SHA | PR
Changed behavior and files
Focused command | result | evidence link
Blocker or dependency ID | owner | risk
Next action | acceptance still pending
```

## One release cycle

- Run relevant focused tests on each branch. Reuse passing results only for the identical revision and scope. Let required CI run. Avoid manual duplicates. Share failure summaries instead of logs. Never include secrets, real conversations or private backup contents.
- After Christopher authorizes integration, verify exact reviewed heads. Integrate server changes first, then UI, reconcile contracts and run A8. Leave the v9.12.0 tag untouched. Only the coordinator prepares the final 10.0.0 metadata after scope freeze. Do not mark the draft ready while blockers remain.
- Verify the exact intended release revision, including package, cache, health, schema compatibility, dependency audit, full Node regression, browser and performance checks. PR checks can be absent on non-main targets. Require actual evidence. Never transfer green results from 9.12.0. Any new commit requires reassessing the candidate and binding observation to the new SHA.
- With separate staging approval, use the [combined scenarios](v9.12-staging.md) against the actual candidate version. Finish planned rollback drills before the [seven-day observer](staging-evidence.md). Keep evidence outside the checkout. The observer records availability and manual assertions, never authorizes release.
- Record all nine checks against one SHA. ChatGPT coordinates ci, plans and synthetic privacy/recovery tests. Antigravity supplies channels and UI integration evidence. Christopher or an authorized operator verifies installation, independent privacy traffic, host model measurements, vault restore, rollback and enabled integrations. Keep live Movia disabled until authenticated real journey, operating day and stop-call mapping is verified. Record hardware checks separately.
- Hold on an open P0/P1, missing evidence, uncertain external outcome, incompatible restore, missing required CI or failed observation. Escalate with the exact failed check and next safe action. Deployment, release publication, tagging, merging, paid calls, live messaging and firmware flashing each remain outside these development prompts. Return a release recommendation for Christopher's explicit decision.
