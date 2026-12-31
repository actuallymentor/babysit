# Agent Memory Index

| File | Relevance | When to load |
|------|-----------|-------------|
| [MEMORY.md](MEMORY.md) | Index of persistent notes and load guidance | Read on every run |
| [Server load options](artifacts/server-load.html) | Before designing sidebar host metrics, check the selected design and comment in Babysit artifact answers for this thread |
| [GOTCHAS.md](GOTCHAS.md) | Active implementation pitfalls and invariants | Always on implementation changes |
| [HUMAN.md](HUMAN.md) | Decisions or blockers that require human review | Before releases or when work is blocked |
| [DEPLOYMENTS.md](DEPLOYMENTS.md) | Release distribution targets and deployment workflow | Before publishing or checking deployed releases |
| [RESEARCH.md](RESEARCH.md) | External platform, toolchain, agent CLI research, rendering real Claude limit/logout screens offline, Codex auth reload findings, Claude bypass-immune dialogs, Docker daemon latency measurements, 2026-10-29 latency audit (swap freezes, ZFS create cost, lock cascades), token/traffic archive approaches (base-URL tap vs LiteLLM vs MITM), agent question dialog shapes (Claude/Codex/OpenCode), agy background-work screens (subagent/task panel, footer counts, replies) | When updating integrations, defaults, dependencies, diagnosing host re-login propagation, or touching startup/keystroke latency or web question parsing |
| [AUTO_LOGIN_DESIGN.md](AUTO_LOGIN_DESIGN.md) | Automated Claude re-login design (B built 1.36.0, removed 1.37.0; Cloudflare finding; D parked) | When touching `babysit auth relogin`, the relogin driver, or re-login automation |
| [RECOVERY_RESEARCH.md](RECOVERY_RESEARCH.md) | Accepted recovery design, Ubuntu boot validation, reboot notice (logind delay lock) host facts and open assumptions | Before changing session recovery, boot services or the reboot notice |
| [REASONING_CONTROL_PROOF.md](REASONING_CONTROL_PROOF.md) | Live Codex/OpenCode effort-switching evidence, transport requirements, and limits | Before changing agent-requested reasoning controls |
| [THREAD_GROUPS.md](THREAD_GROUPS.md), [design/thread-groups-options.html](design/thread-groups-options.html) | Thread groups + calm New thread: options artifact id + source page, recs, findings | Before building thread groups or the New thread redesign |
| [TIMELINE.md](TIMELINE.md) | Major recent decisions, changes, and release outcomes | When reviewing recent history |
| [UX_ROUND_7.md](UX_ROUND_7.md) | UX round 7 options artifact URL, picks location, question-card + CI findings | Before implementing UX round 7 picks |
| [REFACTOR_PLAN.md](REFACTOR_PLAN.md) | 2.0 refactor plan, its review constraints and track split (shipped) | When revisiting 2.0 design decisions |
| [HOST_MODE_PLAN.md](HOST_MODE_PLAN.md) | Host mode (no-Docker sessions) architecture plan + native sandbox mapping | When working on --host / runtime seam |
| [HOST_MODE_P1_MAP.md](HOST_MODE_P1_MAP.md) | Host mode P1 implementation map: file:line call sites, lanes A–D, tests, merge order | Before implementing or reviewing host mode P1 |
| [HOST_MODE_P2_MAP.md](HOST_MODE_P2_MAP.md) | Host mode P2 (Codex on --host) file:line map, lanes, open questions | Before changing host Codex launch, supervisor auth, or capture paths |
| [HOST_MODE_P3_MAP.md](HOST_MODE_P3_MAP.md) | Host mode P3 (mudbox/sandbox on host) map: overlay, Codex profile, scratch lifecycle, probes | Before changing host restricted modes |
| [HOST_MODE_P4_MAP.md](HOST_MODE_P4_MAP.md) | Host mode P4 map: forks, archive, Docker-less preflight, recover init; deferred P5 items (OpenCode, web host switch) | Before host fork/archive/recovery work or starting P5 |
| [p1-live-e2e.md](p1-live-e2e.md) | Host mode P1 live e2e on chonki: per-check evidence, bugs fixed, open notes | Before releasing or changing host mode P1 |
| [p2-live-e2e.md](p2-live-e2e.md) | Host mode P2 (Codex --host) live e2e on chonki: per-check evidence, 4 fixes, open issues, codex files created | Before releasing or changing host Codex |
| [p3-live-e2e.md](p3-live-e2e.md) | Host mode P3 (mudbox/sandbox on --host, Claude + Codex) live e2e on chonki: per-row evidence, 5 fixes (Codex --remote drops permission profiles → native; bwrap deny paths must exist), open issues | Before releasing or changing host restricted modes |
| [p4-live-e2e.md](p4-live-e2e.md) | Host mode P4 + review fixes live e2e on chonki: Docker-less CLI, host fork (Claude/Codex), host archive, recovered scope, sweep, TMPDIR; all PASS, open observations, harness gotchas | Before releasing or changing host fork/archive/recovery |
| [HOST_MODE_SPIKE.md](HOST_MODE_SPIKE.md) | Host mode S0 spike: experiments, pass criteria, report format | Before running or reviewing the host mode spike |
| [WEB_THREADS_REDESIGN.md](WEB_THREADS_REDESIGN.md) | Web thread-app redesign: options artifact URL, where user picks live, constraints | Before planning or building the web redesign |
| [WEB_THREADS_DECISIONS.md](WEB_THREADS_DECISIONS.md) | Consolidated product decisions for the web thread-app redesign | Before planning, building or reviewing any web redesign work |
| [WEB_THREADS_PLAN.md](WEB_THREADS_PLAN.md) | Web threads redesign architecture, contract and lanes (decisions live in WEB_THREADS_DECISIONS.md) | Before building web thread-app work |
| [HOST_MODE_SPIKE_REPORT.md](HOST_MODE_SPIKE_REPORT.md) | S0 spike results (spike/host-mode branch): pass/fail per experiment, Part B prototype, plan amendments, verdicts | Before amending HOST_MODE_PLAN.md or starting host mode P1 |
| [spike-raw-linux-host.md](spike-raw-linux-host.md), [spike-raw-mac.md](spike-raw-mac.md) | S0 run 2 raw evidence (commands, output) per device | When a report claim needs its exact reproducer |
| [p3-spike.md](p3-spike.md) | P3 fact-finding on bare Ubuntu host: Claude sandbox write/read matrix, socat, probe, MCP off, Codex 0.172 permission-profile TOML, projects override | Before implementing or reviewing host mode P3 (restricted modes) |
| [ROUND5_CONTRACT.md](ROUND5_CONTRACT.md) | Wire contract + lane ownership for the round 5 web build (where fields, report request, archive/wake, loops needs) | Before touching round 5 web/backend work |
| [RESTART_OPTIONS.md](RESTART_OPTIONS.md) | Web restart-with-options: decision artifact URL, where picks live, backend plumbing map | Before building restart sheet or new launch options |
| [AGY_PLAN.md](AGY_PLAN.md) | Antigravity (agy) re-add scope and design choices (2026-12-08) | Before changing the Antigravity adapter, hooks, creds or controls |
| [LOOP_COUNTDOWN.md](LOOP_COUNTDOWN.md) | Sidebar loop countdown: decision page URL, recs, missing loop_at plumbing | Before building the loop countdown |
| [WORKING_TIMELINE.md](WORKING_TIMELINE.md) | Working-card expanded plan timeline: options artifact URL, where picks live, data limits | Before implementing the running-turn timeline |
| [NOTE_VISIBILITY.md](NOTE_VISIBILITY.md) | Note-to-self visibility: findings, options artifact, picks location (picks/v2), recs | Before changing web notes UI |
| [SNOOZE_OPTIONS.md](SNOOZE_OPTIONS.md) | Snooze picks, data shape (prefs snooze, woke derived at read time), what clears it, cards kept in Idle with no end (2.85.0) | Before changing snooze or dragging to Idle |
| [WORKSPACE_SESSIONS_PLAN.md](WORKSPACE_SESSIONS_PLAN.md) | Workspace (parent-folder) sessions + `babysit threads` list/read/send: decisions, lanes, tests | Before building or changing workspace sessions or the threads helper |
| [LOOP_RESCHEDULE.md](LOOP_RESCHEDULE.md) | Move-a-loop's-next-run options round: artifact URL, picks location, recs | Before building loop rescheduling |
| [NEW_THREAD_SHEET.md](NEW_THREAD_SHEET.md) | New-thread sheet saved-prompts + simplification options round; artifact URL, db doc, source in artifacts/new-thread-options/ | Before implementing new-thread sheet picks |
| [COMPACT_BOARD_CARDS.md](COMPACT_BOARD_CARDS.md) | Compact board cards, full titles, repo/time placement (A built in 2.78.1): options page ids, recs, measurements, build notes | Before changing ThreadCard, GroupCard or the board's spacing |
| [BOARD_COLUMN_WIDTH.md](BOARD_COLUMN_WIDTH.md) | Minimum board column width + sideways scroll on tablets: picks, measurements, how it is built | Before changing the board's columns or breakpoints |
| [MOBILE_NEW_THREAD.md](MOBILE_NEW_THREAD.md) | New thread on phones: options page id, recs, promises, measurements | Before changing the New thread message bar or switches on mobile |
| [SERVER_LOAD_OPTIONS.md](SERVER_LOAD_OPTIONS.md) | Sidebar server-load indicator options + shipped 2.51.0 picks (`single-pill`, `popover`, `whole-host`, `auto-hide`) | Before changing the sidebar server-load pill or `/api/system` |
| [PAGES_RESEARCH.md](PAGES_RESEARCH.md) | Artifacts design history: final design + public sharing, spikes, threat model | Before changing artifact security or lifecycle |
| [ARTIFACTS_CONTRACT.md](ARTIFACTS_CONTRACT.md) | Artifacts wire contract: ids, bridge layout, host doc, CLI, routes, headers, view keys | Before touching `babysit artifact`, /a/ or /p/ serving, or the artifacts UI |
| [PUBLIC_PASSWORDS.md](PUBLIC_PASSWORDS.md) | Public links behind a password (2.65.0): UX picks, storage split, serving rules, accepted limits | Before touching `/p/` serving, `babysit share`, or the Make public dialog |
| [CLOSE_SAFETY.md](CLOSE_SAFETY.md) | Safe-to-close check and Close when safe: picks, design, decided trade-offs, known gaps | Before changing the verdict, the Close icon/dialog or `close_when_safe` |
| [MULTI_USER.md](MULTI_USER.md) | Multi-user web: settled ~/.agents lock, decision artifact id, picks location | Before planning or building multi-user / per-user grants |
| [MULTI_USER_CONTRACT.md](MULTI_USER_CONTRACT.md) | Multi-user wire/record/enforcement contract (owner field, user stamp, kinds, web API) | Before changing who-can-do-what, owner publishing, or the multi-user web API |
| [PILL_PALETTE.md](PILL_PALETTE.md) | Repo pill palette decision: page URL, how to read picks, options | Before recoloring repo pills (RepoPill / REPO_HUES) |
| [UX_FIXES_DEC22.md](UX_FIXES_DEC22.md) | New thread size, repo list, `/` skills menu, phone header and Settings tabs: options page id, final picks, skill call syntax per agent | Before changing any of those |
| [USAGE_STATS.md](USAGE_STATS.md) | Usage page: owner picks, how counting and attribution work, data findings | Before changing the Usage page or `src/usage_stats/` |
| [MOBILE_THREAD_OPTIONS.md](MOBILE_THREAD_OPTIONS.md) | Roomier phone thread view (2.69.0): picks, measurements, what was checked on a real iPhone | Before changing the phone thread header, composer or card spacing |
| [SLOW_CONNECTIONS.md](SLOW_CONNECTIONS.md) | Web app on slow connections and after a phone lock: how to measure, what costs time, decisions | Before adding requests, bigger documents or dependencies to the web app |
| [LAUNCH_QUEUE_PLAN.md](LAUNCH_QUEUE_PLAN.md) | Launch queue (launch when threads close / PRs close / at a time): rules, architecture, decision page; built in 2.70.0 | Before changing queued launches |
| [MULTI_REPO_LAUNCH.md](MULTI_REPO_LAUNCH.md) | New thread in several repos (2.81.0): what the user asked, rules, the host's 6-at-once limit | Before changing the repo picker or how New thread sends launches |
| [VOICE_MESSAGES.md](VOICE_MESSAGES.md) | Voice messages: what the user picked, measured speech quality, agent audio support, iPhone behaviour, known limits | Before changing voice messages, speech to text or audio for agents |
| [ATTACH_FILES.md](ATTACH_FILES.md) | Several files in New thread and messages: options page id, picks, how it was built (2.81.0), accepted limits | Before changing attachments, uploads or the paperclip |
| [MESSAGE_IMAGES.md](MESSAGE_IMAGES.md) | Images shown in messages (2.79.0): design, accepted limits, how to check in Safari's engine | Before changing attachments, `/api/images/` or how message text is shown |
| [REPO_PICTURES.md](REPO_PICTURES.md) | A generated picture per repository (board, thread theme): picks, how it is built, which logins can draw and how fast, image generation through Codex | Before changing repo pictures, calling an agent CLI headless, or generating images |
| [AGENT_COLORS.md](AGENT_COLORS.md) | Card edge shows the agent, not the status: options page id, recs, trial colors, build notes | Before changing card or thread list edges, or agent colors |
| [BIGGER_AVATARS.md](BIGGER_AVATARS.md) | Bigger repo pictures on board cards (built in 2.81.1): options page id, picks, measurements, build notes | Before changing RepoAvatar, its badges or the card's left side |
| [AVATAR_STYLE.md](AVATAR_STYLE.md) | Repository colors: picks, how it is built, running app.e2e in parallel; and the dropped pictures | Before changing how a card, row or thread shows its repository, or to run the browser suite fast |
| [PUBLIC_BABYSIT.md](PUBLIC_BABYSIT.md) | Babysit for the public: relay design proven locally, must-dos before strangers, provider terms, decision page | Before building a relay, user addresses, passkeys, signed updates or a public launch |
| [COPY_BLOCKS.md](COPY_BLOCKS.md) | Copy buttons on tables and quotes (2.83.0): options page id, picks, how it is built | Before changing MarkdownMessage or building copy buttons |
| [USAGE_DISK.md](USAGE_DISK.md) | Account usage rings + disk window: picks, build facts, what is still unproven | Before changing account usage, the usage hover or building the disk window |
| [USAGE_RESETS.md](USAGE_RESETS.md) | Host rings in Settings, reset times, the bar before a weekly limit resets (2.88.0): picks, rules, options page | Before changing the host block, reset times or the reset bar |
| [PROJECT_LOGOS.md](PROJECT_LOGOS.md) | Project logos on board cards: picks, how it is built, which AI finds logos best | Before changing the card's left icon or building logo finding |
| [BOARD_REPO_FILTER.md](BOARD_REPO_FILTER.md) | Filter the board by repository (built in 2.85.0): picks, promises, build notes | Before changing the board's repository filter |
| [OUTDATED_MARKER.md](OUTDATED_MARKER.md) | Marker for threads on an old Babysit version: picks, promises, build notes (built in 2.86.0) | Before changing the old-version marker |
| [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md) | Subscriptions per agent (2.87.0): ranking and pause rules, sign-in containers, wire contract, provider terms | Before touching account picking, `src/subscriptions/`, `signin`/`subscription` requests or Settings › Subscriptions |
| [PROMPTS_PANEL.md](PROMPTS_PANEL.md) | Settings › Prompts and the default menu prompts (2.88.0): decisions, layers, what stays fixed | Before changing a bundled prompt, `src/settings/prompt_*` or the prompt menu's defaults |
