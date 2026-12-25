# Compact board cards (2026-12-25): built in 2.75.0 / web 0.100.0

- Ask: denser card for the board on phones and tablets, perhaps desktop. Resize, collapse or hide text; those are starting points, not limits.
- Page (`babysit artifact --ask`): https://babysit.mylentor.life/?artifact=44fea857ad843cb46f165e2972cdde4f
- Read answers: `babysit artifact answers 44fea857ad843cb46f165e2972cdde4f` → `{ picks: { card, group, frame, where }, comments, general }`
- Source: `artifacts/compact-board-cards/` (`board.css` + `board.js` = working mock of every option, checked against the real app within 2px on phones; reuse its CSS when building)
- Measured today: phone card 152px, 3-agent group 312px, 56 of 390px lost to page margin + panel

| Decision | ★ | Others |
| --- | --- | --- |
| `card` | `urgent`: Needs you 2 text lines, Working 1, Idle none | `two`, `line`, `tidy` |
| `group` | `slim`: one row per agent, 3 text lines for the one that asks | `fold`, `today` |
| `frame` (stacked boards) | `flat`: no panel, one-line heading | `edge`, `today` |
| `where` | `all` | `small` |

Build notes: narrow columns (sideways tablet, 246px cards) need the title on two lines, and one-line cards must drop repo + time below the title. `line` removes ⋯ on touch: ThreadCard only opens its menu on `contextmenu`, which iPhones never fire, so it needs ThreadRow's long-press.

Council, 3 rounds (avg 7.2, ~7.4, 7.3; plateau): cut a desktop setting (not asked) and a tablet side-by-side layout (saved little, cut titles). Known tradeoff left to the user: the repo pill shares the text line, because a line of its own costs 20px per card.
Not built: ⋯ tap area in the mock is 36×24, the build needs 44px. Keyboard focus and badge rows (owner, Ready to merge, Closing) are not in the mock.

## Picked and built (2026-12-25)
- User picked `line` · `slim` · `flat` · `all`, not the ★ `urgent`. Comment: "I want an expand chevron that shows the summary (which may have more lines visible than today)" → ⌄ on every card and group header.
- Unfolded state is per card and not remembered (reload folds it).
- Rare marks are icons on the line, words in the details. Title shrinks before the repo pill.

## Full titles (2026-12-25, 2.78.0)
- User: board titles must be readable in full, over more than one line. No clamp, no ellipsis; this replaces "title shrinks before the repo pill". Sidebar rows still truncate.
- A group's title is the first prompt's first line, cut by `group_title` (triage.js): 200 characters on the board, as thread titles are, 80 elsewhere. A queued launch without a name shows its prompt's first 80 (`queued_title`).
- ⋯ on a card: `bottom` centers it on a 2.75rem head and pins it to the last line of a taller one, so it covers the time, not the title. Known limit: a snoozed card without repo or badges has nothing under a long title to cover.
- Council: 3 rounds, about 7.5 / 7.7 / 7.7; its last shared finding (queued cards) was fixed after round 3 and not re-scored.

## Repo and time placement (2026-12-25): A `quiet` picked, built in 2.78.1 / web 0.103.1
- User: the 2.78.0 full-title change is "too messy". Cause: repo + time sit beside a short title, but below and to the right of a long one.
- Page: https://babysit.mylentor.life/?artifact=87e8886959c56e7ddd333a85b1f01ad4 → `babysit artifact answers 87e8886959c56e7ddd333a85b1f01ad4` → `{ picks: { card }, comment }`
- `card`: ★ `quiet` (A, dot + gray repo · time always under the title), `pill` (B, today's pill, same line), `column` (C, dot + time at the right), `bare` (D, title only, runner-up). All widths, group headers too.
- Build notes: with A/B a snoozed card in a narrow column shares the repo's line with its wake time. Repo and time baselines are 1px apart in the trial.
- Dropped: repo running on after the title (names break mid-line). Council, 2 rounds: page 7.3 → 8; reviewers split on A or D, several like A without the dot (the page invites that as a comment).
- Built: `RepoPill quiet`; thread, group and queued cards. ⋯ always sits on the last line. Snoozed in a column: 9.25rem is kept free for the longest wake label ("Tomorrow 11:53 PM"), so a long repo name is cut there.
- Repo is public: screenshots with the user's thread titles stay out of it.
