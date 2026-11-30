#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# crit-gpu entrypoint: llama-server and crit host in one container.
#
#   docker run ... crit-gpu --model /models/Qwen3.6-27B-Q4_K_M.gguf [options] [-- llama-server args]
#
# Options (each also as an environment variable):
#   --model PATH        the GGUF file, inside the container (MODEL)              required
#   --ctx N             context size in tokens (CTX, default 131072)
#   --gpu-layers N      layers on the GPU (GPU_LAYERS, default 999 = all)
#   --parallel N        llama-server slots (PARALLEL, default 2: an agent and its helper)
#   --model-name NAME   the name crit shows and sends (MODEL_NAME, default the file name)
#   --port N            crit host's port in the container (PORT, default 8765)
#   --adb HOST:PORT     the host's adb server, relayed to 127.0.0.1:5037 (ADB_SERVER, default off)
# Anything after -- goes to llama-server as it is.
set -euo pipefail

MODEL="${MODEL:-}"
CTX="${CTX:-131072}"
GPU_LAYERS="${GPU_LAYERS:-999}"
PARALLEL="${PARALLEL:-2}"
MODEL_NAME="${MODEL_NAME:-}"
PORT="${PORT:-8765}"
ADB_SERVER="${ADB_SERVER:-}"
EXTRA=()

usage() { sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL="$2"; shift 2 ;;
    --ctx) CTX="$2"; shift 2 ;;
    --gpu-layers) GPU_LAYERS="$2"; shift 2 ;;
    --parallel) PARALLEL="$2"; shift 2 ;;
    --model-name) MODEL_NAME="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --adb) ADB_SERVER="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    --) shift; EXTRA=("$@"); break ;;
    *) echo "crit-gpu: unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done

if [ -z "$MODEL" ]; then
  echo "crit-gpu: give the model: --model /models/NAME.gguf (mount its folder with -v /path/to/models:/models:ro)" >&2
  exit 2
fi
if [ ! -f "$MODEL" ]; then
  echo "crit-gpu: no model file at $MODEL inside the container. Is its folder mounted (-v HOST_DIR:/models:ro)?" >&2
  exit 2
fi
MODEL_NAME="${MODEL_NAME:-$(basename "$MODEL" .gguf)}"

if [ "$(id -u)" -ne 0 ]; then
  echo "crit-gpu: the entrypoint starts as root to set up /work, then runs each program as its own user" >&2
  exit 2
fi

# Programs that need no rights at all: no capabilities, no supplementary groups.
as_llama=(setpriv --reuid=1002 --regid=1002 --clear-groups --inh-caps=-all --ambient-caps=-all --)

# /work: the volume. crit-home is crit host's alone; projects are shared through group crit (1000).
install -d -o crit-host -g crit -m 0700 /work/crit-home
install -d -o crit-host -g crit -m 2770 /work/projects
install -d -o crit -g crit -m 0700 /work/agent-home
install -d -o you -g crit -m 0700 /work/user-home
install -d -o root -g root -m 0755 /work/logs
install -d -o llama -g llama -m 0700 /work/logs/llama
if [ ! -f /work/.layout-v2 ]; then
  # Volumes from images before the user split: everything belonged to uid 1000.
  chown -R crit-host:crit /work/crit-home
  find /work/projects -mindepth 2 -maxdepth 2 -name .crit -type d -exec chown -R crit-host:crit {} +
  find /work/projects -mindepth 1 -maxdepth 1 -type d -exec chgrp -R crit {} + -exec chmod -R g+rwX {} +
  find /work/projects -type d -not -path '*/.crit*' -exec chmod g+s {} +
  touch /work/.layout-v2
fi
CRIT_HOME=/work/crit-home

# The model server: loopback only, inside the container, as llama. --kv-unified: the slots share
# one KV pool of --ctx tokens. --no-slots: the slots endpoint would show any process in the
# container the other agents' prompts.
"${as_llama[@]}" /app/llama-server -m "$MODEL" --alias "$MODEL_NAME" --host 127.0.0.1 --port 8080 \
  -c "$CTX" --kv-unified -ngl "$GPU_LAYERS" --parallel "$PARALLEL" --jinja --metrics --no-slots \
  "${EXTRA[@]}" >/work/logs/llama/llama-server.log 2>&1 &
LLAMA_PID=$!

# adb: the device is reached through the host's adb server, relayed to the address adb and
# crit's tools expect (127.0.0.1:5037). Turning adb on lets the agents use the device's network.
if [ -n "$ADB_SERVER" ]; then
  "${as_llama[@]}" socat TCP-LISTEN:5037,bind=127.0.0.1,reuseaddr,fork "TCP:${ADB_SERVER}" >/work/logs/llama/adb-relay.log 2>&1 &
  echo "crit-gpu: adb relayed from 127.0.0.1:5037 to ${ADB_SERVER}"
fi

# crit's settings: the model server above, strict egress (nothing but loopback). The container and
# the user split are the sandbox ("sandbox": "full"): Docker does not let bubblewrap run inside it.
if [ ! -f "$CRIT_HOME/config.json" ]; then
  cat >"$CRIT_HOME/config.json" <<JSON
{
  "backend": "local",
  "url": "http://127.0.0.1:8080",
  "model": "${MODEL_NAME}",
  "egress": "strict",
  "sandbox": "full",
  "local": {"num_ctx": ${CTX}},
  "welcomed": true,
  "theme": "dark"
}
JSON
else
  # Keep the person's other settings; the model may change between starts.
  python3 - "$CRIT_HOME/config.json" "$MODEL_NAME" "$CTX" <<'PY'
import json, sys
path, name, ctx = sys.argv[1], sys.argv[2], int(sys.argv[3])
data = json.load(open(path, encoding="utf-8"))
data.update({"backend": "local", "url": "http://127.0.0.1:8080", "model": name})
data.setdefault("local", {})["num_ctx"] = ctx
json.dump(data, open(path, "w", encoding="utf-8"), indent=2)
PY
fi
chown crit-host:crit "$CRIT_HOME/config.json"
chmod 600 "$CRIT_HOME/config.json"

echo "crit-gpu: loading $MODEL_NAME (log: /work/logs/llama/llama-server.log) ..."
for _ in $(seq 1 600); do
  if curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1; then break; fi
  if [ ! -d "/proc/$LLAMA_PID" ]; then
    echo "crit-gpu: llama-server stopped. Its log:" >&2
    tail -n 40 /work/logs/llama/llama-server.log >&2
    exit 1
  fi
  sleep 1
done
curl -fsS http://127.0.0.1:8080/health >/dev/null || { echo "crit-gpu: the model did not load in 10 minutes" >&2; exit 1; }
echo "crit-gpu: model ready"

# Docker's port forward reaches the page from the bridge gateway: only that address may connect.
GATEWAY="$(python3 -c 'import socket,struct
for line in open("/proc/net/route").read().splitlines()[1:]:
    f = line.split()
    if f[1] == "00000000": print(socket.inet_ntoa(struct.pack("<L", int(f[2], 16)))); break')"
PEERS="${CRIT_HOST_PEERS:-$GATEWAY}"

# Stop both when the container stops.
trap 'kill "$LLAMA_PID" 2>/dev/null; exit 0' TERM INT
# crit host as crit-host, keeping only the right to start programs as other users (crit, you).
# 0.0.0.0 inside the container's own network; docker publishes the port on the host's 127.0.0.1.
env HOME=/work/crit-home CRIT_HOME=/work/crit-home \
  CRIT_RUN_AS=1000:1000:/work/agent-home CRIT_TERMINAL_AS=1003:1000:/work/user-home CRIT_CONTAINED=1 CRIT_HOST_PEERS="$PEERS" \
  setpriv --reuid=1001 --regid=1000 --init-groups \
    --inh-caps=-all,+setuid,+setgid --ambient-caps=-all,+setuid,+setgid -- \
  crit host --projects "$CRIT_PROJECTS" --listen 0.0.0.0 --insecure --port "$PORT" &
CRIT_PID=$!
wait -n "$LLAMA_PID" "$CRIT_PID"
status=$?
kill "$LLAMA_PID" "$CRIT_PID" 2>/dev/null || true
exit "$status"
