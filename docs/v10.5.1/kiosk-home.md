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
  from household kiosk. Group changes and album art need distinct
  capability/renderer review. Physical volume control needs firmware/UI
  acceptance, which is not established by backend fixture tests.

## Backend follow-up — state-aware controls and deployment receipt publication

The existing `ha_action` widget now renders actual HA light/switch/scene state
instead of showing a static service. A configured `light.toggle:light.stue`
or `switch.toggle:...` is translated to current **explicit** turn_on/turn_off.
The snapshot action is available only with a fresh observation, allowed
entity, correct scope and non-stopped assistant; the action route rejects the
opposite, unavailable, stale or already satisfied state. HA scene.turn_on
requires a known reachable scene. No raw toggle is sent to HA. The owner
preview adds `snapshot.home = {configured,available,stale,observedAt,targets}`
with target entityId/domain/name/state/label/desiredService/canControl. No owner
inventory on a device snapshot. Invalid nonempty Sonos entity IDs are rejected,
not interpreted as automatic zone. New/malformed device scopes default read-only.
Device direct Hue scene calls also have to match a configured tile; direct
Hue light calls have no matching legacy widget and are denied for device tokens
(use state-aware HA tile). Existing owner direct Hue path remains unchanged.

For renderer work, a live Sonos tile now optionally includes
`tile.media.controls.volumeUp` and/or `volumeDown` action objects (±5 percentage
points, max 85%, min 0%). Use the whole supplied object exactly once on tap,
including expectedVolumePct. A stale volume touch returns 409 without write.
The physical firmware currently serializes only tile.action; extra controls
need the renderer work in Antigravity's PR. Owner slider retains absolute
volume_set. At this stage no group mutation is enabled. No device action
was performed by the tests.

### Read-only root receipt publisher (separate manual operator review)

Added `jarvis-starter/deploy/publish-deployment-receipt.py` and
`deploy/systemd/astinus-deploy-receipt.service`. This is a separate diagnostic
helper, not the deployer. Reads a bounded root-owned regular journal, prefers an
unresolved pending transaction, projects exact version/SHA/status and a known
reason code without copying raw error/path/backup values. A fixed child process
running as astinus (without inherited groups) atomically writes only
deployment-result.json, mode 0600. The root parent never writes a user-owned
path. No Git, restart, backup or retry in this helper.

Review and separately install the root-owned helper/unit from a verified
release; never execute it as root from the writable Git checkout. On the actual
Ubuntu host, verify the expected astinus user/group and root journal directory.
Run the diagnostic oneshot separately first and verify a matching receipt.
After operator validation only, the existing astinus-deploy.service can use a
root-owned systemd drop-in with `[Unit]`, `OnSuccess=astinus-deploy-receipt.service`
and `OnFailure=astinus-deploy-receipt.service`. The app release does not install
or enable either. The worker's backup and rollback policy is unchanged. No
additional permission to HA storage or root journal is granted to the app.
Offline test: `python3 -B jarvis-starter/deploy/test-publish-deployment-receipt.py`.

Owner `snapshot.home.controlStatus` and `snapshot.media.controlStatus` now
distinguish stopped, scope-denied, not-configured, unreachable, write-token-missing,
outdated-agent, writes-disabled, allowlist-empty and ready. Observation freshness
remains independent. In particular outdated-agent tells the owner to check the
separate LAN-agent service process/version after an app deployment. Sonos group
writes fail closed when any known group member is outside the explicit LAN
allowlist, or the reported group list is incomplete. Only the group size and
`groupControlBlocked` are returned in owner preview, not hidden group member IDs.
The LAN agent also checks the required group against its current allowlist at
dispatch. Actual group topology can still change after a status read; do not
represent provider acceptance as physical completion.

## Backend follow-up — track navigation and LAN runtime version

LAN agent 1.1.0 advertises actual process version through authenticated
GET /health and GET /config (agentVersion, homeControlRevision=3,
mediaTrackControl=true). Owner kiosk preview exposes these fields under home
and media when LAN config is available. Existing agents remain compatible;
missing capability fields disable track navigation, not existing controls.
The app release alone does not establish that the LAN process has restarted.

A selected Sonos tile can expose optional
`tile.media.controls.previousTrack` and `nextTrack`; owner inventory exposes
the same objects in `snapshot.media.zones[].controls`. Buttons must render only
when their individual action exists. Submit the supplied action once, including
expectedTrackRef; then refresh. Never generate own reference or automatically
retry on an unknown result. The LAN agent checks HA supported_features,
fresh playback, current explicit allowlist including group members, and an
opaque process-bound observation reference (current or previous 30-second
bucket). The reference contains no readable provider content ID. No reference
in read-only kiosk snapshots. A bounded atomic replay claim and ten-second
group cooldown prevent duplicate commands; stale, unsupported, or repeated
commands are refused. No arbitrary track URI, queue editing, group mutation,
source switching or autoplay; no new firmware schema. Test on hardware with
an owner-selected speaker before declaring live complete.

Antigravity: incorporate these actions into the wide Now Playing renderer;
disable immediately during request, refresh after receipt, and leave controls
absent when unsupported. Do not treat 409 or unknown as confirmed playback.
The existing ESP32 renderer still needs separate touch/layout work.

## Backend follow-up — dimmable lights (LAN 1.2.0)

The running LAN agent advertises homeControlRevision=4 and
lightBrightnessControl=true, retaining track control revision 3 compatibility.
HA light brightness is converted from its 1–255 state attribute to an integer
1–100 percent (see https://developers.home-assistant.io/docs/core/entity/light/).
Controls require a currently on dimmable light with a known brightness,
explicit entity allowlist, write token, fresh read and non-stopped assistant.
A reported HA group member list disables brightness control for now; a Hue
room exposed as a single HA light entity still needs explicit owner allowlist
review. We do not infer rooms or invent a group inventory.

A device `ha_action` widget configured as light.toggle may receive
`tile.light = {brightnessPct,controls:{brightnessDown,brightnessUp}}`
with whole action objects: `{type:"ha_action",domain:"light",service:"turn_on",
entityId,brightnessPct,expectedBrightnessPct}`. Step ±10 percentage points,
clamped 1–100. 0% is deliberately not a dimming action; use the explicit
off action. No dimming when off or unavailable, no implicit power-on. Owner
inventory `snapshot.home.targets[]` can expose the same actions under controls.
Use only supplied actions on touch; old snapshots or old LAN agents omit
controls. Backend and LAN recheck state; LAN claims one in-flight write per
target and sends only the bounded HA brightness_pct parameter. A successful
response confirms acceptance, not physical state. No continuous drag calls,
automatic retries, group changes or firmware changes. Recheck real lights
after staging, including Hue room entities.

## P0 — OpenClaw search evidence

GitHub check contract on 99e419e failed on live public search: policy passed
(forbidden tools 404 and wrong credential 401), sourceCount=0, SEARCH_FAILED.
The npm audit step passed its high threshold but reported a moderate dependency
advisory. Do not waive the live gate or automatically switch providers.
A working gateway connection is not proof of working search. Owner capability
projection now marks search verified only when a current gateway is verified
AND a successful search returned sources within 15 minutes. A manual test
with zero sources fails instead of reporting success. Connection snapshot adds
searchState (not_configured, unchecked, verified, empty, failed, stale) and
searchCheckedAt. Only bounded state/time, no query, URL or raw error.
Search remains allowed when unverified so an explicit new request can recover;
no extra network probe or retry. New tool-access reason codes:
search_sources_verified, search_no_sources, search_failed, search_evidence_stale.
Antigravity can map those labels; gateway_verified remains a handshake only.
