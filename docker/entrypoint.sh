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

mkdir -p "$CRIT_HOME" "$CRIT_PROJECTS" /work/logs

# The model server: loopback only, inside the container. --kv-unified: the slots share one KV
# pool of --ctx tokens, so one agent can use the whole context while the other slot is idle.
/app/llama-server -m "$MODEL" --alias "$MODEL_NAME" --host 127.0.0.1 --port 8080 \
  -c "$CTX" --kv-unified -ngl "$GPU_LAYERS" --parallel "$PARALLEL" --jinja --metrics \
  "${EXTRA[@]}" >/work/logs/llama-server.log 2>&1 &
LLAMA_PID=$!

# adb: the device is reached through the host's adb server, relayed to the address adb and
# crit's sandbox expect (127.0.0.1:5037). Nothing else leaves the container.
if [ -n "$ADB_SERVER" ]; then
  socat TCP-LISTEN:5037,bind=127.0.0.1,reuseaddr,fork "TCP:${ADB_SERVER}" >/work/logs/adb-relay.log 2>&1 &
  echo "crit-gpu: adb relayed from 127.0.0.1:5037 to ${ADB_SERVER}"
fi

# crit's settings: the model server above, strict egress (nothing but loopback). The container is
# the sandbox ("sandbox": "full"): Docker does not let bubblewrap make namespaces inside it.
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
  chmod 600 "$CRIT_HOME/config.json"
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

echo "crit-gpu: loading $MODEL_NAME (log: /work/logs/llama-server.log) ..."
for _ in $(seq 1 600); do
  if curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1; then break; fi
  if ! kill -0 "$LLAMA_PID" 2>/dev/null; then
    echo "crit-gpu: llama-server stopped. Its log:" >&2
    tail -n 40 /work/logs/llama-server.log >&2
    exit 1
  fi
  sleep 1
done
curl -fsS http://127.0.0.1:8080/health >/dev/null || { echo "crit-gpu: the model did not load in 10 minutes" >&2; exit 1; }
echo "crit-gpu: model ready"

# Stop both when the container stops.
trap 'kill "$LLAMA_PID" 2>/dev/null; exit 0' TERM INT
# 0.0.0.0 inside the container's own network; docker publishes the port on the host's 127.0.0.1.
crit host --projects "$CRIT_PROJECTS" --listen 0.0.0.0 --insecure --port "$PORT" &
CRIT_PID=$!
wait -n "$LLAMA_PID" "$CRIT_PID"
status=$?
kill "$LLAMA_PID" "$CRIT_PID" 2>/dev/null || true
exit "$status"
