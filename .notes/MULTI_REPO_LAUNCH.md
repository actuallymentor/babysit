# New thread in several repos (2.81.0 / web 0.106.0, 2026-12-26)

- Ask (voice): tap the repo line = that repo only; tap its icon = checkbox, several repos. Several agents = one stack per repo. Threads of different repos: no association, never grouped
- What is ticked is what launches, the preselected repo included (it shows ticked from the start)
- The host refuses a launch beyond 6 operations at once (`MAX_CHILDREN`), after the sheet has closed. So up to 6 go direct, more go through the launch queue as "right away", one entry per repo: the queue waits for room
- One repo only: editing a queued launch, Add an agent, presets, waiting for pull requests, the up-to-date line
- "When all threads are closed" with several repos: each waits for its own repo
- Added beyond the ask, needed to finish ticking: **Done** in the search field (on desktop the list covers the message box)
- Once a launch went to the queue, its retries stay there (`overflowed`): a direct retry of one without an answer could start it twice
- "Include other repos" is off with several repos: `all_closed` everywhere runs one entry at a time, so the repos would wait for each other
- Clone is decided per repo: a folder of repos among them never turns it off for the rest
- Known, older than this: editing a half-started queued group to another repo keeps its group id
- Known: a voice message's typed text counts once per repo towards the 8.5 KB cap; over it the recording stays in the sheet
