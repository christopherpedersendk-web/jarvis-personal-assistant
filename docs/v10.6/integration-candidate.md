# ASTINUS 10.6.0 — C32/C33 integrated release candidate (draft, CI pending)
30 December 2026. Main baseline 5f8a3d5c2fe3de22526ea94ec12a9c6815e4b0b3
(app v10.5.1). Components #196 76529f08ed4fe869b34f3a18dae489753f95db46
and #197 a7cb2cf2dad585b4c62b5216a3456e8c5c5f1d2a. Prior combined preview
9a6fc21a8d689a8e0f704751f20bd96975a5f01d included the initial UI head
7114cac; its tree and prior evidence are historical. The new integration
retains both component histories plus three narrow C32 defensive fixes,
the real-route browser smoke and release metadata. Main remains unchanged.

## Current review and evidence
- #196: 11/11 hosted checks on 76529f0 (verified). #197 reports fixture
  Chromium/WebKit 8/8 at 320/390/1024/1280 px on its earlier head; latest
  component hosted checks queued at review. Component evidence is not
  the combined candidate evidence.
- Initial 401 and single-flight defects documented in [PR #197](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/197#issuecomment-8227411845).
  Antigravity fixes in a7cb2cf confirmed independently: 63/63 focused Node
  and 2/2 real HTTP passed on unmodified corrected component sources.
- C32 integration recheck exposed three residual cases with new synthetic
  failing tests: a second card expiring while first expiry refresh remains
  pending, HTTP 503 hiding unknown stop state, and an unauthenticated API
  401 returned after a new login. Fixed only in the integration branch:
  schedule remaining expiries while pending, clear unavailable focus and
  report unknown count/stop for non-401 failures, guard unauthorized
  callback by exact request token including empty token. All seven Start
  unit regressions now pass. Antigravity is informed for future UI work.
- Final local focused regression 73/73 Node (including UI, kiosk, release
  and deployment tests) and 2/2 real route HTTP PASS; package validation
  `check-release-version.mjs v10.6.0` PASS. Schema remains v:1, readable
  from schema 0; cache changed to astinus-shell-v10-6-0. Main/tag v10.5.1
  verified; v10.6.0 tag not present. No publication or deployment.
- C32 real-browser smoke uses actual disposable local server and synthetic
  task, auth, one Start GET per opening, no-store, approval count, same
  draft across navigation, stop readback, overflow and no auto-write
  at four widths and two engines. Prior local browser launch failed
  (binary absent); actual backend task projection succeeded. Require
  exact hosted pinned run, no claim of real browser acceptance yet.
- [Whole-app UX matrix](whole-app-ux.md) covers all existing web views.
  Component browser evidence shows fixture/layout, not all mutable
  workflows verified against real integrations. Physical iPhone separate.

## Final release gate (pending; not authorized to merge)
- [x] Corrected backend/frontend combined; originals preserved.
- [x] Targeted integration regressions fixed and passing.
- [x] Version/cache and schema compatibility metadata checked.
- [ ] Full local/hosted regression and exact candidate CI (all jobs),
      including actual local route browser smoke Chromium/WebKit.
- [ ] Review complete behavioral evidence by view, not only no overflow;
      verify real-route links, drafts, expiry, auth, permissions and no
      accidental action. Record explicit owner-scoped exceptions if needed.
- [ ] Confirm latest main/tag status and no unrelated PR before publication.
- [ ] Physical iPhone, ESP32, Sonos/Hue, Movia and local host staging/
      backup/rollback remain distinct. Firmware PR #194 and local Codex
      work excluded. No new scopes, migration, flash, deployment, merge,
      tag or publication without separate Christopher approval.

## Combined candidate amendment — 30 December 2026
This draft now also stages the backend timezone correction [#200](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/200) (`c0d03545bd208267222b17484d7e79f8813386db`) and the exact independently buildable firmware sources/tests from [#194](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/194) / [#199](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/199) (`c8a9cf0987004783eee85a9da05dccf02be91d3d`). The previous app integration commit `05da52456e309e9d44137cc85801c6f163ba7120` and its checklist above are historical evidence. The component branches remain unchanged. Version stays **10.6.0**; the dynamic firmware protocol/user-agent stays 10.5.1-dynamic. No change to production, main, device scopes or deployment. Firmware sources are staged for review only; existing legacy export remains unchanged and cannot advertise dynamic support. No release of those sources as accepted hardware until physical gating is complete, or remove/defer firmware scope explicitly.

### Evidence and unresolved issues
- Previous exact app head: 4/5 hosted workflows passed, GUI workflow failed in browser-regression at `scripts/gui-visual-smoke.mjs:1609` (Pulse hidden after login, new Start is default; [job](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/actions/runs/52795233035/job/163419822712)). Actual C32 route smoke passed 8/8 engine/viewport cases. Antigravity handoff [#197](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/197#issuecomment-8229090784); verify actual I dag/Pulse navigation and adjust old fixture route assumptions, without skipping behavioral checks.
- Timezone: reproduced UTC header 16:45 vs Danish 17:45; explicit Copenhagen civil time for header/weather/calendar/date/night schedule, unchanged UTC machine timestamp. 45/45 earlier targeted executions passed across three host TZs.
- On the exact previous app tree + exact #200 file blobs: version script pass, 38/38 targeted app regressions pass (Start, kiosk, Home/Sonos, KUX-01–06); combined with exact #199 firmware source/test blobs, 7/7 tests including C++ against projected backend snapshots passed in UTC. Not hardware or real browser acceptance.
- Exact #199 firmware workflow passed on both 480×320 and 480×480; CI binaries synthetic and NOT flashable with real credentials. Build locally with ESPHome 2026.12.3, the user's `secrets.yaml`, public `ubuntu-ca.pem`, board-specific configuration and backup. Existing 480×320 user calibration is preserved, bottom nav 10px inset and 40px targets. Firmware build path `jarvis-starter/deploy/esp32/astinus-discovery-480x320.yaml`.
- At preparation main still `5f8a3d5c2fe3de22526ea94ec12a9c6815e4b0b3` / tag v10.5.1 identical; v10.6.0 tag lookup not found. Open related drafts #194 #196 #197 #199 #200 and this #198; other open PRs require separate triage; no publication.

### Updated release decision checklist (supersedes prior pending gate above)
- [x] Stage exact timezone and firmware candidate sources with app, no version or scope expansion beyond approved 10.6.0.
- [x] Focused cross-contract tests and version metadata checked locally.
- [ ] Antigravity corrects full browser regression and provides exact revised head; rerun all exact combined CI, including firmware compile. Do not waive failed GUI check solely because real Start smoke passed.
- [ ] Codex checks dynamic export/capability detection KUX-06: current legacy export kept; no false capability claims. Either implement/test dynamic export + User-Agent capability handling, or document explicit owner-approved legacy-export limitation with manual firmware procedure.
- [ ] Local hardware acceptance separately: 480×320 bottom row and hitboxes, clock after updated backend, 6 tiles, 4 Home rows, Sonos/Hue genuine readback / safety, invalid TLS and stale/disconnect recovery. 480×480 GT911/PWM distinct and not verified physically; no claim it is accepted. Movia and local host staging/backup/rollback remain separate. Use only already-approved physical actions.
- [ ] Verify latest main, tag/release metadata, other open PRs and exact CI immediately before release decision. No merge, tag/release publication, production deploy, new scopes or firmware flashing by agent without separate specific owner approval.
