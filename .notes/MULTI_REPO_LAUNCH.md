# New thread in several repos (2.81.0 / web 0.106.0, 2026-12-26)

- Ask (voice): tap the repo line = that repo only; tap its icon = checkbox, several repos. Several agents = one stack per repo. Threads of different repos: no association, never grouped
- What is ticked is what launches, the preselected repo included (it shows ticked from the start)
- Several repos always go through the launch queue as "right away", one entry per repo; one repo still launches directly. Why: a direct launch is refused once 6 operations run (`MAX_CHILDREN`) or a colleague's session cap is full, and the web only hears that after the sheet has closed. The queue waits for room, and a failed start keeps its row with a retry. Cost: a Queued row for a second or so instead of the instant Starting… row. Hosts without the queue: one repo only
- One repo only: editing a queued launch, Add an agent, presets, waiting for pull requests, the up-to-date line
- "When all threads are closed" with several repos: each waits for its own repo
- Added beyond the ask, needed to finish ticking: **Done** in the search field (on desktop the list covers the message box)
- After a partial failure the rest stays on the queue path; one without an answer keeps its request id, or it could start twice. Changing the message in between makes it a new request (known, as before)
- "Include other repos" is off with several repos: `all_closed` everywhere runs one entry at a time, so the repos would wait for each other
- Clone is decided per repo: a folder of repos among them never turns it off for the rest
- Known, older than this: editing a half-started queued group, or Add an agent, to another repo keeps the group id
- Known: a voice message's typed text counts once per repo towards the 8.5 KB cap; over it the recording stays in the sheet
- Known: one recording for several repos is shared; deleting it in one thread removes it from the others (as in a group)
- Council: R1 avg 6.0, R2 7.2, R3 7.3, R4 7.5 (last round; its small fixes went in after it, unreviewed); the always-queue rewrite came from R2
- Known: a voice launch refused for one of its repos does not name that repo; Retry sends only that one
