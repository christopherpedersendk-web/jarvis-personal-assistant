# ESP32 Dynamic Kiosk Rendering Proposal (`v10.5.1`)

> **Status:** Design & firmware review proposal (no physical YAML flashed or modified in this branch).
> **Backend contract:** `docs/v10.5.1/kiosk-home.md` (PR #191, `codex/v10.5.1-kiosk-home`).
> **Browser preview reference:** `jarvis-starter/public/agents-kiosk.js` (`JarvisKioskPreview.resolveDynamicPreview`).

## 1. Goal

Upgrade the 4" ESP32 hallway/kitchen display (both **480×480** square and **480×320** landscape) from a static 2×2 grid to an adaptive 3-mode presentation (**Overview**, **Music**, **Home**) driven by the existing `GET /api/kiosk/snapshot` payload — while remaining 100% backwards compatible with existing v10.5.0 ESPHome firmware and existing `layout.pages[].tiles[]` consumers.

## 2. Snapshot Contract Consumption (Zero Breaking Changes)

The backend continues to return `v: 1`, `layout.header[]`, `layout.pages[].tiles[]`, and `layout.columns` untouched. When `layout.mediaFocus` is enabled, the device holds `read:media`, and a configured `sonos_zone` tile is freshly `playing`, the backend adds:

```json
{
  "layout": {
    "focus": {
      "mode": "media",
      "pageId": "home",
      "tileId": "w-sonos-1"
    }
  }
}
```

### Firmware Mode State Machine

| Condition | Active LVGL Screen / Layer | Backwards Compatibility |
|---|---|---|
| `layout.focus.mode == "media"` AND user has not dismissed focus for current track/zone AND snapshot is not stopped/stale | **Music Focus Mode** | Older firmware ignores `layout.focus` and keeps rendering `pages[0].tiles` |
| Playback pauses/stops, snapshot becomes stale, `layout.focus` absent, OR user taps **`← Overblik`** | **Overview Mode** (normal configured pages & tiles) | Identical to v10.5.0 |
| User taps **Hjem** tab/button on screen | **Home Mode** (Hue lights/scenes & HA tiles from configured pages) | Optional view; uses existing `ha_action` / `hue_scene` actions |

## 3. Target Layouts (`480×480` & `480×320`)

### Music Focus Mode
- **Header (top bar, 36px):** Existing `layout.header` items (Clock, Weather, Alerts) remain visible.
- **Hero Zone (center, ~62% height on 480×480, ~56% on 480×320):**
  - Speaker / room name + group count (`Køkken (+1)`) and playback status badge (`Spiller`).
  - Large high-contrast track title (`22–24px`) and artist subtitle (`16px`), truncated cleanly with ellipsis.
  - Touch action bar (`min 48px` height):
    - **`Pause` / `Afspil`** → `POST /api/kiosk/action` (`media_pause` / `media_play`, explicit service, only if `tile.action` present).
    - **`Vol −` / `%` / `Vol +`** → `POST /api/kiosk/action` (`volume_set`, step `0.05`, hard-capped at `0.85`).
    - **`← Overblik`** → local UI switch back to Overview Mode (does not mutate backend `layout.mediaFocus`).
- **Compact Context Strip (bottom above footer, ~20% height):**
  - Left pill: Next departure from the `transit_next` tile (`5C 08:14 · B 08:17`).
  - Right pill: Important notifications / approvals count (`alerts` or `reminders` tile).
  - Ensures transport and urgent household notifications are never hidden when music plays.

### Home Mode (Philips Hue & Home Assistant Prep)
- Displays configured `hue_scene`, `ha_action`, `home_status`, and `elspot` tiles grouped into 2 columns.
- Only sends explicit `light.turn_on`, `light.turn_off`, `switch.turn_on`, `switch.turn_off`, or `scene.turn_on` (never blind `toggle`).
- Any tile without a valid `action` object renders visually dimmed/disabled with `Kun visning`.

## 4. Safety & Reliability Rules for Firmware Follow-Up PR

1. **No automatic retry on ambiguous writes:** If `POST /api/kiosk/action` returns HTTP `502` (`KIOSK_ACTION_UNKNOWN`) or times out, show `"Status ukendt — opdaterer…"` and trigger a read-only `GET /api/kiosk/snapshot` instead of re-sending the write.
2. **409 conflict handling:** On HTTP `409`, refresh the snapshot immediately so the tile reflects real Home Assistant state.
3. **Volume safety:** Only allow `volume_set` in `0.00–0.85` increments; disable buttons when `volumePct` is unknown or zone is read-only.
4. **Shared-screen privacy:** Never display track/artist unless the device holds explicit `read:media` scope; `GET /api/kiosk/snapshot` already redacts fields server-side when scope is absent.
5. **Memory & payload budget:** Keep LVGL object reuse (single pre-allocated Music Focus container toggled via `lv_obj_clear_flag` / `lv_obj_add_flag(LV_OBJ_FLAG_HIDDEN)`) to stay safely within ESP32-S3 PSRAM/heap limits and existing `<= 8 KB` JSON snapshot parsing buffer.

## 5. Rollout Checklist (Separate Firmware PR)

- [ ] Update ESPHome template generator in `jarvis-starter/kiosk-controller.mjs` (Codex-owned backend) to parse `layout.focus.mode`, `layout.focus.tileId`, and `volume_set` button callbacks.
- [ ] Compile test with `esphome config` / `esphome compile` against both `guition-4848s040` (`480×480`) and `generic-480x320` (`480×320`).
- [ ] Owner physical flash & visual acceptance test on hardware (explicitly authorized).
