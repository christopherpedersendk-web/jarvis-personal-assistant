#include <Arduino.h>
#include <Preferences.h>
#include <LovyanGFX.hpp>
#include "pin_config.h"

// ============================================================================
// LovyanGFX Driver Configuration:
//   - ST7796S on SPI2_HOST (write-only, 10 MHz, no software backlight control)
//   - XPT2046 on SPI3_HOST (separate SPI bus)
// ============================================================================
class AstinusDisplay : public lgfx::LGFX_Device {
  lgfx::Panel_ST7796 _panel;
  lgfx::Bus_SPI      _bus;
  lgfx::Touch_XPT2046 _touch;

public:
  AstinusDisplay() {
    {
      auto cfg = _bus.config();
      cfg.spi_host   = SPI2_HOST;
      cfg.spi_mode   = 0;
      cfg.freq_write = LCD_SPI_FREQ_HZ;
      cfg.freq_read  = LCD_SPI_FREQ_HZ;
      cfg.spi_3wire  = false;
      cfg.use_lock   = true;
      cfg.dma_channel = SPI_DMA_CH_AUTO;
      cfg.pin_sclk   = PIN_LCD_SCLK;
      cfg.pin_mosi   = PIN_LCD_MOSI;
      cfg.pin_miso   = PIN_LCD_MISO; // -1 (write-only)
      cfg.pin_dc     = PIN_LCD_DC;
      _bus.config(cfg);
      _panel.setBus(&_bus);
    }

    {
      auto cfg = _panel.config();
      cfg.pin_cs           = PIN_LCD_CS;
      cfg.pin_rst          = PIN_LCD_RST;
      cfg.pin_busy         = -1;
      cfg.panel_width      = PANEL_RAW_WIDTH;
      cfg.panel_height     = PANEL_RAW_HEIGHT;
      cfg.offset_x         = 0;
      cfg.offset_y         = 0;
      cfg.offset_rotation  = 0;
      cfg.dummy_read_pixel = 8;
      cfg.dummy_read_bits  = 1;
      cfg.readable         = false; // Disable LCD reads (SDO unconnected)
      cfg.invert           = false;
      cfg.rgb_order        = false; // BGR default for red ST7796S PCB
      cfg.dlen_16bit       = false;
      cfg.bus_shared       = false; // Dedicated SPI2 bus for LCD
      _panel.config(cfg);
    }

    {
      auto cfg = _touch.config();
      cfg.x_min      = 200;
      cfg.x_max      = 3900;
      cfg.y_min      = 200;
      cfg.y_max      = 3900;
      cfg.pin_int    = PIN_TOUCH_IRQ;
      cfg.bus_shared = false; // Separate SPI3 bus for XPT2046
      cfg.offset_rotation = 0;
      cfg.spi_host   = SPI3_HOST;
      cfg.freq       = TOUCH_SPI_FREQ_HZ;
      cfg.pin_sclk   = PIN_TOUCH_CLK;
      cfg.pin_mosi   = PIN_TOUCH_MOSI;
      cfg.pin_miso   = PIN_TOUCH_MISO;
      cfg.pin_cs     = PIN_TOUCH_CS;
      _touch.config(cfg);
      _panel.setTouch(&_touch);
    }

    setPanel(&_panel);
  }
};

static AstinusDisplay lcd;
static Preferences prefs;
static uint16_t calData[8] = {0};
static bool calLoaded = false;

static void logBootInfo() {
  Serial.println();
  Serial.println("====================================================");
  Serial.println(" ASTINUS 4.0\" 480x320 Diagnostic & Touch Calibration");
  Serial.println("====================================================");
  Serial.printf("Chip:        %s rev %d (%d cores @ %u MHz)\n",
                ESP.getChipModel(), ESP.getChipRevision(),
                ESP.getChipCores(), ESP.getCpuFreqMHz());
  Serial.printf("Flash size:  %u bytes (%.2f MB)\n",
                ESP.getFlashChipSize(), ESP.getFlashChipSize() / (1024.0f * 1024.0f));
  Serial.printf("PSRAM found: %s | size: %u bytes (%.2f MB) | free: %u bytes\n",
                psramFound() ? "YES" : "NO",
                ESP.getPsramSize(), ESP.getPsramSize() / (1024.0f * 1024.0f),
                ESP.getFreePsram());
  Serial.printf("LCD SPI2:    SCLK=%d MOSI=%d MISO=%d CS=%d DC=%d RST=%d @ %u Hz\n",
                PIN_LCD_SCLK, PIN_LCD_MOSI, PIN_LCD_MISO,
                PIN_LCD_CS, PIN_LCD_DC, PIN_LCD_RST, LCD_SPI_FREQ_HZ);
  Serial.printf("Touch SPI3:  CLK=%d MOSI=%d MISO=%d CS=%d IRQ=%d @ %u Hz\n",
                PIN_TOUCH_CLK, PIN_TOUCH_MOSI, PIN_TOUCH_MISO,
                PIN_TOUCH_CS, PIN_TOUCH_IRQ, TOUCH_SPI_FREQ_HZ);
}

static void runColorAndBorderTest() {
  const uint32_t colors[] = { TFT_RED, TFT_GREEN, TFT_BLUE, TFT_WHITE, TFT_BLACK };
  const char*    names[]  = { "RED",   "GREEN",   "BLUE",   "WHITE",   "BLACK" };
  for (size_t i = 0; i < 5; ++i) {
    Serial.printf("[LCD] Fill %s\n", names[i]);
    lcd.fillScreen(colors[i]);
    delay(650);
  }
}

static void drawAstinusTestScreen() {
  const uint16_t bgObsidian = lcd.color565(0x0F, 0x11, 0x15);
  const uint16_t goldAccent = lcd.color565(0xD4, 0xAF, 0x37);
  const uint16_t vellumText = lcd.color565(0xEA, 0xE4, 0xD7);

  lcd.fillScreen(bgObsidian);
  lcd.drawRect(0, 0, lcd.width(), lcd.height(), goldAccent);
  lcd.drawRect(2, 2, lcd.width() - 4, lcd.height() - 4, vellumText);

  // Corner labels to verify full visible edges and orientation
  lcd.setTextColor(goldAccent, bgObsidian);
  lcd.setTextSize(2);
  lcd.setTextDatum(top_left);      lcd.drawString("TL (0,0)", 8, 8);
  lcd.setTextDatum(top_right);     lcd.drawString("TR (480,0)", lcd.width() - 8, 8);
  lcd.setTextDatum(bottom_left);   lcd.drawString("BL (0,320)", 8, lcd.height() - 8);
  lcd.setTextDatum(bottom_right);  lcd.drawString("BR (480,320)", lcd.width() - 8, lcd.height() - 8);

  // Center ASTINUS banner
  lcd.setTextDatum(middle_center);
  lcd.setTextColor(goldAccent, bgObsidian);
  lcd.setTextSize(4);
  lcd.drawString("ASTINUS", lcd.width() / 2, lcd.height() / 2 - 26);

  lcd.setTextColor(vellumText, bgObsidian);
  lcd.setTextSize(2);
  lcd.drawString("480 x 320 LANDSCAPE", lcd.width() / 2, lcd.height() / 2 + 12);
  lcd.setTextSize(1);
  lcd.drawString(calLoaded ? "Touch: NVS calibrated (tap anywhere | serial 'recal')"
                           : "Touch: freshly calibrated (tap anywhere | serial 'recal')",
                 lcd.width() / 2, lcd.height() / 2 + 40);
}

static void saveCalibrationToNvs() {
  prefs.begin("astinus_cal", false);
  prefs.putBytes("xpt2046", calData, sizeof(calData));
  prefs.putBool("valid", true);
  prefs.end();
  Serial.println("[NVS] Saved 8-point XPT2046 calibration to NVS (namespace 'astinus_cal').");
}

static bool loadCalibrationFromNvs() {
  prefs.begin("astinus_cal", true);
  bool ok = prefs.getBool("valid", false);
  if (ok && prefs.getBytesLength("xpt2046") == sizeof(calData)) {
    prefs.getBytes("xpt2046", calData, sizeof(calData));
    lcd.setTouchCalibrate(calData);
    Serial.printf("[NVS] Loaded calibration: [%u,%u, %u,%u, %u,%u, %u,%u]\n",
                  calData[0], calData[1], calData[2], calData[3],
                  calData[4], calData[5], calData[6], calData[7]);
  } else {
    ok = false;
  }
  prefs.end();
  return ok;
}

static void runTouchCalibration() {
  Serial.println("[TOUCH] Starting 4-corner inset calibration...");
  lcd.fillScreen(TFT_BLACK);
  lcd.setTextColor(TFT_WHITE, TFT_BLACK);
  lcd.setTextDatum(middle_center);
  lcd.setTextSize(2);
  lcd.drawString("Tap the 4 corner targets", lcd.width() / 2, lcd.height() / 2);

  // LovyanGFX calibrateTouch uses inset corner targets and writes 8 uint16 values
  lcd.calibrateTouch(calData, TFT_YELLOW, TFT_BLACK, 20);
  Serial.printf("[TOUCH] Calibrated data: [%u,%u, %u,%u, %u,%u, %u,%u]\n",
                calData[0], calData[1], calData[2], calData[3],
                calData[4], calData[5], calData[6], calData[7]);
  saveCalibrationToNvs();
  calLoaded = false;

  // Verify center target
  lcd.fillScreen(TFT_BLACK);
  int cx = lcd.width() / 2;
  int cy = lcd.height() / 2;
  lcd.drawCircle(cx, cy, 18, TFT_GREEN);
  lcd.drawFastHLine(cx - 24, cy, 48, TFT_GREEN);
  lcd.drawFastVLine(cx, cy - 24, 48, TFT_GREEN);
  lcd.drawString("Tap CENTER target to verify", cx, cy - 48);

  uint32_t start = millis();
  while (millis() - start < 15000) {
    uint16_t tx = 0, ty = 0;
    if (lcd.getTouch(&tx, &ty)) {
      int dx = (int)tx - cx;
      int dy = (int)ty - cy;
      Serial.printf("[TOUCH] Center verify: tap=(%u,%u) target=(%d,%d) err=(%d,%d)\n",
                    tx, ty, cx, cy, dx, dy);
      lcd.fillCircle(tx, ty, 5, TFT_RED);
      delay(800);
      break;
    }
    delay(20);
  }
  drawAstinusTestScreen();
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  logBootInfo();

  bool initOk = lcd.init();
  Serial.printf("[LCD] init(): %s\n", initOk ? "OK" : "FAILED");
  lcd.setRotation(1); // 480x320 landscape
  Serial.printf("[LCD] Active resolution: %d x %d\n", lcd.width(), lcd.height());

  runColorAndBorderTest();

  calLoaded = loadCalibrationFromNvs();
  if (!calLoaded) {
    runTouchCalibration();
  } else {
    drawAstinusTestScreen();
  }
  Serial.println("[READY] Tap screen to log raw + calibrated coordinates. Send 'recal' over Serial to recalibrate.");
}

void loop() {
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim();
    if (cmd.equalsIgnoreCase("recal")) {
      runTouchCalibration();
    } else if (cmd.equalsIgnoreCase("clear")) {
      drawAstinusTestScreen();
    }
  }

  lgfx::touch_point_t rawPt;
  uint16_t tx = 0, ty = 0;
  if (lcd.getTouch(&tx, &ty)) {
    lcd.getTouchRaw(&rawPt);
    Serial.printf("[TAP] calibrated=(%u,%u) raw=(%d,%d)\n", tx, ty, rawPt.x, rawPt.y);
    lcd.fillCircle(tx, ty, 4, TFT_YELLOW);
    lcd.drawCircle(tx, ty, 8, TFT_CYAN);
    delay(120);
  }
}
