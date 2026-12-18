# ASTINUS v10 development

Updated 18 December 2026. Package baseline v9.6.0. Follow the [release roadmap](release-plan.md), [acceptance register](acceptance-register.md), [architecture](architecture.md) and [security findings](security-findings.md).

## Delivered in the repository

| Change | Evidence | Rollout status |
|---|---|---|
| Optional Ubuntu HTTPS and mDNS display profile | #126 | Portable profile awaits device acceptance |
| Private text routing, request limits, daily delivery claims and shared counts | #127 | Timed staging and full network isolation checks open |
| Danish inbox, filters, read actions, schedule editing and delivery history | #128 | Browser automation passed |
| Transactional Home Assistant approvals, price and reminder deduplication | #129 | Simulated devices only |
| Partial LAN outage reporting and opt-in aggregate presence | #130 | Synthetic LAN only |
| Verified HTTPS exports, local-only model and audio controls | #131 | See the acceptance register for remaining checks |

## Current increment

- **M1** adds an isolated server test for local chat, streaming, local model failure and cloud voice refusal. The test records outbound fetch and TCP attempts in the disposable process.
- **M2** adds opt-in Web Push recovery for briefings, Danish recovery advice in delivery history and protection for renewed subscriptions. See [recovery settings](architecture.md#briefing-recovery).

## Remaining work in priority order

| Priority | Milestone | Next outcome and completion check |
|---|---|---|
| P0 | M0 recovery | Identify the installed build and prove backup restoration on staging before rollout. |
| P0 | M1 privacy | Repeat network checks outside the Node process on isolated staging during local chat, Discord, documents, voice and background work. Verify no cloud model requests, including on failure. |
| P0 | M1 kiosk | Build both generated profiles with a test CA. Reject invalid certificates and redirects. Migrate one display, rotate its old token and verify cold boot, refresh and outage recovery. |
| P1 | M2 reliability | Extend recovery advice to other integrations. Require a confirmed rejection before considering any Discord retry. Reconcile digest and briefing schedules. Verify restart and daylight saving transitions. |
| P1 | M3 decisions | Unify decision IDs, expiry and receipts across Discord and web. Prove simultaneous reviews execute once and read status stays independent. |
| P1 | M11–14 operations | Rehearse approval through activation, health check, failed update and rollback on staging. Record the running build and last successful restore. |
| P1 | M6–10 assistant features | Start with opt-in commitment follow-up. Prove one reminder per deadline across channels, including snooze and dismissal. Inventory, transport, local routing and controlled planning follow. |
| P2 | M4–5 navigation | Extract domains, preserve deep links and simplify settings. Test keyboard access and small-screen navigation. |
| P2 | M11–14 acceptance | Complete comparison, deployment evidence and release review. |

Keep external actions owner-controlled. A passing build alone does not establish hardware or production readiness.
