# UX fixes round (2026-12-22): options stage

- Ask: bigger New thread modal + longer, condensed repo list; `/` skills dropdown in the thread composer; mobile overflow fixes
- Overflow part shipped in 2.63.1 (web 0.88.1). Rest waits for picks
- Options page: `babysit artifact answers 5c8c473a9afb9684bd0678fb567480b5`; source `artifacts/ux-fixes-options/`. Payload `{ picks: { <id>: { pick, comment } } }`
- Decision ids and recs: modal=wide (54rem), repos=line, slash=list, contents=skills, header=two (Terminal + menu), settings=grid
- Promised on the page: list every repo (recents first), 44px rows on touch, a pick fills the text and never sends, skills come from the thread's own agent incl. repo skills, call syntax per agent (verify Codex `$name`, OpenCode, agy while building)
- Host work for `/`: nothing publishes skills yet. Needs a dispatcher feed + a `host_features` gate so older hosts hide the menu
