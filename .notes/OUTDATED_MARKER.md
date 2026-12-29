# Marker for threads on an old Babysit version (2026-12-29): `icon` · `any` · `restart` picked (all ★, no comments), built in 2.86.0 / web 0.111.0

- Ask (voice): a little marker on threads and on the board for threads that run an outdated Babysit. Visual options first, then build it.
- Page: https://babysit.mylentor.life/?artifact=9d5aebd848b3b1084d824d23ade013a2 → `babysit artifact answers 9d5aebd848b3b1084d824d23ade013a2` → `{ picks: { mark, when, tap }, comments, general }`
- Source: `artifacts/outdated-marker/` (`look.js` draws every option on the frozen app); `artifacts/outdated-marker-snapshot.mjs` refreezes it (8 s, needs a web build).

| Decision | ★ | Others |
| --- | --- | --- |
| `mark` | `icon` (arrow in a circle) | `version` (v2.82), `dot` (corner of the logo), `word` ("Old version") |
| `when` | `any` older version | `three` (3+ minor versions behind) |
| `tap` (open thread only) | `restart` (today's Restart window) | `info` (explains only) |

Promised whatever is picked: board, thread list and open thread; each group member its own; phones show it in the header after a tap on the name; never restarts by itself; closed threads none; Settings and Thread info say "Old version" too.

## For the build
- `row.old_version` = `{ runs, host }` or null, from `modules/versions.js`; drawn only by `atoms/OldVersion.jsx`. A thread newer than its host (rollback) or without a version is never marked.
- "Outdated" is taken in the thread header (side chat's report): the words here are "Old version".
- Council on the page, 1 round before the wording fixes: 7, 7.5, 7. All pick `any`; 2 of 3 `icon` (one `version`), 2 of 3 `restart` (one `info`). Not scored again.
- Council on the build, 1 round: 8, 7, 8.5. Fixed: heard twice in groups, loose version parsing, a click that restarted at once on hosts without the Restart window. Accepted: sandbox threads get the marker too (the Restart window says they cannot restart and offers a new thread).
