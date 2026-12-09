# Web threads redesign (pre-plan)

2026-11-29: user wants babysit web → chat-like thread app (desktop sidebar, sessions as threads, launch/close/fork from web), likely primary interface. No code yet.

- Options menu artifact: https://claude.ai/artifact/8zkWue5onq8xxgGdB3Dpdh (source copy: scratchpad, may be gone; re-read via Artifact read)
- User picks live in its db: `ArtifactData list collection=picks` (doc id = item id, `{v: want|maybe|no|<choice key>, note}`; `_global` = free-text notes; `fav-*`/`d-*` = radio choices)
- Round 1 answered 2026-11-30 (131 picks). Highlights: triage home + messenger/board/⌘K; phone tabs+stack; thread = latest real msg + summary + TL;DR timeline (terminal = debug); queue+schedule unified, editable; full launch/close w/ allowed-root setting; Pushover only, no external push; native transcripts; SSE; big bang; desktop-first; calm look
- Round 2 follow-ups: https://claude.ai/artifact/7yLw62nEi4cnjdp7tJr57Z (same db shape, collection `picks`; multi = comma list; Keep/Promote/Close on issues map to want/maybe/no)
- Explore-later ideas: GitHub issues #6–#17, label `idea`
- Round 2 answered 2026-11-30 (65). New constraints: Pushover must leave Babysit core (user's own service); Babysit should own a host-side HUMAN store (not .notes); queue must reconcile with YAML loop/rules; "turn finished" = whole task done (no bg jobs/subagents); ideas #6–#17 stay ideas
- Round 3 (final) questions: https://claude.ai/artifact/E4wjGoziG57nAf5RrUJcPa (same db shape)
- Round 3 read; plan v2 (`WEB_THREADS_PLAN.md`) implemented in lanes 0/G/H/D/E/F + reconcile + review fixes; shipped as 2.13.0 on the integration branch (not pushed, not on main)
- Open manual check: real systemd `systemctl --user restart babysit-web` while a web-launched session runs (scope survival) (shapeshift before/after, phoneafriend all personalities)

Constraints to carry into the plan:
- Web container stays sealed (GOTCHA 125): launch/close/fork need a host-side dispatcher consuming bridge requests
- Bridge publishes only last reply + raw screen; thread history needs transcripts or a rolling bridge log
- iOS 16 JS limits; web push needs iOS 16.4+ home-screen PWA

## UX round 4 (2026-12-01): perception pass
- Picks artifact: https://claude.ai/artifact/An8sHFicZ7owSESUHr4ypi — read picks via ArtifactData `get` collection `review` doc `picks` ({picks, choices, notes, general})
- User thesis: too much info where unneeded (flag chips, previews, 12-item flat menu, queued-message text, stacked cards), missing where needed (repo in sidebar). Frequency → placement
- Screens were captured from the fixture server (`npm run fixture --prefix web`, key "fixture")
- Implemented in 2.15.0 (picks version 40): all sidebar, thread (not th-header), queue (not q-items), menu, new-sheet, shell, bug items; layout = stream, menu = groups, home = status board (user note). Not picked: th-header, q-items, home-brief/open/keep, lay-tabs/split, menu-top

## UX round 5 (2026-12-01): chat audit, loops/archive, ordering
- Options artifact: https://claude.ai/artifact/12NtC8JnCQ7bzBANef38kV — picks live in its db: `ArtifactData get collection=picks doc_id=current` → `{choices:{chat,where,loops,archive,order,rows}, notes:{…,general}, updated_at}` (page writes on every change)
- Shipped before picks: unread/queue root-cause fixes, sidebar edge chevron, strip collapsed by default, queue Send now, card right-click menu
- Pending picks (recommended): chat A conversation · where A status card (needs structured summary `{now,next,blocked}`) · loops escalate ask/stuck/auth only · archive = close + keep clone/queue/transcript + wake triggers · repo order 30-min margin + hover freeze · rows A group cards
- Web "Archive" today only sets `archived_at` (list sort flag); its confirm text claims it closes the session
- User lead (2026-12-01): stuck queue items are often the web launch's first message, not only. Real Claude startup pane (`Try "…"`, dim) was ready under old and new code here; unverified on a live web launch (no Docker socket in this container). Remaining suspects: startup dialog (trust in fresh clone → `submit_blocked`), open launch-channel turn, non-`Try` startup suggestion (fixed). The queue panel/chip now print the monitor's `blocked` reason: ask the user what it says on the next stuck item
- Picks (2026-12-01): chat=B turn cards, where=A status card, loops escalate ask/stuck/auth, archive=close+keep, order=margin30+freeze, rows=D state edge
- Full-screen mockups: https://claude.ai/artifact/D24wuavwHPfdVs3jC1wVuv — feedback per screen in its db: `ArtifactData list collection=feedback` (doc id = screen: inbox|thread|waiting|loop|archive → `{verdict: good|tweak|redo, text}`). Source: scratchpad/screens/ (may be gone; read back via Artifact read)
- Mockup feedback round 1: thread = good but ALL turn cards collapsed by default (latest too); waiting = Where we're at expanded "not visually pleasing" → v2 offers variants A Briefing / B Stepper / C Side rail, pick saved as `variant` in `feedback/waiting`. Inbox/loop/archive: no comments (accepted)
- Round 5 BUILT (2026-12-01, branch babysit/UX-improvements-…, unreleased 2.18.0): 3 lanes (thread view / sidebar+archive UI / backend) merged per ROUND5_CONTRACT.md. Known gaps: loop "Run N" counts are best effort (no run counter on the wire; sidebar omits N); `queue.next_at` doesn't cover repeat timers so "next in Xm" only shows when known; `babysit archive` CLI still only sinks a running session (opt-in --close suggested). Real Docker/model paths for report/archive/wake untested (seams only) → live e2e owed

## UX round 6 (2026-12-09): per-section sidebar views
- Ask: every sidebar section (Needs/Loops/Archive/History) gets Threads' sort + group-by-repo (+filter), e.g. loops clustered by repo
- Options artifact: https://claude.ai/artifact/FNBkTmUuBMNAw6igZPhAWH (slug 74552f57-27db-48ee-b656-aa74d73835c6). Picks: `db_get path=picks/current` → `{choices:{settings,scope[],sorts,defaults,place,bulk,extras{tokens,fold,focus,loopplus,repofirst}}, general, updated_at}`. Doc absent = user changed nothing (recommendations preselected, not saved)
- Source: scratchpad/sections/index.html (may be gone; read back via read_artifact)
- Build on origin/main (2.32.0+), NOT the stale babysit/20261209 branch (2.25-era, no Loops section)
- Picks (2026-12-09): per-section · scope needs/loops/archive/rail (History OUT) · section-specific sorts · grouped except Needs · corner tools · bulk in Needs+Loops (already worked: row_props passes `selecting`) · extras: search tokens + fold repo groups; NO repo-focus click, NO loop +, NO repo-first
- BUILT on feat/section-views (from origin/main 2.32.0): prefs top-level `sections` (not `view.sections`: every view patch spreads full view, so an old host would reject ALL view patches); modules/sections.js + query.js (pure, node-testable; triage.js pulls the store so tests can't import it)

### Round 6 council-deferred (2026-12-09)
- Optimistic prefs retire by expected rev, not request id: a foreign write landing on our rev can blink once; a receipt failed after queueing (web/dispatcher skew) or an HTTP refusal under a stacked patch self-heals only after 30 s.
- Threads `view` patches still send the whole cached view (pre-existing; host merges per field, so sending only the changed field would fix stale-tab clobbering).
- Archive has no calm order; stale fold ids never pruned.
