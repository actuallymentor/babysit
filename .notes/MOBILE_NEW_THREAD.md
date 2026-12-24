# New thread on phones: calmer message box (2026-12-24), options stage

- Ask: on mobile the agent pills and saved prompt pill crowd the spot where you type and record. Desktop is fine: phones only
- Page: `babysit artifact answers 383ab21d1133dbb7b9a26182b70ca795`; source `artifacts/mobile-new-thread/`. Payload `{ picks: { layout, switches: { pick, comment } } }`
- Decisions and recs: layout=`top` (agent beside the repo; others `line`, `below`, `full`), switches=`fold` (others `swipe`, `keep`; moot when layout=`full`)
- Promised on the page: recorder replaces the button line, a finished clip takes the mic's place, ⚡ opens the prompt list (last used becomes two taps), several agents + model/effort per agent stay possible, "Claude +1" for a second agent
- Measured at 360px: message box 198px, 236 while recording, 274 with a clip and two agents; every option but `full` keeps it at 160
- Known cause: the "one line" browser test in `web/test/voice.e2e.js` runs without a saved prompt; with one, the bar wraps
