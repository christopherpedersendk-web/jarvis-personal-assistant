import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { buildLvgl2FirmwareBundle } from '../kiosk-firmware-export.mjs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildKioskSnapshot, normalizeKioskLayout } from '../kiosk-controller.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const esp32Dir = resolve(__dirname, '../deploy/esp32');

const PROFILES = [
  { file: 'astinus-discovery-480x320.yaml', width: 480, height: 320, displayPlatform: 'mipi_spi', displayModel: 'ST7796', touchPlatform: 'xpt2046' },
  { file: 'astinus-discovery-480x480.yaml', width: 480, height: 480, displayPlatform: 'mipi_rgb', displayModel: 'GUITION-4848S040', touchPlatform: 'gt911' },
];

// Minimal, strict, dependency-free JSON DOM + test driver that compiles and executes
// the exact firmware C++ header `astinus_kiosk_logic.h` against real JSON from buildKioskSnapshot().
const CPP_HARNESS = String.raw`
#include <cassert>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "astinus_kiosk_logic.h"

struct JVal {
  enum Kind { JNull, JBool, JNum, JStr, JArr, JObj } kind = JNull;
  bool b = false;
  double num = 0;
  std::string str;
  std::vector<JVal> arr;
  std::map<std::string, JVal> obj;
};

class JParser {
  const std::string& s;
  size_t i = 0;
  void ws() { while (i < s.size() && std::isspace(static_cast<unsigned char>(s[i]))) i++; }
  char peek() { ws(); return i < s.size() ? s[i] : '\0'; }
  std::string parse_str() {
    ws();
    if (s[i++] != '"') throw std::runtime_error("expected quote");
    std::string out;
    while (i < s.size()) {
      char c = s[i++];
      if (c == '"') return out;
      if (c == '\\') {
        char e = s[i++];
        if (e == '"' || e == '\\' || e == '/') out.push_back(e);
        else if (e == 'n') out.push_back('\n');
        else if (e == 'r') out.push_back('\r');
        else if (e == 't') out.push_back('\t');
        else if (e == 'u') {
          unsigned cp = std::stoul(s.substr(i, 4), nullptr, 16);
          i += 4;
          if (cp < 0x80) out.push_back(static_cast<char>(cp));
          else if (cp < 0x800) {
            out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
          } else {
            out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
          }
        }
      } else out.push_back(c);
    }
    throw std::runtime_error("unterminated string");
  }
public:
  explicit JParser(const std::string& src) : s(src) {}
  JVal parse() {
    char c = peek();
    if (c == '"') { JVal v; v.kind = JVal::JStr; v.str = parse_str(); return v; }
    if (c == '{') {
      i++;
      JVal v; v.kind = JVal::JObj;
      if (peek() == '}') { i++; return v; }
      while (true) {
        std::string k = parse_str();
        if (peek() != ':') throw std::runtime_error("expected :");
        i++;
        v.obj[k] = parse();
        if (peek() == ',') { i++; continue; }
        if (peek() == '}') { i++; return v; }
        throw std::runtime_error("expected }");
      }
    }
    if (c == '[') {
      i++;
      JVal v; v.kind = JVal::JArr;
      if (peek() == ']') { i++; return v; }
      while (true) {
        v.arr.push_back(parse());
        if (peek() == ',') { i++; continue; }
        if (peek() == ']') { i++; return v; }
        throw std::runtime_error("expected ]");
      }
    }
    if (s.compare(i, 4, "true") == 0) { i += 4; JVal v; v.kind = JVal::JBool; v.b = true; return v; }
    if (s.compare(i, 5, "false") == 0) { i += 5; JVal v; v.kind = JVal::JBool; v.b = false; return v; }
    if (s.compare(i, 4, "null") == 0) { i += 4; return JVal{}; }
    size_t start = i;
    if (s[i] == '-') i++;
    while (i < s.size() && (std::isdigit(static_cast<unsigned char>(s[i])) || s[i] == '.' || s[i] == 'e' || s[i] == 'E' || s[i] == '+' || s[i] == '-')) i++;
    JVal v; v.kind = JVal::JNum; v.num = std::stod(s.substr(start, i - start));
    return v;
  }
};

static std::string j_escape(const std::string& in) {
  std::string out = "\"";
  for (unsigned char c : in) {
    if (c == '"') out += "\\\"";
    else if (c == '\\') out += "\\\\";
    else if (c == '\n') out += "\\n";
    else if (c == '\r') out += "\\r";
    else if (c == '\t') out += "\\t";
    else out.push_back(static_cast<char>(c));
  }
  out.push_back('"');
  return out;
}

static std::string j_dump(const JVal& v) {
  switch (v.kind) {
    case JVal::JNull: return "null";
    case JVal::JBool: return v.b ? "true" : "false";
    case JVal::JNum: {
      std::ostringstream oss;
      oss << v.num;
      return oss.str();
    }
    case JVal::JStr: return j_escape(v.str);
    case JVal::JArr: {
      std::string out = "[";
      for (size_t k = 0; k < v.arr.size(); k++) {
        if (k) out += ",";
        out += j_dump(v.arr[k]);
      }
      return out + "]";
    }
    case JVal::JObj: {
      std::string out = "{";
      bool first = true;
      for (const auto& kv : v.obj) {
        if (!first) out += ",";
        first = false;
        out += j_escape(kv.first) + ":" + j_dump(kv.second);
      }
      return out + "}";
    }
  }
  return "null";
}

struct TestJsonNode {
  const JVal* ptr;
  static const JVal& null_val() { static const JVal n; return n; }
  explicit TestJsonNode(const JVal* p) : ptr(p ? p : &null_val()) {}
  TestJsonNode operator[](const char* k) const {
    if (ptr->kind != JVal::JObj) return TestJsonNode(nullptr);
    auto it = ptr->obj.find(k);
    return it == ptr->obj.end() ? TestJsonNode(nullptr) : TestJsonNode(&it->second);
  }
  TestJsonNode operator[](size_t idx) const {
    if (ptr->kind != JVal::JArr || idx >= ptr->arr.size()) return TestJsonNode(nullptr);
    return TestJsonNode(&ptr->arr[idx]);
  }
  TestJsonNode operator[](int idx) const {
    return idx < 0 ? TestJsonNode(nullptr) : (*this)[static_cast<size_t>(idx)];
  }
  bool isArray() const { return ptr->kind == JVal::JArr; }
  bool isNull() const { return ptr->kind == JVal::JNull; }
  size_t size() const { return isArray() ? ptr->arr.size() : 0; }
  std::string asString(const std::string& fb) const { return ptr->kind == JVal::JStr ? ptr->str : fb; }
  bool asBool(bool fb) const { return ptr->kind == JVal::JBool ? ptr->b : fb; }
  int asInt(int fb) const { return ptr->kind == JVal::JNum ? static_cast<int>(ptr->num) : fb; }
};

static bool apply_str(astinus_kiosk::KioskState& st, const std::string& json_str, uint32_t now_ms) {
  JVal root = JParser(json_str).parse();
  return st.apply_snapshot(TestJsonNode(&root), now_ms, [](TestJsonNode n) { return j_dump(*n.ptr); });
}

static void print_state(const astinus_kiosk::KioskState& st, uint32_t now_ms, bool wifi_ok) {
  std::cout << "{"
    << "\"fresh\":" << (st.fresh ? "true" : "false")
    << ",\"actionBusy\":" << (st.action_busy ? "true" : "false")
    << ",\"actionsAllowed\":" << (st.actions_allowed(now_ms, wifi_ok) ? "true" : "false")
    << ",\"activeMode\":" << st.active_mode
    << ",\"autoMusicActive\":" << (st.auto_music_active ? "true" : "false")
    << ",\"brightnessPct\":" << st.brightness_pct
    << ",\"hdrLeft\":" << j_escape(st.hdr_left)
    << ",\"hdrMid\":" << j_escape(st.hdr_mid)
    << ",\"hdrRight\":" << j_escape(st.hdr_right)
    << ",\"pageTitle\":" << j_escape(st.page_title)
    << ",\"transportStrip\":" << j_escape(st.transport_strip)
    << ",\"reminderStrip\":" << j_escape(st.reminder_strip)
    << ",\"music\":{"
      << "\"hasZone\":" << (st.music.has_zone ? "true" : "false")
      << ",\"playing\":" << (st.music.playing ? "true" : "false")
      << ",\"zone\":" << j_escape(st.music.zone)
      << ",\"track\":" << j_escape(st.music.track)
      << ",\"stateLine\":" << j_escape(st.music.state_line)
      << ",\"playLabel\":" << j_escape(st.music.play_label)
      << ",\"playAction\":" << j_escape(st.music.play_action_json)
      << ",\"prevAction\":" << j_escape(st.music.prev_action_json)
      << ",\"nextAction\":" << j_escape(st.music.next_action_json)
      << ",\"volDownAction\":" << j_escape(st.music.vol_down_json)
      << ",\"volUpAction\":" << j_escape(st.music.vol_up_json)
    << "}"
    << ",\"tiles\":[";
  for (int i = 0; i < astinus_kiosk::MAX_OVERVIEW_TILES; i++) {
    if (i) std::cout << ",";
    std::cout << "{"
      << "\"visible\":" << (st.tiles[i].visible ? "true" : "false")
      << ",\"type\":" << j_escape(st.tiles[i].type)
      << ",\"title\":" << j_escape(st.tiles[i].title)
      << ",\"value\":" << j_escape(st.tiles[i].value)
      << ",\"sub\":" << j_escape(st.tiles[i].sub)
      << ",\"detail\":" << j_escape(st.tiles[i].detail_lines)
      << ",\"action\":" << j_escape(st.tiles[i].action_json)
      << "}";
  }
  std::cout << "],\"homeRows\":[";
  for (int i = 0; i < astinus_kiosk::MAX_HOME_ROWS; i++) {
    if (i) std::cout << ",";
    std::cout << "{"
      << "\"visible\":" << (st.home_rows[i].visible ? "true" : "false")
      << ",\"label\":" << j_escape(st.home_rows[i].label)
      << ",\"actionLabel\":" << j_escape(st.home_rows[i].action_label)
      << ",\"mainAction\":" << j_escape(st.home_rows[i].main_action_json)
      << ",\"dimDown\":" << j_escape(st.home_rows[i].dim_down_json)
      << ",\"dimUp\":" << j_escape(st.home_rows[i].dim_up_json)
      << "}";
  }
  std::cout << "]}\n";
}

int main() {
  std::string line;
  astinus_kiosk::KioskState st;
  while (std::getline(std::cin, line)) {
    if (line.empty()) continue;
    JVal cmd = JParser(line).parse();
    std::string op = cmd.obj["op"].str;
    uint32_t now_ms = static_cast<uint32_t>(cmd.obj["nowMs"].num);
    bool wifi_ok = cmd.obj.count("wifi") ? cmd.obj["wifi"].b : true;
    if (op == "snapshot") {
      bool ok = apply_str(st, cmd.obj["json"].str, now_ms);
      if (!ok) st.on_stale_or_disconnect();
      print_state(st, now_ms, wifi_ok);
    } else if (op == "arm_tile") {
      st.arm_tile(static_cast<int>(cmd.obj["index"].num));
      std::cout << "{\"armed\":" << (st.pressed_tile >= 0 ? "true" : "false") << "}\n";
    } else if (op == "consume_tile") {
      bool match = st.consume_tile_press(static_cast<int>(cmd.obj["index"].num));
      std::cout << "{\"match\":" << (match ? "true" : "false") << "}\n";
    } else if (op == "geometry") {
      const int height = static_cast<int>(cmd.obj["height"].num);
      const bool square = height == 356;
      auto r = astinus_kiosk::overview_rect(static_cast<int>(cmd.obj["index"].num),
         st.overview_count, st.overview_columns, st.overview_arrangement,
         480, height, square ? 8 : 4, square ? 8 : 6);
      std::cout << "{\"x\":" << r.x << ",\"y\":" << r.y << ",\"w\":" << r.w << ",\"h\":" << r.h << "}\n";
    } else if (op == "dismiss_music") {
      st.dismiss_music_focus();
      print_state(st, now_ms, wifi_ok);
    } else if (op == "auth_revoked") {
      st.on_auth_revoked();
      print_state(st, now_ms, wifi_ok);
    } else if (op == "stale_disconnect") {
      st.on_stale_or_disconnect();
      print_state(st, now_ms, wifi_ok);
    } else if (op == "begin_action") {
      bool accepted = st.begin_action(now_ms, wifi_ok, cmd.obj["payload"].str);
      std::cout << "{\"accepted\":" << (accepted ? "true" : "false") << ",\"fresh\":" << (st.fresh ? "true" : "false") << ",\"actionBusy\":" << (st.action_busy ? "true" : "false") << "}\n";
    } else if (op == "finish_action") {
      st.finish_action_response();
      print_state(st, now_ms, wifi_ok);
    } else if (op == "status") {
      print_state(st, now_ms, wifi_ok);
    }
  }
  return 0;
}
`;

// The compiled-C++ harness needs a host g++. Slim CI containers (e.g. the Playwright image used by
// visual-smoke) do not ship one, so skip there; the dedicated ESP32 workflow sets
// ASTINUS_REQUIRE_CPP=1 to make a missing compiler a hard failure instead of a silent skip.
const HAS_GPP = spawnSync('g++', ['--version'], { stdio: 'ignore' }).status === 0;
if (!HAS_GPP && process.env.ASTINUS_REQUIRE_CPP === '1') {
  throw new Error('ASTINUS_REQUIRE_CPP=1 but g++ is not available');
}
const CPP_SKIP = HAS_GPP ? false : 'g++ not available in this environment (covered by unit-regression / esp32-firmware workflows)';

function buildCompiledHarness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'astinus-esp32-logic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const srcPath = join(dir, 'harness.cpp');
  const binPath = join(dir, 'harness');
  writeFileSync(srcPath, CPP_HARNESS, 'utf8');
  execFileSync('g++', ['-std=c++17', '-Wall', '-Wextra', '-Werror', `-I${esp32Dir}`, srcPath, '-o', binPath], {
    stdio: 'pipe',
  });
  return (commands) => {
    const input = commands.map(c => JSON.stringify(c)).join('\n') + '\n';
    const out = execFileSync(binPath, [], { input, encoding: 'utf8' });
    return out.trim().split('\n').map(l => JSON.parse(l));
  };
}

function makeHomeFixtures(now, { playing = true, lightOn = true, brightnessPct = 70 } = {}) {
  const homeState = {
    configured: true,
    observedAt: now.toISOString(),
    agentVersion: '1.2.0',
    homeControlRevision: 4,
    mediaTrackControl: true,
    lightBrightnessControl: true,
    entities: [
      {
        entityId: 'media_player.kokken',
        domain: 'media_player',
        friendlyName: 'Køkken',
        state: playing ? 'playing' : 'paused',
        mediaTitle: 'Paperback Writer (Remastered 2015)',
        mediaArtist: 'The Beatles',
        volumeLevel: 0.42,
        trackRef: 'a'.repeat(64),
        supportsPreviousTrack: true,
        supportsNextTrack: true,
      },
      {
        entityId: 'light.stue',
        domain: 'light',
        friendlyName: 'Stue sofalampe',
        state: lightOn ? 'on' : 'off',
        brightnessPct: lightOn ? brightnessPct : null,
        supportsBrightness: true,
        lightGroup: false,
      },
      {
        entityId: 'switch.kaffemaskine',
        domain: 'switch',
        friendlyName: 'Kaffemaskine',
        state: 'off',
      },
      {
        entityId: 'scene.aftenhygge',
        domain: 'scene',
        friendlyName: 'Aftenhygge',
        state: now.toISOString(),
      },
    ],
  };
  const homeControl = {
    writeConfigured: true,
    explicitHomeWriteAllowlist: true,
    allowHomeWrites: true,
    agentVersion: '1.2.0',
    homeControlRevision: 4,
    mediaTrackControl: true,
    lightBrightnessControl: true,
    allowedEntityIds: ['media_player.kokken', 'light.stue', 'switch.kaffemaskine', 'scene.aftenhygge'],
  };
  return { homeState, homeControl };
}

test('v10.5.1 ESP32 C++ firmware state machine executes real v10.5.1 buildKioskSnapshot payloads end-to-end', { skip: CPP_SKIP }, async t => {
  const runHarness = buildCompiledHarness(t);
  const now = new Date('2026-12-30T12:15:00.000Z');
  const fullLayout = {
    mediaFocus: true,
    headerWidgets: ['clock', 'weather', 'alerts'],
    pages: [{
      id: 'home',
      title: 'Overblik',
      widgets: [
        { id: 'w-transit', type: 'transit_next', title: 'Emdrup St.', config: { stopQuery: 'Emdrup St.' } },
        { id: 'w-approvals', type: 'approvals_badge', title: 'Godkendelser', config: {} },
        { id: 'w-sonos', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } },
        { id: 'w-light', type: 'ha_action', title: 'Stue sofalampe', config: { domain: 'light', service: 'toggle', entityId: 'light.stue' } },
        { id: 'w-switch', type: 'ha_action', title: 'Kaffemaskine', config: { domain: 'switch', service: 'toggle', entityId: 'switch.kaffemaskine' } },
        { id: 'w-scene', type: 'hue_scene', title: 'Aftenhygge', config: { sceneId: 'scene.aftenhygge' } },
      ],
    }],
  };

  const { homeState, homeControl } = makeHomeFixtures(now, { playing: true, lightOn: true, brightnessPct: 70 });
  const playingSnap = await buildKioskSnapshot({
    layout: fullLayout,
    device: { id: 'dev-kitchen', name: 'Køkken', scopes: ['read:snapshot', 'read:media', 'act:smarthome'] },
    now,
    getPendingApprovalsCount: async () => 2,
    getTransit: async () => ({ mode: 'movia', next: { line: '5C', effectiveTime: '12:20', label: 'Mod Husum' }, feed: 'live' }),
    getHomeState: async () => homeState,
    getHomeControl: async () => homeControl,
  });

  const pausedFixtures = makeHomeFixtures(now, { playing: false, lightOn: true, brightnessPct: 70 });
  const pausedSnap = await buildKioskSnapshot({
    layout: fullLayout,
    device: { id: 'dev-kitchen', name: 'Køkken', scopes: ['read:snapshot', 'read:media', 'act:smarthome'] },
    now,
    getPendingApprovalsCount: async () => 0,
    getTransit: async () => ({ mode: 'movia', next: { line: '5C', effectiveTime: '12:25', label: 'Mod Husum' }, feed: 'live' }),
    getHomeState: async () => pausedFixtures.homeState,
    getHomeControl: async () => pausedFixtures.homeControl,
  });

  const stoppedSnap = await buildKioskSnapshot({
    layout: fullLayout,
    device: { id: 'dev-kitchen', name: 'Køkken', scopes: ['read:snapshot', 'read:media', 'act:smarthome'] },
    stopped: true,
    now,
    getHomeState: async () => homeState,
    getHomeControl: async () => homeControl,
  });

  const [s1, s2, s3, s4, s5, s6, s7] = runHarness([
    // 1) Playing snapshot -> auto music focus, real approvals_badge reminder, real transit_next, real Sonos & Hue controls
    { op: 'snapshot', nowMs: 1000, json: JSON.stringify(playingSnap) },
    // 2) Manual dismissal -> returns to overview and stays in overview on identical playing snapshot
    { op: 'dismiss_music', nowMs: 1500 },
    { op: 'snapshot', nowMs: 2000, json: JSON.stringify(playingSnap) },
    // 3) Paused snapshot -> clears dismissal latch & stays in overview
    { op: 'snapshot', nowMs: 3000, json: JSON.stringify(pausedSnap) },
    // 4) Playing resumes -> auto music focus re-engages
    { op: 'snapshot', nowMs: 4000, json: JSON.stringify(playingSnap) },
    // 5) Kill switch stopped -> clears focus, exits Music, strips all actions
    { op: 'snapshot', nowMs: 5000, json: JSON.stringify(stoppedSnap) },
    // 6) Stale check (>45s without fresh snapshot)
    { op: 'status', nowMs: 55000 },
  ]);

  assert.equal(s1.fresh, true);
  assert.equal(s1.activeMode, 1, 'auto-focuses Musik on playing Sonos with read:media');
  assert.equal(s1.autoMusicActive, true);
  assert.match(s1.transportStrip, /5C 12:20/, 'extracts real transit_next departure');
  assert.match(s1.reminderStrip, /Godkendelser:\s*2 afventer/, 'extracts real approvals_badge reminder');
  assert.equal(s1.music.zone, 'Køkken');
  assert.match(s1.music.track, /The Beatles – Paperback Writer/);
  assert.match(s1.music.stateLine, /42%/);
  assert.equal(s1.music.playLabel, 'Pause');
  assert.equal(JSON.parse(s1.music.playAction).service, 'media_pause');
  assert.equal(JSON.parse(s1.music.volUpAction).expectedVolumePct, 42);
  assert.equal(JSON.parse(s1.music.volDownAction).expectedVolumePct, 42);
  assert.ok(JSON.parse(s1.music.nextAction).expectedTrackRef, 'forwards backend expectedTrackRef verbatim');
  assert.ok(JSON.parse(s1.music.prevAction).expectedTrackRef, 'forwards backend expectedTrackRef verbatim');

  // Verify Hjem rows (Hue light with dimming + switch + Hue scene)
  assert.equal(s1.homeRows[0].visible, true);
  assert.match(s1.homeRows[0].label, /Stue sofalampe.*70%/);
  assert.equal(s1.homeRows[0].actionLabel, 'Sluk');
  assert.equal(JSON.parse(s1.homeRows[0].dimUp).brightnessPct, 80);
  assert.equal(JSON.parse(s1.homeRows[0].dimUp).expectedBrightnessPct, 70);
  assert.equal(JSON.parse(s1.homeRows[0].dimDown).brightnessPct, 60);
  assert.equal(s1.homeRows[1].visible, true);
  assert.match(s1.homeRows[1].label, /Kaffemaskine/);
  assert.equal(s1.homeRows[2].visible, true);
  assert.match(s1.homeRows[2].label, /Aftenhygge/);
  assert.equal(s1.homeRows[2].actionLabel, 'Aktivér');

  // Dismissal latch & re-engage
  assert.equal(s2.activeMode, 0, 'manual dismiss exits Musik immediately');
  assert.equal(s3.activeMode, 0, 'same playing track must not immediately re-hijack screen');
  assert.equal(s4.activeMode, 0, 'paused playback stays in Overblik');
  assert.equal(s5.activeMode, 1, 'new playback after pause re-engages auto Musik focus');

  // Kill switch
  assert.equal(s6.activeMode, 0, 'stopped status exits Musik focus');
  assert.equal(s6.music.playAction, '');
  assert.equal(s6.homeRows[0].mainAction, '');
  assert.equal(s6.homeRows[0].dimUp, '');
  assert.equal(s7.actionsAllowed, false, 'stale >45s locks all actions');
});

test('v10.5.1 ESP32 C++ firmware clears sensitive media on 401/403 & disconnect, enforces post-action freshness lock, and handles reminder fallbacks + read-only/legacy snapshots', { skip: CPP_SKIP }, async t => {
  const runHarness = buildCompiledHarness(t);
  const now = new Date('2026-12-30T12:15:00.000Z');
  const { homeState, homeControl } = makeHomeFixtures(now, { playing: true, lightOn: true, brightnessPct: 70 });

  // 1) Deadlines, next_event, and header[type=alerts] reminder fallbacks
  const deadlinesSnap = await buildKioskSnapshot({
    layout: { pages: [{ id: 'p', title: 'Overblik', widgets: [{ id: 'd1', type: 'deadlines', title: 'Frister', config: {} }] }] },
    device: { id: 'dev-1', scopes: ['read:snapshot'] },
    now,
    getOpenDeadlines: async () => [{ title: 'Årsopgørelse', dueDate: '2026-12-31' }],
  });
  const nextEventSnap = await buildKioskSnapshot({
    layout: { pages: [{ id: 'p', title: 'Overblik', widgets: [{ id: 'e1', type: 'next_event', title: 'Kalender', config: {} }] }] },
    device: { id: 'dev-1', scopes: ['read:snapshot'] },
    now,
    getCalendarEvents: async () => [{ summary: 'Tandlæge', start: '2026-12-30T14:00:00Z' }],
  });
  const headerAlertsSnap = await buildKioskSnapshot({
    layout: {
      headerWidgets: ['clock', 'weather', 'alerts'],
      pages: [{ id: 'p', title: 'Overblik', widgets: [{ id: 'c1', type: 'clock_weather', title: 'Vejr', config: {} }] }],
    },
    device: { id: 'dev-1', scopes: ['read:snapshot'] },
    now,
    getPendingApprovalsCount: async () => 3,
  });

  // 2) Device WITHOUT read:media or act:smarthome (strict read-only projection)
  const readOnlySnap = await buildKioskSnapshot({
    layout: {
      mediaFocus: true,
      pages: [{
        id: 'home',
        title: 'Entré',
        widgets: [
          { id: 'w-sonos', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } },
          { id: 'w-light', type: 'ha_action', title: 'Stue lys', config: { domain: 'light', service: 'toggle', entityId: 'light.stue' } },
        ],
      }],
    },
    device: { id: 'dev-hall', name: 'Entré', scopes: ['read:snapshot'] },
    now,
    getHomeState: async () => homeState,
    getHomeControl: async () => homeControl,
  });

  // 3) Scoped playing snapshot for auth-revocation & post-action freshness lock tests
  const scopedPlayingSnap = await buildKioskSnapshot({
    layout: {
      mediaFocus: true,
      nightMode: { enabled: true, startHour: 0, endHour: 23, brightness: 5 },
      pages: [{
        id: 'home',
        title: 'Køkken',
        widgets: [
          { id: 'w-sonos', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } },
          { id: 'w-light', type: 'ha_action', title: 'Stue lys', config: { domain: 'light', service: 'toggle', entityId: 'light.stue' } },
        ],
      }],
    },
    device: { id: 'dev-kitchen', name: 'Køkken', scopes: ['read:snapshot', 'read:media', 'act:smarthome'] },
    now,
    getHomeState: async () => homeState,
    getHomeControl: async () => homeControl,
  });

  // 4) Legacy 2x2 snapshot (no focus, no controls, no status.brightness)
  const legacySnap = {
    layout: {
      header: [{ type: 'clock', text: '12:15' }],
      pages: [{
        id: 'main',
        title: 'Overblik',
        tiles: [
          { id: 't0', type: 'clock_weather', title: 'Vejr', value: '6°C', sub: 'Klart', action: null },
          { id: 't1', type: 'dk2_energy', title: 'Elpris', value: '1,25 kr', sub: 'Nu', action: null },
        ],
      }],
    },
  };

  const playPayload = JSON.stringify({ type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' });
  const results = runHarness([
    { op: 'snapshot', nowMs: 1000, json: JSON.stringify(deadlinesSnap) },
    { op: 'snapshot', nowMs: 1100, json: JSON.stringify(nextEventSnap) },
    { op: 'snapshot', nowMs: 1200, json: JSON.stringify(headerAlertsSnap) },
    { op: 'snapshot', nowMs: 1300, json: JSON.stringify(readOnlySnap) },
    // Playing snapshot -> active Musik focus + clamped night brightness (5 -> 10)
    { op: 'snapshot', nowMs: 2000, json: JSON.stringify(scopedPlayingSnap) },
    // Action dispatch -> immediately invalidates freshness; duplicate is rejected; response keeps fresh=false!
    { op: 'begin_action', nowMs: 2100, payload: playPayload },
    { op: 'begin_action', nowMs: 2110, payload: playPayload },
    { op: 'finish_action', nowMs: 2200 },
    { op: 'begin_action', nowMs: 2250, payload: playPayload },
    // Fresh snapshot re-enables actions
    { op: 'snapshot', nowMs: 2500, json: JSON.stringify(scopedPlayingSnap) },
    // 401/403 auth revoked -> clears sensitive music metadata on BOTH music view & overview tile, exits Musik
    { op: 'auth_revoked', nowMs: 2600 },
    // Re-apply playing snapshot, then disconnect -> clears sensitive metadata & exits Musik
    { op: 'snapshot', nowMs: 3000, json: JSON.stringify(scopedPlayingSnap) },
    { op: 'stale_disconnect', nowMs: 3100 },
    // Legacy snapshot fallback -> hides tiles 2..5, keeps overview cleanly
    { op: 'snapshot', nowMs: 4000, json: JSON.stringify(legacySnap) },
  ]);

  assert.match(results[0].reminderStrip, /Frister:/, 'reads deadlines widget');
  assert.match(results[1].reminderStrip, /Kalender:.*Tandlæge/, 'reads next_event widget');
  assert.match(results[2].reminderStrip, /Godkendelser:\s*3 godk\./, 'falls back to header[type=alerts]');

  // Read-only device
  assert.equal(results[3].activeMode, 0, 'device without read:media never auto-focuses Musik');
  assert.equal(results[3].music.playAction, '');
  assert.equal(results[3].homeRows[0].mainAction, '');
  assert.equal(results[3].homeRows[0].dimUp, '');

  // Night brightness clamp + active focus
  assert.equal(results[4].activeMode, 1);
  assert.equal(results[4].brightnessPct, 10, 'clamps night brightness safely to >=10%');

  // Single-flight + post-action freshness lock (no duplicate / no action until new snapshot!)
  assert.equal(results[5].accepted, true, 'first action accepted');
  assert.equal(results[5].fresh, false, 'begin_action invalidates freshness immediately');
  assert.equal(results[6].accepted, false, 'duplicate action while busy is rejected');
  assert.equal(results[7].fresh, false, 'finish_action keeps fresh=false until fresh snapshot applied');
  assert.equal(results[7].actionsAllowed, false, 'actions stay disabled after action response until snapshot');
  assert.equal(results[8].accepted, false, 'second action before fresh snapshot is rejected');
  assert.equal(results[9].actionsAllowed, true, 'fresh snapshot re-enables actions');

  // 401/403 auth revoked clears ALL sensitive music metadata & overview sonos tile
  assert.equal(results[10].fresh, false);
  assert.equal(results[10].activeMode, 0, 'auth revocation exits Musik mode');
  assert.equal(results[10].music.hasZone, false);
  assert.equal(results[10].music.track, '—');
  assert.equal(results[10].music.playAction, '');
  assert.equal(results[10].tiles[0].value, '—', 'overview sonos tile value scrubbed on auth revoke');
  assert.equal(results[10].tiles[0].sub, '', 'overview sonos tile track scrubbed on auth revoke');

  // Disconnect / stale clears sensitive music metadata & exits Musik
  assert.equal(results[12].activeMode, 0, 'disconnect exits Musik mode');
  assert.equal(results[12].music.track, '—');
  assert.equal(results[12].tiles[0].sub, '');

  // Legacy 2x2 snapshot compatibility
  assert.equal(results[13].activeMode, 0);
  assert.equal(results[13].tiles[0].visible, true);
  assert.equal(results[13].tiles[1].visible, true);
  assert.equal(results[13].tiles[2].visible, false);
  assert.equal(results[13].tiles[4].visible, false);
  assert.equal(results[13].tiles[5].visible, false);
});

for (const profile of PROFILES) {
  test(`v10.5.1 ESP32 YAML profile hygiene & security (${profile.file})`, () => {
    const yaml = readFileSync(resolve(esp32Dir, profile.file), 'utf8');

    // No embedded secrets; strict TLS CA pinning & discovery preserved
    assert.doesNotMatch(yaml, /Bearer\s+[A-Za-z0-9._-]{12,}/, 'must never embed a literal bearer token');
    assert.match(yaml, /Authorization:\s*!secret\s+astinus_kiosk_bearer/);
    assert.match(yaml, /ssid:\s*!secret\s+wifi_ssid/);
    assert.match(yaml, /password:\s*!secret\s+wifi_password/);
    assert.match(yaml, /verify_ssl:\s*true/);
    assert.match(yaml, /follow_redirects:\s*false/);
    assert.match(yaml, /ca_certificate_path:\s*ubuntu-ca\.pem/);
    assert.match(yaml, /astinus\.local/);
    assert.match(yaml, /ASTINUS-ESP32-Kiosk\/2\.0-layout-dev/);
    assert.match(yaml, /astinus_kiosk_logic\.h/);

    // Valid ESPHome 2026.12.3 LVGL schema (no invalid pad_hor/pad_ver, long_mode truncation enabled)
    assert.doesNotMatch(yaml, /\bpad_hor\s*:/, 'must not use invalid LVGL pad_hor');
    assert.doesNotMatch(yaml, /\bpad_ver\s*:/, 'must not use invalid LVGL pad_ver');
    assert.match(yaml, /long_mode:\s*DOT/, 'truncates long Danish labels cleanly');

    // Hardware profile & drivers
    assert.match(yaml, new RegExp(`platform:\\s*${profile.displayPlatform}`));
    assert.match(yaml, new RegExp(`model:\\s*${profile.displayModel}`));
    assert.match(yaml, new RegExp(`platform:\\s*${profile.touchPlatform}`));
    assert.match(yaml, new RegExp(`width:\\s*${profile.width}`));
    assert.match(yaml, new RegExp(`height:\\s*${profile.height}`));
    assert.equal(yaml.includes('\t'), false, `${profile.file} must not contain tabs`);
  });
}

test('v10.5.1 ESP32 480x320 profile preserves verified hardware pinout and touch calibration', () => {
  const yaml = readFileSync(resolve(esp32Dir, 'astinus-discovery-480x320.yaml'), 'utf8');
  for (const pin of ['GPIO12', 'GPIO11', 'GPIO18', 'GPIO16', 'GPIO15', 'GPIO10', 'GPIO9', 'GPIO4', 'GPIO17', 'GPIO8']) {
    assert.match(yaml, new RegExp(pin), `preserves verified ${pin}`);
  }
  const display = yaml.split('\ndisplay:\n')[1].split('\ntouchscreen:\n')[0];
  const touch = yaml.split('\ntouchscreen:\n')[1].split('\n    calibration:')[0];
  assert.match(display, /transform:\s+swap_xy: true\s+mirror_x: true\s+mirror_y: true/);
  assert.match(touch, /platform: xpt2046/);
  assert.match(touch, /transform:\s+swap_xy: true\s+mirror_x: false\s+mirror_y: false/);
  assert.match(yaml, /x_min:\s*364/);
  assert.match(yaml, /x_max:\s*3734/);
  assert.match(yaml, /y_min:\s*477/);
  assert.match(yaml, /y_max:\s*3711/);
});

test('v10.5.1 ESP32 480x480 profile uses GUITION-4848S040, PWM backlight, and board-documented GPIO19/45 I2C', () => {
  const yaml = readFileSync(resolve(esp32Dir, 'astinus-discovery-480x480.yaml'), 'utf8');
  assert.match(yaml, /model:\s*GUITION-4848S040/);
  assert.match(yaml, /pin:\s*GPIO38/);
  assert.match(yaml, /sda:\s*GPIO19/);
  assert.match(yaml, /number:\s*GPIO45/);
  assert.match(yaml, /ignore_strapping_warning:\s*true/);
  assert.match(yaml, /id\(screen_backlight\)\.turn_on\(\)/);
});

test('v10.5.1 ESP32 480x320 keeps all three bottom navigation rows inside the visible panel', () => {
  const yaml = readFileSync(resolve(esp32Dir, 'astinus-discovery-480x320.yaml'), 'utf8');
  // Inspect the actual fixed-layout YAML geometry without introducing a YAML dependency.
  const lines = yaml.split('\n');
  function block(id) {
    const index = lines.findIndex(line => line.trim() === 'id: ' + id || line.trim() === '- id: ' + id);
    assert.ok(index >= 0, 'missing ' + id);
    const indent = lines[index].search(/\S/);
    const isPage = lines[index].trimStart().startsWith('- id:');
    const end = lines.findIndex((line, i) => i > index && line.trim() &&
      !line.trimStart().startsWith('#') && (isPage ? line.search(/\S/) <= indent : line.search(/\S/) < indent));
    return { lines: lines.slice(index + 1, end === -1 ? lines.length : end), indent: indent + (isPage ? 2 : 0) };
  }
  function prop(id, key, nested = 0) {
    const children = block(id);
    const found = children.lines.find(line => line.search(/\S/) === children.indent + nested && line.trimStart().startsWith(key + ':'));
    assert.ok(found, id + ' missing ' + key);
    return found.trim().slice(key.length + 1).trim();
  }
  const n = (id, name) => Number(prop(id, name));
  const bottom = id => n(id, 'y') + n(id, 'height');
  for (const [prefix, page, content, nav] of [
    ['ov', 'overview_page', 'tile_grid', ['prev_page_btn', 'nav_ov_overview', 'nav_ov_music', 'nav_ov_home', 'next_page_btn']],
    ['mu', 'music_page', 'mu_controls_row', ['nav_mu_overview', 'nav_mu_music', 'nav_mu_home']],
    ['hm', 'home_page', 'home_list', ['nav_hm_overview', 'nav_hm_music', 'nav_hm_home']],
  ]) {
    const footer = prefix + '_footer_nav';
    const status = prefix + '_status_line';
    assert.ok(bottom(content) <= n(status, 'y'), page + ' content overlaps status');
    assert.ok(bottom(status) + 2 <= n(footer, 'y'), page + ' status overlaps nav');
    assert.ok(bottom(footer) <= 310, page + ' must reserve at least 10px at bottom');
    assert.equal(prop(page, 'pad_all'), '0');
    assert.equal(prop(page, 'scrollable'), 'false');
    assert.equal(prop(footer, 'scrollable'), 'false');
    assert.ok(n(footer, 'x') >= 6 && n(footer, 'x') + n(footer, 'width') <= 474);
    const innerHeight = n(footer, 'height') - n(footer, 'pad_top') - n(footer, 'pad_bottom');
    const innerWidth = n(footer, 'width') - n(footer, 'pad_left') - n(footer, 'pad_right');
    assert.ok(nav.every(id => n(id, 'height') >= 40 && n(id, 'height') <= innerHeight));
    assert.ok(nav.reduce((sum, id) => sum + n(id, 'width'), 0) <= innerWidth);
  }
  const homeRows = [0, 1, 2, 3].reduce((sum, i) => sum + n('home_row_' + i, 'height'), 0);
  assert.ok(homeRows + 3 * Number(prop('home_list', 'pad_row', 2)) + 2 * n('home_list', 'pad_all') <= n('home_list', 'height'));
});

test('LVGL 2 layout choices roundtrip through real scoped snapshot, invalid layouts rejected', async () => {
  const page = { id: 'one', title: 'One', arrangement: 'focus',
    widgets: [{ id: 'w1', type: 'clock_weather' }] };
  const layout = normalizeKioskLayout({ columns: 3, pages: [page] }, { strict: true });
  assert.equal(layout.pages[0].arrangement, 'focus');
  const snapshot = await buildKioskSnapshot({ layout, device: { scopes: ['read:snapshot'] } });
  assert.equal(snapshot.layout.columns, 3);
  assert.equal(snapshot.layout.pages[0].arrangement, 'focus');
  assert.equal(snapshot.layout.pages[0].tiles[0].action ?? null, null);
  assert.throws(() => normalizeKioskLayout({ pages: [{ ...page, arrangement: 'evil' }] }, { strict: true }), /Ukendt layoutvisning/);
  assert.equal(normalizeKioskLayout({ pages: [{ ...page, arrangement: 'evil' }] }).pages[0].arrangement, undefined);
});

test('LVGL 2 geometry: all counts, both column counts, both panels, and each arrangement remain in bounds', { skip: CPP_SKIP }, async t => {
  const run = buildCompiledHarness(t);
  for (const height of [208, 356]) for (const columns of [2, 3]) for (const arrangement of ['auto','equal','focus']) for (let count = 1; count <= 6; count++) {
    const widgets = Array.from({ length: count }, (_, n) => ({ id: 'w' + n, type: 'clock_weather', title: 'Test ' + n }));
    const layout = { columns, pages: [{ id:'page', title:'Grid', arrangement, widgets }] };
    const snap = await buildKioskSnapshot({ layout, device: { scopes: ['read:snapshot'] } });
    const output = run([{ op: 'snapshot', json: JSON.stringify(snap) }, ...widgets.map((_, index) => ({ op: 'geometry', index, height }))]);
    const rects = output.slice(1);
    const margin = height === 356 ? 8 : 4;
    for (const r of rects) {
      assert.ok(r.x >= margin && r.y >= margin && r.x + r.w <= 480-margin && r.y + r.h <= height - margin);
      assert.ok(r.w >= 140 && r.h >= 60, JSON.stringify({ height, columns, arrangement, count, r }));
    }
    for (let i=0; i<count; i++) for (let j=i+1; j<count; j++) {
      const a=rects[i], b=rects[j];
      assert.ok(a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y, 'no overlap');
    }
    if (count === 1 || (arrangement === 'focus' && count <= 1+2*columns)
        || (arrangement === 'auto' && columns===2 && count===3)) assert.equal(rects[0].w, 480-2*margin);
  }
});

test('LVGL 2 overview touch is consumed exactly once and discarded on a replacement snapshot or disconnect', { skip: CPP_SKIP }, t => {
  const run = buildCompiledHarness(t);
  const old = { layout:{ pages:[{ tiles:[{ type:'quick_capture_btn', action:{ type:'quick_capture', text:'one' } }] }] } };
  const replacement = structuredClone(old);
  replacement.layout.pages[0].tiles[0].action.text = 'two';
  const snap = json => ({ op:'snapshot',json:JSON.stringify(json), nowMs:100 });
  const result = run([snap(old),{op:'arm_tile',index:0},snap(replacement),{op:'consume_tile',index:0},
    {op:'arm_tile',index:0},{op:'consume_tile',index:0},{op:'consume_tile',index:0},
    {op:'arm_tile',index:0},{op:'stale_disconnect'},{op:'consume_tile',index:0}]);
  assert.equal(result[1].armed,true);
  assert.equal(result[3].match,false);
  assert.equal(result[5].match,true);
  assert.equal(result[6].match,false);
  assert.equal(result[9].match,false);
});

// ZIP local entries are stored uncompressed by the deliberately bounded
// exporter. CI independently extracts with Python zipfile including CRC checks.
function readSourceZip(bytes) {
  const files = new Map();
  let pos = 0;
  while (bytes.readUInt32LE(pos) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(pos + 8), 0);
    const length = bytes.readUInt32LE(pos + 18);
    const nameLen = bytes.readUInt16LE(pos + 26);
    const extraLen = bytes.readUInt16LE(pos + 28);
    const name = bytes.toString('ascii', pos + 30, pos + 30 + nameLen);
    const start = pos + 30 + nameLen + extraLen;
    assert.ok(!files.has(name), 'unique entry');
    files.set(name, bytes.subarray(start, start + length));
    pos = start + length;
  }
  assert.equal(bytes.readUInt32LE(pos), 0x02014b50, 'central directory');
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50, 'end of archive');
  assert.equal(bytes.readUInt16LE(bytes.length - 12), files.size);
  return files;
}

test('LVGL 2 source package ships exact allowlisted hardware sources, font, licence and manifest; no credentials/binary', async () => {
  for (const profile of ['480x320', '480x480']) {
    const bundle = await buildLvgl2FirmwareBundle({ profile });
    assert.equal(bundle.filename, 'astinus-lvgl2-' + profile + '.zip');
    assert.ok(bundle.bytes.length < 512 * 1024);
    assert.deepEqual(bundle.bytes, (await buildLvgl2FirmwareBundle({ profile })).bytes, 'deterministic package');
    const files = readSourceZip(bundle.bytes);
    const yamlName = 'astinus-discovery-' + profile + '.yaml';
    assert.deepEqual([...files.keys()], [yamlName, 'astinus_kiosk_logic.h', 'fonts/AtkinsonHyperlegible-Regular.ttf',
      'fonts/OFL.txt', 'secrets.yaml.example', 'ota-local.yaml.example', 'BUILD-README.txt', 'manifest.json']);
    for (const name of [yamlName, 'astinus_kiosk_logic.h', 'fonts/AtkinsonHyperlegible-Regular.ttf', 'fonts/OFL.txt', 'secrets.yaml.example', 'ota-local.yaml.example']) {
      assert.deepEqual(files.get(name), readFileSync(resolve(esp32Dir, name)), name + ' is exact checked-in source');
    }
    const manifest = JSON.parse(files.get('manifest.json'));
    assert.equal(manifest.profile, profile);
    assert.equal(manifest.installationAuthorized, false);
    assert.deepEqual(manifest.requiresLocal, ['secrets.yaml', 'ubuntu-ca.pem']);
    for (const { path, sha256, bytes } of manifest.files) {
      assert.equal(files.get(path).length, bytes);
      assert.equal(createHash('sha256').update(files.get(path)).digest('hex'), sha256);
    }
    assert.equal(manifest.files.length, files.size - 1);
    assert.match(files.get(yamlName).toString(), /verify_ssl: true/);
    assert.doesNotMatch(files.get(yamlName).toString(), /^ota:/m);
    assert.match(files.get('ota-local.yaml.example').toString(), /password: !secret astinus_ota_password/);
    assert.match(files.get(yamlName).toString(), /Authorization: !secret astinus_kiosk_bearer/);
  }
  await assert.rejects(() => buildLvgl2FirmwareBundle({ profile: '../../secrets.yaml' }), /hardwareprofil/);
  await assert.rejects(() => buildLvgl2FirmwareBundle({ profile: '480x320', serverUrl: 'http://example.test' }), /HTTPS/);
  await assert.rejects(() => buildLvgl2FirmwareBundle({ profile: '480x320', serverUrl: 'https://example.test/private' }), /HTTPS/);
});

test('LVGL 2 export uses only validated configured HTTPS origin and safely quoted device substitutions', async () => {
  const { bytes } = await buildLvgl2FirmwareBundle({ profile:'480x320', serverUrl:'https://kiosk.example.test:8443',
    deviceName:'Astinus-Test 01', friendlyName:'Entré "1" ${secret}\nnext' });
  const yaml = readSourceZip(bytes).get('astinus-discovery-480x320.yaml').toString();
  assert.match(yaml, /primary_host: "kiosk\.example\.test"/);
  assert.match(yaml, /endpoint_port: "8443"/);
  assert.match(yaml, /device_name: "astinus-test-01"/);
  assert.doesNotMatch(yaml, /\$\{secret\}/);
  const localSource = readFileSync(resolve(esp32Dir, 'astinus-discovery-480x320.yaml'), 'utf8');
  assert.equal(yaml.split('\n').filter(l => !/^  (primary_host|endpoint_port|device_name|friendly_name):/.test(l)).join('\n'),
    localSource.split('\n').filter(l => !/^  (primary_host|endpoint_port|device_name|friendly_name):/.test(l)).join('\n'),
    'only four validated substitutions change');
});

test('LVGL 2 detail lists use actual bounded public records and retain stopped/legacy summary', { skip: CPP_SKIP }, async t => {
  const run = buildCompiledHarness(t);
  const now = new Date('2027-01-01T10:00:00Z');
  const layout = { pages:[{ id:'p', widgets:[{id:'transit',type:'transit_next'},{id:'energy',type:'dk2_energy'}] }] };
  const transit = {mode:'movia', feed:'stale', next:{line:'5C',effectiveTime:'11:05'},
    departures:[{line:'5C',effectiveTime:'11:05',direction:'Husum'},
      {line:'S',scheduledTime:'11:07',cancelled:true}, {line:'1A',effectiveTime:'11:09'},
      {line:'extra',effectiveTime:'11:12'}]};
  const hours = [9,10,11,12,13].map(h => ({hourUTC:`2027-01-01T${String(h).padStart(2,'0')}:00:00Z`,
    hourDK:`2027-01-01T${String(h+1).padStart(2,'0')}:00:00`,priceDkkPerKwh:h-10}));
  const args = {layout, now, device:{scopes:['read:snapshot']}, getTransit:async()=>transit,
    getEnergyWeather:async()=>({spotPrices:{available:true,current:hours[1],hours}})};
  const snap = await buildKioskSnapshot(args);
  const [a,b] = snap.layout.pages[0].tiles;
  assert.deepEqual(a.detail.rows, ['5C 11:05 Planlagt/ældre','S 11:07 Aflyst','1A 11:09 Planlagt/ældre']);
  assert.deepEqual(b.detail.rows, ['11:00 · 0,00 kr/kWh','12:00 · 1,00 kr/kWh','13:00 · 2,00 kr/kWh']);
  assert.equal(a.action,null); assert.equal(b.action,null);
  const stopped = await buildKioskSnapshot({...args,stopped:true});
  assert.equal(stopped.layout.pages[0].tiles.some(tile=>tile.detail),false);
  const unavailable = await buildKioskSnapshot({...args,getEnergyWeather:async()=>null});
  assert.equal(unavailable.layout.pages[0].tiles[1].value,'Utilgængelig');
  const malformed = structuredClone(snap);
  malformed.layout.pages[0].tiles[0].detail.rows=['bad\nline','x'.repeat(97),'single'];
  const command = json=>({op:'snapshot',json:JSON.stringify(json),nowMs:1000});
  const result = run([command(snap),{op:'stale_disconnect'},command(malformed),command(stopped)]);
  assert.equal(result[0].tiles[0].detail,a.detail.rows.join('\n'));
  assert.equal(result[0].tiles[1].detail,b.detail.rows.join('\n'));
  assert.equal(result[1].tiles[0].detail,'');
  assert.equal(result[2].tiles[0].detail,'');
  assert.equal(result[3].tiles[1].detail,'');
});
