# ASTINUS 4.0" 480×320 Diagnostic & Touch Calibration Firmware (Milestone 1)

Hardware target:
- **MCU:** Dual USB-C **ESP32-S3 N16R8** (16 MB QIO Flash, 8 MB Octal PSRAM)
- **Display:** Red PCB **4.0" TFT SPI 480×320 V1.1** (**ST7796S** write-only on `SPI2` + **XPT2046** touch on separate `SPI3`, `LED` hardwired to second `3V3` pin)

All GPIO assignments live in a single header: [`include/pin_config.h`](include/pin_config.h).

---

## Windows PowerShell Workflow (`C:\Projects\Astinus-Display`)

### 1. Detect COM port & probe the ESP32-S3
```powershell
pio device list
# Replace COM5 with your detected port:
python -m esptool --port COM5 chip_id
python -m esptool --port COM5 flash_id
```

### 2. Full 16 MB Flash Backup (outside git!)
```powershell
mkdir C:\Projects\Astinus-Backups -Force
python -m esptool --port COM5 --baud 460800 read_flash 0x0 0x1000000 C:\Projects\Astinus-Backups\esp32s3-n16r8-factory-16mb.bin
(Get-Item C:\Projects\Astinus-Backups\esp32s3-n16r8-factory-16mb.bin).Length
# Expected: 16777216 bytes (16 MB)
```

### 3. Build, Upload & Monitor
Copy this folder to `C:\Projects\Astinus-Display` and run:
```powershell
cd C:\Projects\Astinus-Display
pio run -t upload --upload-port COM5
pio device monitor -b 115200 --port COM5
```

### 4. What to Verify
1. Serial prints `Flash size: 16.00 MB` and `PSRAM found: YES | size: 8.00 MB`.
2. Screen cycles **Red → Green → Blue → White → Black**, then displays **ASTINUS** with a gold/vellum border and labelled corners (`TL`, `TR`, `BL`, `BR`).
3. Tap the 4 inset calibration targets, then tap the green center target to verify accuracy.
4. Calibration is saved to NVS (`astinus_cal`). Press **RST** on the board and confirm serial logs `[NVS] Loaded calibration: ...` and every tap draws a marker at the exact spot.
5. Type `recal` in the serial monitor to re-run calibration, or `clear` to redraw the test screen.

---

## Next Step (Milestone 2 — Live ASTINUS Dashboard)
Once display orientation, colours, and touch calibration are verified, flash [`../astinus-kiosk-480x320.yaml`](../astinus-kiosk-480x320.yaml) via ESPHome with your `secrets.yaml` (it already has the exact same dual-SPI ST7796S + XPT2046 pinout baked in).
