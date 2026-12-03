# UX round 7 (2026-12-03) — options stage

- Options artifact (user picks live in its db, doc `picks/main`): https://claude.ai/artifact/GZxr4LnypjvotiHAmCFZ7V
  - Read back with ArtifactData `get` collection `picks` doc `main` before implementing
- Sections: working-line terminal btn, terminal size, card length, card kinds, sidebar rows + default density, header model@effort, +Loops removal, extras, question-card fixes, CI speedups
- Question-card live verification (Claude 2.1.333 / Codex 0.172 / OpenCode 1.19.6 @ 220x50): OpenCode sidebar breaks detection; multi-select no submit on card; Claude preview Qs unanswerable; free-text focus eats digits; wrapped question text cut
- CI: e2e base image rebuilt 2× per PR (~3 min each), QEMU arm64 release build 10–17 min, tests duplicated across publish/web-docker workflows; unit shards 55s→27s measured
