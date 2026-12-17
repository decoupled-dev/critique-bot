# crit-gpu on the GPU PC

How to run crit-gpu on the GPU PC: one Docker image with the model server and crit's web IDE, isolated from the network. The container setup itself is in [docker/README.md](../docker/README.md).

## What crit-gpu is

crit-gpu is one Docker image that runs the model (llama.cpp's `llama-server` on the GPU) and crit host (a web page where you open files and terminals and chat with agents). It runs on the GPU PC with no network in or out. You use it from a browser on the same PC, or from your laptop through an SSH tunnel.

```
GPU PC
 ├─ Browser ──(127.0.0.1:8765)──┐
 ├─ /data/models (read-only) ───┼─► container "crit"  (network crit-isolated, no route out)
 ├─ adb server + device (opt.) ─┘     ├─ crit host     web page and API, token required
 │                                    ├─ llama-server  127.0.0.1:8080, the model on the GPU
 │                                    ├─ /work         volume crit-work: projects, sessions, settings, logs
 │                                    └─ adb relay     127.0.0.1:5037 to the host's adb server (optional)
 └─ Internet and LAN  ✗ no route out
```

The model folder is the only thing mounted from the GPU PC, and it is read-only. The projects, the agents' sessions and crit's settings stay in the `crit-work` volume. The page's port is open only on the GPU PC's own loopback, and the adb relay is the one optional way to a device.

## What the GPU PC needs

| Item | Requirement | Check |
| --- | --- | --- |
| NVIDIA driver | 570 or newer (CUDA 12.8 or later) | `nvidia-smi` shows the driver and the GPU |
| Docker | Engine 24 or newer, with Compose v2 | `docker version`, `docker compose version` |
| NVIDIA Container Toolkit | Installed and registered with Docker | `docker run --rm --gpus all ubuntu nvidia-smi` lists the GPU |
| Disk | About 6 GB for the image (12 GB while loading it from a file), plus room for the projects | `df -h /var/lib/docker` |
| Model | A GGUF file in one folder, such as `~/crit/models` | `ls -lh ~/crit/models` |
| GPU memory | The model file's size plus the KV cache for the context; if it does not fit, lower `--ctx` or `--gpu-layers` | `nvidia-smi` while it runs |
| socat | Only for adb | `which socat` |

The image does not need network access when it runs.

## Getting the image

**From the GitHub Release (recommended).** Plain HTTPS downloads with curl, no Docker registry and no token. The image is split into six parts of 500 MB on the public pre-release [crit-gpu-f03b088](https://github.com/decoupled-dev/critique-bot/releases/tag/crit-gpu-f03b088):

```bash
mkdir -p ~/crit && cd ~/crit
base=https://github.com/decoupled-dev/critique-bot/releases/download/crit-gpu-f03b088
for n in 00 01 02 03 04 05; do curl -fLO --retry 5 $base/crit-gpu.tar.gz.part-$n; done
curl -fLO $base/crit-gpu-2026-11-30.tar.gz.sha256
cat crit-gpu.tar.gz.part-* > crit-gpu-2026-11-30.tar.gz
sha256sum -c crit-gpu-2026-11-30.tar.gz.sha256      # must say OK
docker load < crit-gpu-2026-11-30.tar.gz            # Loaded image: crit-gpu:latest
rm crit-gpu.tar.gz.part-*
```

Also clone the repository for the scripts (`docker/lockdown.sh`, the systemd unit, the compose file):

```bash
cd ~/crit && git clone -b feat/aaos-scale https://github.com/decoupled-dev/critique-bot.git
```

**From source.** Build on the GPU PC itself (needs network access once, about 10 minutes and 15 GB of free disk):

```bash
cd ~/crit/critique-bot
docker build -f docker/Dockerfile -t crit-gpu:latest .     # note the final "."
docker run --rm --gpus all --entrypoint /app/llama-server crit-gpu:latest --list-devices   # CUDA0: your GPU
```

If the build cannot download `ghcr.io/ggml-org/llama.cpp`, run `docker pull ghcr.io/ggml-org/llama.cpp:server-cuda` on its own: a proxy or DNS problem in the Docker daemon shows there. Or use the Release above.

## Choosing the model

The GPU PC has 48 GB, of which about 29.5 GB is taken by another container, leaving about 19.5 GB:

| Model (Q4_K_M) | Weights | Context that fits | Start with |
| --- | --- | --- | --- |
| Qwen3-14B | about 9 GB | 32K next to the other container | `--model /models/Qwen3-14B-Q4_K_M.gguf --ctx 32768` |
| Qwen 27B dense | about 16.5 GB | too little next to the other container (crit's instructions alone are about 8K tokens); 64K–128K with all 48 GB free | `--ctx 65536 -- -ctk q8_0 -ctv q8_0` |

```bash
mkdir -p ~/crit/models && cd ~/crit/models
curl -fLO --retry 5 https://huggingface.co/Qwen/Qwen3-14B-GGUF/resolve/main/Qwen3-14B-Q4_K_M.gguf
```

## First start

1. Create the isolated network (once). It has no outbound NAT, so nothing on it reaches the internet or the LAN. Then close the two remaining gaps (see Isolation):

   ```bash
   docker network create -d bridge \
     -o com.docker.network.bridge.enable_ip_masquerade=false \
     -o com.docker.network.bridge.name=crit-isolated \
     --subnet 172.30.99.0/24 --gateway 172.30.99.1 crit-isolated
   sudo ~/crit/critique-bot/docker/lockdown.sh
   sudo ~/crit/critique-bot/docker/lockdown.sh --status
   ```

2. Start the container. The model folder is mounted read-only; the file name goes after `--model`. If another container already uses port 8765, publish on another one (`-p 127.0.0.1:8766:8765`).

   ```bash
   docker run -d --name crit --gpus all \
     --network crit-isolated --dns 127.0.0.1 \
     --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
     --cap-add KILL --cap-add SETUID --cap-add SETGID \
     --security-opt no-new-privileges:true --read-only \
     --tmpfs /tmp:rw,exec,nosuid,size=4g --tmpfs /var/tmp:rw,nosuid,size=1g --pids-limit 4096 \
     -p 127.0.0.1:8765:8765 \
     -v ~/crit/models:/models:ro -v crit-work:/work \
     --restart unless-stopped \
     crit-gpu:latest --model /models/Qwen3-14B-Q4_K_M.gguf --ctx 32768
   ```

3. Wait for the model to load, then get the address with its token:

   ```bash
   docker logs -f crit
   # crit-gpu: model ready
   # crit host: projects in /work/projects
   # open: http://127.0.0.1:8765/#token=...
   ```

   Open that address in a browser on the GPU PC, or from your laptop through SSH (`ssh -N -L 8765:127.0.0.1:8765 USER@GPU-PC`, then open the same address on the laptop). The token is the part after `#`; it changes at every start of the container.

**With compose instead.** From the repository root, compose creates the network itself:

```bash
MODELS_DIR=~/crit/models MODEL=Qwen3-14B-Q4_K_M.gguf CTX=32768 \
  docker compose -f docker/compose.yaml up -d
docker compose -f docker/compose.yaml logs crit | grep open:
```

## Start options

Only `--model` is required. Options go after the image name; each also works as an environment variable (`-e CTX=65536`).

| Option | Variable | Default | What it does |
| --- | --- | --- | --- |
| `--model PATH` | `MODEL` | (required) | The GGUF file inside the container, under `/models` |
| `--ctx N` | `CTX` | 131072 | Context size in tokens. crit sizes its chats and compaction to it |
| `--gpu-layers N` | `GPU_LAYERS` | 999 (all) | Layers on the GPU; lower it when the model does not fit |
| `--parallel N` | `PARALLEL` | 2 | Model slots: an agent plus a helper or reviewer at once; they share one KV cache of `--ctx` tokens |
| `--model-name NAME` | `MODEL_NAME` | the file name | The name crit shows and picks its model profile by |
| `--port N` | `PORT` | 8765 | The page's port inside the container |
| `--adb HOST:PORT` | `ADB_SERVER` | off | The host's adb server, relayed into the container |
| `-- ARGS` | | | Everything after `--` goes to llama-server unchanged, for example `-- -ctk q8_0 -ctv q8_0` |

To change an option, remove the container and start it again (`docker rm -f crit`, then `docker run ...`). The `crit-work` volume keeps the projects and sessions.

## Using the web page

The page is a small web IDE: the project's files on the left, open files and terminals in the middle, the agent on the right.

1. **Add a project** with ＋ next to the project picker. It becomes `/work/projects/<name>` with its own `.crit` (index, project memory, settings, sessions); every agent of a project shares that context.
2. **Put code in.** The container has no git or network, so copy a checkout in from the GPU PC (`-a` keeps a layout the agents can write):

   ```bash
   docker cp -a ./my-repo/. crit:/work/projects/my-repo/
   ```

   Or create files in the page's terminal.
3. **Files.** The tree shows git status colours; Ctrl+P finds a file; clicking a line number mentions `file:line` to the agent. The Changes list shows the branch and per-file diffs.
4. **Terminal.** Alt+T, or the Terminal button: a real shell in the project folder, inside the container.
5. **Agents.** New (Ctrl+K) opens a chat at once: the first message starts the agent and names it, in the mode the buttons show (ask, edits, auto, plan); `/role NAME` picks a role before the first message. Approvals show the diff or the command and answer to Y / A / N. Esc stops the running task; Shift+Tab changes the mode.
6. **Take results out:** `docker cp crit:/work/projects/my-repo/. ./my-repo-out/`

## Connecting an Android device

The device stays plugged into the GPU PC; the container reaches its adb server through one forwarded port, 5037.

```bash
adb start-server
adb devices
socat TCP-LISTEN:5037,bind=172.30.99.1,range=172.30.99.0/24,reuseaddr,fork TCP:127.0.0.1:5037 &
```

Start the container with `--adb 172.30.99.1:5037` after the model, use `sudo docker/lockdown.sh --adb`, and check with `docker exec crit adb devices`. Turning adb on gives the agents the device's own network.

## Isolation

| Direction | What is blocked | How |
| --- | --- | --- |
| Out to the internet and LAN | Everything | The `crit-isolated` network has no outbound NAT; DNS points at the container itself; `lockdown.sh` drops what is left |
| Out from agents' commands | Network use, downloads, `web_fetch` | crit's `egress: strict` on top of the network rule |
| In from other machines | Everything | The port is published on `127.0.0.1` only |
| In from the GPU PC | The API without the token; other sites (DNS rebinding) | The token; Host and Origin must be `localhost` / `127.0.0.1` |
| Privileges | Root powers, new privileges | `--cap-drop ALL`, `no-new-privileges`, a read-only root filesystem, a 4096-process limit, four separate users |
| Files | The host's files | Only the model folder is mounted, read-only |

Four users inside the container keep the agents away from the page's authority and from your terminal:

| User | Runs | Can write | Cannot |
| --- | --- | --- | --- |
| `crit` (1000) | every program crit starts: agents' commands, git, rg, linters | the projects | read crit's settings, trust approvals or token; open your terminal; signal the server or the model |
| `crit-host` (1001) | `crit host`, the page and API | `/work/crit-home` and each project's `.crit`, both private | anything but start programs as `crit` and `you` (it keeps only CAP_SETUID/CAP_SETGID) |
| `llama` (1002) | llama-server, the adb relay | its own log | everything else |
| `you` (1003) | your terminals | your home and the projects | read crit's settings |

Processes inside the container cannot reach the page at all: it accepts connections only from Docker's port forward. The token is never written to a file, is removed from what the agents inherit, and is redacted from everything sent to the model.

To apply the lockdown rules at every boot, before the container starts:

```bash
sudo install -m 0755 ~/crit/critique-bot/docker/lockdown.sh /usr/local/sbin/crit-lockdown
sudo install -m 0644 ~/crit/critique-bot/docker/crit-lockdown.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now crit-lockdown
```

Docker is not a virtual machine: the container shares the GPU PC's kernel. For VM-level isolation, turn on Docker's user-namespace remapping or run Docker inside a VM.

## Day-to-day operations

| Task | Command |
| --- | --- |
| Stop, start | `docker stop crit` · `docker start crit` |
| Get the address again | `docker logs crit 2>&1 \| grep open:` (a new token after each start) |
| Change the model or an option | `docker rm -f crit`, then the `docker run` above with the new `--model` or option |
| Update crit (offline) | `cd ~/crit/critique-bot && git pull && docker build -f docker/Dockerfile.update -t crit-gpu:latest .`, then `docker rm -f crit` and `docker run` again |
| Update everything (new llama.cpp) | Load a new Release or build `docker/Dockerfile`, then `docker rm -f crit` and `docker run` again |
| crit's log | `docker logs crit` |
| The model server's log | `docker exec crit tail -50 /work/logs/llama/llama-server.log` |
| Check the model and its tool calling | `docker exec -it crit crit doctor model` |
| Back up the work | `docker run --rm --network none -v crit-work:/work -v "$PWD":/backup ubuntu tar czf /backup/crit-work.tgz -C /work .` |
| Restore it (container stopped) | `docker run --rm --network none -v crit-work:/work -v "$PWD":/backup ubuntu tar xzf /backup/crit-work.tgz -C /work` |

## Troubleshooting

| What you see | Likely cause | Fix |
| --- | --- | --- |
| `docker buildx build requires 1 argument` | The final `.` of the build command is missing | `docker build -f docker/Dockerfile -t crit-gpu:latest .` |
| `failed to do request ... ghcr.io/...llama.cpp` during the build | The Docker daemon cannot reach ghcr.io (proxy, DNS, or a buildx builder without network) | `docker pull ghcr.io/ggml-org/llama.cpp:server-cuda`; `docker buildx use default`; or use the Release |
| `give the model: --model ...` and the container exits | No `--model` after the image name | Add `--model /models/<file>.gguf` |
| `no model file at ... inside the container` | The folder is not mounted, or the name is wrong | Check `-v ~/crit/models:/models:ro` and `ls ~/crit/models` |
| `llama-server stopped` with `out of memory` in its log | The model plus the context does not fit | Lower `--ctx`, add `-- -ctk q8_0 -ctv q8_0`, or lower `--gpu-layers` |
| `could not select device driver "nvidia"` | The NVIDIA Container Toolkit is missing | Install it, then `sudo systemctl restart docker` |
| The page does not open | Still loading, or the port is taken | Wait for `model ready`; check `ss -ltnp \| grep 8765` |
| The page asks for a token | The container restarted (new token) | Copy the `open:` line from `docker logs crit` |
| Replies say the conversation no longer fits | `--ctx` too small (crit's prompt is about 8K tokens) | 32768 is the practical minimum |
| The agent never makes a tool call | The model is too small for crit's tool format | Use Qwen3-14B or larger |

## In a container without a network (`--unix`)

A container started with `--network none` has no port to publish. `crit host --unix PATH --port 8781`
serves the page on a unix socket instead (readable by its own user only), and a program on the host
forwards the host's `127.0.0.1:8781` to it, for example
`socat TCP-LISTEN:8781,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/path/to/crit.sock`.
`--port` is then the port the browser opens; the page and the token work as above. `--peer` does
not apply to a socket.
