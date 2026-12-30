# Astinus ESP32 Dynamic Kiosk Firmware (v10.5.1)

ASTINUS v10.5.1 opgraderer ESP32-kioskfirmwaren fra en fast 2×2-visning til en **dynamisk 3-tilstands LVGL-skærm** over CA-pinned HTTPS (`astinus.local:8767`):

- [astinus-discovery-480x320.yaml](astinus-discovery-480x320.yaml) — **480×320 landskab** (ESP32-S3 N16R8, ST7796 SPI2, XPT2046 SPI3, bevaret hardware- og kalibreringsprofil).
- [astinus-discovery-480x480.yaml](astinus-discovery-480x480.yaml) — **480×480 kvadratisk** (Guition ESP32-S3-4848S040, ST7701S RGB, GT911 I2C-touch, `GPIO38` PWM-baggrundslys med nattilstand).
- Den ældre [astinus-kiosk-480x320.yaml](astinus-kiosk-480x320.yaml) forbliver tilgængelig for eksisterende installationer, men er begrænset til fast 2×2.

## Dynamisk visning i v10.5.1

1. **Overblik (`overview_page`)**: Understøtter 1–6 felter pr. side (`tile_0`..`tile_5`). Ved ≤4 felter skjules de ekstra pladser automatisk (fuld bagudkompatibilitet med eksisterende 2×2-snapshots). Understøtter side-skift (`<` / `>`) og ASTINUS mørk + gylden kontrast.
2. **Musik (`music_page`)**: Skifter automatisk til fuld Sonos-visning når `layout.mediaFocus` er aktiv og serveren sender en gyldig `layout.focus` for en spillende `sonos_zone` på skærmen. Viser højttaler/rum, aktuelt nummer/kunstner (eller `—` uden `read:media`), Afspil/Pause, Forrige/Næste nummer (`tile.media.controls.previousTrack`/`nextTrack`), Lydstyrke −/+ (`volumeDown`/`volumeUp`) samt fast topbjælke med næste transportafgang og påmindelser.
   - **Manuel afvisning**: Tryk på `<- Overblik` låser `dismissed_focus_key` for den aktuelle afspilningssession, så automatisk fokus ikke straks overtager skærmen igen før afspilningen skifter eller genstartes.
   - **Automatisk retur**: Når musikken stoppes eller sættes på pause, vender skærmen automatisk tilbage til `Overblik`.
3. **Hjem (`home_page`)**: Viser op til 4 konfigurerede og godkendte `ha_action` / `hue_scene` / `hue_light`-felter fra skærmens projicerede snapshot med aktuel status, lysstyrke i `%`, Tænd/Sluk/Aktivér-knap samt `−` / `+` dæmpningsknapper når `tile.light.controls.brightnessDown`/`brightnessUp` leveres af backend.
4. **Sikkerhed & fejlsikring**:
   - Bevarer `astinus.local` mDNS + valgfri `${fallback_host}` på port `8767`, `verify_ssl: true`, `follow_redirects: false`, `ca_certificate_path: ubuntu-ca.pem` og `!secret astinus_kiosk_bearer`.
   - Sender udelukkende de fulde action-objekter, backend leverer (`expectedVolumePct`, `expectedTrackRef`, `expectedBrightnessPct`). Opfinder aldrig nye handlinger.
   - Deaktiverer alle handlingsknapper (`LV_STATE_DISABLED`) ved manglende Wi-Fi, forældede data (`>45 s`) eller mens en handling afvikles (`action_busy`). Gentager aldrig en fejlet fysisk handling automatisk — genindlæser i stedet aktuelt snapshot.
   - Rapporterer `User-Agent: ASTINUS-ESP32-Kiosk/10.5.1-dynamic` til fremtidig firmware-kapacitetsgenkendelse.

## Web-generated ESPHome profiles (Codex-koordinering)

`jarvis-starter/kiosk-controller.mjs` (`renderEspHomeYaml`) genererer fortsat eksport-YAML fra backend. Når denne firmware-PR er godkendt, bør Codex opdatere `renderEspHomeYaml` og device-telemetri til at:
- Understøtte `ASTINUS-ESP32-Kiosk/10.5.1-dynamic` i device capability-metadata (så ASTINUS Web UI automatisk kan genkende opgraderede skærme og fjerne legacy 2×2-advarslen).
- Tilbyde eksport af de nye 3-tilstands `480×320` og `480×480` dynamiske skabeloner uden indlejrede hemmeligheder.

Eksisterende web-eksport bruger fortsat `https://astinus.local:8767` (kan overstyres via `ASTINUS_KIOSK_HTTPS_ORIGIN` på serveren). Kopiér altid kun den offentlige `ubuntu-ca.pem` til byggemappen, og hold CA-privatnøglen offline.

## Hardware

### 480×320 (verificeret eksisterende board)
ESP32-S3 N16R8 med 16 MB flash, 8 MB octal PSRAM og 4" ST7796 SPI-panel (SDO ikke forbundet; VCC og LED på 3,3 V).

| Interface | ESP32-S3 GPIO |
| --- | --- |
| Display SPI2, 10 MHz | CS 10, RESET 4, DC 9, MOSI 11, SCK 12 |
| XPT2046 SPI3 | CLK 18, CS 17, DIN 16, DO 15, IRQ 8 |

### 480×480 (Guition ESP32-S3-4848S040 profil)
ESP32-S3 med 16 MB flash, 8 MB octal PSRAM, 4" 480×480 IPS RGB (`mipi_rgb` / `GUITION_4848S040`), GT911 touch (`SDA GPIO19`, `SCL GPIO45`) og PWM-baggrundslys (`GPIO38`). Verificér board-revision før flashing.

## Ubuntu setup

Forbind Ubuntu og ESP32 til samme LAN med faste IPv4-reservationer. Start ASTINUS med beskyttet kiosk-API på `8788` og HTTPS-proxyen på `8767`:

```bash
sudo bash ubuntu-kiosk.sh "$UBUNTU_LAN_IP" "$ESP32_IP" 127.0.0.1
sudo journalctl -fu astinus-kiosk-https
```

For en ny deployment genereres CA + servercertifikat som dokumenteret i git-historikken (bevar eksisterende `ubuntu-ca.pem` ved eksisterende installationer).

## Build, validering og fysisk accepttest

> **Vigtigt**: Ingen fysisk flashing uden Christophers eksplicitte godkendelse. Tag fuld flash-backup først (se `platformio-diagnostic/README.md`).

1. Kopiér [secrets.yaml.example](secrets.yaml.example) til `secrets.yaml` på byggemaskinen med Wi-Fi-oplysninger og et scoped kiosk-token (`Bearer ...`).
2. Validér og kompilér begge profiler med ESPHome 2026.x før flashing:

```bash
# 480x320 landskab (ST7796 + XPT2046)
esphome config astinus-discovery-480x320.yaml
esphome compile astinus-discovery-480x320.yaml

# 480x480 kvadratisk (Guition ESP32-S3-4848S040 + GT911)
esphome config astinus-discovery-480x480.yaml
esphome compile astinus-discovery-480x480.yaml
```

3. Først når Christopher har godkendt flashing på mål-hardwaren:

```bash
esphome upload astinus-discovery-480x320.yaml --device "$PORT"
```

### Fysisk accepttjekliste (på rigtig hardware)
- [ ] Koldstart uden Windows-relay returnerer HTTP 200 mod `https://astinus.local:8767/api/kiosk/snapshot` med `verify_ssl: true`.
- [ ] Ugyldig CA, forkert værtsnavn eller HTTP-redirect afvises (ingen token-læk).
- [ ] Overblik viser op til 6 felter og falder pænt tilbage til 2×2 ved ≤4 felter.
- [ ] Start af Sonos-afspilning skifter automatisk til `Musik` (kun når skærmen har `read:media` og `layout.mediaFocus` er aktiv), viser transport/påmindelser i topbjælken og vender tilbage til `Overblik` ved pause/stop.
- [ ] Tryk på `<- Overblik` under afspilning forlader `Musik` uden at skærmen straks hopper tilbage.
- [ ] `Hjem`-visningen viser kun godkendte enheder og aktiverer kun `−`/`+` lysstyrke når backend sender `tile.light.controls`.
- [ ] Ved Wi-Fi-afbrydelse eller >45 s uden svar låses alle handlingsknapper (`LV_STATE_DISABLED`), og fejlede handlinger genforsøges aldrig automatisk.
