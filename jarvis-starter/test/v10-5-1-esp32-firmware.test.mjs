import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const esp32Dir = resolve(__dirname, '../deploy/esp32');

const PROFILES = [
  { file: 'astinus-discovery-480x320.yaml', width: 480, height: 320, displayPlatform: 'mipi_spi', touchPlatform: 'xpt2046' },
  { file: 'astinus-discovery-480x480.yaml', width: 480, height: 480, displayPlatform: 'mipi_rgb', touchPlatform: 'gt911' },
];

for (const profile of PROFILES) {
  test(`v10.5.1 ESP32 dynamic firmware contract (${profile.file}): TLS, discovery, 3 modes, focus latch, controls, and stale/no-retry guards`, () => {
    const yaml = readFileSync(resolve(esp32Dir, profile.file), 'utf8');

    // 1. No embedded credentials or hardcoded bearer tokens; strict TLS CA pinning preserved
    assert.doesNotMatch(yaml, /Bearer\s+[A-Za-z0-9._-]{12,}/, 'must never embed a literal bearer token');
    assert.match(yaml, /Authorization:\s*!secret\s+astinus_kiosk_bearer/);
    assert.match(yaml, /ssid:\s*!secret\s+wifi_ssid/);
    assert.match(yaml, /password:\s*!secret\s+wifi_password/);
    assert.match(yaml, /verify_ssl:\s*true/);
    assert.match(yaml, /follow_redirects:\s*false/);
    assert.match(yaml, /ca_certificate_path:\s*ubuntu-ca\.pem/);
    assert.match(yaml, /astinus\.local/);
    assert.match(yaml, /ASTINUS-ESP32-Kiosk\/10\.5\.1-dynamic/);

    // 2. Hardware profile dimensions & drivers preserved
    assert.match(yaml, new RegExp(`platform:\\s*${profile.displayPlatform}`));
    assert.match(yaml, new RegExp(`platform:\\s*${profile.touchPlatform}`));
    assert.match(yaml, new RegExp(`width:\\s*${profile.width}`));
    assert.match(yaml, new RegExp(`height:\\s*${profile.height}`));
    assert.match(yaml, /AtkinsonHyperlegible-Regular\.ttf/);
    assert.match(yaml, /æøåÆØÅ/);

    // 3. Dynamic 3-mode LVGL architecture (Overblik, Musik, Hjem) + up to 6 adaptive tiles
    for (const pageId of ['overview_page', 'music_page', 'home_page']) {
      assert.match(yaml, new RegExp(`- id:\\s*${pageId}`), `defines LVGL page ${pageId}`);
      assert.match(yaml, new RegExp(`lvgl\\.page\\.show:\\s*${pageId}`), `switches to LVGL page ${pageId}`);
    }
    for (let i = 0; i < 6; i++) {
      assert.match(yaml, new RegExp(`id:\\s*tile_${i}\\b`), `defines adaptive tile_${i}`);
    }
    assert.match(yaml, /LV_OBJ_FLAG_HIDDEN/, 'hides unused tiles for legacy <=4 tile fallback');

    // 4. Automatic music focus + manual dismissal latch + transport/reminder visibility in Music mode
    assert.match(yaml, /root\["layout"\]\["focus"\]\["mode"\]/);
    assert.match(yaml, /root\["layout"\]\["mediaFocus"\]/);
    assert.match(yaml, /dismissed_focus_key/);
    assert.match(yaml, /id:\s*dismiss_music_focus/);
    assert.match(yaml, /mu_transport_lbl/);
    assert.match(yaml, /mu_notice_lbl/);

    // 5. Verbatim backend action serialization for Sonos & Hue dimming controls (never invented)
    assert.match(yaml, /serializeJson\(active_sonos\["action"\],\s*id\(music_play_action\)\)/);
    assert.match(yaml, /active_sonos\["media"\]\["controls"\]\["previousTrack"\]/);
    assert.match(yaml, /active_sonos\["media"\]\["controls"\]\["nextTrack"\]/);
    assert.match(yaml, /active_sonos\["media"\]\["controls"\]\["volumeDown"\]/);
    assert.match(yaml, /active_sonos\["media"\]\["controls"\]\["volumeUp"\]/);
    assert.match(yaml, /t\["light"\]\["controls"\]\["brightnessDown"\]/);
    assert.match(yaml, /t\["light"\]\["controls"\]\["brightnessUp"\]/);

    // 6. Stale (>45s), Wi-Fi disconnect, and single-flight no-auto-retry action guards
    assert.match(yaml, /45000U/);
    assert.match(yaml, /LV_STATE_DISABLED/);
    assert.match(yaml, /id\(action_busy\)/);
    assert.match(yaml, /id:\s*send_kiosk_action[\s\S]*mode:\s*single/);
    assert.match(yaml, /id:\s*sync_stale_button_states/);

    // 7. Basic YAML indentation hygiene (no tabs, balanced key-value lines)
    assert.equal(yaml.includes('\t'), false, `${profile.file} must not contain raw tab indentation`);
    const lines = yaml.split('\n');
    assert.ok(lines.length > 400, `${profile.file} should contain full 3-mode LVGL definition`);
  });
}

test('v10.5.1 ESP32 480x320 profile preserves verified hardware pinout and touch calibration', () => {
  const yaml = readFileSync(resolve(esp32Dir, 'astinus-discovery-480x320.yaml'), 'utf8');
  for (const pin of ['GPIO12', 'GPIO11', 'GPIO18', 'GPIO16', 'GPIO15', 'GPIO10', 'GPIO9', 'GPIO4', 'GPIO17', 'GPIO8']) {
    assert.match(yaml, new RegExp(pin), `preserves verified ${pin}`);
  }
  assert.match(yaml, /x_min:\s*364/);
  assert.match(yaml, /x_max:\s*3734/);
  assert.match(yaml, /y_min:\s*477/);
  assert.match(yaml, /y_max:\s*3711/);
});

test('v10.5.1 ESP32 480x480 profile includes PWM backlight night dimming and GT911 I2C pins', () => {
  const yaml = readFileSync(resolve(esp32Dir, 'astinus-discovery-480x480.yaml'), 'utf8');
  assert.match(yaml, /pin:\s*GPIO38/);
  assert.match(yaml, /sda:\s*GPIO19/);
  assert.match(yaml, /scl:\s*GPIO45/);
  assert.match(yaml, /root\["status"\]\["brightness"\]/);
  assert.match(yaml, /id\(screen_backlight\)\.turn_on\(\)/);
});
