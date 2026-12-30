# Kiosk UX review — 30 December 2026

Reviewed Antigravity draft #192 at ee85359b66b47fef024627320f1342bd34760d56
against Codex #191 at 02da44d944e72519380f816c67feb49647357534. All 11 checks
on the reviewed frontend head passed, but tests and browser preview are not
physical firmware acceptance. This is a focused source/contract review, not
a fresh browser or hardware session. User explicitly reports the editor is
unintuitive, including manual Sonos entity IDs. Do not mark the kiosk complete.

## Findings and required changes (Antigravity)

| ID | Priority | Finding | Acceptance |
|---|---|---|---|
| KUX-01 | P0 | agents-kiosk.js:1640–1676 builds generic text fields even for Sonos, HA action and Hue scene; HA needs a domain.service:entityId string. The separate Add Sonos button is helpful but does not replace editing. | Use real, labelled selectors based on owner preview.media.zones and preview.home.targets. Sonos: automatic active zone (empty ID stored) or room names e.g. Køkken/Stue, status and editable existing value. HA: choose category light/switch/scene and entity, then supported action; toggle default for light/switch, explicit scene activation. Existing unavailable or removed IDs remain selectable as an explicit stale option; never silently retarget. Loading/empty/error states, refresh and advanced manual entry only where needed. No invented IDs, no new grants. |
| KUX-02 | P0 | index.html:1322–1394 places settings, pages, all field editors, palette, boards, Sonos inventory and then preview in one long stream. Inputs hide labels in placeholders; button palette has no grouping. | A short, task-oriented editor with always-visible preview on desktop, prominent preview toggle on mobile, device selector and clearly labelled layout/pages, grouped Add field chooser. Edit one selected tile at a time; click/tap the preview to select a tile, reorder with accessible buttons, optional drag on desktop. Persistent save/cancel or reset controls and visible dirty state. Move board, YAML, refresh/network/night settings into Advanced; distinguish screen hardware from visual layout. |
| KUX-03 | P0 | agents-kiosk.js:1414–1441 target switches discard unsaved changes and don't request new selected-device snapshot; 1484–1497 preset click immediately POSTs. | Ask before discarding drafts, keep selected-device preview in sync, cancel/ignore out-of-order responses; choosing a preset only creates a draft and saves on explicit confirmation. Device-specific versus standard/inherited state clear. No silent override. |
| KUX-04 | P0 | agents-kiosk.js:390–406/458–485 chooses full owner inventory fallback for focus; page matching uses index/tiles by ID without page validation. Owner actions use POST without selected device context. | Use projected selected-device tiles, pageId and tileId, not owner media fallback, for display/controls. No unconfigured zone, artist/title without read:media, or fabricated playing state. Owner inventory is for editor dropdowns and separate owner control panel. Design and simulation never execute real actions. Show true device scope and stale/disconnected state, not synthetic live data. Prefer safe “—” to fabricated time/alerts. |
| KUX-05 | P0 | agents-kiosk.js:505–523/914–935 Home preview constructs controllable tiles but renders non-interactive divs; dimming contract from latest #191 not used. | Reflect permitted actions in visual preview, use supplied action objects only in explicitly separate owner live controls; incorporate tile.light/owner target brightness, hide unavailable brightness and track/volume controls. No fabricated actions. Implement physical touch separately. |
| KUX-06 | P0 | Legacy astinus-discovery-480x320.yaml renders only 4 tiles; generated firmware statically chooses tile slots/columns at build time. Browser permits 6 tiles and preview switches mode only. | Clear capability and compatibility label: legacy 2×2 vs dynamic firmware. Do not silently hide 5th/6th tile or claim auto layout is live without new installed firmware. Separate firmware PR must implement dynamic layout, compile validate and require explicit owner flash. No new firmware deployment from this review. |

## Proposed interaction and visual layout

- Screen selector (Entré, standard) — current firmware capability shown; layout
  designer and device settings have separate sections.
- Design tab: desktop live preview at left, right panel selected field and
  grouped picker (Daily overview / Transport / Music / Smart Home / Other).
  Mobile: top device selector + preview/edit segmented switch, save stays
  visible; controls have touch targets >=44px and persistent labels.
- Pages: Overblik, Musik, Hjem. Quick starter templates open as draft only.
  Overblik defaults: clock/weather, next bus/train, reminders; music not fixed
  2x2. Music focus: large now-playing strip/card with zone, track/artist when
  allowed, play/pause, prev/next + volume where advertised; preserve clock and
  next departure and ability to dismiss focus. Return on pause/stop or expired
  snapshot; no repeated focus after manual dismissal until playback session
  changes. Hjem: chosen lights and scenes, state and bright/dim where supported.
  No album art requirement, no busy ornamental information, prioritize
  readability on four-inch 480x320 and 480x480 displays.
- Advanced: resolution/hardware profile, firmware export, night brightness,
  refresh interval, connection diagnostics, device scopes. Never automatically
  grant read:media or act:smarthome. No private client/calendar detail added.

## Acceptance and handover

1. Real route fixture: choose Sonos Køkken from dropdown, save, reload, verify
   exact entityId; automatic active-zone choice stores empty entityId; Stue
   unavailable displays appropriately; removed ID persists until owner changes.
   Add a light and scene through dropdown, save and reload (no manual ID).
2. Desktop 1280 and iPhone 320/390 WebKit, keyboard touch targets, no clipping,
   one active edit panel, selection and reorder retained, long labels. Check
   480x320/480x480 preview; no more slots than supported without clear warning.
3. Switch devices and presets with unsaved edits; no POST until explicit save,
   cancel preserves prior layout; device A/B with different scopes and layouts,
   delayed responses discarded. Preview on selected device mirrors its projected
   tile data; owner-only inventory separately used for dropdowns.
4. Playback playing/paused/offline/stale, multiple zones and manual dismissal,
   show only projected configured tile. Read-only/no read:media/old agent/
   revoked scope tests. On simulation or editor selection no physical writes;
   real owner controls require explicit click, complete supplied actions,
   no auto retry, readback after accepted/unknown, disable stale controls.
5. Firmware separate PR: include dynamic LVGL renderer and generated YAML plus
   existing discovery firmware parity; compile 480x320 and 480x480 profiles,
   retain TLS/discovery/fallback and legacy snapshot compatibility, scope
   boundaries and clear actions on stale/disconnected data. Test screen
   transition, touch, physical Sonos and Hue only with owner authorization.
6. Re-run combined exact-head backend/frontend CI after changes; no merging
   or flashing on the basis of current green frontend checks.

## Backend correction (Codex)

Owner preview for an actual registered device uses the same scoped tile
projection as its physical snapshot; owner inventory remains separate at
snapshot.media/home for dropdowns. Shared-device mediaFocus requires read:media,
fresh active playback, opt-in and a selected tile. No new endpoint or scope.
Frontend must not substitute owner inventory for projected tile details/actions.
