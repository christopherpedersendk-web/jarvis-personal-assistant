# v10.5.1 — Home Assistant & kiosk

Baseline: released v10.5.0, main 3227635ec24cfe68e84d7b9eb0717e9d8dcd9706.
Owner confirms production v10.5.0 after correcting the local approved deployer's
HA backup permission failure. No deployment, token change, firmware flash or
physical device action from this development branch. Version remains 10.5.0 until
coordinated candidate assembly.

## P0 / P1 contracts

- Existing kiosk scopes are unchanged. New optional scope `read:media` is never
  granted automatically, including existing devices. Owner only can create /
  edit device scopes via existing config-center routes. The shared screen then
  receives Now Playing (artist + title only) **on configured Sonos tiles**.
  No full media inventory, source or album in device snapshots, even with scope.
  Missing or stale observation and global stop suppress shared track metadata.
- `act:smarthome` alone is not enough for HA writes: explicit LAN write token,
  current explicit entity allowlist and matching device layout are required.
  Auto Sonos tile permits only the freshly selected zone, not every speaker.
  Recheck token/scopes/layout after preflight; reject stale/unknown timestamps,
  changed desired service, unsupported domains, and stale or missing volume.
- `POST /api/kiosk/action` accepts existing `ha_action` media_play/media_pause,
  and `{type:"ha_action",domain:"media_player",service:"volume_set",entityId,
  volumeLevel:0.35}` (numeric 0–0.85 only). Device volume targets must be on its
  configured Sonos layout; new physical volume affordance needs a later
  renderer change. Owner can use per-zone web controls.
- `snapshot.media.zones[].canControl` is authoritative for owner controls,
  along with desiredService, state and volumePct; use tile.action for touch.
  Scope/allowlist denied, unavailable or stale => no action. Provider receipt is
  `status:"accepted"`, not physical completion. Unknown outcome requires fresh
  readback, not automatic retry. HA light/switch explicit turn_on/turn_off and
  scene.turn_on can use configured ha_action tiles; unsupported toggle is not
  offered. Existing direct Hue path is distinct, no new direct Hue access.
- `layout.mediaFocus: true` is optional, stored with global or per-device
  layout via existing save API. `snapshot.layout.focus = {mode:"media",pageId,
  tileId}` only when a configured Sonos tile on that layout is freshly playing.
  No hint when paused/stopped/unavailable/stale or disabled. The original pages,
  tiles, columns, IDs, header, and schema v:1 remain unchanged. Old ESP32
  renderer ignores the hint; no firmware change required for compatibility.

## Antigravity work (separate PR based on main)

1. iPhone Safari navigation: reproduce mobile bottom navigation after taps,
   long-scroll and browser chrome changes; preserve view, scroll, back and
   safe-area behavior. Test WebKit 390px/320px, Chromium and real iPhone if
   accessible. No redesign of unrelated views.
2. In Agenter → Kiosk, allow changing existing **device** scopes (not merely new
   device creation) through POST /api/config/center/kiosk/devices/:id.
   Add opt-in read:media checkbox with explicit shared-screen warning, unchecked
   unless saved. Keep existing scopes, no automatic grants. Include device
   selection, saving, revocation readback and logout privacy. No write scope
   changes without owner interaction.
3. Home and Kiosk: show actual zone, playing/paused/unavailable/stale, title,
   artist, volume and whether controls are available. Honor per-zone canControl;
   respect explicit scope and allowlist. Add play/pause and volume controls
   (no automatic calls, only on owner click; volume commit not every drag).
   Distinguish accepted/unknown, refresh after submit, no invented playback.
4. Dynamic display: add checkbox for layout.mediaFocus; preview focus hint
   without deleting/reordering the saved tiles. In music focus, give one wide
   Sonos tile priority and keep clock/weather and navigation to transit and
   reminders; return to normal grid when music is paused/stopped. 480x320 and
   480x480. Keyboard/touch accessible; simulation is non-executable. Test
   absent hint and old snapshots. Design a separate firmware/ESPHome change
   with the same contract; do not flash or change the device automatically.
5. Drift: render deployment object from GET /api/updates. Show approval is
   not installation, pending receipt, rollback, version mismatch, and known
   backup/health failure code. Do not start privileged retry from the UI.
6. Keep UI changes in antigravity/v10.5.1-kiosk-ux; backend changes in
   codex/v10.5.1-kiosk-home. Use synthetic fixtures until combined integration,
   then run real-route browser acceptance. Do not merge or publish.

## Deployment P0

The installed root-owned Python worker previously archived all shared data,
including restricted HA .storage. On this host the owner fixed it to exclude
shared/homeassistant (separate HA backup), fsync output and capture stderr;
the successful release is owner-confirmed. Worker stops astinus.service before
backup. No relaxation of systemd hardening, no backup bypass. Keep the existing
root journal and manual controlled retry. The root worker is not updated by app
release and must be reviewed separately.

GET /api/updates adds a read-only `deployment` summary. Existing hosts lacking
a publication receipt are shown as awaiting-receipt or running-version rather
than installed based on approval. The optional worker-facing receipt at
`JARVIS_DATA_DIR/deployment-result.json` must match exact approved version/SHA,
with status installed/rolled-back/rollback-blocked/failed/pending, optional UTC
at and a bounded reasonCode (BACKUP_FAILED, ACTIVATION_FAILED, HEALTH_FAILED,
ROLLBACK_FAILED, INTERRUPTED, UNKNOWN). No raw error paths/secrets or backup
location returned. Installed receipt with a different running version is
version-mismatch. This is diagnostic only, never trusted for activation.
The local Python worker currently writes its root-private journal only;
publishing the minimal receipt atomically with correct ownership needs an
explicit root-worker update, not a chmod of /var/lib/astinus-deploy.

## Outstanding live acceptance and further work

- P0: confirm the upgraded LAN-agent process and write token/allowlist via safe
  read diagnostics, verify physical Sonos status and one owner-chosen low-risk
  action; no tests that change a speaker without owner request.
- P0: Movia 242/788 live match on actual stop/service date; existing replay
  evidence retained; requires authorized real feed and owner stop verification.
- P0: physical navigation, firmware compatibility, no data leakage after
  logout, no stale actions, restore initial view on music end.
- P1: Hue room/light picker and state-aware control via HA; Nest and wider
  automations later. No arbitrary service, locks, cameras or general approval
  from household kiosk. Previous/next, groups and album art need distinct
  capability/renderer review. Physical volume control needs firmware/UI
  acceptance, which is not established by backend fixture tests.
