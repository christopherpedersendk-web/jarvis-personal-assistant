# ESP32 / LVGL 2 — single-owner development track
2027-01-01. Christopher assigned the whole ESP32/LVGL workstream to Codex:
firmware, backend contract, editor, security and verification. No Antigravity
handoff is required. Baseline v11.0.0, 6359fde464d5921022138e9f66ab307e257fa731.
No production deployment, release, firmware flashing, or new scopes authorized.

## Consolidated history
14 historical PRs closed as incorporated/superseded, not separately merged:
#166 #167 #194 #197 #199 #200 #204 #205 #206 #208 #209 #210 #211 #212.
Heads, original PR discussions and branches retained. #213 integrated the
workstreams and #214 promoted stable metadata. See each PR body for closure
evidence. This is administrative cleanup, not live acceptance.

## Increment 1 — adaptive overview geometry
- Preserve v1 snapshot, existing device scopes, action validation and board
  pinout/calibration. Optional per-page arrangement: auto, equal, focus.
  Omit auto for compatibility; old clients ignore the additive property.
- Existing two/three column choice applies to firmware. Auto prioritizes first
  field on 3-field/two-column page; focus spans first row, other rows fill width.
  Focus falls back to equal when it would require four rows. One field fills
  the page. Three rows on 480x320 hide secondary line if height <72 px.
- Bound to six slots, 4 pages, fixed header/status/footer and the existing
  three modes. No arbitrary remote code, arbitrary coordinate or asset input.
  Previews use the same row sizing; compact secondary line suppression and
  physical font metrics must still be verified on actual panels.
- Existing fixed 2x2 legacy firmware ignores new arrangement; not a new
  capability grant. New firmware user-agent is informational 2.0-layout-dev.
  Actual per-device firmware identification and YAML exporter remain next work.
- Overview touch armed at press, one-time consumed at click, revoked on any
  replacement snapshot, stale/auth failure, mode change or dispatch. Existing
  server freshness/permission checks remain authoritative. No auto-retry.

## Roadmap / gates
1. [ ] Exact candidate CI, full ESPHome compilation both boards, layout tests,
   browser editor save/cancel and physical bottom/touch safe-zone acceptance.
2. [ ] Report observed firmware capabilities, profiles and version per device;
   explicit legacy fallback, exporter parity, semantic layout revision.
3. [ ] Typed widgets (lists, sliders, charts, reminders), bounded renderer
   pools, per-device capabilities and accessible designer. No arbitrary scripts.
4. [ ] Smart home readback and Sonos live acceptance; phone-verified owner
   review existing scoped pilot only, authenticated HTTPS, expiry/cancel,
   never send private details before verification.
5. [ ] Consider authenticated OTA, rollback, protected credentials, explicit
   approval and local recovery. Do not enable OTA until threat model and
   recovery evidence approved. No auto-update or flash from synthetic CI.
6. [ ] Staged exact binary and physical acceptance on each hardware revision;
   owner-authorized release separately. Do not conflate CI fixtures with
   live Hue/Sonos/ESP32 evidence.

No new backend providers, firmware installation, GPIO changes or production
config changes are part of increment 1. Browser preview is not a hardware test.

## Increment 2 — observed firmware identity (2027-01-01)
- Known exact User-Agent strings are mapped to legacy, dynamic or LVGL 2,
  version and (new profiles only) resolution. The value is an unverified claim,
  not proof of installed binary, device identity or permission. No raw headers
  are stored or echoed, and unknown/spoofed suffixes do not match.
- Only a snapshot request with an authenticated kiosk token records the claim.
  Owner previews, actions and invalid tokens cannot establish or refresh it.
  Memory-only, bounded to configured devices, expires after ten minutes,
  invalidated by token rotation/deletion/restart. Never changes snapshot/action
  scopes or adds a new permission. No additional persistence or schema change.
- Owner settings and selected-device preview expose typed, aged evidence.
  Unknown or stale is not called installed legacy; preview falls back
  conservatively, and LVGL 2 layouts get a compatibility warning on older
  or unreported firmware. Existing device snapshot wire format stays compact.
- Replaced the first increment's native arrangement select with accessible
  segmented buttons; this preserves the existing whole-app no-select gate.
  Draft changes are not persisted until Save. No CSP relaxation.
- First head ec89adb: exact OpenClaw external research failed SEARCH_FAILED
  (no OpenClaw files changed); GUI/unit no-select regression found and fixed
  in this increment, WebKit CSP errors require fresh exact-commit CI. Exact first-head ESPHome compile passed for both board profiles (run
  53160589168); new head needs its own compile. No live hardware acceptance.
- Local increment 2: 30/30 firmware/API/UI unit tests and 2/2 disposable
  HTTP kiosk routes passed; Chromium could not launch in local runtime.
  Exact browser and OpenClaw re-verification remains on GitHub.
- Next: update the ESPHome exporter to offer a coherent complete LVGL 2 bundle
  explicitly, without silently replacing legacy downloads or embedding credentials.

## Increment 3 — source export from Astinus
- Baseline 887ecbe passed all six exact GitHub workflows, including both
  ESPHome builds, GUI Chromium/WebKit and OpenClaw. No physical acceptance.
- Owner settings > Kiosk > Advanced offers explicit LVGL 2 source ZIP for
  ST7796/XPT2046 480x320 and Guition 4848S040 480x480. Legacy YAML remains
  separate and unchanged. Other board models are not silently substituted.
- Each archive includes one actual board YAML, shared C++ state machine, local
  font and licence, secrets.yaml.example, build instructions and SHA-256 manifest.
  Exactly seven fixed entries. No live token, Wi-Fi secret, private key, binary
  or local source path. Local secrets.yaml and trusted public ubuntu-ca.pem
  remain required. No installation or firmware flash is performed.
- Server-configured verified HTTPS origin only; reject caller-controlled URL,
  invalid/ambiguous profile and currently reported incompatible device profile.
  Device selection sets safe quoted ESPHome substitutions, no arbitrary YAML.
  Existing owner authentication and isolated LAN route remain enforced.
- Download uses same-origin authenticated GET, no-store, bounded ZIP type and
  size; pending response after logout or selected-device change is discarded.
  Deterministic stored ZIP with CRC, SHA-256 manifest (integrity, not signature).
- Firmware CI now extracts and compiles source ZIP generated by the same
  application exporter, with synthetic-only secrets and CI-only CA. Exact
  candidate compile still needed; never flash CI test binaries.
- Local tests: source package contents, deterministic output, exact hardware
  source, origin validation, manifest hash, UI download/logout guards, owner
  HTTP/isolated LAN restrictions. Independent Python zipfile CRC and SHA-256
  verified for both packages. Next: typed list/graph/control widgets.

## Increment 4 — bounded typed lists and optional OTA source
- Previous exact head d30316415b9390177b31c6702957c554d3ae73d8
  passed all six CI workflows (ESP32 source ZIP compile 53162635935,
  GUI 53162635863, regression 53162635855, main/style/LAN 53162635835,
  OpenClaw 53162635867, Commerce 53162635862).
- Optional v1 tile `detail: {kind:"list", rows:[...]}` is emitted only for
  actual public departures and actual upcoming DK2 price records, at most
  three rows, bounded text; explicit cancelled/stale transport status.
  Missing price is unavailable, not zero. No scope or private data changes.
- Both profiles display the list in roomy cards (at least 300×136 px) and
  preserve compact summary otherwise. Old clients ignore the additive field.
  Stopped snapshots, revocation and stale state clear the detailed list;
  no new action or gesture. Owner browser preview uses the same geometry,
  only with a fresh report of the new capability. Firmware claim
  2.0-layout-dev.1 is still informational, not attestation.
- Explicit optional `ota-local.yaml.example` in the source ZIP; normal firmware
  remains OTA-free. CI validates/compiles optional local source for both
  profiles with synthetic credentials only, after copying normal artifacts.
  Do not upload the OTA-enabled CI binaries. No server update route, network
  changes, new scope, OTA activation or flash. ESPHome safe mode aids boot
  recovery but is NOT a rollback to the previous firmware.
- Graphs, sliders using authoritative readback, household-approved Pulse
  reminders and the phone-verified owner-review firmware screen are future
  software increments; they are not physical-test-completed. The phone pilot
  stays disabled by default; no private data can be added to public snapshots.
  The dedicated kiosk LAN listener is not the authenticated main HTTPS path
  needed by the owner-review pilot. No workaround or permission expansion.

## Physical handoff — exact candidate acceptance
Record Git commit, board revision, flash/PSRAM size, local ESPHome version,
SHA-256 of local factory/application binaries (never record secrets), date
and pass/fail for each item. Test only the installed board profile; keep
the other profile labeled compile-only until matching hardware exists.

### Before flash (local machine; separate authorization)
- [ ] Verify exact PR head and all workflows green; keep main/v11.0.0 untouched.
- [ ] Identify actual board, serial port, flash size, display and touch controller.
- [ ] Back up full existing flash and separately preserve working source,
  calibration and local config. Hash backup and confirm a local USB recovery
  path exists; never upload the backup, secrets or production binary to GitHub.
- [ ] Extract the source ZIP; verify its manifest against the reviewed commit.
  Build with ESPHome 2026.12.3, local scoped token, Wi-Fi secrets and trusted
  public CA; verify hardware pinout and origin. Save local binary hashes.
- [ ] Obtain explicit permission for firmware flashing and use only the correct
  actual board. Never use synthetic CI artifacts.

### Physical acceptance (not covered by browser / host fixtures)
- [ ] Boot, stable Wi-Fi / HTTPS / valid CA, reject bad CA and wrong hostname;
  reconnect after outage and reboot. Test negative authentication.
- [ ] Danish local clock/date and updated timestamp agree after reboot;
  check DST separately with fixture and physical observation when possible.
- [ ] Screen edges, bottom status/nav, touch corners/targets, back/next page,
  all 1–6 tiles, 2/3 columns, auto/equal/focus, long Danish text, details on
  wide cards and compact fallback; verify font/contrast on installed board.
- [ ] Sonos actual title/artist, zone, play/pause, prev/next, volume and
  return to overview. Verify stale metadata and revoked permission clear.
- [ ] Hue/Home Assistant only after configured: allowed entity, actual
  toggle/dim + observed readback, disabled unapproved targets, no repeat.
  Mark unavailable if Hue is not connected; do not mark as passed.
- [ ] Verify last-known status after disconnect, touch lock during requests,
  post-action fresh snapshot, power-cycle recovery and token revocation.
- [ ] Owner decides whether to approve release and deployment after evidence.

### Optional OTA later (separate decision, not a gate for USB firmware)
- [ ] Agree isolated trusted maintenance network; no WAN/port forwarding.
  Unique strong per-device secret, never reuse kiosk bearer or Wi-Fi password.
- [ ] Confirm backup and USB recovery first. Build the separately reviewed
  local variant; don't activate server-controlled updates. Authorize first
  USB installation of OTA-enabled variant separately.
- [ ] Test rejected password and successful manual update on a spare device
  or during an approved window. Verify reboot and same scoped TLS operation.
  Rehearse interrupted upload/boot failure and USB restore from known-good
  backup. Safe mode alone does not count as rollback evidence.
- [ ] Do not claim wireless updates ready until actual recovery evidence exists.
