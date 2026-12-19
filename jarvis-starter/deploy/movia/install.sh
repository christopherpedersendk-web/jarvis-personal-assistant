#!/bin/bash
# Provision outside the web process. Never use the application's secrets as pip arguments.
set -euo pipefail
umask 077
if (( EUID == 0 )); then echo 'Run as the unprivileged ASTINUS service user.' >&2; exit 1; fi
here=$(cd -- "$(dirname -- "$0")" && pwd)
base=${1:-/opt/astinus/shared/movia-runtime}
python3 -I -c 'import sys, zoneinfo; assert sys.version_info >= (3, 11); zoneinfo.ZoneInfo("Europe/Copenhagen")'
mkdir -p -- "$base"
candidate=$(mktemp -d "$base/venv.XXXXXXXX")
trap 'rm -rf -- "$candidate" "$candidate.link"' EXIT
python3 -I -m venv "$candidate"
options=(--only-binary=:all: --disable-pip-version-check --no-input)
if [[ -n ${ASTINUS_MOVIA_WHEELS:-} ]]; then
  options+=(--no-index --find-links "$ASTINUS_MOVIA_WHEELS")
fi
"$candidate/bin/python" -I -m pip --isolated install "${options[@]}" -r "$here/requirements.txt"
"$candidate/bin/python" -I -m pip --isolated check
"$candidate/bin/python" -I -c 'from azure.identity import ClientSecretCredential; from azure.servicebus import ServiceBusClient; from zoneinfo import ZoneInfo; ZoneInfo("Europe/Copenhagen")'
ln -s -- "$(basename "$candidate")" "$candidate.link"
mv -Tf -- "$candidate.link" "$base/current"
trap - EXIT
echo "Movia runtime ready in $base/current"
