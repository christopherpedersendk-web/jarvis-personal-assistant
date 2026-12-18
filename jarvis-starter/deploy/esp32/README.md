# Astinus 480×320 kiosk over HTTPS

Use [astinus-discovery-480x320.yaml](astinus-discovery-480x320.yaml) for a direct Wi-Fi connection to Ubuntu. The ESP32 resolves `astinus.local` with mDNS and verifies the server certificate before sending a bearer token. No Windows relay is required. The older [480×320 profile](astinus-kiosk-480x320.yaml) remains available for existing deployments.

## Web-generated ESPHome profiles

The web exporter defaults to `https://astinus.local:8767`. To use another endpoint, set `ASTINUS_KIOSK_HTTPS_ORIGIN` in the Astinus server environment and restart before exporting. Use an HTTPS hostname with an optional port and no path, query, credentials or fragment. Request headers and URL overrides cannot select a destination.

Copy the trusted public `ubuntu-ca.pem` next to the exported YAML. Keep the CA private key off the device. Check the hostname against the certificate and put the device bearer in `secrets.yaml`. Validate and compile the actual export for your board before flashing. The web layout and the standalone discovery profile have separate hardware settings.

Existing installations require a separate flash. Back up the display, test with a new read-only token, confirm a successful refresh after a cold boot and revoke the old token. Verify that an untrusted CA, a hostname mismatch and an HTTP redirect all prevent delivery. Keep the upstream listener private. Avoid the older HTTP profile for new deployments.

## Hardware

ESP32-S3 N16R8 with 16 MB flash, 8 MB octal PSRAM and a 4-inch ST7796 SPI panel. Leave the panel SDO disconnected. Both VCC and LED use 3.3 V on the tested board. Connect GND to GND.

| Interface | ESP32-S3 GPIO |
| --- | --- |
| Display SPI2, 10 MHz | CS 10, RESET 4, DC 9, MOSI 11, SCK 12 |
| XPT2046 SPI3 | CLK 18, CS 17, DIN 16, DO 15, IRQ 8 |

The profile includes the measured touch limits and landscape transforms for one panel. Verify all four corners and the centre on a new unit. Use the [PlatformIO diagnostic](platformio-diagnostic/README.md) for initial calibration and a full flash backup.

## Ubuntu setup

Connect Ubuntu and the ESP32 to the same multicast-capable LAN. Reserve both IPv4 leases. The services bind to the selected address, so rerun setup after an address change and remove obsolete firewall rules. Ensure no other device advertises `astinus.local`.

Start Astinus with the protected kiosk API on port 8788. An anonymous GET of `/api/kiosk/snapshot` should return 401 or 403. Keep this upstream port private. The Python service terminates HTTPS on 8767 and forwards only snapshot GET and action POST to this machine. It forwards the bearer to Astinus and logs request metadata only.

For a **new deployment**, run these commands from this directory on Ubuntu. For an existing installation, reuse the existing keys and trust anchor. Never replace a live CA without updating the devices that trust it.

```bash
(
  set -eu
  umask 077
  for f in ca.key ubuntu-ca.pem ubuntu-key.pem ubuntu.pem server.csr; do
    test ! -e "$f" || exit 1
  done
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj '/CN=Astinus Kiosk CA' \
    -addext 'basicConstraints=critical,CA:TRUE' -keyout ca.key -out ubuntu-ca.pem
  openssl req -new -newkey rsa:2048 -nodes -subj '/CN=astinus.local' \
    -keyout ubuntu-key.pem -out server.csr
  openssl x509 -req -in server.csr -CA ubuntu-ca.pem -CAkey ca.key -set_serial "0x$(openssl rand -hex 16)" \
    -days 730 -out ubuntu.pem -extfile <(printf '%s\n' 'subjectAltName=DNS:astinus.local' 'extendedKeyUsage=serverAuth' 'basicConstraints=CA:FALSE')
)
```

Store the CA signing key offline. Keep the server private key on Ubuntu. Renew the server certificate before expiry. Copy only the public `ubuntu-ca.pem` securely to the ESPHome build directory beside the YAML.

Set the two shell variables to the reserved addresses before running the installer. If the API listens on a different local address, pass that IP as the optional third argument.

```bash
sudo bash ubuntu-kiosk.sh "$UBUNTU_LAN_IP" "$ESP32_IP" 127.0.0.1
sudo journalctl -fu astinus-kiosk-https
```

The installer sets up Avahi and enables the systemd units `astinus-kiosk-mdns` and `astinus-kiosk-https`. It allows the ESP32 through active UFW on TCP 8767. With another firewall, restrict access to the board and allow local mDNS. Check the printed mDNS answer against the Ubuntu LAN IP.

## Build and verify

1. Copy [secrets.yaml.example](secrets.yaml.example) to `secrets.yaml` on the build machine. Set Wi-Fi credentials and a scoped kiosk token with the `Bearer ` prefix. Grant snapshot read access and only the action scopes required. Keep secrets, private keys, logs and compiled firmware out of Git.
2. Use ESPHome 2026.11.3 or a compatible version. The bundled Atkinson Hyperlegible font includes æ, ø and å. Set `PORT` to the board's USB serial port. Validate before flashing.

```bash
esphome config astinus-discovery-480x320.yaml
esphome compile astinus-discovery-480x320.yaml
esphome upload astinus-discovery-480x320.yaml --device "$PORT"
```

3. Stop any Windows relay. Confirm the Ubuntu journal shows the ESP32 address and `GET /api/kiosk/snapshot 200`. Watch for another refresh after 30 seconds. Confirm the Danish update time and page navigation on the TFT, then cold-start on independent USB power.
4. During an outage, the last tiles stay in RAM and stale actions are blocked. A reset clears the cache. If time sync stalls, check NTP and DNS. For access denied, check token scope and expiry. For TLS failures, check the clock, CA and hostname. Keep verification enabled.

The deployed prototype returned an authenticated HTTP 200 directly from Ubuntu with the Windows relay stopped. This portable profile starts with the working hostname and omits the prototype's private IP addresses. Set `fallback_host` only for another trusted endpoint on port 8767 with a matching certificate and the same API. Leave it empty for a single server.
