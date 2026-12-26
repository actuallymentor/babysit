# Usage statistics panel (2026-12-23)

- Ask: activity by model, user, repo, with good charts
- Page (`--ask`): https://babysit.mylentor.life/?artifact=f39403de7307e7481cd4e84dcc4a4141 · read picks: `babysit artifact answers f39403de7307e7481cd4e84dcc4a4141`
- **Page source is not in this repo on purpose**: it holds real usage totals and the repo is public. Never commit them
- Decisions and ★: `charts` (multi) ★ daily, ranking, flow, hours · `place` ★ page · `user` ★ account · `measure` ★ written (output tokens)

## Data findings
- Cache reads are ~96% of all tokens: a total-token chart mostly shows conversation length
- Repo cannot come from a transcript: container cwd is `/workspace` (~88% of calls). Join via the archive index `<root>/sessions/<babysit_id>.json` (`workspace`, `claude_account`, `account_switches`, native id)
- Claude repeats usage on streamed records: keep the last per message id. Codex usage is cumulative
- Raw session ids overcount threads (one day had ~7,000): do not chart them as threads

## Owner's picks (2026-12-23)
- Charts: daily, hours, ranking · own page · **named people** · written tokens. Added later: recent threads with who started them

## Decisions (shipped 2.66.0)
- "User" = thread owner of the multi-user web (2.62). An own named-people build was dropped when main turned out to have it (2.60-2.65 landed while this was built)
- Colleague view is filtered on the server: rows AND name tables, `recent_threads` too
- Real archive check: index within 0.03% of an independent count over the same closed period; first pass ~35-70 s, later passes ~2.5 s
- A large share of written tokens comes from nested `claude -p`; linked through `babysit-launches.jsonl` (SessionStart hook) from 2.66.0, unlinked before
- Never commit real usage numbers: public repo
- New host documents with other people's data get their OWN file, never a new field in `fleet`: an older web server spreads fleet and filters only fields it knows
- Codex 0.17x forks (checked live 2026-12-23): no token counts copied, records restamped, cumulative total goes on from the parent: a fork's first count must use `last_token_usage`
- OpenCode `--fork` (checked live 2026-12-23) copies messages under new ids with the same created/completed times: dedupe on the times
- Reply ids are deduplicated per person, never across people (council round 3): one person's file must not change another's count
- SQLite sources: a reply can sit in `-wal` while the `.db` keeps its size and mtime, so change detection covers the sidecars
- Known limits: days are cut on whole UTC hours, so half-hour time zones are up to 30 min off; one single file slower than the 5 min kill would never finish
- Council on the build: 6.3 → 7.2 → 6.9 → 7.3 (4 rounds, the maximum); no leak found from round 2 on

## API cost estimate (2.67.0, 2026-12-23)
- Prices: fetched daily since 2.74.0 (below); `src/usage_stats/prices.js` is only the fallback. No index rebuild needed: prices apply on the way out
- Input means different things: Codex `input_tokens` includes cached, Antigravity's excludes it (checked on 6,378 real replies), Claude lists input, reads and writes apart
- Checked: Claude cost on real transcripts equals an independent calculation to the cent, per model
- Index VERSION 1 → 2 migrates in place (columns added, files read again): dropping it would lose sandbox work already moved to a remote archive. Do the same next time
- Council on the cost estimate: 7.3 → 7.4 → 7.4 → 7.3 (4 rounds, the maximum); no leak found. OpenCode multi-step undercount was claimed, unverified: no OpenCode data on chonki

## Live prices (2.74.0, 2026-12-25)
- Ask (voice): prices fetched live, tokens from local usage, nothing on the page updated by hand
- models.dev matched the hand-written list on every shared model, long-prompt tiers included. It lacks `claude-sonnet-4-5` and lists `gemini-3.1-pro` only as `-preview`
- Only model makers' own entries count: the catalog also holds ~200 resellers with other or zero prices
- Chosen on purpose: a price change reprices all 90 days (no dated price history), and the cache-write and fast-mode factors stay constants
- A model gone from the catalog keeps its last price for good; a known tier list is lost if the catalog drops it. Accepted as rare
- Council: 6.5 → 6.7 → 7.3 (3 rounds). Stopped there: what was left was rare malformed data
- Existing flakes in `web/test/app.e2e.js`, seen on untouched main 2.72.0 in a container: "phone: / menu fits" (~1 in 10; the box loses focus right after typing) and "responsive: long names" (failed 3 of 3 alone)

## Refresh counts now (2.79.0, 2026-12-26)
- Asked (voice): refresh also recalculates the price; thousands show a decimal. Before, the button only reloaded the published document
- `$13K` looked frozen because live prices equal the built-in list (41 of 41 shared models) and the rounding hid the rest. The date on the page tells which list is in use
- New host kind `count_usage`, open to colleagues (they still see only their own numbers). The catalog is fetched at most once a minute
- A failed recount shows in the page's own notice: a toast covers the refresh button
- Known limits: when models.dev is down a refresh counts at the last prices, and only the date on the page tells; the page waits 2 min for the host. Axis ticks are exact, so they show `$10K`
- Council: 8.0 in one round (9/8/8/8/8/7)
- `web/test/app.e2e.js`: steps before the snooze one share a page and only pass in order; the snooze right-click step still flakes (1 in 4 here), rerun it
- Asked-for counts run at most once a minute, host-wide (`RECOUNT_MS`); within it the last fresh count is the answer. Any colleague may ask, so without it one could keep the host reading the archive.  A failed one throws to whoever asked, and does not start the minute.
