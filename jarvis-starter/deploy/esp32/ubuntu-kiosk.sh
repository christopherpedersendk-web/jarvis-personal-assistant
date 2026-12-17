#!/bin/bash
set -euo pipefail
# Run from the directory containing the server certificate files.
ip=${1:?Usage: sudo bash ubuntu-kiosk.sh LAN_IP DEVICE_IP [LOCAL_UPSTREAM_IP]}
device=${2:?Missing ESP32 address}
upstream=${3:-127.0.0.1}
python3 - "$ip" "$device" "$upstream" <<'PY'
import ipaddress, json, subprocess, sys
local = {a["local"] for i in json.loads(subprocess.check_output(["ip","-j","-4","addr"])) for a in i["addr_info"]}
lan, device, upstream = map(ipaddress.IPv4Address, sys.argv[1:])
if str(lan) not in local or str(upstream) not in local or lan.is_loopback or device.is_unspecified:
    sys.exit("Check LAN and device addresses. The upstream must be on this server.")
PY
code=$(curl --noproxy '*' -sS -m 5 -o /dev/null -w '%{http_code}' "http://$upstream:8788/api/kiosk/snapshot")
[[ $code == 401 || $code == 403 ]] || { echo "Expected protected kiosk endpoint, got $code"; exit 1; }
openssl verify -CAfile ubuntu-ca.pem -verify_hostname astinus.local ubuntu.pem
if ! command -v avahi-publish-address >/dev/null; then
  apt-get install -y --no-install-recommends avahi-daemon avahi-utils || { apt-get update && apt-get install -y --no-install-recommends avahi-daemon avahi-utils; }
fi
systemctl enable --now avahi-daemon
getent passwd astinus-kiosk-tls >/dev/null || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin astinus-kiosk-tls
d=/etc/astinus-kiosk-tls
install -d -m 750 -g astinus-kiosk-tls "$d"
install -m 640 -g astinus-kiosk-tls ubuntu.pem ubuntu-key.pem ubuntu-ca.pem kiosk-lan.py "$d/"
cat >/etc/systemd/system/astinus-kiosk-https.service <<EOF
[Unit]
Description=Astinus authenticated kiosk HTTPS
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0
[Service]
User=astinus-kiosk-tls
WorkingDirectory=$d
ExecStart=/usr/bin/python3 -B $d/kiosk-lan.py $ip $upstream
Restart=always
RestartSec=10
NoNewPrivileges=yes
ProtectHome=yes
ProtectSystem=strict
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
EOF
cat >/etc/systemd/system/astinus-kiosk-mdns.service <<EOF
[Unit]
Description=Astinus kiosk mDNS alias
After=avahi-daemon.service network-online.target
Requires=avahi-daemon.service
[Service]
User=astinus-kiosk-tls
ExecStart=/usr/bin/avahi-publish-address -R astinus.local $ip
Restart=on-failure
RestartSec=15
NoNewPrivileges=yes
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable astinus-kiosk-{https,mdns}
systemctl restart astinus-kiosk-{https,mdns}
sleep 4
systemctl is-active astinus-kiosk-https
systemctl is-active astinus-kiosk-mdns
avahi-resolve-host-name -4 astinus.local
for host in astinus.local; do
  code=$(curl --noproxy '*' -sS --max-time 6 --cacert ubuntu-ca.pem --resolve "$host:8767:$ip" -o /dev/null -w '%{http_code}' "https://$host:8767/api/kiosk/snapshot")
  echo "$host TLS OK, anonymous HTTP $code"
  test "$code" = 401
done
if command -v ufw >/dev/null && LC_ALL=C ufw status | grep '^Status: active' >/dev/null; then
  ufw allow from "$device" to "$ip" port 8767 proto tcp
fi
echo 'Ready for kiosk test'
journalctl -u astinus-kiosk-https -n 2 --no-pager
