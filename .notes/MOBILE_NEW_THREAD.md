# New thread on phones: calmer message box (2026-12-24): built in 2.72.0

- Ask: on mobile the agent pills and saved prompt pill crowd the spot where you type and record. Desktop is fine: phones only
- Page: `babysit artifact answers 383ab21d1133dbb7b9a26182b70ca795`; source `artifacts/mobile-new-thread/`. Payload `{ picks: { layout, switches: { pick, comment } } }`
- Decisions and recs: layout=`top` (agent beside the repo; others `line`, `below`, `full`), switches=`fold` (others `swipe`, `keep`; moot when layout=`full`)
- Promised on the page: recorder replaces the button line, a finished clip takes the mic's place, ⚡ opens the prompt list (last used becomes two taps), several agents + model/effort per agent stay possible, "Claude +1" for a second agent
- Measured at 360px: message box 198px, 236 while recording, 274 with a clip and two agents; every option but `full` keeps it at 160
- Known cause: the "one line" browser test in `web/test/voice.e2e.js` runs without a saved prompt; with one, the bar wraps

## Picked and built (2.72.0 / web 0.97.0, branch feat/mobile-new-thread)
- **Picks**: layout=`top`, switches=`swipe` (against the `fold` rec): phones only, New thread only (Restart and Fork keep wrapping chips)
- Differs from the mockup: the agent panel opens inside the sheet instead of floating (a float covered Launch and hid "Add an agent"), and one agent opens straight on its settings, so changing it stays two taps

## Phone sheets: taps that miss
- The sheet hangs from the bottom, so anything that changes its height between press and click moves the button away; the click then lands on the backdrop or a neighbour. Never fold, unfold or show a line on `pointerdown` or on a finger's focus; do it on the click
- Scripted `element.click()` hides this. Test with `page.touchscreen.tap` / `handle.tap()`

## Council and tests (PR #104)
- R1 avg 6.2 (Sol 6, Astra 6, Sonnet 6, Hydrogen 6, Neon 7), R2 avg 7.8 (7, 7, 9, 8, 8); R2's solid finds fixed after scoring, not re-scored
- Declined: Tab from the repo search stops at the agent (goes to the message, as before), panel stays open after picking an agent, ⚡ hidden beside a finished clip, naming which agent has the bad model id
- `Overlays` sits beside every Shell layout at one tree position: move it into a layout and a turned phone loses its open sheet
