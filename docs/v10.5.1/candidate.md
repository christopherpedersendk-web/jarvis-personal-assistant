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
  Actual ESPHome 2026.12.3 configuration of both exact b157a8c profiles failed
  with exit 2: invalid LVGL pad_hor and invalid GUITION_4848S040 model;
  scratch retest after those corrections also exposed invalid pad_column/row.
  No compile or physical acceptance. Firmware PR review must correct reminder tile contract (approvals_badge,
  deadlines, next_event) and prevent stale actions after any response until a
  fresh snapshot is applied. No flashing or scope grant.

## Checklist
- [x] Separate component CI (not combined evidence).
- [x] Integration without conflicts, focused 21/21 kiosk Node tests.
- [x] 533 JS/MJS syntax checks and package release validation.
- [x] Full local Node regression: 1,744/1,744, zero failures or skips.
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

## P0 backup and SQLite recovery
The existing encrypted application backup used raw reads of SQLite main files,
which can omit committed WAL transactions. Use SQLite read-only VACUUM INTO
with a short busy timeout and quick_check for all three databases (conversation,
document vault and high-churn). Add only document blobs referenced by the
snapshot's document table, with safe names, size checks and bounded reads;
missing/changed/oversized data must fail backup rather than produce a successful
partial archive. No raw WAL/SHM copied. Temporary snapshot files live in a
private directory and are removed in finally. Encrypted payload v2 remains
inside the existing v1 encrypted envelope; legacy backups remain readable but
verification labels them legacy-unverified-wal. Older app versions cannot read
the new added file entries: preserve a v10.5.0 pre-upgrade backup for rollback.
The bounded application backup is not a full host backup and does not guarantee
a single cross-database transaction; root/deployment backup remains separate.

Restore into clean target or cleanly stopped service, refuses SQLite sidecars,
preserves prior inodes until all replacements are staged, denies unsafe
document paths and symlink destinations. 25 MiB per file / 100 MiB aggregate:
failure instead of incomplete backup. Verify with a genuine live WAL fixture
and restored document contents, missing blob and stale-WAL rejection, plus the
existing restore rollback tests. No production DB was opened or migrated. Targeted backup/restore 11/11,
full regression 1,744/1,744. The earlier c2b60fe candidate passed all five
hosted workflows, but the backup fix requires a fresh exact-head run.
