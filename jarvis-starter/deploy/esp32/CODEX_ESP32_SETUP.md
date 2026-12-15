# Codex Handoff — ASTINUS ESP32-S3 4.0" 480×320 Setup & Flashing Guide

> **Instructions for Codex:** Follow this guide step-by-step to verify hardware, calibrate touch, and flash the live ASTINUS dashboard onto the ESP32-S3. **Do NOT generate firmware from scratch** — use the existing, tested PlatformIO diagnostic project and ESPHome config in this folder.

---

## Hardware Target & Pinout (Single Source of Truth)

- **MCU:** Dual USB-C **ESP32-S3 N16R8** (16 MB QIO Flash, 8 MB Octal PSRAM)
- **Display:** Red PCB **4.0" TFT SPI 480×320 V1.1** (**ST7796S** write-only on `SPI2` + **XPT2046** resistive touch on separate `SPI3`, `LED` hardwired to second `3V3` pin)
- **Pinout header:** [`platformio-diagnostic/include/pin_config.h`](./platformio-diagnostic/include/pin_config.h)

| Signal | ESP32-S3 GPIO | Bus / Notes |
|---|---|---|
| `LCD_CS` | `GPIO10` | `SPI2` (FSPI) |
| `LCD_RST` | `GPIO4` | `SPI2` |
| `LCD_DC` | `GPIO9` | `SPI2` |
| `LCD_MOSI` | `GPIO11` | `SPI2` |
| `LCD_SCLK` | `GPIO12` | `SPI2` |
| `LCD_MISO` | `-1` | Unconnected (write-only) |
| `LCD_BL` | `-1` | Hardwired to `3V3` (always on) |
| `TOUCH_CLK` | `GPIO18` | `SPI3` (HSPI) |
| `TOUCH_CS` | `GPIO17` | `SPI3` |
| `TOUCH_MOSI` | `GPIO16` | `SPI3` |
| `TOUCH_MISO` | `GPIO15` | `SPI3` |
| `TOUCH_IRQ` | `GPIO8` | `SPI3` |

---

## Phase 1 — Hardware Verification & Touch Calibration (PlatformIO)

Start with [`platformio-diagnostic/`](./platformio-diagnostic/) to verify flash, PSRAM, colours, orientation, and touch before flashing ESPHome.

### 1. Detect COM port & probe the board
```powershell
pio device list
# Replace COM5 with the detected port:
python -m esptool --port COM5 chip_id
python -m esptool --port COM5 flash_id
```

### 2. Take a 16 MB factory flash backup (outside git!)
```powershell
mkdir C:\Projects\Astinus-Backups -Force
python -m esptool --port COM5 --baud 460800 read_flash 0x0 0x1000000 C:\Projects\Astinus-Backups\esp32s3-n16r8-factory-16mb.bin
(Get-Item C:\Projects\Astinus-Backups\esp32s3-n16r8-factory-16mb.bin).Length
# Expected: 16777216 bytes (16 MB)
```

### 3. Build, upload & monitor the diagnostic firmware
```powershell
cd jarvis-starter\deploy\esp32\platformio-diagnostic
pio run -t upload --upload-port COM5
pio device monitor -b 115200 --port COM5
```

### 4. Verify hardware output
1. Serial logs confirm `Flash size: 16.00 MB` and `PSRAM found: YES | size: 8.00 MB`.
2. Screen cycles **Red → Green → Blue → White → Black**, then shows **ASTINUS** with labelled corners (`TL`, `TR`, `BL`, `BR`).
   - If red and blue are swapped or colours are inverted, note the fix (`rgb_order` / `invert_colors`) for Phase 2.
   - If the screen is upside down, note the required rotation (`90` vs `270`) for Phase 2.
3. Tap the 4 inset calibration targets, then tap the green center target.
4. Press **RST** on the board and confirm serial prints `[NVS] Loaded calibration: ...` and taps land accurately.
   - Serial commands: `recal` (re-run calibration), `clear` (redraw test screen).

---

## Phase 2 — Live ASTINUS Dashboard (ESPHome + LVGL)

Once Phase 1 passes, flash [`astinus-kiosk-480x320.yaml`](./astinus-kiosk-480x320.yaml). It already contains the matching dual-SPI ST7796S + XPT2046 pinout and the fixed YAML quoting (`friendly_name: 'ASTINUS 4" 480x320 Display'`).

### 1. Create `secrets.yaml` (never commit!)
Copy [`secrets.yaml.example`](./secrets.yaml.example) to `secrets.yaml` in the same directory (`jarvis-starter/deploy/esp32/secrets.yaml`) and fill in:
```yaml
wifi_ssid: "YOUR_WIFI_NAME"
wifi_password: "YOUR_WIFI_PASSWORD"
# Create a scoped token in ASTINUS Web UI -> Agenter -> 4" Kiosk -> Opret kiosk-token
# Keep the "Bearer " prefix!
astinus_kiosk_bearer: "Bearer astk_REPLACE_WITH_YOUR_KIOSK_TOKEN"
```

### 2. Set the ASTINUS server LAN URL
In [`astinus-kiosk-480x320.yaml`](./astinus-kiosk-480x320.yaml), update `astinus_url` under `substitutions:` to point to the local ASTINUS server's dedicated LAN Kiosk port (`8788`):
```yaml
substitutions:
  astinus_url: "http://<ASTINUS_SERVER_LAN_IP>:8788"
```
*(If Phase 1 required a different colour order, inversion, or rotation, apply the same setting under `display:` in `astinus-kiosk-480x320.yaml`.)*

### 3. Validate YAML before compiling (mandatory)
```powershell
cd jarvis-starter\deploy\esp32
esphome config astinus-kiosk-480x320.yaml
```
Confirm `esphome config` exits `0` with zero YAML/schema errors before compiling or flashing.

### 4. Compile & flash
```powershell
esphome run astinus-kiosk-480x320.yaml
```

### 5. Verify live dashboard
- Confirm Wi-Fi connects and ESPHome logs successful `GET ${astinus_url}/api/kiosk/snapshot` responses.
- Confirm the LVGL tiles render cleanly and tapping a tile triggers the configured action.
- **No reflashing needed for layout changes:** tiles, presets, and night mode are configured directly in ASTINUS Web UI (**Agenter → 4" Kiosk**).
