# ASTINUS v11 — foundation integration and acceptance register

31 December 2026. **Draft development integration, not a release candidate.**
Base: main and tag v10.6.3, `23055646836330a4ac5d220630418019410ca898`.
The historical release/v11.0.0 branch still points to `dc23125`; do not
use it as a base. Keep version 10.6.3 and schema 1 (readable from 0) during
this review. No feature activation, scope expansion, release or deployment.

## Components and verification

- [#204](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/204)
  `2b59970d648fb8739e0ebd5f1d388970c44104d7`: deployment recovery, 5/5 component workflows passed.
- [#205](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/205)
  `67d6fc52954af6657c82be6f45dd3dadc7c23edf`: corrected Pulse and Agent Hub,
  4/5 component workflows passed (OpenClaw audit failed before dependency fix).
  Both new Pulse regressions passed independently.
- [#206](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/206)
  `11b99643e9d76bd33f83885c46e50a91e309ec49`: runtime security, 6/6 component workflows passed,
  including installed OpenClaw policy and public research, and Discord voice checks.
  Owner's actual providers remain distinct.
- Three disjoint component patches applied on the exact base without conflicts;
  preserve exact component file contents, including two trailing blank lines in #205.
  Combined local disposable run: 37/37 Node tests (v11 frontend and action history,
  Start, kiosk UX, firmware contract and WAL restore), 9/9 Python deployment tests.
  No physical devices, production data or live deployment were used.
- #166, #167 and #197 are ancestors of main. #199 and #200 changed files are
  byte-identical to main; #194 is included with #199's subsequent footer fix.
  Do not reapply those stale open PRs.
- Backup issue #193: `eab90fe` already on main corrects SQLite WAL snapshot,
  high-churn coverage and referenced document bytes. Combined fixture restore
  passed; actual host backup, restore and rollback still need rehearsal.

## Milestone gates (see [agent roadmap](agent-roadmap.md))

| Milestone | Evidence and remaining work | Owner |
| --- | --- | --- |
| C27/C28 / A9/A10 receipts and persona | Implemented on main; actual owner Discord/calendar end-to-end unknown/write recovery and matching receipt still to verify. | Codex + owner |
| C29/A11 memory and capability | Reviewed routines, capability state and selected providers present; complete inventory, consent/revocation and per-provider live readiness evidence not demonstrated. | Codex |
| C31/A13 local routing and tools | Narrow read routes and private boundaries implemented; formal blinded 60-case Danish/English baseline and 95% first permitted action target not evidenced; no silent cloud fallback. | Codex |
| C30/A12 Pulse (product step 2) | Private preview, priority, reasons, decisions, expiry and quiet hours implemented; seven-day private real-world evaluation, no duplicate/stale notices and owner opt-in before delivery. No outbound delivery enabled by this draft. | Codex + owner |
| C32/A14 workflow preview and agent activity (product step 5) | Read-only tasks and exact C28 receipts, filters and truthful unknown progress in #205; real task progression and cross-channel receipt, stop/restart and provider reconciliation acceptance outstanding. No fabricated tool progress. | Codex + Antigravity |
| C33/A15 household workflows | Opt-in price/departure/follow-up notification pilot, shared budget and cross-channel deduplication not accepted; keep outbound off. Confirm Movia actual stop/date and current evidence. | Codex + owner |
| C30-W/A12-W private monitoring | Private watchlist, audit and topic UI and synthetic briefing tests available; live feed coverage, company/incident relevance, Nordic assurance and seven-day preview review not confirmed; no shared client data or unsolicited alert. | Codex + owner |
| C32-K/C33-K / A14-K/A15-K touchscreen | Sonos play/pause, touch, bottom navigation and reconnect owner-reported working. Metadata fixed per owner; exact installed SHA and physical clock/readback not independently verified. Hue absent from HA. Approval badge remains read-only; short-lived owner verification, exact receipt and safe reminder acknowledgement still outstanding. 480x480 physical acceptance separate. | Codex + Antigravity + owner |
| C34/A16 release | One exact-commit combined CI incl. browser, provider policy, regression, cost/latency and recovery; version/cache/tag alignment and staging before release decision. | Codex + Antigravity + owner |

## Decision checklist

- [x] Latest main/tag and old branch verified; component changes staged without
  changing main or applying stale PRs.
- [x] Full component CI evidence collected and targeted combined local tests passed.
- [ ] Exact integration CI green (never infer from separate component checks).
- [ ] Complete missing P0 roadmap acceptance or record Christopher's explicit
  scope decision. C33 opt-in notifications, live feeds and interactive kiosk
  approvals must not be presented as complete if deferred.
- [ ] Confirm real local agent health/fingerprint after approved worker install;
  merging the worker code alone would not update the external installed worker.
- [ ] Verify actual owner host restore/rollback, browser/device and provider
  acceptance independently from synthetic tests.
- [ ] Only after scope decision, prepare final version 11.0.0 metadata,
  cache namespace and exact release-candidate CI; recheck current main and refs.
- [ ] Separate explicit approval required for merge, tag/release publication,
  deployment, firmware flash or new scopes.
