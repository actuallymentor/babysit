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
