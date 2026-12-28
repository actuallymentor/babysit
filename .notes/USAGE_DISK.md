# Account usage + disk space window (2026-12-28): options page out, not built

- Ask: account usage readable at a glance in Settings and in the sidebar hover; click Disk to see which folders fill it (ncdu list or squares, low effort, thread copies included, help with what can go).
- Built directly in 2.83.1, no options: Search and Artifacts icons into ⋯; one repo order for all three board columns (most columns first, then name; ranking kept inside a repo).
- Page: https://babysit.mylentor.life/?artifact=141adcd510d4b1281192efe5689ff805 (`babysit artifact answers` reads the newest)
- Source: `artifacts/usage-disk/`, pictures drawn into the real app by `artifacts/usage-disk-shots.mjs` (25 s; needs a web build).
- Payload `{ picks: { look, hover, view, scope, clear } }`, each `{ pick, comment }`.

| Decision | ★ | Others |
| --- | --- | --- |
| `look` | `table` (account × 5 hours / week) | `lines` (fullest limit only), `rings` |
| `hover` | `own` (card for usage) | `joined` (with the server card) |
| `view` | `strip` (bar of the whole disk + folding list) | `list`, `blocks` (treemap) |
| `scope` | `whole` disk | `ours` (Babysit + projects) |
| `clear` | `hint` (what `babysit prune` would offer + the command) | `buttons`, `none` |

- Council, 2 rounds: page 6.3 → 6.7, change 7.7 → 8. Kept against advice: ★ `whole` (four of six wanted `ours`: less work, but it cannot explain a large rest).
- The credit balance in the pictures is made up: never copy real `babysit usage` numbers into this public repo.

Promised whatever is picked: see "What I will build" on the page.

## Findings for the build
- Codex and OpenCode on one login publish the same limits twice. Antigravity publishes two pairs with the same names, so `limit.name` is also a duplicate React key in `Overview.jsx`.
- Bar colors differ today: Settings uses `load_level` (50/70), the sidebar `usage_tone` (80/100).
- `disk_health.js` already measures clones and Docker's cache, but only while a `babysit watch` runs.
- `babysit prune` knows what can go: `select_prune_candidates` (30 days unused), `plan_docker_prune`.
