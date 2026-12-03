# UX round 7 (2026-12-03) — options stage

- Options artifact (user picks live in its db, doc `picks/main`): https://claude.ai/artifact/GZxr4LnypjvotiHAmCFZ7V
  - Read back with ArtifactData `get` collection `picks` doc `main` before implementing
- Sections: working-line terminal btn, terminal size, card length, card kinds, sidebar rows + default density, header model@effort, +Loops removal, extras, question-card fixes, CI speedups
- Question-card live verification (Claude 2.1.333 / Codex 0.172 / OpenCode 1.19.6 @ 220x50): OpenCode sidebar breaks detection; multi-select no submit on card; Claude preview Qs unanswerable; free-text focus eats digits; wrapped question text cut
- CI: e2e base image rebuilt 2× per PR (~3 min each), QEMU arm64 release build 10–17 min, tests duplicated across publish/web-docker workflows; unit shards 55s→27s measured

## Picks (read 2026-12-03, db version 26)
- working B (merge into latest card + terminal btn), terminal A (near-fullscreen, keys toggle), length A (line chip), kinds B (slim update rows), sidebar B (one line, density concept removed — user likes no compact/comfortable split), header B (mono effort tag), loops board-only, extras all, questions all, CI all
- Built in 4 worktree lanes: L1 timeline, L2 chrome, L3 question cards, L4 CI

## Built → 2.23.0 (local, not pushed)
- CI changes unverified until first PR/main run: watch for "Base image cache miss" then "cache hit", 4 shard lines, `tests-passed` gate in publish.yml, arm64+amd64 in docker.yml merge
- Branch protection may still require old check names ("e2e sessions"/"e2e recovery") → now "e2e"
- GHCR package babysit-e2e-base starts private; forks fall back to local build
- Open: effort header misses Codex/hand-typed /effort switches; OpenCode idle at 220 cols reads `unknown` (pre-existing); 1024px board column overlap (pre-existing)

## Reviews done → 2.23.1 (personality council) + 2.23.2 (model council incl. elite GPT-6.2 Astra)
- Deferred, still open: build→test→promote image digests; bun.lock vs npm ci parity; OpenCode saved-vs-open free-text indistinguishable without colour; header model/effort not persisted across monitor restart; 1024px board column overlap
- Branch not pushed; first CI run must confirm GHCR e2e-base publish/restore, per-SHA groups, gates (see GOTCHAS CI entries)
