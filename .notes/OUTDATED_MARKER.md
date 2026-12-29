# Marker for threads on an old Babysit version (2026-12-29): options page out, nothing built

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
- `row.old_helpers` (triage.js) already says it, but as "different": a thread newer than the server (rollback) must not be marked, so compare the numbers.
- "Outdated" is taken in the thread header (side chat's report): the words here are "Old version".
- Council on the page, 1 round before the wording fixes: 7, 7.5, 7. All pick `any`; 2 of 3 `icon` (one `version`), 2 of 3 `restart` (one `info`). Not scored again.
