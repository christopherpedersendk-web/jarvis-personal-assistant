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
