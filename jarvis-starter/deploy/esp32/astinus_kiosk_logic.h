#pragma once

#include <algorithm>
#include <cstdint>
#include <string>

namespace astinus_kiosk {

static constexpr uint32_t STALE_TIMEOUT_MS = 45000U;
static constexpr int MAX_OVERVIEW_TILES = 6;
static constexpr int MAX_HOME_ROWS = 4;

// A bounded, allocation-free layout. Coordinates are relative to the content
// region (header/status/navigation never move). Last row fills available width.
struct TileRect { int x = 0, y = 0, w = 0, h = 0; };
inline TileRect overview_rect(int index, int count, int columns, const std::string& arrangement,
                             int width, int height, int margin, int gap) {
  count = std::max(0, std::min(MAX_OVERVIEW_TILES, count));
  columns = columns == 3 ? 3 : 2;
  if (index < 0 || index >= count) return {};
  const bool wants_focus = arrangement == "focus" ||
      (arrangement != "equal" && count == 3 && columns == 2);
  // Never produce four cramped rows on the landscape panel.
  const bool focus = wants_focus && count > 1 && count <= 1 + 2 * columns;
  const int rest = count - (focus ? 1 : 0);
  const int rows = (focus ? 1 : 0) + (rest + columns - 1) / columns;
  const int row = focus && index == 0 ? 0 : (index - (focus ? 1 : 0)) / columns + (focus ? 1 : 0);
  const int col = focus && index == 0 ? 0 : (index - (focus ? 1 : 0)) % columns;
  const int row_count = focus && row == 0 ? 1 :
      std::min(columns, rest - (row - (focus ? 1 : 0)) * columns);
  const int usable_w = width - 2 * margin - (row_count - 1) * gap;
  const int usable_h = height - 2 * margin - (rows - 1) * gap;
  if (usable_w <= 0 || usable_h <= 0) return {};
  const int x0 = col * usable_w / row_count, x1 = (col + 1) * usable_w / row_count;
  const int y0 = row * usable_h / rows, y1 = (row + 1) * usable_h / rows;
  return {margin + x0 + col * gap, margin + y0 + row * gap, x1 - x0, y1 - y0};
}

struct TileView {
  bool visible = false;
  std::string type;
  std::string title;
  std::string value;
  std::string sub;
  std::string level;
  std::string action_json;
  std::string detail_lines;

  // Small cards keep the legacy summary. On a sufficiently large, wide card
  // a fixed three-row label replaces only the main value, not status/subtitle.
  bool show_detail(const TileRect& rect, bool fresh) const {
    return fresh && rect.w >= 300 && rect.h >= 136 && !detail_lines.empty();
  }
};

inline std::string bounded_detail_row(std::string row) {
  // Server limits to 32 characters. Defend against unexpected payloads; do
  // not cut a UTF-8 sequence or allow embedded newlines/control characters.
  if (row.size() > 96) return {};
  for (unsigned char c : row) if (c < 32 || c == 127) return {};
  return row;
}

struct HomeRowView {
  bool visible = false;
  std::string label;
  std::string action_label;
  std::string main_action_json;
  std::string dim_down_json;
  std::string dim_up_json;
};

struct MusicView {
  bool has_zone = false;
  bool playing = false;
  std::string zone = "Sonos";
  std::string track = "—";
  std::string state_line = "—";
  std::string meta;
  std::string play_label = "Afspil";
  std::string play_action_json;
  std::string prev_action_json;
  std::string next_action_json;
  std::string vol_down_json;
  std::string vol_up_json;
};

struct KioskState {
  bool fresh = false;
  bool action_busy = false;
  uint32_t last_ok_ms = 0;
  int active_page = 0;
  int total_pages = 1;
  int overview_columns = 2;
  int overview_count = 0;
  std::string overview_arrangement = "auto";
  int pressed_tile = -1;
  void arm_tile(int index) {
    pressed_tile = (fresh && !action_busy && index >= 0 && index < overview_count &&
                    !tiles[index].action_json.empty()) ? index : -1;
  }
  bool consume_tile_press(int index) {
    const bool match = index >= 0 && pressed_tile == index;
    pressed_tile = -1;
    return match;
  }
  // 0 = overview, 1 = music, 2 = home
  int active_mode = 0;
  bool manual_mode_override = false;
  bool auto_music_active = false;
  int brightness_pct = 100;

  std::string hdr_left = "ASTINUS";
  std::string hdr_mid = "--:--";
  std::string hdr_right = "--";
  std::string page_title = "Overblik";
  std::string transport_strip = "Transport: —";
  std::string reminder_strip = "Påmindelser: —";
  std::string current_focus_key;
  std::string dismissed_focus_key;

  TileView tiles[MAX_OVERVIEW_TILES];
  HomeRowView home_rows[MAX_HOME_ROWS];
  MusicView music;

  bool actions_allowed(uint32_t now_ms, bool wifi_connected) const {
    return fresh && !action_busy && wifi_connected && ((now_ms - last_ok_ms) < STALE_TIMEOUT_MS);
  }

  void clear_all_actions() {
    for (int i = 0; i < MAX_OVERVIEW_TILES; i++) { tiles[i].action_json.clear(); tiles[i].detail_lines.clear(); }
    for (int i = 0; i < MAX_HOME_ROWS; i++) {
      home_rows[i].main_action_json.clear();
      home_rows[i].dim_down_json.clear();
      home_rows[i].dim_up_json.clear();
    }
    music.play_action_json.clear();
    music.prev_action_json.clear();
    music.next_action_json.clear();
    music.vol_down_json.clear();
    music.vol_up_json.clear();
  }

  void clear_sensitive_media(bool scrub_overview_sonos = true) {
    music.has_zone = false;
    music.playing = false;
    music.zone = "Sonos";
    music.track = "—";
    music.state_line = "—";
    music.meta.clear();
    music.play_label = "Afspil";
    music.play_action_json.clear();
    music.prev_action_json.clear();
    music.next_action_json.clear();
    music.vol_down_json.clear();
    music.vol_up_json.clear();

    current_focus_key.clear();
    dismissed_focus_key.clear();
    auto_music_active = false;

    if (scrub_overview_sonos) {
      for (int i = 0; i < MAX_OVERVIEW_TILES; i++) {
        if (tiles[i].type == "sonos_zone") {
          tiles[i].value = "—";
          tiles[i].sub.clear();
          tiles[i].action_json.clear();
        }
      }
    }

    if (active_mode == 1) {
      active_mode = 0;
      manual_mode_override = false;
    }
  }

  void on_auth_revoked() {
    fresh = false;
    pressed_tile = -1;
    action_busy = false;
    clear_all_actions();
    clear_sensitive_media(true);
  }

  void on_stale_or_disconnect() {
    fresh = false;
    pressed_tile = -1;
    action_busy = false;
    clear_all_actions();
    clear_sensitive_media(true);
  }

  void open_overview_manual() {
    pressed_tile = -1;
    manual_mode_override = false;
    auto_music_active = false;
    active_mode = 0;
  }

  void open_music_manual() {
    pressed_tile = -1;
    manual_mode_override = true;
    auto_music_active = false;
    active_mode = 1;
  }

  void open_home_manual() {
    pressed_tile = -1;
    manual_mode_override = true;
    auto_music_active = false;
    active_mode = 2;
  }

  void dismiss_music_focus() {
    pressed_tile = -1;
    if (!current_focus_key.empty()) {
      dismissed_focus_key = current_focus_key;
    }
    manual_mode_override = false;
    auto_music_active = false;
    active_mode = 0;
  }

  // Invalidates freshness immediately on dispatch to guarantee single-flight execution
  // and prevent duplicate or stale follow-up actions until a fresh snapshot succeeds.
  bool begin_action(uint32_t now_ms, bool wifi_connected, const std::string& payload) {
    if (!actions_allowed(now_ms, wifi_connected) || payload.empty()) {
      return false;
    }
    pressed_tile = -1;
    action_busy = true;
    fresh = false;
    return true;
  }

  // Keeps fresh == false after ANY action response/error until poll_astinus_snapshot
  // successfully parses and applies a fresh backend snapshot (no automatic retry).
  void finish_action_response() {
    action_busy = false;
    fresh = false;
  }

  template <typename JsonObj, typename SerializeFn>
  bool apply_snapshot(JsonObj root, uint32_t now_ms, SerializeFn serialize_fn) {
    pressed_tile = -1; // a touch started on the previous projection cannot actuate this one
    auto pages = root["layout"]["pages"];
    if (!pages.isArray() || pages.size() == 0) return false;
    if (!pages[0]["tiles"].isArray()) return false;

    const bool stopped = root["status"]["stopped"].asBool(false);
    const int raw_bright = root["status"]["brightness"].asInt(100);
    brightness_pct = std::max(10, std::min(100, raw_bright));

    // Header items + fallback alert reminder (header[type="alerts"])
    hdr_left = "ASTINUS";
    hdr_mid = "--:--";
    hdr_right = "";
    std::string header_alerts_txt;
    auto hdr = root["layout"]["header"];
    if (hdr.isArray()) {
      if (hdr.size() > 0) hdr_left = hdr[0]["text"].asString("ASTINUS");
      if (hdr.size() > 1) hdr_mid = hdr[1]["text"].asString("--:--");
      if (hdr.size() > 2) hdr_right = hdr[2]["text"].asString("");
      for (size_t i = 0; i < hdr.size(); i++) {
        if (hdr[i]["type"].asString("") == "alerts") {
          std::string t = hdr[i]["text"].asString("");
          if (!t.empty()) header_alerts_txt = "Godkendelser: " + t;
        }
      }
    }

    total_pages = std::max(1, static_cast<int>(pages.size()));
    const int p = ((active_page % total_pages) + total_pages) % total_pages;
    active_page = p;
    auto page = pages[p];
    if (!page["tiles"].isArray()) return false;
    page_title = page["title"].asString("Overblik");

    // 1) Overview tiles (adaptive 1-6 slots; hides unused tiles for <=4 legacy 2x2 fallback)
    auto page_tiles = page["tiles"];
    const int visible_count = std::min(MAX_OVERVIEW_TILES, static_cast<int>(page_tiles.size()));
    overview_count = visible_count;
    overview_columns = root["layout"]["columns"].asInt(2) == 3 ? 3 : 2;
    overview_arrangement = page["arrangement"].asString("auto");
    for (int i = 0; i < MAX_OVERVIEW_TILES; i++) {
      if (i < visible_count) {
        auto t = page_tiles[i];
        tiles[i].visible = true;
        tiles[i].type = t["type"].asString("");
        tiles[i].title = t["title"].asString("");
        tiles[i].value = t["value"].asString("—");
        tiles[i].sub = t["sub"].asString("");
        tiles[i].level = t["level"].asString("neutral");
        tiles[i].detail_lines.clear();
        if (!stopped && (tiles[i].type == "transit_next" || tiles[i].type == "dk2_energy")
            && t["detail"]["kind"].asString("") == "list" && t["detail"]["rows"].isArray()) {
          auto rows = t["detail"]["rows"];
          int valid = 0;
          for (int j = 0; j < std::min(3, static_cast<int>(rows.size())); ++j) {
            const auto row = bounded_detail_row(rows[j].asString(""));
            if (row.empty()) continue;
            if (valid++) tiles[i].detail_lines += "\n";
            tiles[i].detail_lines += row;
          }
          if (valid < 2) tiles[i].detail_lines.clear();
        }
        tiles[i].action_json = (!stopped && !t["action"].isNull()) ? serialize_fn(t["action"]) : std::string();
      } else {
        tiles[i] = TileView{};
      }
    }

    // 2) Scan projected pages for transport, real backend reminder types, Home & Sonos
    transport_strip = "Transport: —";
    std::string reminder_approvals;
    std::string reminder_deadlines;
    std::string reminder_event;

    const std::string focus_mode = root["layout"]["focus"]["mode"].asString("");
    const std::string focus_page_id = root["layout"]["focus"]["pageId"].asString("");
    const std::string focus_tile_id = root["layout"]["focus"]["tileId"].asString("");

    for (int i = 0; i < MAX_HOME_ROWS; i++) {
      home_rows[i] = HomeRowView{};
    }
    int home_idx = 0;

    bool has_focus_tile = false;
    bool has_first_sonos = false;
    size_t focus_pg_idx = 0, focus_tile_idx = 0;
    size_t first_sonos_pg_idx = 0, first_sonos_tile_idx = 0;

    for (size_t pi = 0; pi < pages.size(); pi++) {
      auto pg = pages[pi];
      std::string pg_id = pg["id"].asString("");
      auto pg_tiles = pg["tiles"];
      if (!pg_tiles.isArray()) continue;
      for (size_t ti = 0; ti < pg_tiles.size(); ti++) {
        auto t = pg_tiles[ti];
        std::string t_type = t["type"].asString("");
        std::string t_id = t["id"].asString("");

        if (t_type == "transit_next" && transport_strip == "Transport: —") {
          transport_strip = t["title"].asString("Afgang") + ": " + t["value"].asString("—");
        }
        if (t_type == "approvals_badge" && reminder_approvals.empty()) {
          reminder_approvals = t["title"].asString("Godkendelser") + ": " + t["value"].asString("—");
        } else if (t_type == "deadlines" && reminder_deadlines.empty()) {
          reminder_deadlines = t["title"].asString("Frister") + ": " + t["value"].asString("—");
        } else if (t_type == "next_event" && reminder_event.empty()) {
          reminder_event = t["title"].asString("Kalender") + ": " + t["value"].asString("—");
        }

        if (t_type == "sonos_zone") {
          if (!has_first_sonos) {
            has_first_sonos = true;
            first_sonos_pg_idx = pi;
            first_sonos_tile_idx = ti;
          }
          if (focus_mode == "media" && pg_id == focus_page_id && t_id == focus_tile_id) {
            has_focus_tile = true;
            focus_pg_idx = pi;
            focus_tile_idx = ti;
          }
        }

        if ((t_type == "ha_action" || t_type == "hue_scene") && home_idx < MAX_HOME_ROWS) {
          HomeRowView& row = home_rows[home_idx];
          row.visible = true;
          std::string title = t["title"].asString("Enhed");
          std::string val = t["value"].asString("—");
          if (!t["light"]["brightnessPct"].isNull()) {
            val += " (" + std::to_string(t["light"]["brightnessPct"].asInt(0)) + "%)";
          }
          row.label = title + " · " + val;
          std::string svc = t["action"]["service"].asString("");
          if (t_type == "hue_scene" || (svc == "turn_on" && t["action"]["domain"].asString("") == "scene")) {
            row.action_label = "Aktivér";
          } else if (svc == "turn_off") {
            row.action_label = "Sluk";
          } else if (svc == "turn_on") {
            row.action_label = "Tænd";
          } else {
            row.action_label = "Skift";
          }
          if (!stopped && !t["action"].isNull()) {
            row.main_action_json = serialize_fn(t["action"]);
          }
          if (!stopped && !t["light"]["controls"]["brightnessDown"].isNull()) {
            row.dim_down_json = serialize_fn(t["light"]["controls"]["brightnessDown"]);
          }
          if (!stopped && !t["light"]["controls"]["brightnessUp"].isNull()) {
            row.dim_up_json = serialize_fn(t["light"]["controls"]["brightnessUp"]);
          }
          home_idx++;
        }
      }
    }

    if (!reminder_approvals.empty()) reminder_strip = reminder_approvals;
    else if (!reminder_deadlines.empty()) reminder_strip = reminder_deadlines;
    else if (!reminder_event.empty()) reminder_strip = reminder_event;
    else if (!header_alerts_txt.empty()) reminder_strip = header_alerts_txt;
    else reminder_strip = "Påmindelser: —";

    if (home_idx == 0) {
      home_rows[0].visible = true;
      home_rows[0].label = "Ingen godkendte Smart Home-felter på denne skærm";
      home_rows[0].action_label = "—";
    }

    // 3) Populate Music mode from validated projected Sonos tile (never invent data or actions)
    if (stopped || (!has_focus_tile && !has_first_sonos)) {
      clear_sensitive_media(false);
    } else {
      auto active_sonos = has_focus_tile
        ? pages[focus_pg_idx]["tiles"][focus_tile_idx]
        : pages[first_sonos_pg_idx]["tiles"][first_sonos_tile_idx];

      const std::string m_state = active_sonos["media"]["state"].asString("");
      const bool sonos_playing = (m_state == "playing");
      const std::string zone_name = active_sonos["media"]["name"].asString(
        active_sonos["title"].asString("Sonos"));
      const std::string now_playing = active_sonos["media"]["nowPlaying"].asString("");
      const std::string state_lbl = active_sonos["media"]["stateLabel"].asString(
        active_sonos["value"].asString("—"));
      const bool has_vol = !active_sonos["media"]["volumePct"].isNull();
      const int vol = has_vol ? active_sonos["media"]["volumePct"].asInt(-1) : -1;

      music.has_zone = true;
      music.playing = sonos_playing;
      music.zone = zone_name;
      // Only show track metadata when backend explicitly projected it (respects read:media scope)
      music.track = now_playing.empty() ? "—" : now_playing;
      music.state_line = (vol >= 0) ? (state_lbl + " · " + std::to_string(vol) + "%") : state_lbl;
      music.play_label = sonos_playing ? "Pause" : "Afspil";
      music.meta = has_focus_tile ? "Automatisk musikfokus" : "Sonos-zone";

      music.play_action_json = !active_sonos["action"].isNull() ? serialize_fn(active_sonos["action"]) : std::string();
      music.prev_action_json = !active_sonos["media"]["controls"]["previousTrack"].isNull()
        ? serialize_fn(active_sonos["media"]["controls"]["previousTrack"]) : std::string();
      music.next_action_json = !active_sonos["media"]["controls"]["nextTrack"].isNull()
        ? serialize_fn(active_sonos["media"]["controls"]["nextTrack"]) : std::string();
      music.vol_down_json = !active_sonos["media"]["controls"]["volumeDown"].isNull()
        ? serialize_fn(active_sonos["media"]["controls"]["volumeDown"]) : std::string();
      music.vol_up_json = !active_sonos["media"]["controls"]["volumeUp"].isNull()
        ? serialize_fn(active_sonos["media"]["controls"]["volumeUp"]) : std::string();

      // 4) Automatic music focus + manual dismissal latch
      const bool media_focus_enabled = root["layout"]["mediaFocus"].asBool(false);
      if (media_focus_enabled && has_focus_tile && sonos_playing) {
        const std::string new_key = focus_page_id + ":" + focus_tile_id + ":" + now_playing;
        current_focus_key = new_key;
        if (!manual_mode_override && new_key != dismissed_focus_key) {
          auto_music_active = true;
          active_mode = 1;
        }
      } else {
        current_focus_key.clear();
        dismissed_focus_key.clear();
        if (auto_music_active && !manual_mode_override) {
          auto_music_active = false;
          active_mode = 0;
        }
      }
    }

    fresh = true;
    last_ok_ms = now_ms;
    return true;
  }
};

inline KioskState& global_state() {
  static KioskState instance;
  return instance;
}

// Lightweight adapter for ESPHome ArduinoJson (v7 JsonVariantConst / JsonObject).
#ifdef ARDUINOJSON_VERSION
struct ArduinoJsonAdapter {
  JsonVariantConst v;

  ArduinoJsonAdapter(JsonVariantConst val) : v(val) {}
  ArduinoJsonAdapter(JsonObject val) : v(val) {}

  ArduinoJsonAdapter operator[](const char* key) const { return ArduinoJsonAdapter(v[key]); }
  ArduinoJsonAdapter operator[](size_t idx) const { return ArduinoJsonAdapter(v[idx]); }
  ArduinoJsonAdapter operator[](int idx) const { return ArduinoJsonAdapter(v[idx]); }

  bool isArray() const { return v.is<JsonArrayConst>(); }
  bool isNull() const { return v.isNull(); }
  size_t size() const { return isArray() ? v.as<JsonArrayConst>().size() : 0; }

  std::string asString(const std::string& fallback) const {
    if (v.is<const char*>()) {
      const char* s = v.as<const char*>();
      return s ? std::string(s) : fallback;
    }
    return fallback;
  }

  bool asBool(bool fallback) const {
    return v.is<bool>() ? v.as<bool>() : fallback;
  }

  int asInt(int fallback) const {
    return v.is<int>() ? v.as<int>() : fallback;
  }
};

inline bool apply_arduino_json_snapshot(KioskState& state, JsonObject root, uint32_t now_ms) {
  return state.apply_snapshot(ArduinoJsonAdapter(root), now_ms, [](ArduinoJsonAdapter node) -> std::string {
    std::string out;
    if (!node.isNull()) serializeJson(node.v, out);
    return out;
  });
}
#endif

}  // namespace astinus_kiosk
