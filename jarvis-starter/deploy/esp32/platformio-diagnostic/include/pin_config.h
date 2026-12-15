#pragma once

// ============================================================================
// ASTINUS Hallway Touchscreen — Single-Source Pin Configuration
// Board:   Dual USB-C ESP32-S3 N16R8 (16 MB Flash / 8 MB Octal PSRAM)
// Display: Red PCB 4.0" TFT SPI 480x320 V1.1 (ST7796S + XPT2046)
// Wiring matches Astinus-ESP32.md verbatim (left header, printed GPIO numbers).
// ============================================================================

// LCD SPI bus (SPI2_HOST / FSPI) — write-only (SDO/MISO intentionally unconnected)
constexpr int PIN_LCD_CS    = 10; // Position 3: CS
constexpr int PIN_LCD_RST   = 4;  // Position 4: RESET
constexpr int PIN_LCD_DC    = 9;  // Position 5: DC/RS
constexpr int PIN_LCD_MOSI  = 11; // Position 6: SDI (MOSI)
constexpr int PIN_LCD_SCLK  = 12; // Position 7: SCK
constexpr int PIN_LCD_MISO  = -1; // Position 9: SDO (MISO) — Unconnected (write-only)
constexpr int PIN_LCD_BL    = -1; // Position 8: LED wired directly to second 3V3 (always on)

// Touch SPI bus (SPI3_HOST / HSPI) — separate bus for XPT2046
constexpr int PIN_TOUCH_CLK  = 18; // Position 10: T_CLK
constexpr int PIN_TOUCH_CS   = 17; // Position 11: T_CS
constexpr int PIN_TOUCH_MOSI = 16; // Position 12: T_DIN
constexpr int PIN_TOUCH_MISO = 15; // Position 13: T_DO
constexpr int PIN_TOUCH_IRQ  = 8;  // Position 14: T_IRQ

// Panel geometry & initial conservative SPI clock
constexpr uint16_t PANEL_RAW_WIDTH  = 320;
constexpr uint16_t PANEL_RAW_HEIGHT = 480;
constexpr uint16_t LANDSCAPE_WIDTH  = 480;
constexpr uint16_t LANDSCAPE_HEIGHT = 320;
constexpr uint32_t LCD_SPI_FREQ_HZ  = 10000000; // Start at 10 MHz for verification
constexpr uint32_t TOUCH_SPI_FREQ_HZ = 2500000;
