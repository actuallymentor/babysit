# Operational Research

## Latency audit — 2026-10-29 (measured on dev host, nothing built)

Host: 4 cores, load ~11-25, CPU PSI ~30-60%, IO PSI ~25-56%, 75 containers, 18 GB in disk swap (nvme0n1p1), docker data-root = overlay2 on ZFS `internalnvme/docker`.

- **Keystroke freezes = swap.** Real authenticated Claude session pushed to swap (cgroup `memory.reclaim`): first key 34.3 s, then 0.65-3.2 s; resident 17-52 ms. Live sessions hold 50-300 MB swapped each. Real Claude under parent-slice reclaim: default 0.23-25.7 s; `--memory-reservation` (memory.low) no help under proactive reclaim; `--memory=X --memory-swap=X` (swap.max=0) 2 ms-1.7 s (residual = file-backed binary pages); host zswap (zstd) 71-797 ms. `docker update --memory X --memory-swap X` applies live (0.16 s) but pages already swapped stay until touched.
- Not the cause: shared host tmux server (p99 47 ms), dockerd attach stream in clean 20-min run (max 103 ms; tmux-socket bypass p99 19 vs 77 ms), CPU weight (`--cpu-shares` 10240 → p99 59→54 ms, noise). Earlier 1-1.4 s attach stalls coincided with my SIGUSR1 goroutine dumps / lock storms.
- **`docker create` 5-11 s = overlay umount → `ovl_sync_fs` → `sync_inodes_sb` on the ZFS dataset**, waiting for mmap page writeback that ZFS only ends at txg commit (≈2 × `zfs_txg_timeout`). Dirty mmaps come from other containers on the same dataset (JVM hsperfdata, chromium caches, sqlite -shm, samba tdb). `zfs_txg_timeout=1` → create 2.05 s flat. Overlay umount: docker dataset 0.75-9.3 s, quiet ZFS dataset 75-100 ms, ext4 15-40 ms, ext4-on-zvol 0.5-1.5 s (20 MB dirty). Throwaway dind with ext4 data-root: create 0.1 s, start 0.6 s, rm -f 0.45 s.
- **Daemon lock cascades**: rm holds layerStore mutex across the slow umount; BuildKit auto-GC (`Controller.gc`) deleting from a 425 GB build cache holds it for minutes. 5-min sample: `image inspect` p50 0.66 s max 117 s, `info` max 92 s (aborted a launch: "Docker is not running", 5 s timeout), `ps` max 3.9 s, `_ping` max 0.37 s.
- Real launches (BABYSIT_DEBUG=1, auth cache hit): 16 s and 38.5 s to attach. Big items: create 6.5/11.1 s, TUI readiness 4.3/5.3 s (blank pane), auth-cache check 5.8 s (image inspect), watchtower `docker ps` 3 s, account usage probe 1.3 s (usage endpoint 429 → cache miss each launch). start 0.86 s, upload+release 0.3 s.
- Claude boot to composer: 1.1-1.4 s warm (idle-ish), 1.8-4.2 s in a babysit container under load. Pre-booted pane attach: 19-128 ms. Host `babysit --version` 70-90 ms.
- Steady load: ~7.9 `docker exec`/s, ~95 % from monitors (one per ~1.8 s per session; control-store take + identity), each spawning node in the container.
- Harness: python pty key→echo timers, privileged `--pid=host --cgroupns=host` helper for reclaim/bpftrace/nsenter. Bind-mount sources are host paths: pipe scripts via stdin. `pgrep -f` in wait loops self-matches.

## "preparing container" latency — 2026-10-07

- Phase = `docker create` + one tar `docker cp` into the stopped container. Measured from inside a babysit container on the dev host: create 3-10s (raw API 3.2s, CLI 6-10s, one lucky burst 0.2s each), first cp 5-10s, rm <0.3s. Image size irrelevant (node:24-slim same). Three concurrent creates each take ~6.4s: latency, not throughput.
- Host daemon load: 64 running containers, 1014 volumes, 242 images, 888 build-cache entries. Babysit's own monitors issue ~1.3 `docker exec` per second per session (identity reader 2s, completion reader 2s, control-store take ~3s); 11 sessions => ~14 exec/s, the majority of daemon exec traffic.
- Babysit levers: (1) replace the stopped-container `docker cp` with a private bind-mounted bootstrap dir consumed by the entrypoint (saves the rootfs-mount cost, ~5-10s); (2) overlap `docker create` with credential staging; (3) collapse the three per-session pollers into one exec per tick or slow them to 5s. Host levers: prune build cache/dangling images/unused volumes; unverified gain.

## Docker daemon latency on the dev host — 2026-10-02

- `docker create` 8-10s for any image, with or without volumes, even after idle; occasionally 0.2-0.3s. Daemon-side (overlay2 on ZFS, 991 volumes). Not addressable from Babysit.
- `docker cp <file> STOPPED:/path` 5-10s each; `tar | docker cp - STOPPED:/` ~0.1s after the first call (first call pays the ~5s rootfs mount once). Into a running container every form is ~0.1s. `docker rm -f` of a running container 4-5s, of a never-started one <0.2s.
- `docker ps --format '{{json .}}'` 3-8s (includes Size); explicit columns 80ms.
- Claude Code 2.1.287 pane: idle footer `⏵⏵ auto mode on (shift+tab to cycle) · ← for agents`; running shows `✽ Wrangling… (3s · ↓ 21 tokens)` with no `esc to interrupt`.

## Codex host re-login propagation — 2026-09-26

- Diagnosis only; no runtime change. In an isolated Docker container using dummy credentials, atomic host credential replacement remained invisible after 1.5 seconds; explicitly flushing the existing sync updated the still-running container. The current periodic sync waits up to five minutes. Relevant sync/setup/transport tests: 40 passed.
- Installed CLI reports 0.156.1. Its tagged [AuthManager source](https://github.com/openai/codex/blob/rust-v0.156.1/codex-rs/login/src/auth/manager.rs) caches auth until explicit reload; proactive refresh and 401 recovery perform guarded reloads for the same account. Changed auth clears its snapshot-scoped permanent refresh failure. Account changes are deliberately rejected by guarded reload. File propagation and process reload are separate boundaries; live OAuth failure/recovery was not exercised.
- [Official authentication docs](https://developers.openai.com/codex/auth) distinguish file, keyring, auto, and ephemeral storage. A host file copy only carries refreshed credentials if the host login actually updated that file.
- Candidate mitigation: cheap host-file change detection every 1–2 seconds, triggering serialized reconciliation only on changed valid content; retain slower container-to-host reconciliation. Handle atomic replacement, transient missing/partial writes, transport errors, and concurrent refreshes. Avoid unconditional frequent Docker copies or sharing the full host Codex home. Verify live same-account recovery before promising restart-free operation; preserve account-switch boundaries.

## Completed replies for the web bridge — 2026-09-07

- Prefer completion payloads over terminal parsing: [Codex notify](https://learn.chatgpt.com/docs/config-file/config-advanced#notifications) provides `last-assistant-message`; [Claude Stop](https://code.claude.com/docs/en/hooks#stop) provides `last_assistant_message`. Claude warns its transcript may lag the Stop payload.
- [OpenCode plugins](https://opencode.ai/docs/plugins/) can observe session events and read structured messages through the SDK. Exclude child sessions and tool/reasoning parts. Native session IDs can change after a root CLI `/clear` or `/new`; launch identity and root-process checks must survive that change.
- Hook completion does not mean terminal idleness, and idleness does not mean a completed reply. Preserve the last completed reply during ongoing work; show raw terminal state separately.

Agent model defaults and container tool pins last verified against primary sources: 2026-08-07.

## Browser automation

- Verified 2026-08-21 against Google Chrome's signed Debian repository and Puppeteer's official package metadata. Google publishes current `google-chrome-stable` packages for both amd64 and arm64, preserving Babysit's multi-architecture image; Puppeteer 25.8.0 requires Node 22.12 or newer.
- Installing the full `puppeteer` package normally downloads Chrome for Testing and Chrome Headless Shell. Point `PUPPETEER_EXECUTABLE_PATH` at the system Chrome and set `PUPPETEER_SKIP_DOWNLOAD=true` to retain Puppeteer's high-level API without duplicating browser binaries.
- The globally installed package needs a root-level Node resolution path to support both CommonJS and ESM scripts from arbitrary workspaces. A `/node_modules/puppeteer` link to npm's global package provides that path.
- Chrome's Linux sandbox works as the non-root image user when Docker permits its namespace calls. The tested runtime materializes a current Moby-default-derived allowlist with masked `clone` and `unshare` rules for user/PID/network namespaces, plus a 1 GiB `/dev/shm`; it retains seccomp, grants no `SYS_ADMIN`, and does not disable Chrome's own sandbox. Each production launch uses a random private client-local profile, routes through `docker create`, and deletes it only after daemon acknowledgment, preventing a `$HOME` workspace mount from rewriting later launches. A cancelled create reaps its collision-resistant generated name but never a caller-supplied conflicting name; crash leftovers are swept after one hour. The vendored Moby source's raw SHA-256 is `536529b665dd0972c37bfb569f5d4ac8a53592e7b00752bc39ff063ca9864c74` and its reproduction command lives in `THIRD_PARTY_NOTICES.md`. Docker's documentation explicitly discourages `seccomp=unconfined`, including for recent syscall-filter compatibility workarounds.
- Verified the narrowed profile on a Docker Engine host running Ubuntu 24.04.4 LTS with AppArmor enabled and Docker's built-in seccomp support. Chrome 151 launched as the non-root user, loaded a remote page, and followed a link without disabling its sandbox.
- The current amd64 image added about 620 MB over the previous published image. Chrome Stable 151.0.7922.173 and Puppeteer 25.8.0 drove a real remote page successfully in the built container.
- Docker BuildKit can reuse unchanged network-install layers across daily scheduled builds. A per-workflow-run build argument must invalidate Chrome and all later coding-agent/package layers so the rolling image actually refreshes them.
- Verified 2026-08-23 against Debian stable package metadata: `xvfb` includes the `xvfb-run` wrapper but only recommends `xauth`, even though the wrapper requires that command. Images built with `--no-install-recommends` must install `xauth` explicitly. `x11-utils` adds `xdpyinfo` diagnostics, while `poppler-utils` adds PDF inspection, text extraction, and rendering independently of Xvfb.
- Keep Xvfb on demand: Puppeteer's default headless mode needs no display, while headful scripts run through `xvfb-run -a` to avoid display-number collisions. Do not set a global `DISPLAY`, start a background X server from the entrypoint, broaden seccomp, or disable Chrome's sandbox.
- Keep Xvfb and Poppler beside Chrome after the scheduled `RUNTIME_REFRESH` cache bust. Their browser/document-facing parsers then receive current Debian security packages in rolling image builds instead of remaining pinned behind the stable base-tool layer.
- Direct verification on the current Debian bookworm/amd64 image downloaded 48.7 MB and added about 188 MB installed. `x11-utils` pulls the Mesa/LLVM GL stack transitively even with recommends disabled. Non-root headful Chrome drove a real DOM click under a 1920x1080x24 Xvfb display, and Poppler read metadata/text and rendered a PNG from a browser-generated PDF.

## Container toolchain
- Current pinned releases: fd 10.4.2, bat 0.26.1, fzf 0.74.1, yq 4.53.3, scc 3.7.0, just 1.58.0, Bun 1.3.14, and nvm 0.40.6.
- Both amd64 and arm64 artifact URLs were checked before updating the Dockerfile. Pin scc to a versioned release URL rather than the floating `latest/download` path so builds remain reproducible.
- The release workflow uses actions/cache v6 and the same Bun 1.3.14 version as the image build.
- Verified 2026-08-24 against Debian Bookworm and Trixie metadata: `pkgconf`, `psmisc`, `socat`, `acl`, `inotify-tools`, `entr`, `shfmt`, `universal-ctags`, and `qpdf` publish amd64 and arm64 packages; `git-filter-repo` is architecture-independent. `pkgconf` supplies the compatible `pkg-config` entry point, while Universal Ctags owns `ctags-universal` and registers the ordinary `ctags` name through Debian alternatives. Keep `qpdf` after `RUNTIME_REFRESH` beside Poppler so scheduled builds refresh both document parsers.
- Direct Bookworm/amd64 installation downloaded 3.8 MB and added 13.5 MB. Non-root semantic smoke passed custom pkg-config resolution, process-tree inspection, a socat relay, ACL round-tripping on `/dev/shm`, inotify events, one-shot entr execution, shfmt idempotence, git-filter-repo history removal, Universal Ctags JSON output, and qpdf validation of a Chrome-generated PDF. The host's overlay filesystem rejected POSIX ACL writes, so ACL fixtures must use tmpfs.

## Docker-outside-of-Docker
- Verified against Docker docs on 2026-05-05.
- Normal containers are unprivileged and cannot run a Docker daemon inside the container without `--privileged`; `--privileged` gives broad host-equivalent device/capability access, so Babysit should prefer Docker-outside-of-Docker over true Docker-in-Docker.
- Bind mount sources are resolved on the Docker daemon host, not the client container. Nested Babysit sessions therefore need the original host workspace path (`BABYSIT_HOST_WORKSPACE`) when building `docker run -v ...:/workspace`.
- Docker's Debian install docs support installing the client-side packages `docker-ce-cli`, `docker-buildx-plugin`, and `docker-compose-plugin` from the official Docker apt repository. Babysit's image installs those CLI/plugin packages only, not `docker-ce` or `containerd.io`.

## Docker session close latency
- Measured 2026-08-20 against Moby 28.3.3. A disposable agent exited about 32 ms after its exit command, while `docker start -ai` returned 3.5–4.9 seconds later. Disabling the log driver did not remove the delay, and detached `docker wait` showed the same tail.
- Moby completes task deletion, stream reset, logger cleanup, stopped-state publication, and the die event after the container process exits. Relevant daemon bounds are 2 seconds for stream waiting, up to 10 seconds for logger copier reset, and 30 seconds for task deletion. Host load can therefore turn a fast child exit into the reported 10–30-second attached wait.
- Babysit's final credential pull was not the foreground cause: the detached monitor starts finalization only after tmux is gone. Final Docker copy/removal can still be slow, so foreground release and detached recovery must remain separate timelines.
- The safe boundary is an unpredictable per-session marker emitted only after the entrypoint reaps the coding-agent child. The monitor may release tmux at that marker, but credential recovery must wait until Docker reports a copy-safe stopped state before pulling and removing the container.

## Credential-check startup latency

### 2026-09-23 diagnostic follow-up (v1.3.0)

- Current startup checks the active agent plus host-installed supported CLIs, not necessarily every supported adapter. All cache misses run concurrently, but launch awaits the slowest probe and credential recovery. The 180-second deadline does not bound recovery/cleanup; the global auth lease can make another launch wait eight minutes.
- Entrypoint also has a filesystem-size-dependent cost: UID/GID remapping traverses `/home/node` (including persistent package caches); isolated `node_modules` and `.venv` receive unconditional recursive ownership changes on every start.
- Read-only measurements in the development container: source CLI `--version` 139ms, Docker info 51ms, local image inspect 20ms, Docker ps 30ms. No slow full launch reproduced. This container exposes the effort helper as `babysit` and has no local host-auth cache/lease, so these measurements do not establish the host launch's cache state.
- Diagnose an actual slow host launch with `BABYSIT_DEBUG=1 babysit <usual arguments>`: compare authentication lease, credential discovery/preflight, authentication plus per-agent subphases, main container preparation/start, and TUI readiness. Container running state precedes entrypoint completion, so recursive ownership work can appear under TUI readiness. Foreground tmux attach timing includes the interactive session duration and is not startup latency.

- Diagnosed 2026-08-21 against v0.30.0 and Moby 28.3.3. A cache miss is a full throwaway Dockerized agent inference, not a local credential-status check: create, serial config/credential copies, real model prompt, attached Docker exit, active credential pull, and container removal all complete before the main session container is prepared.
- A safe fake-agent benchmark with four dummy credential files and the 2.4 GB E2E image took 15.2 seconds for Claude, 11.4 seconds for Codex, 21.8 seconds for Gemini, and 24.2 seconds for OpenCode without provider inference. A traced Codex repeat spent 6.187 seconds preparing, 4.873 seconds in `docker start -ai` despite an immediate fake `ok`, and 0.959 seconds recovering. Individual Docker calls were create 1.580 seconds, five serial pushes 0.031/0.542/3.968/0.031/0.029 seconds, final pull/ownership normalization 0.036 seconds, and removal 0.921 seconds. Treat single-run cross-agent ordering as host-load-sensitive; the fixed Docker floor, not relative agent ranking, is the conclusion.
- Startup verifies only the active agent, but credential discovery stages all four agents serially and passes every staged credential into the active probe. A present Linux Claude credential file or macOS Claude Keychain credential also runs an unbounded synchronous host `claude --version` preflight on every launch; the macOS fallback-file path does not. macOS Keychain detection and reads are synchronous too. GitHub token capture is later but also synchronous, and its normal `gh auth token` fallback has no timeout.
- The 90-second auth timer begins after container preparation. Preparation permits five minutes for create and 60 seconds for each serial copy; recovery permits another 60-second pull and 30-second removal. Enter cancellation remains credential-safe but waits for final recovery and cleanup.
- The 12-hour cache requires an active credential hash and exact local image ID. It misses on TTL, credential/image changes, missing/unreadable credentials, or image-inspect failure. Aggregate cross-agent `source_changed()` can unnecessarily clear the active agent's cache when an unrelated agent reauthenticates. Concurrent cache misses have no cross-process single-flight.
- Highest-value behavior-preserving mitigations: active-only mounts for probe containers, one batched upload, active credential setup overlapped with secondary-agent/GitHub capture, bounded async host/Keychain/gh commands, per-agent cache invalidation, and single-flight for identical probes. Fastest policy change: make normal startup use local status/presence checks and reserve real inference for `doctor --auth`; label the two assurance levels distinctly.
- Official fast status surfaces verified 2026-08-21: `claude auth status`, `codex login status`, and `opencode auth list` (stored providers only). Config-ignoring modes are unsuitable for Babysit's guarantee: Claude `--bare` bypasses subscription OAuth, while Codex `--ignore-user-config` and OpenCode `--pure` can change the selected provider/auth route. Use route-preserving profile minimization around the real inference probe instead.

### Implemented assurance-preserving mitigations

- Startup now verifies all four supported agents. Cache misses remain real provider/model requests and run concurrently; local presence/status commands were rejected because they do not prove token refresh, endpoint reachability, quota, or model access.
- Each throwaway probe stages only its own credentials and a route-preserving auth profile. `~/.babysitrc` plus provider/account-selection configuration remain active; agent instructions, skills, session/UI state, workspace context, and unrelated credentials are excluded.
- A cross-process host-auth lease starts before credential capture and ends after rotated credentials are flushed back to the host. This prevents concurrent launches from consuming the same one-use refresh token. Different agent probes within one launch still run concurrently.
- Cache fingerprints now include effective auth context hashes as well as the agent's own credential inputs and Docker image ID. Context changes miss safely, and compare-and-delete invalidation cannot erase a newer matching success.
- Probe timeout accounting begins before Docker preparation, host preflight commands are bounded, temporary profile paths are collision-resistant, and per-agent cache refresh/invalidation prevents unrelated credential changes from evicting all warm results.
- The full probe deadline is 180 seconds. A 90-second total bound false-failed successful fake-agent inference when loaded Docker preparation consumed 89 seconds and credential-safe removal needed another 30; the larger bound changes failure tolerance, not normal-path latency.
- The cross-process lease uses atomic owner publication, never treats a live PID as stale merely because credential recovery is slow, and gives waiters eight minutes to cover the bounded probe plus pull/removal lifecycle. Owner-less legacy state is reclaimed after 90 seconds.
- Loaded-Docker E2E exposed a cache feedback loop: a 5-second image-inspect timeout forced four new probes on every launch, and a single timed-out start inspection aborted an otherwise healthy container. Image identity now gets 30 seconds; container start retries 15-second inspections within a 60-second overall deadline.
- Full unit and Docker E2E verification on 2026-08-21 passed after the implementation. The fake-agent E2E exercises the real tmux/Docker/staged-credential lifecycle without contacting external providers; real inference remains covered structurally and by the unchanged per-agent probe commands.

## Watchtower compatibility
- Verified against upstream repositories, image registries, and container-selection docs on 2026-08-06.
- The maintained containrrr lineage preserves `com.centurylinklabs.watchtower.enable=false`: containrrr, Nicholas Fedor, Beatkind, OpenSerbia, Storj, Marrrrrrrrry, Torus Research, and their confirmed registry aliases (including Beatkind and Marrrrrrrrry on GHCR). Webhippie/Dockhippie and Jauder Ho rebuild compatible upstream releases. Whefter's deprecated fork is safe through mandatory explicit target tags rather than the standard false label.
- Repository names are the trust boundary. Strip tags/digests and normalize Docker Hub aliases, but do not trust a private mirror or unrelated owner merely because the final path is `watchtower`.
- `centurylink/watchtower` and Docker Hub's `v2tec/watchtower:latest` are unsafe assumptions: their legacy builds may watch an unlabeled or false-labeled container by default. Unknown, renamed, and legacy Watchtower-like containers should produce a conspicuous warning rather than block startup silently.

## GitHub CLI
- Verified against the official GitHub CLI manual on 2026-06-08.
- `GH_CONFIG_DIR` controls where gh reads/writes config. Without it, gh uses `$XDG_CONFIG_HOME/gh`, then platform-specific defaults, then `$HOME/.config/gh` on Unix-like systems.
- `gh auth login` can store tokens in a system credential store; only fallback/insecure storage writes the token directly into the config files. Use host `gh auth token` to materialise the active token for containers.
- Headless container auth should use `GH_TOKEN` / `GITHUB_TOKEN` for github.com and `GH_ENTERPRISE_TOKEN` / `GITHUB_ENTERPRISE_TOKEN` for GitHub Enterprise Server. If `GH_HOST` is set, pass it through alongside the matching token.

## Claude Code
- **Binary**: `claude`
- **Skip perms**: `--dangerously-skip-permissions`
- **System prompt**: Claude supports `--append-system-prompt "text"` and `--system-prompt "text"`, but Babysit deliberately uses neither for its launch brief. It types `config.initial_prompt` into the ready TUI and mounts shared user globals at Claude's native instruction path.
- **Resume**: `claude --resume <id>` or `claude -r <id>`
- **Model**: babysit launches `--model default` (Claude Code's recommended model; `claude --model default` answered `claude-opus-5-5` on 2026-10-09). `--model best` resolves to Fable 5.1, which has a separate, much smaller weekly cap (`weekly_scoped / Fable` hit 100% while `weekly_all` was 65%). AA 2026-10-09 at medium effort: Opus 5.5 int 51.2 @ $1.34/task vs Fable 5.1 int 48.9 @ $2.98; Opus 5.5 coding/agentic scores not yet published.
- **Effort**: `--effort medium` is Babysit's balanced default, explicitly requested by the user on 2026-10-01. Deeper effort remains opt-in.
- **Creds**: `~/.claude/.credentials.json` (linux), Keychain service "Claude Code-credentials" (macOS)
- **Install location**: `~/.local/bin/claude` (binary lives under `~/.local/share/claude/versions/` with a symlink in `~/.local/bin`). Container Dockerfile must add `~/.local/bin` to PATH.
- **Home env**: `CLAUDE_CONFIG_DIR` — default `~/.claude`. Documented behavior is partial: claude still creates local `.claude/` directories in workspaces and `/ide` integration may misbehave when set. Babysit pins it to `/home/node/.claude` inside the container so it matches the credential, settings, and projects mounts.

## Codex
- **Binary**: `codex`
- **Skip perms**: `--dangerously-bypass-approvals-and-sandbox` (alias `--yolo`). `--full-auto` only skips approvals — it leaves codex's `workspace-write` sandbox active, which blocks real edits inside our docker container.
- **System prompt**: no CLI flag — Codex reads `AGENTS.override.md` then `AGENTS.md` from `${CODEX_HOME}` (default `~/.codex`). The legacy `instructions.md` filename is silently ignored. Babysit pins `CODEX_HOME=/home/node/.codex`, makes shared user globals available at `AGENTS.md`, and types the separate `config.initial_prompt` launch brief into the ready TUI.
- **Resume**: `codex resume <id>` for interactive (what we use), `codex exec resume <id>` for non-interactive
- **Model**: no pin since 2.45.0 (2026-12-12): Codex's own default is the catalog's priority-1 model (`gpt-6.3-astra` then; verified with a pin-free `codex exec`). Was `--model gpt-6-astra` from 2026-09-07. Codex slugs are versioned, not aliases: `gpt-6-astra` stays GPT-6.0 Astra forever. Check `codex debug models` (priority 1 = Codex's own default) when a model drops. Originally verified 2026-09-07 against the live OpenAI resolver and [Codex model guidance](https://learn.chatgpt.com/docs/models). Astra is the current most capable coding model; availability depends on account and rollout.
- **Effort**: `-c model_reasoning_effort="medium"` follows the user’s explicit preference for balanced reasoning. See [Astra migration guidance](https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra.md#migration-quickstart). Keep the Codex configuration key, not the API reasoning parameter.
- **Creds**: `${CODEX_HOME}/auth.json` for ChatGPT-OAuth login (default flow, `~/.codex/auth.json` only when `CODEX_HOME` is unset). `CODEX_API_KEY` / `OPENAI_API_KEY` env var as fallback for API-key auth. babysit forwards both — file first, env additively on top so users can override.
- **Home env**: `CODEX_HOME` — default `~/.codex`, controls where global AGENTS.md / config / sessions / auth.json live

## OpenCode
- **Binary**: `opencode`
- **Skip perms**: `--dangerously-skip-permissions`
- **System prompt**: `AGENTS.md`. Babysit mounts shared user globals at `${OPENCODE_CONFIG_DIR}/AGENTS.md` and types the separate `config.initial_prompt` launch brief into the TUI.
- **Resume**: `opencode --session <id>` (or `-c` for continue)
- **Model**: `--model provider/model`; credentials are scoped to the provider prefix. Babysit resolves explicit CLI model → configured literal route model → enabled, non-disabled provider with container-available auth evidence → provider-compatible frontier fallback. Evidence includes stored credentials and literal API keys in mounted provider config. OpenRouter wins the deterministic fallback when both recognized providers are available unless routing config orders them. Verified OpenCode 1.18.19 and a real OpenRouter request on 2026-08-22: direct OpenAI uses `openai/gpt-5.6-sol`, while OpenRouter must use `openrouter/openai/gpt-5.6-sol`. Host-shell keys are not forwarded; models or auth loaded later from `.babysitrc`, a project `.env`, or an `{env:...}` / `{file:...}` template leave model selection to OpenCode.
- **Creds**: `~/.local/share/opencode/auth.json` on every platform (opencode does NOT use the macOS Keychain — beware adapters that only check Keychain on darwin, they will silently drop opencode creds).
- **Install location**: `~/.local/bin/opencode` (curl install) or `~/.opencode/bin/opencode` (alternate). Container Dockerfile puts both on PATH.
- **Home env**: `OPENCODE_CONFIG_DIR` — points at the config dir directly (no `.opencode` suffix). Default is `~/.config/opencode`. Known bug upstream: when set, the global AGENTS.md inside it can be ignored if `~/.config/opencode/AGENTS.md` also exists (issues #7003, #11534) — we sidestep this by pinning OPENCODE_CONFIG_DIR to that same path inside the container.
- **Composer readiness**: Verified 2026-08-20 against OpenCode 1.18.15 in `actuallymentor/babysit:latest`. `Ask anything...` appeared only after the composer accepted a pasted sentinel; Ctrl+U then cleared it without submission. Repeated fresh starts reached the same invariant. Provider/auth modals and invalid-model errors can leave the background composer visible, so readiness must also reject their stable headings (`Connect a provider`, `Select auth method`, `Manually enter API Key`, and `Model … is not valid`). No model request was submitted during capture.
- **Auth probe route**: OpenCode merges JSON/JSONC configuration across global, explicit, project, config-directory, and inline sources. Custom providers require their provider definition as well as stored auth, so testing only `auth.json` can falsely report a valid login as broken. Babysit snapshots only provider/model routing, pins the effective CLI model, and supplies a generated tool-free probe agent. Host instructions, plugins, MCP servers, commands, user agents, and tools are excluded. Literal route configuration uses private create/copy/delete transport and only its hash enters auth-cache metadata.

## Session inventory
- Verified against the official Codex manual and Claude Code session docs on 2026-08-04.
- `codex resume` and `claude --resume` open native interactive pickers when no id is provided. Codex has no resume-picker JSON flag; its app-server `thread/list` method is the supported programmatic inventory. Claude stores transcript filenames by session UUID but documents the JSONL entry shape as internal and unstable.
- Host-native Codex and Claude transcripts are not automatically resumable inside Babysit. Babysit uses separate persistent Docker volumes for managed agent state, so its host-side `~/.babysit/sessions` registry is the truthful inventory for `babysit resume`.
- Treat the Babysit ID as the canonical selector because it restores the agent, workspace, and launch context. Show a captured native agent ID separately; repeated launches of one conversation can legitimately share that native ID.

## Host agent profile isolation
- Verified against official agent documentation on 2026-08-07.
- OpenCode discovers global rules at `~/.config/opencode/AGENTS.md` and global skills from its own, Claude-compatible, and `~/.agents/skills` locations. Removing the shared `~/.agents` bind and dedicated native globals bind prevents those host definitions from reaching an OpenCode container.
- OpenCode continues to discover project-local instructions/skills under `/workspace`; `--ignore-host-agents-md` is intentionally host-global isolation, not repository instruction isolation.
- GitHub authentication can be reduced to a credential-only config by transforming current `gh auth status --json hosts --show-token` output. Preserve each host's active `user` and host-level `oauth_token` plus per-account `users.*.oauth_token`; omit aliases, git protocol, status, scopes, and token-source fields. A schema-only `config.yml` with `version: 1` keeps gh from attempting migrations. Environment-file transport is unsuitable because Docker persists its values in inspectable `Config.Env`. Instead, create the stopped container, stream the mode-0600 profile through `docker cp`, delete the private host directory after the daemon acknowledges the upload, and launch with `docker start -ai`; the client-side upload also works with nested/remote daemons. `~/.babysitrc` cannot be divided safely into credentials and preferences because it is executable shell, so strict isolation skips it instead of sourcing or parsing it on the host.
- Docker `--rm` is incompatible with final credential recovery for staged files: the container may disappear before the monitor can pull a last OAuth rotation. Staged sessions omit auto-remove, retain their unique container through the stopped state, final-pull through the client-side `docker cp` API, and then explicitly remove it. Generated config is one-shot and cleaned after copy acknowledgment; credential sync tmpfiles remain private client-side observation points for the session.
- Docker documents that `docker cp` creates local files with the UID/GID of the user invoking the client and otherwise behaves like `cp -a` for permissions. A sudo-routed client can therefore leave a pulled credential root-owned; Babysit's client-side sync transport must restore an agent-writable mode after every pull.
- GitHub CLI documents distinct environment-token classes: `GH_TOKEN`/`GITHUB_TOKEN` target github.com and `*.ghe.com`, while `GH_ENTERPRISE_TOKEN`/`GITHUB_ENTERPRISE_TOKEN` target GitHub Enterprise Server. Strict fallback must not accept a public token as proof that an explicitly selected enterprise host is covered; it should still query the stored credential for that host.


## Agent-requested reasoning changes

- Researched 2026-09-07; implementation choice remains with the user. Separate an explicit agent request (CLI helper or MCP tool) from the native mechanism that applies it. Terminal magic strings have no reliable distinction between intentional requests, quoted text, and tool output.
- Installed Codex 0.153.4 exposes `thread/settings/update` for subsequent turns and `turn/settings/update` for the active turn. Follow-up real-inference tests proved bidirectional switching in one running TUI turn and attachment by a second control client. Update both scopes to change subsequent inference steps, the live footer, and future-turn defaults together. Active-turn updates require the under-development `step_model_switching` feature. See [the live proof](REASONING_CONTROL_PROOF.md) for observed request fields, failure cases, and limits.
- The turn-update schema says already captured steps and child sessions are unchanged; an `applied` result does not guarantee another inference occurs. Thread and active-turn updates have separate scopes. Config batch-write hot reload explicitly excludes model and reasoning-effort defaults, so editing config is not a substitute for runtime settings updates.
- Codex 0.153.4 includes `app-server proxy` and TUI `--remote` support. Its Unix control transport is WebSocket-framed; the proxy passes raw bytes and does not translate JSONL. Verify that the controller connects to the same server and exact session. Public [app-server docs](https://learn.chatgpt.com/docs/app-server) document per-turn effort and model capability discovery but did not describe these settings-update methods at research time; use installed protocol schemas for version gating. The native setter accepted an invalid nonempty effort string, so capability validation belongs in the adapter.
- [Claude Code docs](https://code.claude.com/docs/en/model-config#adjust-effort-level) document `/effort <level>` during work, applying to the next request after any cache-warning confirmation. [OpenCode](https://opencode.ai/docs/models/) exposes provider/model-specific variants.
- A helper that queues a request for a turn boundary must return queued promptly: waiting synchronously for applied can deadlock the tool call whose completion is needed to reach that boundary. Keep any container-to-monitor control capability scoped to one session, separate from the all-session web bridge.

### Other agents' server interfaces

- Confirmed against official documentation on 2026-09-07: [OpenCode](https://opencode.ai/docs/server/) has a local HTTP/OpenAPI server (`opencode serve`); its ordinary TUI also runs a server whose endpoint can be selected with hostname/port flags. Starting a separate server does not attach to an existing TUI's engine. This confirms an integration surface, not active-turn effort mutation.
- [Claude Code's Agent SDK/headless interface](https://code.claude.com/docs/en/headless) provides programmatic agent execution. [Remote Control](https://code.claude.com/docs/en/remote-control) connects local sessions to Anthropic's web/mobile clients using outbound HTTPS, without a local inbound listener. Installed Claude 2.1.263 exposes stream-JSON input/output, Remote Control, and background-session management, but no documented Codex-like local app-server endpoint was established. Do not confuse Remote Control's server mode, MCP tool serving, or SDK-owned processes with attachable native-TUI control APIs.

- **2026-09-09 Chrome APT publication lag:** Google’s gzip Packages index failed the SHA256 in its signed Release while the uncompressed Packages index matched. APT 2.6.1 requires explicitly registering its built-in plain compressor before preferring it: `-o Acquire::CompressionTypes::uncompressed=. -o Acquire::CompressionTypes::Order=uncompressed`. Real APT verified both amd64/arm64 indexes with signature and hash checks retained; either Order form alone still selected the stale gzip copy. Source: https://raw.githubusercontent.com/Debian/apt/2.6.1/apt-pkg/aptconfiguration.cc. Reference: https://manpages.debian.org/trixie/apt/apt.conf.5.en.html


## Model, effort, and account usage research — 2026-09-23

- User decisions: model switching stays within the current agent; model/effort changes affect the running session, not future launch defaults. Provider-internal usage endpoints are allowed, with explicit failures when unavailable. This is research, not implemented functionality.
- Installed versions inspected: Codex 0.155.1, Claude Code 2.1.278, OpenCode 1.18.31. OpenCode is at `~/.opencode/bin/opencode`, which login-shell PATH may omit.
- Codex isolated app-server: `model/list` supplies account-visible models and per-model reasoning capabilities; `thread/settings/update` accepts model changes but also accepts invented model names. Validate catalog before mutation. Installed schema supports model on both thread and turn settings; existing live effort proof still defines the two scopes. Official docs: https://learn.chatgpt.com/docs/app-server.
- OpenCode 1.18.31 real Docker TUI: v2 `POST /api/session/{id}/model` returned 204 and changed stored session metadata, but the next real response still used the old model. Native `/models` picker changed the footer and next real response's recorded model. Picker search matched display name `GPT-5.6 Luna`, not raw slug `gpt-5.6-luna`; selection opened a variant picker. Do not implement model switching as a bare v2 setter. A source-level `chat.message` hook is only a candidate for later proof, not verified live control.
- Claude isolated native TUI: `/effort low` and `/effort status` worked, but the former persisted `effortLevel` into the disposable settings file. Babysit's launch settings are already temporary copies, separate from host defaults; session-only behavior must retain that isolation. SDK 0.3.280 exposes `applyFlagSettings`, `setModel`, and `supportedModels`, but this alone does not establish attachment to an existing TUI. Official docs describe `/effort` and `/model` as exceptions that can apply during a response: https://code.claude.com/docs/en/cli-reference and https://code.claude.com/docs/en/model-config.
- Claude follow-up real Sonnet 5 test: during the first of two separate Bash calls (`sleep 15`, then `printenv CLAUDE_EFFORT`), external tmux submitted `/effort low` and confirmed the cache warning. The second call in the same turn returned `low`. Native effort and model pickers both expose `s` for session-only changes, verified for high effort and Sonnet 5 respectively. The model picker listed disabled models too (Opus 5.5 required a newer CLI); listing must distinguish availability. Self-issued helper-to-host delivery and automatic dialog handling remain implementation validation work, not proven by this externally driven experiment.
- Fresh usage reads succeeded without inference: Claude OAuth `GET https://api.anthropic.com/api/oauth/usage` with the OAuth beta header; Codex standalone app-server `account/rateLimits/read`; OpenRouter `GET https://openrouter.ai/api/v1/key`. Never retain tokens in notes or diagnostic output.
- Claude usage now includes generic `limits[]` with scoped model limits absent from legacy fields. Prefer these, with legacy five-hour/seven-day fallback. Absolute allowances may be null. Official statusline `rate_limits` only populates after an API response, so it cannot independently provide fresh idle/standalone usage: https://code.claude.com/docs/en/statusline.
- Codex `primary` was a weekly window in the real response, not necessarily five-hour. Use `windowDurationMins`; preserve multiple limit buckets, credit balances, and reset times. A missing absolute token allowance is unknown, not zero.
- OpenRouter reports API-key budgets, not necessarily whole-account budgets. Match daily/weekly/monthly spend to `limit_reset`; never compare lifetime usage to a daily cap. `opencode stats --days 1` showed zero local sessions while the provider reported spend, proving local stats are not account quota. Docs: https://openrouter.ai/docs/api_reference/limits and https://opencode.ai/docs/cli/.
- Existing credential setup already passes all supported agents' credentials into managed containers. Host reads must preserve platform keychains and custom credential roots; refresh-capable probes must reuse existing lease/sync coordination. Arbitrary OpenCode providers may lack quota endpoints: report authenticated/unsupported separately from expired authentication and fetch failures.
- Two external Claude plan reviews raised useful busy/draft, partial-application, and refresh concerns. Reject stale review claims contradicted by real tests (for example, that Codex TUI cannot attach to an app server). Product commands should not spend inference tokens merely to verify a setter; real inference belongs in isolated validation tests.
- Follow-up implementation validation: real Codex model changes succeeded for future Luna→Sol and active Sol→Astra. Active Luna→Sol rejected a native review-capability change while future defaults applied; report this partial result.
- Full container-helper→host-monitor→private-tmux→Claude path verified draft preservation, queued effort, session-only confirmation, status readback, and native model listing. Standalone host and image helper both returned real Claude/Codex/OpenRouter usage without starting inference.

Native cleanup signatures verified in isolated captures: Claude Code 2.1.278 model footer `Enter to set as default · s to use this session only · Esc to cancel`, effort footer `←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel`; OpenCode native model footer includes `Connect provider ctrl+a`. These are observed CLI strings, not API guarantees.

## Claude Code 2.1.283 bypass-immune safety dialogs (2026-09-28)

Source: strings in the native binary (`~/.local/share/claude/versions/2.1.283`).
- Circuit-breaker table: `dangerousRemoval`, `outsideReadsBlocked`, `isolatePeerMachines`, `restrictedMode` are `bypassImmune: true` → they prompt even under `--dangerously-skip-permissions`. No setting/flag opts out.
- `dangerousRemoval` (rm/rmdir) fires for: critical system dirs, workspace dir or any ancestor, `~`-rooted or unresolvable targets, `cd … && rm <relative glob>`, `$VAR/<top-level>` that could expand to `/`, `rm -r $(…)`. Babysit bind-mounts the real workspace, so an approved hit deletes host data.
- In bypass mode the dialog carries an auto-deny window (`tengu_splendid_horizon`: 120 s, max 3 unanswered; after that it denies without a dialog). The deny text tells the model a person must approve and to use literal paths.
- Env: `CLAUDE_CODE_DISABLE_SUBSTITUTION_RM_PROMPT` drops only the `$(…)` variant. `CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT` removes the auto-deny window, so the dialog would block indefinitely (worse for unattended runs). Empty-variable check is server-gated (`tengu_bright_lake`).
- "Allow reads outside the working directories?" is an auto-mode-only one-time question (`auto_mode_outside_reads`), not a bypass-mode dialog.

## Claude Code 2.1.296 shell -c rm prompts (2026-10-15)
- New strings (`inline_shell_unchecked`): `This shell -c script runs rm and could not be checked` and `A permission rule denies a command in this shell -c script`. Also `Dangerous rm operation in a shell -c script, on a target built from a value known only when it runs`.
- Live capture showed no auto-deny countdown on the unchecked variant; it blocked a YOLO session's subagent.
- Find a running session's live screen from inside a Babysit container: `docker exec babysit-web cat /bridge/state/<babysit_id>.json` → `name`, `raw_screen`.

## Android/adb tooling — 2026-10-09
- adb versions: bookworm 29.0.6 (no pair); bookworm-backports/trixie 34.0.5; Google platform-tools r37.0.1 (x86_64 only on Linux).
- Agent phone control options: mobile-mcp (mobile-next, most adopted), Maestro + `maestro mcp` (YAML flows, JRE), uiautomator2 MCP servers (community, so audit them first). Raw adb is enough for basics: `input tap/swipe/text`, `exec-out screencap -p`, `uiautomator dump`.

## Claude footer: background shells vs subagents (2026-10-12, live panes, Claude 2.1.28x)
- Shell: `⏵⏵ bypass permissions on · 1 shell · ← for agents` (single footer line; current `waiting` regex matches).
- Subagents: no count in footer. Footer gains `· /tasks to see subagents`, then rows below it: `● main` / `◯ general-purpose  <task>   2m 59s · ↓ 35.6k tokens` (one row per agent).
- Footer can end with extra segments, e.g. `· ← for agents · 1 feedback draft`; anything anchored on `← for agents$` misses it.
- Render a container's live pane without host tmux: `docker exec <c> stty size < /dev/pts/0`, then replay `docker logs --tail 20000` into a local `tmux new-session -x W -y H` and `capture-pane`.

## Codex 0.162 background work (2026-10-12, live TUI, gpt-6-luna)
- Background terminal: line above composer `1 background terminal running · /ps to view · /stop to close`; disappears when the shell exits. Composer still shows `Ask Codex to do anything`, so babysit reads `idle`.
- Subagents: no running indicator. Transcript shows `• Started \`/root/<name>\``; status line gains `· Main [default]` (thread label, stays after completion).
- In-turn `wait` shows `• Waiting for agents` + `Working (… esc to interrupt)` → `running`.
- Non-awaited subagent finishing prints `• Completed \`/root/<name>\`` and the parent does NOT start a turn: the stall pattern. A typed `Status report` makes it collect the result.
- Codex `gpt-6.1-sol` returned "Selected model is at capacity" mid-test; Luna worked.

## Session fork / chat handoff (2026-10-17, design phase for `babysit fork`)

- Native same-agent fork: claude `--resume <id> --fork-session` (cwd-agnostic since 2.1.223); codex `fork <id>` (cwd prompt; `tui.resume_cwd`/`-C`); opencode `--session <id> --fork`.
- Chat state lives in docker volumes: claude global (`babysit-claude-projects`, cwd always /workspace); codex/opencode keyed by hash(workspace) → fork into new clone sees empty history unless volumes mounted/copied.
- Cross-agent: no standard. Converters txcript/baton exist (lossy into codex/gemini, reasoning blocks don't transfer). Baton bench: full transcript 14/17 facts vs summary 3/17, task completion equal. Common practice = handoff markdown seeded as first prompt.
- Existing lineage = resume chain only (`resumed_from`/`superseded_by`); `resolve_current_session` throws on agent/workspace change → fork needs separate `forked_from`, never touch superseded_by.
- `babysit list` shows live tmux only; exited sessions never render there. Numbers are positional, not stored.
- Verified 2026-10-17 in `actuallymentor/babysit:latest`: Claude Code 2.1.302 `--fork-session` (with `--resume <id>`), codex-cli 0.163.0 `codex fork [SESSION_ID] [PROMPT]`, OpenCode 1.19.3 `--fork` (with `--session`/`--continue`).
- Transcript shapes for handoffs: Claude jsonl `type: user` with string `message.content` = typed prompt (skip `isMeta`, `isSidechain`, tool_result lists); Codex 0.15x rollouts log typed prompts as `event_msg/item_completed` `UserMessage` items (older: `event_msg/user_message`), replies as `response_item` assistant `output_text`, injected AGENTS.md as a user `response_item`; OpenCode 1.19 uses SQLite `opencode.db` tables `session`/`message(data.role)`/`part(data.type,text,tool,state.input.filePath)`.

## Claude strips auth env from child processes (2026-10-18, claude 2.1.302)
Claude's binary hardcodes lists of auth vars (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, Bedrock/Foundry keys, ...) removed from the env of Bash-tool children. Verified in a session: `/proc/<claude pid>/environ` has the chosen account's token, the Bash tool's env has none. A nested `claude -p` therefore falls back to `~/.claude/.credentials.json` (the host `/login`, i.e. the "default" subscription), not the account picked by `resolve_launch_account`. `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` is a separate, opt-in extra scrub and is not the cause; no opt-out for the fixed lists was found. The token also reaches children of `default`-account sessions only via the rc export, so they lose it the same way.

## Rendering real Claude error screens offline (2026-10-21)
- Run the real `claude` in a private tmux socket with `CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-fake`, `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>`, `CLAUDE_CONFIG_DIR=<tmp>` (onboarding/trust pre-accepted, see tests/e2e/claude-controls.js) and a tiny node server.
- 429 + `anthropic-ratelimit-unified-status: rejected` + `-representative-claim: five_hour|seven_day|seven_day_opus|seven_day_sonnet` → `You've hit your <session|weekly|Opus|Sonnet> limit · resets …`; any other/no claim → bare `You've hit your limit`. Opus opens a 3-option picker.
- 401 `authentication_error` → `● Please run /login · API Error: 401 <message>`.
- Claude pins the composer to the pane bottom: short transcripts leave a tall blank gap, so scan by non-blank lines.
- Codex 0.163 with a custom `model_providers` entry hung on "Waiting for startup" against the fake server; not resolved.

## `babysit freeze` feasibility (2026-10-23, not built)
- Mechanism: `docker pause`/`unpause` (cgroup v2 freezer), tested on Docker 28.3.3: atomic, `docker run` client stays attached, `docker cp` works while paused, `docker exec` fails fast. SIGSTOP = host-mode fallback only; CRIU checkpoint not viable (no experimental daemon, TTY containers).
- Resume: agents retry timed-out API streams (Claude `API_TIMEOUT_MS`, Codex `stream_idle_timeout_ms`); in-flight Bash tool timeouts fire on resume (monotonic clock).
- Must change: monitor skips capture/rules/watchdog while `frozen_at` (else idle rules + WATCHDOG_NUDGE queue keystrokes replayed on thaw); reset idle tracker on thaw; recover.js treats `paused` as alive; close unpauses before stop; list/watch `frozen` status. Reconcile with `docker inspect .State.Paused` (reboot ends freeze). ~350 LOC incl. tests. Host-mode: refuse in v1.

## Token/traffic archive research (2026-11-07)

- Verified in container (Claude Code 2.1.318, codex-cli 0.166.0) with a local HTTP sink, no inference spent:
  - Claude honors `ANTHROPIC_BASE_URL` under subscription OAuth: `POST /v1/messages?beta=true`, `Authorization: Bearer sk-ant-...`, `oauth-2025-04-20` beta. Contradicts an unconfirmed upstream issue claiming otherwise.
  - Codex ChatGPT-auth honors `-c openai_base_url=` / `-c chatgpt_base_url=`; inference arrives as `GET /v1/responses` (WebSocket upgrade) with the ChatGPT JWT, plus plugin/analytics/MCP noise on `/backend-api/*`. A tap proxy must pass WS upgrades (or disable Codex response websockets).
- OpenCode: per-provider `provider.<id>.options.baseURL`; native usage lives in `~/.local/share/opencode/opencode.db` (`message.data` JSON has tokens incl. cache r/w).
- LiteLLM: Claude-subscription forwarding works only on direct `anthropic/` routes, needs Postgres, computes API-list-price cost; ChatGPT provider runs its own OAuth (conflicts with babysit credential sync). Poor fit as a passive recorder.
- MITM (HTTPS_PROXY + CA via NODE_EXTRA_CA_CERTS / CODEX_CA_CERTIFICATE) works but adds a CA in-container and captures telemetry noise; fallback only for agents without a base-URL knob.
- Setup-tokens + archive (2026-11-07): transcripts carry no account id; the archive index must take the account label from babysit session metadata. A token scan of the transcript volumes found only a 42-char fake test token (real ones are longer), but tool output can contain tokens, so redact `sk-ant-oat…` when archiving.
- Account-switching proxy idea: setup-tokens never rotate, so a base-URL proxy can inject the token per request (the container gets a placeholder; the fake-token + base-URL e2e pattern is already proven) and read `anthropic-ratelimit-unified-*` from every response. Switching account loses the prompt cache (a full context re-read billed to the new account), so pin sessions and switch only on a 429 or near the limit. Codex: refresh-rotating JWTs plus encrypted reasoning/response state per account, so switching mid-thread is unverified. Custom base URL disables Claude Remote Control; babysit only lists the flag.
- Live Claude account hot swap (verified 2026-11-07, Claude Code 2.1.318, fake API server): with the setup-token stored in `$CLAUDE_CONFIG_DIR/.credentials.json` as `claudeAiOauth.accessToken` (`refreshToken: null`, expiresAt +1y, scope `user:inference`), rewriting the file during a tool call changed the bearer on the very next request of the same turn, with no 401 needed. The `CLAUDE_CODE_OAUTH_TOKEN` env var outranks the file and cannot change in a running process, so hot swap needs file delivery instead of env. Test harness pitfall: the `claude` PATH shims (`/opt/babysit-bin`, `~/.npm-global/bin`) inject the rc/account token; set `BABYSIT_CLAUDE_RC` and `BABYSIT_CLAUDE_ACCOUNT_ENV` to nonexistent paths plus `HOME`/`CLAUDE_CONFIG_DIR` to a temp dir to isolate.
- Codex hot swap: AuthManager's guarded reload rejects account changes (see the Codex re-login section), so switching a Codex account needs a process restart.

## Turn event hooks, observed offline (2026-11-07, Track D)
Fake Anthropic server + real CLIs in a private tmux socket (scratch: SSE text/tool_use replies keyed on prompt markers, 500 for failures, 60 s delay for interrupts). No model requests.
- **Claude Code 2.1.318** (`settings.json` hooks, stdin JSON; `transcript_path`/`cwd` omitted below):
  - `SessionStart` `{session_id, hook_event_name, source: startup|clear, model}`; `/clear` fires it again with a new `session_id` (`source: clear`).
  - `UserPromptSubmit` `{session_id, prompt_id, permission_mode, prompt}`. Blocking: the prompt waits for the hook. `prompt_id` is the turn id (Stop/StopFailure/PreToolUse carry it too).
  - `Stop` `{session_id, prompt_id, permission_mode, effort: {level}, stop_hook_active, last_assistant_message, background_tasks: [], session_crons: []}`.
  - `StopFailure` (after 10 retries of a 500, ~3 min) `{session_id, prompt_id, effort, error: "server_error", last_assistant_message: "API Error: 500 …"}`.
  - `Notification` `{session_id, prompt_id, message: "Claude needs your permission", notification_type: "permission_prompt"}`, ~6-7 s after the dialog appears, not always (a quick Escape beat it). A `matcher: "permission_prompt"` filters by `notification_type`. `PermissionRequest` fires immediately with `tool_name/tool_input/permission_suggestions`.
  - **Escape interrupt fires no hook** (during the request or at a permission dialog): the log shows `UserPromptSubmit` then the next `UserPromptSubmit`. An interrupt before any output puts the prompt back in the composer.
  - `SessionEnd` `{session_id, reason: prompt_input_exit}` on `/exit`.
- **OpenCode 1.19.5** plugin `event` (anthropic provider `options.baseURL` → fake server): `chat.message` `{sessionID, agent, model}`, then `session.status {sessionID, status: {type: busy}}` (repeated within a turn), `session.status idle`, `session.idle {sessionID}`. Escape ×2 aborts: `session.idle`, latest assistant `info.error.name = MessageAbortedError`. Plugins load twice per process (duplicate idle handling → duplicate `turn_completed`, harmless).
- **Codex 0.166.0**: offline TUI against a fake provider hangs (see above), so shapes come from `codex app-server generate-json-schema`: `turn/started {threadId, turn: {id, status, items, …}}`, `turn/completed` same, `TurnStatus = completed | interrupted | failed | inProgress`. Unit-tested through the observer's mock RPC only.

## Artificial Analysis Data API deprecations (checked 2026-11-10)
- 2026-12-10: v1 `/api/data/v1/*` → 410; `performance`/`series`/`measurements` → null (use `*_v3`); `prompt_type` ignored. We use v2 `/language/models/free`, none of those fields → unaffected.
- Separate: AA stopped publishing coding/agentic indexes; `artificial_analysis_coding_index`/`_agentic_index` always null (live probe: 0/200). Intelligence index now v5.
- Alternatives (2026-11-10): Epoch AI `https://epoch.ai/data/benchmark_data.zip` (free, CC-BY, no auth). `epoch_capabilities_index/eci_scores.csv` = per-model ECI, current (Fable 5.2 dated 2026-11-09), no effort variants, no $/task. Per-benchmark CSVs (swe_bench_verified stale @ opus-4-7; terminalbench_external = agent+model pairs). llm-stats `api.llm-stats.com/leaderboard/benchmarks` free JSON, ToS unchecked. OpenRouter `/api/v1/models` = token prices only. AA free endpoint works with key (a subagent's 410 claim was wrong).

## ~/.babysitrc flow (2026-11-17)
- 3 consumers, all `set -a; source`: host `utils/babysitrc.js` (into process.env at boot), entrypoint `run_agent`, `claude-shim.sh` (token only). `export` keyword is therefore redundant for babysit.
- Host process.env carries rc vars → re-forwarded by credential paths (github.js GH_TOKEN, claude default account, opencode keys). Any per-session rc filtering must cover these too, not just the mount.
- `save_claude_token` MANAGED_EXPORT regex requires `export ` prefix.

## 2026-11-29 · Claude 2.1.330 /model picker
- Intro now "Your pick is the default for new sessions. For other models, use --model." (was "Switch between Claude models.")
- New un-numbered expander row `▸   More models` after row 5; cursor on it → footer "Enter to expand"; expanded `▾` reveals rows 6–14 (older models)
- Breaks `scan_claude_models`: landing on expander → `selected_row` undefined → false "picker is clipped". Not subagent-related; main thread fails identically at 160x50
- Offline repro: `tmux -L probe new-session -x 160 -y 50 "env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_CHILD_SESSION claude"`, trust dialog defaults to "No, exit" (Down, Enter)

## Host mode feasibility (2026-11-29)
- tmux already runs on host; pane cmd = `docker run -it`. Host mode = swap pane cmd for a host supervisor. Monitor/rules/list/web/loop/judge are pane-driven => free.
- Docker-coupled seams: entrypoint.sh (env, babysitrc, exit sentinel, effort supervisor), launch_channel + control/bridge + account_switch (docker exec), credentials file_transport (docker cp), freeze (pause), stats, recovery (container reconcile).
- Host blockers: hot swap rewrites $CLAUDE_CONFIG_DIR/.credentials.json (would clobber host login; macOS uses Keychain); hooks must go via overlays (claude --settings, codex -c notify, OPENCODE_CONFIG) not staged config; capture.py needs python3 (absent on stock macOS); effort .mjs need node (or BUN_BE_BUN=1 on the babysit binary).
- Native sandbox facts (2026-11-29, docs-verified): see HOST_MODE_PLAN.md §6. Key: Claude sandbox = Bash only (file tools need permission rules), `failIfUnavailable`; Codex `-c notify` replaces user notify (arrays replace in merge.rs); OpenCode V2 has no OS sandbox; Codex/Claude Linux both need bwrap.

## Agent question dialogs (2026-12-03)
- Claude AskUserQuestion: tab bar `←  ☐ A  ☒ B  ✔ Submit  →`, `❯ N.` cursor, indented descriptions, `N. Type something.` + rule + `N. Chat about this`, footer `Enter to select · Tab/Arrow keys to navigate · Esc to cancel`. Multi: `[ ]`/`[✔]`, unnumbered `Submit`/`Next` row, digit toggles, `Right` = next tab. Review tab: `Review your answers`, `1. Submit answers / 2. Cancel`, no footer.
- Codex request_user_input (Plan mode only): `Question 1/1`, `› N. label  description` on one row, footer `tab to add notes | enter to submit answer | esc to interrupt`.
- OpenCode `question` tool: `┃` gutter, no cursor glyph, footer `↑↓ select  enter submit  esc dismiss`; digit submits.

## Transcript error audit (2026-12-04, window 2026-11-13→12-04)
- Reach: host archive `/home/mentor/.babysit/transcripts/volumes/babysit-claude-projects/-workspace/*.jsonl` via `docker run -i -v …:/t:ro --entrypoint python3 actuallymentor/babysit:latest - < script.py` (pipe script; scratchpad paths are not host paths). Codex rollouts live in `babysit-codex-sessions-*` volumes (archive mirrors only 2). Analysis takes ~30s for 4.6G.
- Volume: 11.9k Claude main sessions; ~8.5k are tiny `tasks --once` loop ticks (2–10 calls, ~0 errors). Codex: 3 non-trivial rollouts, negligible.
- Errors: Bash 4171/148k (2.8%). 72% = gratis-yolo-factory ticks: host `gh auth token` (classic `ghp_`) injected as GH_TOKEN; taofu-labs org rejects classic PATs; repo `.env.local` has fine-grained `github_pat_`. Every `/clear` tick rediscovers it (3–6 calls), ~180 ticks/day.
- Others: SSH remotes fail (`Host key verification failed`; image has no known_hosts, no gh git credential helper) ~60; CC worktree-isolation refusals ~170 (subagents `cd /workspace && git`); `sleep` blocked → Monitor ~45; taofu-labs/benchmark commits a `.claude` symlink → worktree agents fail (15).
- Image gaps seen: ImageMagick, ffmpeg (apt-installed at runtime), PyYAML, `chromium` name (41 sessions probe it; only google-chrome), Playwright package (browsers cached, package not importable), bc/column.

## Antigravity 1.5.26 (2026-12-08, verified live against a local Gemini SSE fixture)
- Install: manifest `antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_<arch>.json` → tarball with one `antigravity` binary (~320 MB). `AGY_CLI_DISABLE_AUTO_UPDATE=1`.
- Login: go-keyring (service `gemini`, account `antigravity`). Without a keyring it uses the file `~/.gemini/antigravity-cli/antigravity-oauth-token` (OAuth JSON; confirmed with strace). Not verified: real login contents, and whether `jetski-standalone-oauth-token` (a string in the binary) is ever used.
- API route: `GEMINI_API_KEY` + settings `modelProvider: "gemini"`. `GOOGLE_GEMINI_BASE_URL` overrides the endpoint, which is the fixture trick.
- State: `settings.json` (model, modelProvider, trustedWorkspaces, statusLine), `cache/onboarding.json`, `conversations/<uuid>.db` (`trajectory_meta.source = 17` means CLI, plus `steps`), `brain/<uuid>/.system_generated/logs/transcript_full.jsonl` (per-step `input_tokens` / `cache_read_tokens` / `output_tokens`; user text wrapped in `<USER_REQUEST>`). Config: `~/.gemini/config/{hooks,config,mcp_config}.json`; instructions in `~/.gemini/GEMINI.md`.
- Hooks: `{group: {enabled, Event: [{type: command, command, timeout}]}}`.
  - Events: SessionStart, PreInvocation (`invocationNum`), PostInvocation, Stop (`fullyIdle`, `terminationReason`, `executionNum`, `continuationActive`).
  - Each payload carries `conversationId`, `rootConversationId`, `transcriptPath` and `hookEventName`.
  - `/clear` creates a new conversation and fires SessionStart.
- TUI:
  - The composer is `>` between two `─` rules. The footer reads `? for shortcuts` when idle and `esc to cancel` while a turn runs; its right edge shows `<Family> · <effort>`.
  - `/model <slug>` answers "Model set to <Name>". `/effort <lvl>` answers "Effort set to x" or `<slug> has no "x" effort (available: …)`.
  - Pickers: "Switch Model" / "Set Effort", each followed by `Keyboard:`.
  - Exit prints `agy --conversation=<uuid>`.
- CLI: `agy models` prints `slug\tName`; `--model` takes a slug, family or name; `--effort` takes low…max. `agy usage --json` needs a Google login, and its schema is unverified, so the parser goes by shape. There is no CLI fork (only the in-app `/fork`).

## Claude Code 2.1.341 dialog layout (2026-12-10)
- Permission dialogs: numbered options kept (`❯ 1. Yes`), footer now lowercase: `tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`. Case-sensitive `Esc to` misses it → YOLO stops answering (issue #39).
- Folder trust: options unnumbered (`❯ No, exit` / `Yes, I trust this folder`), footer `enter to confirm · esc to cancel`.
- Capture a live dialog without the host: run `claude` in a local `tmux new-session -d` inside the container and `tmux capture-pane -p`.

## agy background work screens (2026-12-16, live agy 1.5.32 in tmux, lab = scratch git dir)
- Footer: `? for shortcuts … Gemini 4 Hydrogen · medium · 1 subagent(s) · 1 task(s) · /tasks` (subagent before task). Finished counts disappear; `0 …(s)` never drawn.
- Panel (ruled box under composer): `  ● Agent(self: Sleep Runner) · Gemini 4 Hydrogen  <status> · 6s`, `  ● [11:57:19] sleep 70 && echo finished running`. Finished rows vanish; panel gone when empty.
- A finished subagent or task wakes the parent (brief `esc to cancel` turn), unlike Codex.
- 80 cols: rows truncate mid-command (`echo aaaa... running`), never wrap; `running` suffix kept.
- `/statusline <cmd>` is GLOBAL (all agy sessions of that HOME); undo with `/statusline delete`.
- Replies are bullet-less indented text: `> prompt`, blank, `  idle`. Real CHECK_IN_NUDGE got `● Ran (ps …)`, `▸ Thought for 3s`, `  idle`.
- Fresh HOME onboarding: theme → Terms (Enter toggles checkbox; Down ×4 + Right reaches Done) → trust folder.
- Hooks (1.5.32): Stop fires per turn with `fullyIdle: false` while a background task runs (`terminationReason: NO_TOOL_CALL`); capture.py only maps `fullyIdle: true` to `turn_completed`. PreInvocation `invocationNum: 0` = turn start. Lab launch must mirror babysit: `python3 capture.py launch antigravity agy …` with `BABYSIT_COMPLETION_FILE` in a 0700 dir + `BABYSIT_COMPLETION_LAUNCH_ID`; hooks in `~/.gemini/config/hooks.json` reload per message.
