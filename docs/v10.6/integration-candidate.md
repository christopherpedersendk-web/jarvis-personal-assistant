# ASTINUS 10.6 — C32/C33 integration preview (BLOCKED; no release approval)
30 December 2026. Main baseline 5f8a3d5c2fe3de22526ea94ec12a9c6815e4b0b3
(v10.5.1). Combine #196 (76529f08ed4fe869b34f3a18dae489753f95db46)
and #197 (7114cac46563c3c398cd68d203f4675627777fe5). Their disjoint files
assemble without conflict; exact combined tree before integration test/docs
is c2f4c6c74b81ae25605e0ec62ec97e8504dbeeb1, verified locally against
GitHub tree assembled from component blobs. Preserve both parent commits.
Firmware #194 and local owner-authorized device testing remain separate.
No migration, scope changes, main mutation, version/cache bump, release,
flash or production deployment in this integration preview.

## Component and review evidence
- #196: 11/11 hosted checks on 76529f0 (reported and verified).
- #197: Antigravity reports frontend fixture Chromium/WebKit 8/8 at
  320/390/1024/1280 px. Standalone hosted checks were queued at review.
  Component checks are not integrated evidence. See [coverage matrix](whole-app-ux.md).
- Local combined focused tests: 43/43 Node projection, GUI/navigation,
  accessibility and kiosk checks + 2/2 actual HTTP checks passed.
  The full suite and pinned browser environment remain pending.
- C32 independent review: reproduced two failing synthetic VM tests on the
  actual frontend module using the existing harness. A late prior-generation
  request unlocks newer request (3 GETs rather than 2); HTTP 401 on Start
  does not invoke shared unauthorized handler (0 rather than 1). Both
  documented on [Antigravity PR #197](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/197#issuecomment-8227411845).
  Antigravity owns UI corrections; no backend API change needed for these.
  Require also synchronous hiding of expired cards and clear unavailable
  stop/count states on network failure; no stale data advertised as current.
- C32 real-browser integration smoke added, using an actual disposable
  local server, synthetic task creation, auth, one Start GET per opening,
  no-store, approval count, same draft across navigation, stop readback,
  overflow and no auto-write checks at all four widths on both engines.
  Local attempt reached the real backend and verified task projection but
  Chromium launch failed (browser binary absent); exact browser checks must
  run in the hosted pinned Playwright environment. Do not equate this with
  physical mobile/browser or provider verification.

## Release gate (not ready)
- [x] Exact source combination with no conflicts; unrelated PRs excluded.
- [ ] Antigravity fixes 401/late request and verifies expiry/offline.
- [ ] Confirm latest component heads and assemble a fresh candidate including fixes.
- [ ] Exact combined node regressions and all hosted jobs green; real local
      route integration on Chromium and WebKit across widths.
- [ ] Whole-app UX acceptance matrix per row (working flows and not only
      overflow), source/deep links, keyboard, touch, scroll, draft, logout,
      same features on mobile/desktop. Actual iPhone remains separate.
- [ ] Check package/cache/version, compatibility and update metadata on final
      10.6.0 candidate, not on this pre-release integration.
- [ ] Physical ESP32/Sonos/Hue/Movia acceptance and local host staging/
      backup/rollback separately recorded, no false claim of live acceptance.
- [ ] Christopher's separate approval before merge/tag/release/deployment.
