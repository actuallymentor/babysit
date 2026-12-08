# Babysit container image — sandboxed environment for LLM coding agents
# Base: Node.js 24 LTS on Debian 13 (trixie) slim — pin the codename so the
# base never silently tracks an older or newer Debian release.
ARG NODE_VERSION=24

# ---------------------------------------------------------------------------
# Fast-moving tools, one stage each. The final image takes them with
# `COPY --link`, so a stage's layer is byte-identical until its own version
# arg changes: a Codex bump no longer re-ships Claude, OpenCode or Python.
# CI resolves the version args (docker.yml); local builds default to latest.
# ---------------------------------------------------------------------------

FROM node:${NODE_VERSION}-trixie-slim AS codex
ARG CODEX_VERSION=latest
RUN npm install -g "@openai/codex@${CODEX_VERSION}" && npm cache clean --force

# Babysit targets modern CPUs (AVX2): drop OpenCode's non-AVX2 "baseline"
# binary (~200 MB). bin/opencode.exe is its own hardlink, so it survives.
FROM node:${NODE_VERSION}-trixie-slim AS opencode
ARG OPENCODE_VERSION=latest
RUN npm install -g "opencode-ai@${OPENCODE_VERSION}" && npm cache clean --force \
    && cd /usr/local/lib/node_modules/opencode-ai \
    && rm -rf node_modules/opencode-linux-x64-baseline \
    && ./bin/opencode.exe --version

# Playwright drives the image Chrome (`channel: 'chrome'`) and Puppeteer gets
# PUPPETEER_EXECUTABLE_PATH: neither downloads a browser here. Projects that
# pin their own Playwright still fetch theirs (no image-wide skip env).
FROM node:${NODE_VERSION}-trixie-slim AS browser-libs
ARG PUPPETEER_VERSION=latest
ARG PLAYWRIGHT_VERSION=latest
RUN PUPPETEER_SKIP_DOWNLOAD=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    npm install -g "puppeteer@${PUPPETEER_VERSION}" "playwright@${PLAYWRIGHT_VERSION}" \
    && npm cache clean --force

# Claude Code's native installer, pinned to a version when CI passes one
FROM node:${NODE_VERSION}-trixie-slim AS claude
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG CLAUDE_VERSION=latest
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
USER node
RUN curl -fsSL https://claude.ai/install.sh | bash -s -- "${CLAUDE_VERSION}"

# Antigravity: native amd64/arm64 binary from the published manifest,
# sha512-checked. The version arg only keys the layer; the manifest decides.
FROM node:${NODE_VERSION}-trixie-slim AS antigravity
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG ANTIGRAVITY_VERSION=latest
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates jq \
    && rm -rf /var/lib/apt/lists/*
COPY install-antigravity.sh /tmp/install-antigravity.sh
USER node
RUN bash /tmp/install-antigravity.sh "${ANTIGRAVITY_VERSION}"

# Device-control Python: Android (uiautomator2), iOS without a Mac
# (pymobiledevice3 + facebook-wda for WebDriverAgent), remote Mac over VNC
# (asyncvnc, Pillow for PNGs). Same Debian as the final image, so the ABI
# matches; the build chain is only for any sdist without a wheel.
# `--prefix` lands in /opt/py/local/{bin,lib}, copied onto /usr/local.
FROM node:${NODE_VERSION}-trixie-slim AS python-tools
ARG PYTHON_TOOLS_REFRESH=manual
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip python3-dev build-essential \
    && rm -rf /var/lib/apt/lists/* \
    && echo "Python tools refresh: ${PYTHON_TOOLS_REFRESH}" \
    && pip3 install --break-system-packages --no-cache-dir --root-user-action=ignore --prefix=/opt/py \
        uiautomator2 pymobiledevice3 facebook-wda asyncvnc pillow

# ---------------------------------------------------------------------------
# Final image
# ---------------------------------------------------------------------------

FROM node:${NODE_VERSION}-trixie-slim

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# System dependencies — matches the sir-claudius image (per spec) plus extras
# for multi-agent support. Tools added on top of sir-claudius are bun-style
# build chain bits + extra editors; everything else mirrors sir-claudius so
# agents transitioning between the two see the same toolset.
RUN apt-get update && apt-get install -y --no-install-recommends \
    # Build tools
    gcc g++ make build-essential \
    # Version control
    git git-lfs \
    # Languages
    python3 python3-venv python3-pip pipx \
    # CLI essentials. `gosu` is used by the entrypoint to drop privileges
    # back to `node` after a uid remap (see entrypoint.sh).
    sudo gosu curl wget jq tmux openssh-client util-linux \
    openssl gnupg ca-certificates file findutils \
    rsync tar zip unzip gzip xz-utils zstd patch \
    # Codex sandboxing — codex prefers a system bubblewrap on PATH and falls
    # back to a vendored copy with a startup warning if missing
    bubblewrap \
    # Debugging
    htop strace lsof procps \
    # Network
    netcat-openbsd dnsutils iproute2 iputils-ping \
    # Android device control (trixie ships adb 34: `adb pair` needs 30+)
    adb fastboot \
    # Editors / pagers
    vim nano less \
    # Agent-friendly extras (sir-claudius parity). `ripgrep` comes from
    # Debian here because upstream only publishes .deb assets for amd64; the
    # apt package is arch-correct for both amd64 and arm64 images.
    shellcheck sqlite3 tree ripgrep \
    # Small, general-purpose tools that coding agents otherwise install on
    # demand for native builds, repository work, and runtime diagnostics.
    pkgconf psmisc socat acl inotify-tools entr \
    shfmt git-filter-repo universal-ctags \
    # Seen missing in session transcripts (2026-12 audit): `column`, `bc`,
    # PyYAML, image and video conversion, Postgres client, CMake builds.
    bsdextrautils bc python3-yaml imagemagick ffmpeg postgresql-client cmake \
    # GPU userland for host passthrough (/dev/dri, /dev/kfd): Mesa's Vulkan
    # drivers (RADV covers AMD incl. Strix Halo) + vulkaninfo to check them.
    # ROCm itself is GBs; ROCm wheels (torch) bundle their own runtime.
    mesa-vulkan-drivers libvulkan1 vulkan-tools \
    && rm -rf /var/lib/apt/lists/*

# GitHub CLI — agents working in repos need `gh` for PR/issue/auth flows.
# Installed via the official packages repo so we get arch-correct builds.
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
        -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

# GitHub's published SSH host keys (api.github.com/meta), system-wide so every
# session uid trusts them. Without these, SSH remotes die on "Host key
# verification failed" before auth is even tried.
RUN printf '%s\n' \
    'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' \
    'github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=' \
    'github.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ndNxQowgcQnjshcLrqPEiiphnt+VTTvDP6mHBL9j1aNUkY4Ue1gvwnGLVlOhGeYrnZaMgRK6+PKCUXaDbC7qtbW8gIkhL7aGCsOr/C56SJMy/BCZfxd1nWzAOxSDPgVsmerOBYfNqltV9/hWCqBywINIR+5dIg6JTJ72pcEpEjcYgXkE2YEFXV1JHnsKgbLWNlhScqb2UmyRkQyytRLtL+38TGxkxCflmO+5Z8CSSNY7GidjMIZ7Q4zMjA2n1nGrlTDkzwDCsw+wqFPGQA179cnfGWOWRVruj16z6XyvxvjJwbz0wQZ75XK5tKSb7FNyeIEs4TT4jk+S4dhPeAUC5y+bDYirYgM4GC7uEnztnZyaVWQ7B381AK4Qdrwt51ZqExKbQpTUNn+EjqoTwvqNj4kqx5QUCI0ThS/YkOxJCXmPUWZbhjpCg56i+2aB6CmK2JGhn57K5mj0MNdBXA4/WnwH6XoPWJzK5Nyu2zB3nAZp+S5hpQs+p1vN1/wsjk=' \
    >> /etc/ssh/ssh_known_hosts

# Docker CLI only — --docker sessions mount the host daemon socket, so the
# image needs client tooling but must not start its own Docker daemon.
RUN install -m 0755 -d /etc/apt/keyrings \
    && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
    && chmod a+r /etc/apt/keyrings/docker.asc \
    && . /etc/os-release \
    && printf '%s\n' \
        'Types: deb' \
        'URIs: https://download.docker.com/linux/debian' \
        "Suites: ${VERSION_CODENAME}" \
        'Components: stable' \
        "Architectures: $(dpkg --print-architecture)" \
        'Signed-By: /etc/apt/keyrings/docker.asc' \
        > /etc/apt/sources.list.d/docker.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends docker-ce-cli docker-buildx-plugin docker-compose-plugin \
    && rm -rf /var/lib/apt/lists/*

# Modern CLI tools via binary download (run as root)
RUN set -eux; \
    ARCH="$(dpkg --print-architecture)"; \
    # fd-find
    FD_VERSION="10.4.2"; \
    curl -fsSL "https://github.com/sharkdp/fd/releases/download/v${FD_VERSION}/fd_${FD_VERSION}_${ARCH}.deb" -o /tmp/fd.deb \
    && dpkg -i /tmp/fd.deb && rm /tmp/fd.deb; \
    # bat
    BAT_VERSION="0.26.1"; \
    curl -fsSL "https://github.com/sharkdp/bat/releases/download/v${BAT_VERSION}/bat_${BAT_VERSION}_${ARCH}.deb" -o /tmp/bat.deb \
    && dpkg -i /tmp/bat.deb && rm /tmp/bat.deb; \
    # fzf
    FZF_VERSION="0.74.1"; \
    if [ "$ARCH" = "amd64" ]; then FZF_ARCH="amd64"; else FZF_ARCH="arm64"; fi; \
    curl -fsSL "https://github.com/junegunn/fzf/releases/download/v${FZF_VERSION}/fzf-${FZF_VERSION}-linux_${FZF_ARCH}.tar.gz" \
    | tar xz -C /usr/local/bin; \
    # yq
    YQ_VERSION="4.53.3"; \
    if [ "$ARCH" = "amd64" ]; then YQ_ARCH="amd64"; else YQ_ARCH="arm64"; fi; \
    curl -fsSL "https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_${YQ_ARCH}" -o /usr/local/bin/yq \
    && chmod +x /usr/local/bin/yq; \
    # scc — fast LOC counter (sir-claudius parity, frequently used by agents to size codebases)
    SCC_VERSION="3.7.0"; \
    if [ "$ARCH" = "amd64" ]; then SCC_ARCH="x86_64"; else SCC_ARCH="arm64"; fi; \
    curl -fsSL "https://github.com/boyter/scc/releases/download/v${SCC_VERSION}/scc_Linux_${SCC_ARCH}.tar.gz" \
    | tar xz -C /usr/local/bin scc; \
    # just — install the upstream multi-arch musl build instead of relying on
    # apt availability in the slim base image.
    JUST_VERSION="1.58.0"; \
    if [ "$ARCH" = "amd64" ]; then JUST_ARCH="x86_64"; else JUST_ARCH="aarch64"; fi; \
    curl -fsSL "https://github.com/casey/just/releases/download/${JUST_VERSION}/just-${JUST_VERSION}-${JUST_ARCH}-unknown-linux-musl.tar.gz" \
    | tar xz -C /usr/local/bin just; \
    # bun — common JS runtime/package manager/test runner used by modern repos
    BUN_VERSION="1.3.14"; \
    if [ "$ARCH" = "amd64" ]; then BUN_ARCH="x64"; else BUN_ARCH="aarch64"; fi; \
    curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-${BUN_ARCH}.zip" -o /tmp/bun.zip; \
    unzip -q /tmp/bun.zip -d /tmp; \
    install -m 0755 "/tmp/bun-linux-${BUN_ARCH}/bun" /usr/local/bin/bun; \
    rm -rf /tmp/bun.zip "/tmp/bun-linux-${BUN_ARCH}"

# Python uv (fast pip replacement) — install system-wide
RUN set -eux; \
    curl -fsSL https://astral.sh/uv/install.sh -o /tmp/install-uv.sh; \
    sh /tmp/install-uv.sh; \
    install -m 0755 /root/.local/bin/uv /usr/local/bin/uv; \
    install -m 0755 /root/.local/bin/uvx /usr/local/bin/uvx; \
    rm /tmp/install-uv.sh

# Chrome + document tools refresh when this changes: CI passes the Chrome
# version plus ISO week, so a new Chrome or a week of Debian security updates
# rebuilds this layer; otherwise its cached digest (and users' pull) stays.
ARG RUNTIME_REFRESH=manual

# Browser and document runtime — Google's signed apt repository publishes
# native Chrome packages for both architectures in Babysit's multi-arch image.
# `x11-utils` intentionally keeps xdpyinfo despite its Mesa/LLVM footprint.
# Google's gzip index can lag its signed Release; prefer the verified plain index.
RUN set -eux; \
    echo "Runtime refresh: ${RUNTIME_REFRESH}"; \
    install -m 0755 -d /etc/apt/keyrings; \
    curl -fsSL https://dl.google.com/linux/linux_signing_key.pub \
    | gpg --dearmor --batch --yes -o /etc/apt/keyrings/google-chrome.gpg; \
    printf '%s\n' \
        "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
        > /etc/apt/sources.list.d/google-chrome.list; \
    apt-get -o Acquire::CompressionTypes::uncompressed=. \
        -o Acquire::CompressionTypes::Order=uncompressed update; \
    apt-get install -y --no-install-recommends \
        google-chrome-stable \
        xvfb xauth x11-utils poppler-utils qpdf \
        # Remote Windows: FreeRDP on a private Xvfb display, xdotool for
        # input (rdp.py). Network-facing, so it refreshes with this layer.
        freerdp3-x11 xdotool; \
    rm -rf /var/lib/apt/lists/*; \
    google-chrome-stable --version

# Non-root user with passwordless sudo and required directories.
# Pre-create every dir we plan to bind-mount into so docker's auto-mkdir
# doesn't leave them root-owned (which would block credential refreshes
# and prompt-file writes done by the `node` user).
RUN mkdir -p \
        /home/node/.npm-global \
        /home/node/.babysit-capture \
        /home/node/.claude/projects \
        /home/node/.claude/plans \
        /home/node/.claude/todos \
        /home/node/.codex/sessions \
        /home/node/.codex/sqlite \
        /home/node/.config/gh \
        /home/node/.config/opencode/plugins \
        /home/node/.local/share/opencode \
        /home/node/.gemini/antigravity-cli/cache \
        /home/node/.gemini/config \
        /home/node/.agents \
        /workspace \
    && chown -R node:node /home/node /workspace \
    && echo "node ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/node \
    && chmod 0440 /etc/sudoers.d/node

# Copy in-container scripts (still as root). Reference docs about the
# container environment (sudo, /workspace, tools) used to live in
# /home/node/AGENTS.md, but that's now communicated to agents directly via
# babysit's system-prompt fragment + per-CLI first-message — nothing in the
# image needs to point to a baked file anymore.
COPY statusline.sh /usr/local/bin/statusline.sh
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY antigravity-settings.py /usr/local/bin/antigravity-settings.py
# Ahead of the real claude on PATH: see claude-shim.sh
COPY claude-shim.sh /opt/babysit-bin/claude
# Rewrites a hot-swappable session's Claude token: see claude-token.sh
COPY claude-token.sh /usr/local/bin/babysit-claude-token
COPY effort/ /opt/babysit-effort/
COPY usage/ /opt/usage/
COPY adb/ /opt/adb/
COPY ios/ /opt/ios/
COPY remote/ /opt/remote/
RUN chmod +x /opt/babysit-effort/bin.mjs \
    && ln -s /opt/babysit-effort /opt/effort \
    && ln -s /opt/babysit-effort/bin.mjs /usr/local/bin/babysit
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/statusline.sh /opt/babysit-bin/claude /usr/local/bin/babysit-claude-token

# Reuse the image's Chrome for both global and project-local Puppeteer installs.
# This avoids Puppeteer's otherwise automatic Chrome-for-Testing and Headless
# Shell downloads while keeping one current, multi-arch browser in the image.
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable
ENV PUPPETEER_SKIP_DOWNLOAD=true

# Fast-moving tools from their stages (top of file). `--link` layers don't
# depend on what's below them, so each keeps its digest until its version
# changes and a pull only fetches the tools that moved.
COPY --link --from=python-tools /opt/py/local /usr/local
COPY --link --from=browser-libs /usr/local/lib/node_modules/puppeteer /usr/local/lib/node_modules/puppeteer
COPY --link --from=browser-libs /usr/local/lib/node_modules/playwright /usr/local/lib/node_modules/playwright
COPY --link --from=opencode /usr/local/lib/node_modules/opencode-ai /usr/local/lib/node_modules/opencode-ai
COPY --link --from=codex /usr/local/lib/node_modules/@openai /usr/local/lib/node_modules/@openai
COPY --link --chown=1000:1000 --from=claude /home/node/.local /home/node/.local
COPY --link --chown=1000:1000 --from=claude /home/node/.claude.json /home/node/.claude.json
COPY --link --chown=1000:1000 --from=antigravity /home/node/.local/bin/agy /home/node/.local/bin/agy

# Entry points for the copied packages. Corepack gives agents pnpm/yarn when
# project package-manager metadata expects them. The root-level symlinks make
# the global Puppeteer/Playwright resolvable by CommonJS and ESM scripts
# anywhere below /workspace. Agents look for Chromium by name; Chrome answers.
# `--link --chown` also stamps the parents it creates (/home, /home/node):
# restore the base image's root-owned /home and private home dir.
RUN chown root:root /home && chmod 0755 /home && chmod 0700 /home/node \
    && corepack enable \
    && ln -s ../lib/node_modules/@openai/codex/bin/codex.js /usr/local/bin/codex \
    && ln -s ../lib/node_modules/opencode-ai/bin/opencode.exe /usr/local/bin/opencode \
    && ln -s ../lib/node_modules/puppeteer/lib/puppeteer/node/cli.js /usr/local/bin/puppeteer \
    && ln -s ../lib/node_modules/playwright/cli.js /usr/local/bin/playwright \
    && mkdir -p /node_modules \
    && ln -s /usr/local/lib/node_modules/puppeteer /node_modules/puppeteer \
    && ln -s /usr/local/lib/node_modules/playwright /node_modules/playwright \
    && ln -s /usr/bin/google-chrome-stable /usr/local/bin/chromium \
    && ln -s /usr/bin/google-chrome-stable /usr/local/bin/chromium-browser \
    && python3 -c "import uiautomator2, adbutils, pymobiledevice3, wda, asyncvnc, PIL"

# Switch to non-root user for user-scoped agent installs
USER node
ENV NPM_CONFIG_PREFIX=/home/node/.npm-global
ENV NVM_DIR=/home/node/.nvm
# Claude and Antigravity use ~/.local/bin; user npm packages use the prefix.
# /opt/babysit-bin holds the claude shim that restores the session's account token.
ENV PATH="/opt/babysit-bin:/home/node/.npm-global/bin:/home/node/.local/bin:$PATH"

# nvm — user-scoped Node version switching for repos that pin versions in .nvmrc.
RUN set -eux; \
    NVM_VERSION="v0.40.6"; \
    git clone --depth 1 --branch "$NVM_VERSION" https://github.com/nvm-sh/nvm.git "$NVM_DIR"; \
    printf '%s\n' \
        'export NVM_DIR="$HOME/.nvm"' \
        '[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"' \
        '[ -s "$NVM_DIR/bash_completion" ] && . "$NVM_DIR/bash_completion"' \
        >> /home/node/.bashrc

ENV DISABLE_AUTOUPDATER=1


# Git identity defaults (overridden by env passthrough from host)
ENV GIT_AUTHOR_NAME="Babysitter"
ENV GIT_COMMITTER_NAME="Babysitter"
ENV GIT_AUTHOR_EMAIL="babysit@github.com"
ENV GIT_COMMITTER_EMAIL="babysit@github.com"

# Switch back to root so the entrypoint can remap `node` to the host user's
# uid/gid before dropping privileges via gosu. The image is shared (uid 1000
# baked in); the actual runtime uid is set per-container in entrypoint.sh.
USER root

RUN set -eux; \
    for cmd in \
        git git-lfs python3 pip3 pipx sudo gosu curl wget jq tmux ssh openssl gpg \
        rsync tar zip unzip gzip xz zstd patch bwrap htop strace lsof ps file find \
        nc dig ip ping vim nano less shellcheck sqlite3 tree rg just gh docker fd bat \
        fzf yq scc uv uvx bun corepack pnpm yarn google-chrome-stable puppeteer \
        Xvfb xvfb-run xauth xdpyinfo pdfinfo pdftotext pdftoppm pdftocairo \
        pkgconf pkg-config pstree fuser killall socat getfacl setfacl \
        inotifywait inotifywatch entr shfmt git-filter-repo \
        ctags ctags-universal readtags qpdf \
        column bc convert identify ffmpeg psql cmake chromium chromium-browser \
        codex claude opencode agy babysit babysit-claude-token \
    ; do \
        gosu node sh -c 'command -v "$1"' babysit-command "$cmd"; \
    done; \
    docker compose version; \
    docker buildx version; \
    gosu node codex --version; \
    gosu node claude --version; \
    gosu node opencode --version; \
    gosu node agy --version; \
    gosu node pkgconf --version; \
    gosu node pkg-config --version; \
    gosu node git filter-repo --version; \
    gosu node ctags --version | grep -F 'Universal Ctags'; \
    google-chrome-stable --version; \
    gosu node node -e 'const p = require("puppeteer"); if (typeof p.launch !== "function") process.exit(1)'; \
    gosu node node --input-type=module -e 'import p from "puppeteer"; if (typeof p.launch !== "function") process.exit(1)'; \
    gosu node node --input-type=module -e 'import { chromium } from "playwright"; if (typeof chromium.launch !== "function") process.exit(1)'; \
    gosu node python3 -c 'import yaml'; \
    gosu node bash -lc 'source "$NVM_DIR/nvm.sh" && command -v nvm'

ARG BABYSIT_VERSION=unknown
LABEL org.opencontainers.image.version="${BABYSIT_VERSION}"
# The entrypoint can wait for a credential upload into the running container.
# Launchers check this label; images without it get the stopped-container copy.
LABEL babysit.bootstrap-gate="1"

WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
