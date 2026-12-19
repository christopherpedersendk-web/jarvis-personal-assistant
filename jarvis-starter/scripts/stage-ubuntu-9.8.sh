#!/bin/bash
set -eu
umask 077
test "$(id -u)" -ne 0 || { echo "Use a regular Ubuntu account"; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22 || (a===22 && b<6)) throw Error("Need Node 22.6 or newer")'
stage=$(mktemp -d "$HOME/astinus-stage.XXXXXXXX")
echo "Staging in $stage"
cd "$stage"
git clone -q --depth 1 https://github.com/christopherpedersendk-web/jarvis-personal-assistant.git code
test "$(git -C code rev-parse HEAD)" = 2b1b891a6754821475ef7d09435fcd111f6c4fe3 || { echo "GitHub main changed. Stopping."; exit 1; }
cd code/jarvis-starter
bash deploy/movia/install.sh "$stage/runtime"
mkdir "$stage/data"
printf 'JARVIS_ACCESS_TOKEN=%s\n' "$(openssl rand -hex 32)" > "$stage/login.env"
env -i HOME="$stage" PATH="$PATH" JARVIS_PORT=18787 JARVIS_HOST=127.0.0.1 JARVIS_DATA_DIR="$stage/data" JARVIS_PROJECT_ROOT="$stage/projects" ASTINUS_PRIVACY_MODE=local_only ASTINUS_MOVIA_PYTHON="$stage/runtime/current/bin/python" node --env-file="$stage/login.env" server.mjs >"$stage/server.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for n in {1..30}; do
  sleep 1
  kill -0 "$pid" 2>/dev/null || { echo "Check $stage/server.log"; exit 1; }
  if curl -fsS --max-time 2 http://127.0.0.1:18787/ready 2>/dev/null | node -e 'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{const r=JSON.parse(s||"{}"); process.exit(r.ok===true&&r.version==="9.8.0"?0:1)})'; then
    echo "ASTINUS 9.8.0 staging ready at http://127.0.0.1:18787"
    echo "Login stored in $stage/login.env. Keep this terminal open. Ctrl+C stops staging."
    wait "$pid"
    exit
  fi
done
echo "Check $stage/server.log"
exit 1
