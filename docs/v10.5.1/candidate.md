# ASTINUS 10.5.1 · integrated application candidate

Owner approved the direction and requested P0 correction and release on
30 December 2026. [Shared decision](../decisions/2026-12-30-design-data-kiosk.md).
Baseline main/tag v10.5.0: 3227635ec24cfe68e84d7b9eb0717e9d8dcd9706.

## Integration scope
- #191 backend: 83c712ebcb2b4c8b9cd121864aec1df3cf07a8ee, five workflows green.
- #192 UI: 99bf7202bc146891c0ef086600ec12604ed17823, five workflows green.
- KUX-04 integration fix: reject page/index or cross-type fallback; unknown
  device scopes fail closed; edited field target/config no longer borrows saved
  field data. Projection tests cover page/type and missing scope.
- Package 10.5.1, shell cache 10-5-1, existing schema v:1, no migration.
- #194 dynamic ESP32 firmware at b157a8c is a separate **uncompiled** candidate,
  not included in this application candidate. Preserve legacy firmware/export.
  KUX-06 web compatibility disclosure is included; physical dynamic renderer
  is **not accepted**. Do not select or advertise it as installed. Both profiles
  require ESPHome config + compile, real touch/TLS/recovery and selected-device
  live checks; dynamic web exporter/capability tracking remains a follow-up.
  Firmware PR review must correct reminder tile contract (approvals_badge,
  deadlines, next_event) and prevent stale actions after any response until a
  fresh snapshot is applied. No flashing or scope grant.

## Checklist
- [x] Separate component CI (not combined evidence).
- [x] Integration without conflicts, focused 21/21 Node tests.
- [x] 532 JS/MJS syntax checks and package release validation.
- [x] Full local Node regression: 1,743/1,743, zero failures or skips.
- [ ] Exact integrated head CI green (include real-route/browser fixture,
      OpenClaw contract, runtime audit).
- [ ] Verify current main, tag availability, no unrelated PR, exact head tree,
      release metadata, and prior release compatibility before publishing.
- [ ] Physical acceptance: real iPhone; ESP32 firmware compile/flash separately;
      actual running LAN agent capability and one owner-authorized Sonos/Hue
      action with readback (not accepted-only); Movia live with authorized
      current feeds and matching stop. Root receipt helper separate manual
      review, no privileges modified. No owner-approved scope expansion.
- [ ] Production backup, staging and rollback verification; deployment is not
      authorized by release approval.

Release the combined app only when application CI is verified and the pending
physical/firmware boundary is explicitly accepted; do not claim firmware P0
closed. No tag or release based on component CI alone.
