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
