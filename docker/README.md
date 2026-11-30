# crit-gpu: the model and crit in one isolated container

One image holds llama.cpp's `llama-server` (CUDA) and `crit host`: a web page where you create
projects and agents and chat with them, as in the terminal. The container has no way out to the
network. Everything the agents read and write stays in its `/work` volume.

```
GPU PC
 └─ container "crit"  (network: crit-isolated, no outbound NAT)
     ├─ llama-server   127.0.0.1:8080 inside the container, the model mounted read-only at /models
     ├─ crit host      :8765, published on the GPU PC's 127.0.0.1:8765 only
     └─ /work          projects/, crit-home/ (settings, sessions), logs/   ← the crit-work volume
```

## What the GPU PC needs

- Docker with the NVIDIA Container Toolkit (`docker run --rm --gpus all ubuntu nvidia-smi` works).
- An NVIDIA driver for CUDA 12.8 or later (driver 570+).
- A GGUF model file, for example `Qwen3.6-27B-Q4_K_M.gguf` in `/data/models`.

## Build or load the image

On a machine with network access, from the repository root:

```bash
docker build -f docker/Dockerfile -t crit-gpu:latest .
docker save crit-gpu:latest | gzip > crit-gpu.tar.gz      # to share it
```

On the GPU PC: `docker load < crit-gpu.tar.gz`.

## Start it

The model is the start argument. Mount its folder read-only and name the file:

```bash
docker network create -d bridge \
  -o com.docker.network.bridge.enable_ip_masquerade=false \
  -o com.docker.network.bridge.name=crit-isolated \
  --subnet 172.30.99.0/24 --gateway 172.30.99.1 crit-isolated      # once

docker run -d --name crit --gpus all --network crit-isolated --dns 127.0.0.1 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  -p 127.0.0.1:8765:8765 \
  -v /data/models:/models:ro -v crit-work:/work \
  crit-gpu:latest --model /models/Qwen3.6-27B-Q4_K_M.gguf --ctx 131072
```

Or with compose, which creates the network itself:

```bash
MODELS_DIR=/data/models MODEL=Qwen3.6-27B-Q4_K_M.gguf docker compose -f docker/compose.yaml up -d
```

Then open the address it prints, with the token after `#`:

```bash
docker logs crit 2>&1 | grep open:
# open: http://127.0.0.1:8765/#token=...
```

Start options (after the image name; each also works as an environment variable):

| Option | Default | |
|---|---|---|
| `--model PATH` | (required) | the GGUF file inside the container (`/models/...`) |
| `--ctx N` | 131072 | context size (128K); crit sizes its chats and compaction to it |
| `--gpu-layers N` | 999 (all) | layers offloaded to the GPU |
| `--parallel N` | 2 | llama-server slots: an agent plus a helper or reviewer at the same time |
| `--model-name NAME` | the file name | the name crit shows and picks a model profile by |
| `--adb HOST:PORT` | off | the host's adb server (see below) |
| `-- ARGS` | | anything after `--` goes to llama-server unchanged (e.g. `-- --flash-attn on -ctk q8_0`) |

A fixed token instead of a new one per start: `-e CRIT_HOST_TOKEN=...`.

## Using it

1. **Projects**: type a name and Add. A project is a folder under `/work/projects` with its own
   `.crit` (index, project memory, settings). Every agent of a project shares that context.
2. **Agents**: give it a name, a role (or the project's), the permissions (ask, edits, auto,
   plan) and, if you like, the first task. Each agent is a crit session: its log is kept, and
   you can come back to it later.
3. **Chat**: Enter sends, Shift+Enter is a new line. Tool calls and their output show as
   collapsible boxes, and the files a task changed show as a diff. Approvals and questions
   appear above the message box. Stop ends the running task; Undo restores the files the last
   task changed.

To put code into a project, or to take it out, use `docker cp` (there is no git access from
the container):

```bash
docker cp ./my-repo crit:/work/projects/my-repo
docker cp crit:/work/projects/my-repo ./my-repo-out
```

## adb

The device stays attached to the GPU PC. Its adb server is reached through one relay, so
nothing else is opened:

1. On the GPU PC, let the container reach the host's adb server on the bridge address only:
   ```bash
   adb start-server
   socat TCP-LISTEN:5037,bind=172.30.99.1,reuseaddr,fork TCP:127.0.0.1:5037 &
   ```
2. Start the container with `--adb 172.30.99.1:5037` (compose: `ADB_SERVER=172.30.99.1:5037`).
   Inside, adb and crit's adb tools use `127.0.0.1:5037` as usual.

## How isolated it is

- **Out**: the `crit-isolated` network has no outbound NAT, and DNS points at the container
  itself, so nothing reaches the internet or the LAN. crit's own egress setting is `strict`
  on top of that, which also keeps the agents' commands offline.
- **In**: only the page's port, and only on the GPU PC's `127.0.0.1`. The API needs the token.
  The page itself holds no secret.
- **Two gaps, closed by `docker/lockdown.sh`**: Docker still forwards packets from the bridge, so
  one-way packets could leave with a private source address (no connection forms, but a few
  bytes could reach a LAN host); and the GPU PC's own services (anything listening on
  `0.0.0.0`) are reachable on the bridge address `172.30.99.1`. Run once after creating the
  network, and again after each reboot (or from a systemd unit after `docker.service`):
  ```bash
  sudo docker/lockdown.sh          # nothing leaves the bridge; the host's services are closed to it
  sudo docker/lockdown.sh --adb    # the same, but the adb relay port 5037 stays open
  sudo docker/lockdown.sh --status # show the rules; --remove takes them out
  ```
- **Not a VM**: the container shares the GPU PC's kernel. The settings above (no capabilities,
  no new privileges, a normal user) make an escape hard, not impossible; for VM-level
  isolation run the whole thing inside a VM.
- **Inside**: the container is the sandbox. crit's own bubblewrap sandbox cannot make namespaces
  inside a Docker container, so the image sets `"sandbox": "full"`. Agents in `ask` mode still ask
  before edits and commands; `auto` runs them. All of it stays inside the container.

## Troubleshooting

- `docker logs crit`: the start, the address, and crit's messages.
- `/work/logs/llama-server.log` (`docker exec crit tail -50 /work/logs/llama-server.log`): the
  model loading, CUDA, and out-of-memory errors. Lower `--ctx` or `--gpu-layers` if it runs out.
- `docker exec -it crit crit doctor model`: checks the model server and its tool calling.
