# SPDX-License-Identifier: Apache-2.0
# crit-gpu: llama.cpp's llama-server (CUDA) and crit host in one image.
#
#   docker build -f docker/Dockerfile -t crit-gpu .
#   docker compose -f docker/compose.yaml up        (see docker/README.md)
#
# The container is meant to run with no network out: the model, crit, the projects and
# the build tools are all inside. The model file is mounted read-only at start.
ARG LLAMA_IMAGE=ghcr.io/ggml-org/llama.cpp:server-cuda
FROM ${LLAMA_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# A working machine for the agents: compilers, build systems, search tools, Java and adb.
# bubblewrap is crit's command sandbox (it runs where the kernel allows user namespaces);
# socat relays adb to the host's adb server when asked.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-venv python3-pip python3-dev \
      git build-essential cmake ninja-build pkg-config \
      ripgrep universal-ctags fd-find jq tree less file patch diffutils \
      curl ca-certificates unzip zip xz-utils \
      openjdk-17-jdk-headless adb \
      bubblewrap socat procps tini \
 && rm -rf /var/lib/apt/lists/* \
 && ln -sf /usr/bin/fdfind /usr/local/bin/fd

# crit itself, in its own virtual environment, with the code index's parsers.
COPY pyproject.toml README.md LICENSE* NOTICE* /src/crit/
COPY src /src/crit/src
RUN python3 -m venv /opt/crit \
 && /opt/crit/bin/pip install "/src/crit[index]" \
 && ln -s /opt/crit/bin/crit /usr/local/bin/crit \
 && rm -rf /src/crit

COPY docker/entrypoint.sh /usr/local/bin/crit-gpu
RUN chmod 755 /usr/local/bin/crit-gpu

# Everything the agents read and write lives under /work (a volume of its own).
RUN (userdel --remove ubuntu 2>/dev/null || true) \
 && useradd --create-home --uid 1000 --shell /bin/bash crit \
 && mkdir -p /work/projects /work/crit-home /work/logs /models \
 && chown -R crit:crit /work
# llama-server finds its libraries in /app (its runpath also has the working folder, which is /work here).
ENV LD_LIBRARY_PATH=/app:/usr/local/nvidia/lib64:/usr/local/nvidia/lib:/usr/local/cuda/lib64 \
    CRIT_HOME=/work/crit-home \
    CRIT_PROJECTS=/work/projects \
    HOME=/work/crit-home \
    DO_NOT_TRACK=1
USER crit
WORKDIR /work
VOLUME ["/work"]
EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=600s \
  CMD curl -fsS http://127.0.0.1:8080/health >/dev/null && curl -fsS -o /dev/null http://127.0.0.1:8765/ || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/crit-gpu"]
CMD ["--help"]
