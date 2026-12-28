# Safe-to-close check — options round, 2026-12-18

- Ask: on idle, ask a side chat "is this thread safe to close without losing work?" and show it visually (e.g. green Close icon).
- Decision page = Babysit artifact (--ask) id 02fc7a60e10f63a3c8a93082c898f02f; read picks with `babysit artifact answers 02fc7a60e10f63a3c8a93082c898f02f` → payload keys engine/when/look/dialog/reach → {pick, comment}
- Source: `.notes/artifacts/close-safety/` (index.html + before.jpg / dialog.jpg = real fixture shots of th-done, dark, 1280×800)
- ★ recs: engine **hybrid** (git/Babysit facts decide "would lose work", side chat model only lowers safe→unsure) · when **ride** (extra field on turn-end summarizer, facts re-read on hover/dialog open) · look **green** (green when safe, today's pink otherwise, reason in tooltip) · dialog **reason** box · reach **header** (+ its ⋯ menu)
- Key facts: Close removes the container, the clone stays but becomes prunable (Archive keeps it). Side chat = src/threads/report.js (thread records only, never the disk). Container exec pattern for git probe: src/babysit/judge.js AGENT_ENV. Summarizer: src/threads/summary.js. Close pill: ThreadView.jsx `aria-label="Close"`, confirm in web/src/modules/actions.js `close`.
- Plumbing sketch: session.close_check = { verdict: safe|unsure|unsafe, reasons[], at }, capability `close_check`.

## Picks (submitted 2026-12-18 10:41Z), no comments
- engine **hybrid** (★) · when **idle** (own call after idle settles; not ★) · look **three** (green safe / amber unsure / pink would lose work / grey unchecked; not ★) · dialog **reason** (★) · reach **header** (+ its ⋯ menu, ★)

## Build plan (2026-12-18, branch feat/close-safety)
Host (src/threads/close_check.js, new; wired in runtime.js):
- Trigger: thread ready (idle composer) ≥ CLOSE_CHECK_IDLE_S=120 and not frozen → full check once per idle stretch. While still idle: re-read facts every 60 s (model answer cached by journal tail). Turn start / user input / not ready → verdict cleared (web shows grey "not checked / busy").
- Facts (free): git probe only for clone sessions (session.clone_path; a direct-folder session keeps its files on close). Docker: `docker exec --user node --workdir /workspace` bash script; host unrestricted: bash in the clone dir; host mudbox/sandbox: probe unavailable (soft). Per repo (top dir, else one level of */.git): dirty count (status --porcelain, fsmonitor off, --no-optional-locks), unpushed `rev-list --count HEAD --branches --not --remotes`, stashes, remotes, branch. Babysit: pending non-repeat queue items, open asks. 
- Model (side chat workhorse = report_model): only when hard facts clean. Thread records block shared with report.js (export it). JSON {"unfinished": bool, "reason": "..."}. Failure → soft reason.
- Verdict: hard reason → `unsafe`; soft (model unfinished, loop set, no remote, probe unavailable, model failed, not a repo) → `unsure`; else `safe`. state.close_check = { verdict, reasons[≤6 short], at } | null.
- Capability `close_check` (MONITOR_CAPABILITIES), web normalize in web/server/bridge.js + state_summary.
Web:
- ThreadView Close pill: capability + verdict → green (--success) / amber (--warning) / pink (--danger) / grey (--muted, null verdict); title tooltip = label · reasons. No capability → as today.
- Close confirm: `confirm.verdict` session_id → Confirm renders live CloseVerdict box (reads store, updates while open). ⋯ menu Close… item colored by verdict.
- Fixture: close_check on a few sessions + capability; app.e2e asserts colors + dialog box.
Tests: close_check unit (probe parse, verdict combine, prompt/parse, scheduler: idle trigger, cache, clear), bridge normalize, web e2e.

## Built 2.60.0 (branch feat/close-safety) — after plan council round 1 (6 reviewers, avg 5.8)
- src/threads/close_check.js: PROBE_SCRIPT (bash, stdin = source commit ids → `rev-list --ignore-missing --stdin HEAD --branches --tags --not --remotes` + `^sha`s, so copied source branches never count), parse_probe needs trailing `end` (fail closed), fact_reasons, verdict_of, build_close_prompt (thread_records shared with report.js, last 20 entries, never the custom report prompt), create_close_checker (generation counter drops late results; model answer cached on JSON key of tail/plan/where/asks; failures cached too).
- Model asked ONLY when no hard and no soft reason (it can only lower safe→unsure). Facts re-read every 5 min while idle (not 60 s: council said wasteful).
- session_probe: mudbox/sandbox (docker or host) → soft, never probed (files go with the session); no clone_path → `folder` (files stay); host clone → bash in clone (same trust as the agent); Docker → `docker exec -i --user node --workdir /workspace` + `timeout -k 2 15`. Never git on the host against a Docker clone.
- Runtime: quiet = publishing() && ready && !frozen && ready ≥ 120 s. Cleared on not-quiet tick, deliver, turn_started, on_frozen, on_user_input. queued = non-repeat items pending|sending|uncertain (hard); stuck/asks/loop soft.
- Web reads close_check from the SUMMARY session (list row) only: merge_session falls back to detail on null and would resurrect a stale green. Dialog verdict only with `close( s, { verdict: true } )` (header + in-thread ⋯). Amber uses --warning-text (light-mode contrast).
- Known accepted gaps: ignored files (.env.local etc.), unpushed commits inside submodules (soft reason only), container-only files outside /workspace, forged/stale remote-tracking refs, `babysit prune` itself doesn't check (follow-up idea: store last verdict in meta, prune warns).
- Not verified live: Docker exec path (no docker socket in the build session); host path covered by real-git tests.
- Code council round 1 (avg 6.2: Fable 7, Sol/Linus 5, Hydrogen/Prime 6, Opus/Theo 6, Astra 6, Neon 6) fixed: orphan HEAD hid other branches; `| grep -c` masked git failures as 0 (now `count()` → `-`); parent/dotfiles repo read as the clone (toplevel must equal folder); `find -mindepth 2` didn't prune ./node_modules; `--path-format` (git 2.31) → `--absolute-git-dir` + `sequencer`; host probe used GNU `timeout` (macOS) → run()'s detached deadline; queue/ask/stuck changes clear at once via `facts` fingerprint; own quiet clock reset by input/turn/deliver/freeze; model cache keyed on exact prompt; failures not cached; late answers after clear not cached; bare `end` = no evidence; folder sessions' prompt no longer claims files were checked; same verdict keeps object (no 5-min republish); web reasons cleaned before filter + deduped, client mirrors cap.
- Code council round 2 (avg 6.7: Fable 7, Opus/Prime 7, Hydrogen/Linus 7, Neon 7, Astra 7, Sol/Theo 5) → MAX_ROUNDS. Fixed: a throwing refresh kept green (now unsure "Could not check"); after a fresh model answer the files + prompt are re-read before green; clear() frees in_flight (a dropped slow model call no longer stalls the re-check); queue rev change clears before publishing; strict 10-field probe rows, operation only 0/1; `--all --exclude=refs/stash` (wip/backup refs); assume-unchanged/skip-worktree → soft; find prunes ./.git and nested .git, >50 repos → unread, check </dev/null; answer parser reads whole reply first (braces in reason), mixed answers → unfinished; prompt ≤100 KB (container argv); capabilities cap 16→32; client strips bidi like the server.
- Left (noted): live background processes at an idle prompt (no ps probe); records-only changes wait ≤5 min (model can only lower); unpushed annotated tags on pushed commits; inherited source dirt with clone.changes / copy mode reads pink (safe direction); old web server + new client shows grey not red; offline cached snapshot may show an old green; Docker exec path still never run live.
- Gotcha: `grep -c` exits 1 on zero; inside `x=$(…|grep -c) || x=-` that turns 0 into `-`.

## Close when safe (2.70.0, 2026-12-24)
- User ask: Close button = cancel / when safe / now, piggybacking on this check. Shipped for single, bulk and group close.
- Own host kind `close_when_safe { babysit_id, on }` + own op kind, not a flag on `close`: Keep open must work with all child slots busy, and a mix-up can never read as "close now" (plan council, avg 6.6, 6 reviewers).
- Mark = `close_when_safe` on the launch record; not copied by start.js, so restart, resume and account switch drop it (safe direction).
- Dispatcher scan every 5 s; the op probes the files before the lock, re-reads arrivals (queue, asks, bridge requests/inflight, frozen, verdict) under it, then claims mark + `expected_open: false` in one record write.
- Order that matters: the op claims (`expected_open: false`, `closed_at`) and only then looks for new work; the monitor stops typing on `is_closing` and drops an inflight claim only after publishing the cleared verdict. So each side always sees the other. `closing` is separate from `input_allowed`, which would show the recovery banner.
- A failed close reopens the record unless the container already stopped. Queue adds are never refused while closing: the composer clears at once, the queue survives a close.
- Code council, 4 rounds of 6 reviewers: avg 6.9 → 6.8 → 7.5 → 7.9; round 4 findings fixed without a fifth round.
- Decided: follow-ups keep the mark; an attached terminal does not block (a typed draft already makes the thread not ready); the verdict box stays header-only (2026-12-18 pick).
- Verified with the real dispatcher, op child, tmux and git clone, isolated home; monitor verdict written by hand. The Docker close path was not run live (no Docker socket in that session).

## Dropdown at the button (2.83.1, voice request 2026-12-28)
- Desktop: the header Close asks in a dropdown under the button (`confirm.anchor` → Sheet `anchor`), button row first so the mouse barely moves, verdict and text below. No title: the thread is right there. Still a native modal dialog, so Escape, focus and click-beside work as before.
- Phones keep the bottom sheet. Every other entry (⋯ menus, card, group, palette) keeps the centered dialog: the clicked menu item is gone by then.
- Always below the button, never over it (a double click must not hit Close now): short windows scroll. Council, six reviewers: 8.5; its two finds (short window, layout swap while open) fixed after.
