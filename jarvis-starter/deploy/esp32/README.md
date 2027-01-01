# Astinus ESP32 Dynamic Kiosk Firmware (v10.5.1)

ASTINUS v10.5.1 opgraderer ESP32-kioskfirmwaren fra en fast 2×2-visning til en **dynamisk 3-tilstands LVGL-skærm** over CA-pinned HTTPS (`astinus.local:8767`) med en fælles C++17 tilstandsmaskine i [astinus_kiosk_logic.h](astinus_kiosk_logic.h):

- [astinus-discovery-480x320.yaml](astinus-discovery-480x320.yaml) — **480×320 landskab** (ESP32-S3 N16R8, ST7796 SPI2, XPT2046 SPI3, bevaret hardware- og kalibreringsprofil).
- [astinus-discovery-480x480.yaml](astinus-discovery-480x480.yaml) — **480×480 kvadratisk** (Guition ESP32-S3-4848S040, `GUITION-4848S040` RGB, GT911 I2C-touch, `GPIO38` PWM-baggrundslys med nattilstand).
- Den ældre [astinus-kiosk-480x320.yaml](astinus-kiosk-480x320.yaml) forbliver tilgængelig for eksisterende 2×2-installationer.

## Dynamisk visning i v10.5.1

1. **Overblik (`overview_page`)**: Understøtter 1–6 felter pr. side (`tile_0`..`tile_5`). Ved ≤4 felter skjules `tile_4`–`tile_5` automatisk (`lv_obj_set_hidden`) for ren 2×2 bagudkompatibilitet. Lange danske tekster trunkeres rent med `long_mode: DOT`.
2. **Musik (`music_page`)**: Skifter automatisk til fuld Sonos-visning når `layout.mediaFocus` er aktiv og backend sender en gyldig `layout.focus` (`mode: "media"`) for en spillende `sonos_zone` på skærmen.
   - Topbjælken bevarer næste afgang (`transit_next`) samt påmindelser fra backendens faktiske widgettyper i prioriteret rækkefølge: `approvals_badge` → `deadlines` → `next_event` → `layout.header[type="alerts"]`.
   - Viser højttaler/rum, aktuelt nummer/kunstner (kun når backend projicerer `media.nowPlaying`; ellers `—`), Afspil/Pause, Forrige/Næste (`previousTrack`/`nextTrack`) og Lydstyrke −/+ (`volumeDown`/`volumeUp`).
   - **Manuel afvisning**: `<- Overblik` låser `dismissed_focus_key` for den aktive afspilning, så automatisk fokus ikke straks genovertager skærmen. Ved pause/stop vender skærmen automatisk tilbage til `Overblik`.
3. **Hjem (`home_page`)**: Viser op til 4 konfigurerede `ha_action` (lys, kontakter, scener) og `hue_scene`-felter fra skærmens projicerede snapshot med aktuel status, lysstyrke i `%`, primær handling samt `−` / `+` lysstyrkeknapper når `tile.light.controls.brightnessDown`/`brightnessUp` leveres af backend.
4. **Sikkerhed, privatliv & fejlsikring**:
   - Bevarer `astinus.local` mDNS + valgfri `${fallback_host}` på port `8767`, `verify_ssl: true`, `follow_redirects: false`, `ca_certificate_path: ubuntu-ca.pem` og `!secret astinus_kiosk_bearer`.
   - **Rydning af følsomme mediedata**: Ved `401`/`403` (udløbet eller tilbagekaldt adgang), Wi-Fi-afbrydelse, forældet snapshot (`>45 s`), HTTP-fejl eller `status.stopped` rydder `astinus_kiosk_logic.h` straks alle sang-/kunstnerdata både i `Musik` og på `sonos_zone`-felter i `Overblik`, nulstiller musikfokus, forlader `Musik` og låser alle fysiske handlingsknapper (`LV_STATE_DISABLED`).
   - **Post-action friskhedslås & ingen auto-retry**: `begin_action` invaliderer øjeblikkeligt `fresh = false` og `action_busy = true`. Efter enhver handlingsrespons (`200`, `403`, `409` eller netværksfejl) bevares `fresh = false` indtil et nyt, gyldigt `/api/kiosk/snapshot` er modtaget og anvendt. Ingen dubletter og ingen automatisk gentagelse af fysiske handlinger.
   - Rapporterer `User-Agent: ASTINUS-ESP32-Kiosk/10.5.1-dynamic`.

## Hardwarekompatibilitet & GPIO-gennemgang

### 480×320 landskab (verificeret board)
ESP32-S3 N16R8 (16 MB flash, 8 MB octal PSRAM), ST7796 SPI2 + XPT2046 SPI3. TFT `VCC` og `LED` er forbundet direkte til `3V3` (ingen PWM-baggrundslysdæmpning uden omforbindelse af `LED`-benet).

| Interface | ESP32-S3 GPIO |
| --- | --- |
| Display SPI2, 10 MHz (`ST7796`) | CS 10, RESET 4, DC 9, MOSI 11, SCK 12 |
| Touch SPI3 (`XPT2046`) | CLK 18, CS 17, DIN 16, DO 15, IRQ 8 |

### 480×480 kvadratisk (Guition ESP32-S3-4848S040)
ESP32-S3 (16 MB flash, 8 MB octal PSRAM), indbygget ESPHome-model `GUITION-4848S040` (`mipi_rgb`, ST7701S init SPI på `GPIO48`/`GPIO47`), GT911 touch (`SDA GPIO19`, `SCL GPIO45`) og PWM-baggrundslys på `GPIO38` (automatisk nattilstandsdæmpning fra `status.brightness`, begrænset til `10–100%`).

- **GPIO19 / GPIO20 USB-Serial-JTAG-advarsel**: Guition 4848S040 bruger en ekstern CH340 USB-til-UART0-bro (`logger: hardware_uart: UART0`) frem for ESP32-S3's interne USB-CDC, så PCB-forbindelsen til GT911 SDA (`GPIO19`) og RGB G1 (`GPIO20`) er tilsigtet og sikker på dette board.
- **GPIO45 strapping-pin**: Fysisk forbundet til GT911 I2C SCL med boardets pull-up; `ignore_strapping_warning: true` er eksplicit angivet i `astinus-discovery-480x480.yaml`. Verificér board-revision før flashing.

## Verificeret ESPHome 2026.12.3 kompilering & binærstørrelser

Begge profiler er valideret med `esphome config` og fuldt kompileret med **ESPHome 2026.12.3** (ESP-IDF 6.1.1, syntetiske test-secrets og engangs-test-CA — ingen rigtige hemmeligheder indlejret):

| Profil | `esphome config` | `esphome compile` | RAM-forbrug | Flash-forbrug | App-binær (`firmware.ota.bin`) | Fri app-partition |
| --- | --- | --- | --- | --- | --- | --- |
| `astinus-discovery-480x320.yaml` | PASS (0 advarsler) | PASS (`config_hash=0x9b9121e6`) | 33,9% (116.006 / 341.760 B) | 13,3% (1.078.594 / 8.126.464 B) | 1,1 MB (`0x1075b0` B) | 87% fri |
| `astinus-discovery-480x480.yaml` | PASS (kun board-forventede GPIO19/20 JTAG-noter) | PASS (`config_hash=0x19d787d2`) | 34,8% (118.978 / 341.760 B) | 13,9% (1.133.186 / 8.126.464 B) | 1,1 MB (`0x114af0` B) | 86% fri |

GitHub Actions-workflowet [esp32-firmware.yml](../../../.github/workflows/esp32-firmware.yml) kører fuld `esphome 2026.12.3` validering + kompilering og uploader syntetiske test-build-artefakter (`esp32-dynamic-firmware-synthetic-bins`) uden rigtige legitimationsoplysninger eller private certifikater. **Flash aldrig CI's syntetiske binære filer til produktionshardware** — byg altid lokalt med din egen `secrets.yaml` og offentlige `ubuntu-ca.pem`.

## Bygge-, validerings- og installationskommandoer

> **Vigtigt**: Ingen fysisk flashing uden Christophers eksplicitte godkendelse. Tag fuld flash-backup først (`platformio-diagnostic/README.md`).

1. Kopiér [secrets.yaml.example](secrets.yaml.example) til `secrets.yaml` på byggemaskinen med Wi-Fi-oplysninger og et scoped kiosk-token (`Bearer ...`). Placér kun den offentlige `ubuntu-ca.pem` ved siden af YAML-filen (hold CA-privatnøglen offline).
2. Validér og kompilér lokalt med ESPHome `2026.12.3`:

```bash
# 480x320 landskab (ST7796 + XPT2046)
esphome config astinus-discovery-480x320.yaml
esphome compile astinus-discovery-480x320.yaml

# 480x480 kvadratisk (Guition ESP32-S3-4848S040 + GT911)
esphome config astinus-discovery-480x480.yaml
esphome compile astinus-discovery-480x480.yaml
```

3. Først efter eksplicit godkendelse til flashing:

```bash
esphome upload astinus-discovery-480x320.yaml --device "$PORT"
```

## Koordinering med Codex (backend-opfølgning)

`jarvis-starter/kiosk-controller.mjs` (`renderEspHomeYaml`) ændres ikke i denne firmware-PR. Efter godkendelse bør Codex:
1. Opdatere `renderEspHomeYaml` til at eksportere de validerede 3-tilstands `480×320`/`480×480` skabeloner (uden indlejrede hemmeligheder) med `astinus_kiosk_logic.h`.
2. Registrere `ASTINUS-ESP32-Kiosk/10.5.1-dynamic` fra enhedens `User-Agent` på `/api/kiosk/devices`, så Web UI kan skelne dynamisk firmware fra legacy `2×2`-firmware (`KUX-06`).

## Resterende fysisk accepttjekliste (på rigtig hardware)
- [ ] Koldstart mod `https://astinus.local:8767/api/kiosk/snapshot` med `verify_ssl: true` og gyldig `ubuntu-ca.pem` (HTTP 200 uden Windows-relay).
- [ ] Ugyldig CA, forkert værtsnavn og HTTP-redirect afvises uden token-læk.
- [ ] `Overblik`: 1–6 felter, 2×2-fallback ved ≤4 felter, side-skift (`<`/`>`) og ren trunkering af lange danske tekster.
- [ ] `Musik`: Automatisk skift ved spillende Sonos + `read:media`, synlig `transit_next` + påmindelser (`approvals_badge`/`deadlines`/`next_event`/`alerts`), Play/Pause, Forrige/Næste, Lydstyrke ±, manuel `<- Overblik`-afvisning og automatisk retur ved pause/stop.
- [ ] `Hjem`: Godkendte lys, kontakter, scener og `−`/`+` lysstyrke med backend-readback; uautoriserede knapper forbliver deaktiverede.
- [ ] Tilbagekaldelse af token (`401`/`403`), Wi-Fi-afbrydelse og >45 s forældelse rydder følsomme musikdata fra skærmen, forlader `Musik` og låser alle handlinger.
- [ ] Handlinger forbliver låst efter ethvert svar/fejl indtil et friskt snapshot er indlæst; ingen dubletter eller automatiske gentagelser.
- [ ] 480×480: Verificér GT911 touch-koordinater og `GPIO38` PWM-baggrundslysdæmpning i nattilstand.

## LVGL 2 source package (v11.1 development)
I Astinus' Kiosk > Avanceret kan ejeren hente en eksplicit kilde-ZIP til
ST7796/XPT2046 480×320 eller Guition 4848S040 480×480. Den gamle YAML-eksport
er stadig separat. ZIP indeholder den valgte YAML, C++-header, lokale fonte
og licens, secrets-skabelon, build-instruktioner og manifest med SHA-256.
Brug aldrig de medfølgende placeholders som produktionscredentials.
Tilføj lokalt `secrets.yaml` og dit betroede offentlige `ubuntu-ca.pem`.
Værtsnavn/port kommer fra serverens `ASTINUS_KIOSK_HTTPS_ORIGIN`; standard
er astinus.local:8767. Ingen CA-privatnøgle, firmwarebinær, automatisk OTA
eller flashing følger med. Kontrollér board og fysisk touchkalibrering, og
tag backup før en særskilt godkendt installation. CI kompilerer den samme
eksport med syntetiske credentials — ikke en fysisk accepttest.

### Valgfri OTA-forberedelse (ikke aktiveret)
Kildepakken indeholder nu `ota-local.yaml.example`. De normale YAML-filer
har ingen OTA-listener. CI kompilerer den valgfri variant med syntetisk kode
til kontrol af konfigurationen; kun normale syntetiske artefakter publiceres.
Ved senere særskilt godkendelse kan eksemplet føjes til en lokal kopi af den
reviderede board-YAML sammen med en unik stærk `astinus_ota_password` i lokal
`secrets.yaml`. Ingen hemmeligheder i GitHub, ingen WAN-portforwarding og ingen
automatisk opdatering. Safe mode er ikke rollback. USB-backup og en testet
recovery-procedure er forudsætninger før OTA-aktivering.

Se den samlede [fysiske acceptliste](../../../docs/v11.1/esp32-lvgl-2.md#physical-handoff--exact-candidate-acceptance).
