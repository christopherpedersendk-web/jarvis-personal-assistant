# v11 joint development integration — 31 December 2026

**Not a release candidate or deployment authorization.** Main and lightweight
v10.6.3 tag both point to 23055646836330a4ac5d220630418019410ca898;
no v11.0.0 tag found. Keep package version 10.6.3, schema 1/readable from 0.
Do not merge the stacked component PRs separately.

Inputs: #207 6bce45a877d22295c4dedb8b158986d2b92aaf81 foundation;
#211 c6f4d769ad8763734e35c9fd266cb1b040b056c6 frontend (increment on ded59bc);
#209 c18524a54dee43a05ab6b880b1c020705b651b10 private Pulse;
#210 35da48a9cd20cf3b0361d91409db6f0b8c55330b routing;
#212 f31da00ee3e13596f9301c4c3230b79d50e132b0 public sources.
Combined without conflicts using patches, plus current C32-K pilot and
expanded monitoring changes (both separately disabled by default).
No main change or new scopes.

## Evidence
- 69/69 targeted integration, privacy, action, Pulse, local routing and UI
  tests; original A12-W static privacy regression now passes unchanged.
- 34/34 routing/tool tests including 60/60 grocery benchmark cases (not
  independent blinded cross-domain LLM evaluation, nor live providers).
- 7/7 disposable owner HTTP regressions (C30-W, C31, Pulse, home and Start).
- Syntax lint: 546 JS/MJS files.
- Actual one-shot source probe: Cloudflare 50, Denmark 2, Norway 11,
  Iceland 0 relevant; see professional-live-contract.md.
- Previous integration head 66e80ca: all 6/6 exact-commit GitHub workflows passed.
- New frontend patch: 20/20 targeted tests including three new real-contract
  regressions (actual API projection, Start leave, phone consent/HTTPS).
  Two additional diagnostic checks failed; see open gate below.
- Exact CI on the updated head still required; no host or device evidence.

## Open release gates
- CONTRACT-05/06 prior all-clear and Start leave defects corrected on c6f4d76;
  actual backend -> DOM regressions now pass. New diagnostic: Start actual
  Nordic observation time and phone grant expiry display [object Object]
  because formatCopenhagenInstant returns {ms,text}; phone grant incorrectly
  references approved_not_executed before decision. Antigravity handoff
  #211 comment 8255030489. Both diagnostics fail on this head.
- C32-K: phone form and consent/HTTPS gating pass fixture tests; device-side
  start/read/decision/cancel screens and authenticated device HTTPS path are
  not implemented. Pilot remains off. Physical device and owner opt-in,
  exact receipt and cancellation still required. Phone-only fallback.
- Codex/owner: live installed Pulse seven-day evaluation, owner review
  of false positives, no automated delivery; broader cross-domain blinded
  agent benchmark; Finland and remaining source coverage, actual provider
  capability/readiness. No broad coverage/all-clear claims.
- Owner + Antigravity: physical ESP32 touch corners, wake protection, relock,
  Wi-Fi/reconnect, Hue on/off (not configured at last owner report), Sonos
  metadata and play/pause, exact state readback, owner-review cancellation
  and no private data on shared display, actual Movia stop/date.
- Owner + Codex: host backup/restore and rollback rehearsal. Exact merged
  tree CI and release metadata checks before release decision.
- [ ] New exact-commit CI, [ ] all blockers closed, [ ] host staging/live
  evidence, [ ] explicit owner release approval. No merge, tag/release,
  production deployment, scopes or firmware flash without specific consent.
