# UX fixes round (2026-12-22): built in 2.64.0

- Ask: bigger New thread modal + longer, condensed repo list; `/` skills dropdown in the thread composer; mobile overflow fixes
- Overflow part shipped in 2.63.1 (web 0.88.1). Rest built in 2.64.0 (web 0.89.0)
- Options page: `babysit artifact answers 5c8c473a9afb9684bd0678fb567480b5`; source `artifacts/ux-fixes-options/`. Payload `{ picks: { <id>: { pick, comment } } }`
- Decision ids and recs: modal=wide (54rem), repos=line, slash=list, contents=skills, header=two (Terminal + menu), settings=grid
- Promised on the page: list every repo (recents first), 44px rows on touch, a pick fills the text and never sends, skills come from the thread's own agent incl. repo skills, call syntax per agent (verify Codex `$name`, OpenCode, agy while building)
- **User's picks**: modal=wide, repos=line, slash=list, contents=skills, header=**rows** (title on its own line, against the rec), settings=grid
- Skill call syntax, run live on all four agents 2026-12-22: Claude `/name`, Antigravity `/name`, Codex `$name`, OpenCode `@name` (a trailing space closes their own autocomplete, so Enter submits)
- Menu opens by typing only: recalled or restored text starting with `/` never opens it
- Council: R1 avg 5.3, R2 avg 6.3 (max rounds). Declined: a built-in command list for Enter (`/review` + a `review-pr` skill fills it, Esc sends as typed), reading a thread's clone instead of the source repo, `role=combobox`, moving the scan off the loop, rewriting a hand-typed `/skill` for Codex/OpenCode
- Known gap: `--host` Claude threads are assumed to have `~/.agents/skills`; true only when `~/.claude/skills` links there
