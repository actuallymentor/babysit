# Changelog

## 2.88.0 — 2026-12-31

Read and change every prompt Babysit brings along, see when subscriptions reset, and be back at once after a phone lock. `babysit prune` clears far more build cache. Web 0.113.0.

### Added
- Web: Settings › **Prompts** (admin) shows every text Babysit sends by itself: the opening prompt, what each switch adds, the nudges, and how threads are named and summarised. An (i) explains each one. Write your own version, or go back to the default for one or all. Start and switch texts reach new threads, nudges change once a thread restarts, the rest changes right away
- Web: a new install has `remindme` and `safeclose` in the prompt menu. A menu you already saved stays as it is; Settings › Prompts › **Add defaults** adds them
- Web: a bar above the board when a subscription's week resets within 24 hours with at least 25% left. **Start a thread** opens New thread with that subscription picked; × closes the bar until the next reset. One at a time, the earliest reset first; none for a paused subscription, while its 5-hour limit is (nearly) full, or when the numbers are over 15 minutes old
- Web: under each account ring, when its week resets. An hourglass marks the ones worth using up
- `prune: { build_cache_hours: 72 }` in `~/.babysitrc.yaml`: how long unused Docker build cache is kept. Only this global file counts, since every project on the host shares the cache. Anything but a positive whole number skips the Docker cleanup
- README: a size limit for the build cache in Docker's own settings

### Changed
- Web: unlocking the phone opens a new live connection right away, on fresh network connections, instead of waiting for the old one. Tries that hang are given up after a few seconds, no longer 20
- Web: short breaks no longer say "Offline". After a moment it says **Reconnecting…**, and **Offline** only after 6 seconds
- Web: messages that waited for the connection go out as soon as it is back
- Web: Settings › System shows CPU, memory, swap and disk as four rings, less than half as tall. Tap CPU or Memory for containers and the heaviest threads, Swap for its size, Disk for what fills it
- Web: the side chat starts with "Catch me up"
- Web: the Settings window is bigger on desktop
- `babysit prune` clears build cache unused for 72 hours, was 7 days. On one busy host that is 487 GB instead of 59 GB. "Can go" in the web's disk window follows
- Account limits are also read while no thread runs, every 10 minutes by the web dispatcher. A Claude login without a readable usage page costs one 1-token request per reading, as before
- Host request `prompt`; `GET /api/prompts`. Prompts saved in the web beat `~/.babysitrc.yaml`; a project's `babysit.yaml` still wins
- `/api/stream`: a `beat` event every 15 s (was a comment every 25 s), `beat_ms` in the snapshot, and `?tab=ID` to replace a page's previous stream

### Fixed
- Web: a connection that died without a word kept showing old data; now it is noticed within about 35 seconds while you read, and at once when you come back
- Prompts and messages over 16 KB are typed whole; tmux refused them before
- The clone and build cache sizes were only measured while `babysit watch` was open, so the web could show weeks-old numbers. The web service now measures them hourly too

## 2.87.0 — 2026-12-30

Add, order, pause and remove subscriptions for Claude, Codex and Antigravity in the web app. Web 0.112.0.

### Added
- Web: Settings › **Subscriptions** (admin) lists every subscription per agent. Drag them into your order, switch one off to pause it, or remove it. Colleagues keep the form for their own Claude logins
- Web: **Add** signs in from the browser: open the link, then type the shown code (Codex) or paste the code back (Claude, Antigravity). The agent's own CLI does it in a throwaway container, so the host needs no CLI and its own logins stay as they are
- Several Codex and Antigravity logins. New threads take one, the rest stay available; `--account NAME` and New thread's account picker choose by hand. Codex limits show per login

### Changed
- **With several Claude subscriptions, the top one is now used up first.** New threads, restarts and switches at a limit take the first in your order with at least 5% left; before, the one with most left. Until you set an order, this computer's login is on top
- A Codex or Antigravity thread stays on the login it started with, also when that is paused: another account may not be able to resume the conversation
- Host requests `subscription` and `signin`; fleet `subscriptions`

## 2.86.0 — 2026-12-29

Threads that run an old Babysit show it. Web 0.111.0.

### Added
- Web: a small arrow marks a thread that runs an older Babysit than its host: on board cards, on each agent of a group and in the thread list. Point at it for both versions. It goes away once the thread is restarted
- Web: in the open thread it says **Old version**; a click opens the Restart window. On a phone, tap the thread's name first

### Changed
- Web: Thread info and Settings › System say "Old version" with the same arrow, in place of "old helpers" and "old". A thread newer than its host is no longer called old

## 2.85.0 — 2026-12-29

A card you drag onto Idle stays there, and the board filters by repository. Web 0.110.0.

### Added
- Web: a funnel at the top of the board lists its repositories; tick the ones you want to see. The number on it is how many are ticked. While threads elsewhere need you, a line under Needs you says how many; a click on it shows everything again. Only the board is filtered, and each device remembers its own until you sign out

### Changed
- Web: a board card dropped on Idle stays in Idle, whatever its agent does. It used to come back after 24 hours. It leaves when you message the thread or answer its question, when you resume it after closing, or with **Take out of Idle** in its ⋯ menu. **Snooze…** in that menu still brings a thread back at a time you choose. Needs a 2.85.0 host; with an older one, cards cannot be dragged onto Idle
- `prefs` requests: a snooze takes `until: null` for no end (host feature `snooze_open`)

## 2.84.0 — 2026-12-28

Every board card shows its project's logo, a window shows what fills the disk, and account limits are rings. Web 0.109.0.

### Added
- Web: board cards show their project's own logo, a bit larger than the old icon, with the thread's state on its corner. A project without one shows its first letter in its color. A group has the logo in its heading
- An AI finds the logo among the images in the repository's git: once, with the running thread's own agent and login, and again only when that file is gone or, where there was none, when the images change. It gets the project's name, the image paths and sizes and the start of the README, and has no tools. Sandbox threads, and threads with agent options of their own such as a Codex profile, are never used. A redrawn logo shows up within the hour. `web: { logos: false }` in `~/.babysitrc.yaml` turns it off
- Web, admin: **Project logo…** in a card's or group's ⋯ menu changes it: **Not this image** (another is looked for), **Upload image…**, **Use the letter**, or **Find in repository**. Finding it again starts over, so an image rejected by mistake can come back. An uploaded image is kept by Babysit, never put in the repository
- Web, admin: Settings › Lists › **Project logos on the board** turns them off for everyone; no agent is asked then
- Web: click Disk to see what fills it. Folders are blocks by size and a tap zooms in: thread copies by thread name, Docker, projects, home and system. It says how much `babysit prune` would clear. Admin only; needs a 2.84.0 host
- `GET /api/disk-map`: the same as JSON

### Changed
- Web: all three board columns share one repository order, so a repository's cards form a block and the blocks come in the same order in each. Repositories in the most columns come first, and there is a little space between them. Needs you was ranked by urgency alone; it still is inside each repository
- Web: on board cards the agent's logo moved to the line under the title, before the project's name. The thread list keeps its state icons
- Web: account usage is one ring per account instead of a list. The outer ring is the week, the inner one 5 hours. Point at or tap a ring for exact numbers, reset times and credits
- Web: the sidebar's usage line and server button open one card with accounts and server together. Load, sizes and the heaviest threads are in Settings › System
- Web: usage in Settings turns amber above 80% and red at the limit, like the sidebar (was 50% and 70%)
- Web: Search and Artifacts left the thread header; both are in ⋯
- Web: on a computer, a thread's Close button asks in a dropdown right under it, buttons first, instead of a dialog in the middle of the screen. Phones keep the sheet at the bottom

### Fixed
- Web: a two-finger swipe on a Mac goes back in the browser with the pointer over the board, instead of bouncing the columns (broken since 2.77.0). Where the columns scroll sideways, the swipe goes back once they are at their start
- Web: agents on the same login (Codex and OpenCode) no longer show the same limits twice, and Antigravity's two pairs of limits with the same names are "pool 1" and "pool 2"

## 2.83.0 — 2026-12-27

Copy a table or quote from a reply with one tap. Web 0.108.0.

### Added
- Web: tables and quotes in an agent's reply have a copy icon beside them, in threads and the side chat. Documents, email and spreadsheets get them formatted, editors and terminals get the Markdown. A quote comes without its `>` signs, ready to send

### Changed
- Web: the check mark on a code block's Copy button goes away after two seconds, so you can see a second copy worked

## 2.82.0 — 2026-12-27

One color per repository instead of pictures. Web 0.107.0.

### Added
- Web: every repository has one color. Its board cards get a left edge and a light tint, its rows in the thread list an edge, and its name is written in it
- Web: point at a card or row with a mouse and the threads of other repositories fade, on the board and in the list
- Web: a thread has a thin line in its repository's color on top (was its agent's), and its folder's name in that color

### Changed
- Web: seven new repository colors, none that reads as a warning (orange and yellow are gone). Up to three repositories never get neighboring colors, and queued launches count too

### Removed
- Repository pictures, the AI that drew them, **New repo picture**, `GET /api/pictures/:id.svg` and the colored thread header. The host deletes the stored drawings when it starts; `web: { pictures: false }` in `~/.babysitrc.yaml` no longer does anything

## 2.81.1 — 2026-12-26

Bigger repository pictures on the board. Web 0.106.1.

### Changed
- Web: a repository's picture fills the left side of its board cards, edge to edge: 64px wide, was a 36px square. Groups and queued launches too. A card with a one-line title is 15px taller
- Web: only the state sits on the picture. The agent's logo moved to the line under the title, before the repo's name
- Web: a snoozed card with a picture has its wake time on a line of its own, so the repo's name shows in full
- Web: the details of an unfolded card with a picture use the card's full width

## 2.81.0 — 2026-12-26

Every repository gets a picture, New thread takes files and several repos at once, and cards show which agent runs. Web 0.106.0.

### Added
- Web: when a repository has its first running thread, an AI reads its README and draws it a small animated picture, once. On the board it is every card's profile picture, with the state as a badge on one corner and the agent's logo on the other; a group has one in its heading. It moves only while an agent works, and never with reduced motion
- Web: a thread's header shows its repository's picture, and the thread takes its colour. Warnings, errors and Finished keep theirs. On phones it is a small square beside the back arrow
- Any login can draw: the thread's own agent goes first, then Claude, Codex, Antigravity or OpenCode, whichever works on the host. Until one has, the board shows the state icon alone
- Web: ⋯ → Organise → New repo picture draws another one (admin)
- `web: { pictures: false }` in `~/.babysitrc.yaml` turns pictures off. The start of the README goes to the AI that draws, which has no tools: a hostile README can't make it read or change anything. A `--sandbox` thread never starts a drawing
- Web: New thread and Fork have a paperclip next to the message. Start several agents, in one repo or several, and each gets all the files
- Web: drop files on the message box, or paste them
- Web: files also go with queued messages, voice messages, answers to an agent's question, and messages that wake an archived thread. They used to go with Send only
- Web: a thread queued for later keeps its files until it starts, also past the "keep files" setting
- Web: New thread takes several repos. Tap a repo's icon in the list to tick it along with the others (⇧Enter by keyboard); a tap on the line still picks just that one. Each repo gets its own threads: several agents make one group per repo, and threads in different repos are not grouped
- Web: launches in several repos go through the launch queue, so any number starts as the host has room. Launching later and voice messages take several repos too. Needs a host with the launch queue (2.70+)
- Web: the status icon carries the agent's logo on its corner, on board cards and in the thread list, archived and closed threads included. Orange Claude, blue Codex, purple Antigravity, black OpenCode (near-white in the dark theme)
- Web API: `files` on `POST /api/host` for `launch`, `fork`, `queue_launch`, `queue`, `wake`, `ask` and `voice`; `GET /api/pictures/:id.svg`, `pictures` in `GET /api/fleet`, and the `repo_picture` request

### Changed
- Web: up to 20 files per message, was 4. They show as small tiles with a preview, on one line that swipes
- Web: the paperclip opens your device's files right away. The ▾ beside it lists files you sent before: tick several, then Done
- Threads already running need a restart for more than 4 files per message, or files with a queued or spoken message. Host runtime threads take no files in New thread, which says so
- Web: Close and Archive go from the thread's page to the board at once, without waiting for the host. If the host refuses, a message says why and the card is back to normal
- Web: a thread that closes some other way while you have it open (from a terminal, another device, by itself) goes to the board too, unless you are in the middle of a message (text, files or a recording). A restart or crash keeps you on the page. Needs the host on 2.81 too. Closed and archived threads you open yourself still show, to read, resume or wake
- Web: the thread header always shows Close, beside ⋯: on phones (the one-line header too) and in narrow windows, where it was only in ⋯. It still asks first
- Web: the pencil beside a thread's name is gone; rename from ⋯ › Organise › Rename
- Web: cards and thread rows have no colored edge on the left any more; it repeated the status icon
- Web: the line on top of an open thread and the agent circles in a group message use the agent colors above. OpenCode was green there, Codex a grayish blue. With a repository picture the line takes the picture's colour
- Web: a repository with a picture has that picture's colour everywhere its name is tinted

### Fixed
- Web: a queued launch that starts right away can be edited without picking a time first
- Web: a group's dot in the thread list is yellow, not gray, for an agent waiting on your answer to its question

## 2.80.0 — 2026-12-26

Send a saved prompt straight from the list, and New thread starts empty after a voice launch. Web 0.105.0.

### Added
- Web: every prompt in a thread's ⚡ list has a send button. One tap sends it and leaves your draft alone; tapping the prompt itself still loads it first, and the ⚡ pill keeps its own prompt. On an archived thread the button wakes and sends, on a closed one it queues. With a keyboard, → reaches it

### Changed
- Web: a saved prompt sent to an archived or closed thread says it is on its way, then confirms

### Fixed
- Web: New thread no longer shows the recording, or its text, of the thread you just launched by voice; that launch has its Starting… row. New thread still lists a recording that failed, waits for a connection or the speech model, or has no such row (queued for later, page reloaded)
- Web: a voice launch keeps its Starting… row while a long recording is transcribed; it went after 5 minutes

## 2.79.0 — 2026-12-26

See the images you send, and refresh the Usage page at current prices. Web 0.104.0.

### Added
- Web: images sent with a message show in the conversation, one or several, instead of their file paths. They show from the tap on Send. A tap on one shows it whole
- Web: images sent earlier show too, for as long as the host keeps the file (Settings › Files). After that, only the name is left
- Web: a recent image picked from the paperclip menu shows its picture in the message box
- Web API: `GET /api/images/:id`, for browser logins; colleagues get only what they sent themselves

### Changed
- Web: the Usage page's refresh button has the host count right away, at newly fetched prices. It used to reload the last count, up to 10 minutes old, at prices up to a day old. At most one such count a minute. Needs the host on 2.79 too
- Web: thousands on the Usage page keep a decimal: `$13.5K`, not `$14K`

## 2.78.1 — 2026-12-25

Calmer board cards. Web 0.103.1.

### Changed
- Web: on every board card the repo and time sit right under the title, however short it is. They no longer move between beside and below it. Groups and queued launches too
- Web: the repo on a board card is gray text with a dot in its color, so titles stand out
- Web: in narrow columns a snoozed card's wake time shares the repo's line, which makes the card one line shorter

## 2.78.0 — 2026-12-25

The web app is quick on a slow connection, and the board shows full titles. Web 0.103.0.

### Changed
- Web: opens at once with the threads from your last visit, while the server confirms who you are
- Web: a first visit loads only what the first screen needs. The rest of the app, its fonts and the offline copy follow
- Web: updates carry only what changed, over a compressed stream. An open thread no longer reloads whole for each new reply
- Web: a thread opens with its newest messages; **Show older entries** and search get the rest. Threads you opened before show at once
- Web: a sent message is in the conversation from the tap on, and New thread and Fork close right away. When the server refuses, the text or the sheet comes back as it was
- Web: a voice message that starts a thread shows its Starting… row while it is transcribed
- Web: a new name shows at once, and a thread you close or archive fades until it is gone
- Web: artifact pages travel compressed
- Web: the next message can be sent while the last one is still on its way; they arrive in order
- Web: the server keeps idle connections open for 75 seconds instead of 5, so a tap after a pause needs no new one
- Web: an interrupted live stream is tried again after 30 seconds, instead of polling until the next reload
- Web: board cards show their whole title, on as many lines as it needs, on every device. Where the repo and time no longer fit beside it, they go below. Short titles keep their one-line card. Groups and queued launches too; a group's title runs up to 200 characters there, it was 80
- Web: a card's ⋯ opens over the time, clear of the title

### Fixed
- Web: messages sent in quick succession reach the agent in the order you sent them
- Web: a message, launch or queued item that is refused after waiting for the connection gives its text back
- Web server: memory of closed connections is freed right away
- Web: a message still being sent when you log out, and unsent drafts, are not left in the browser for the next person
- Web: two open tabs no longer erase each other's queued messages
- Web: lists and threads the host removed leave the screen
- Web: a download cut off halfway is tried again, instead of counting as an empty list
- Web: messages queued when a login ends wait for the same person to sign in again
- Web: logging out clears the browser also when the server had already ended the login

### Added
- `npm run bench:slow --prefix web`: how long the web app takes at 50 KB/s, and what it sends

## 2.77.0 — 2026-12-25

Board columns keep a readable width. Web 0.102.0.

### Changed
- Web: board columns are at least 320px wide. Where three do not fit, on tablets and small laptops, the board scrolls sideways and its heading stays put
- Web: upright tablets show the three columns too. Phones, and windows under 768px, still stack them
- Web: cards in the narrowest columns keep the title on its own line, with the repo and time below it

## 2.76.0 — 2026-12-25

Update the whole host from the web, and `~/.agents` updates without an ssh key. Web 0.101.0.

### Added
- Web: Settings › System › **Update Babysit** runs `babysit update` on the host: Babysit, `~/.agents`, the Docker image, the web app and the agent CLIs. It shows each step as it goes, carries on after the web app restarts itself, and keeps what failed with the reason. The hourly background updates show there too. Admin only; running threads keep running
- `babysit update`: when `~/.agents` can't be pulled the way its remote is set up (no ssh key, port 22 blocked), GitHub repos are pulled over https with the host's token (`GH_TOKEN`, `GITHUB_TOKEN` or `gh`). The remote stays as you set it

### Changed
- `babysit update` says why `~/.agents` could not be pulled, instead of only that it failed
- `~/.agents` updates by clean fast-forward only. Shallow clones, linked worktrees and repos with LFS or git-crypt filters are no longer pulled; it says so (shallow: run `git fetch --unshallow` there once)

### Security
- `babysit update` no longer runs `git pull` in `~/.agents`. Agents can write that repo's git config and hooks, and the pull ran them on the host, with your environment

## 2.75.0 — 2026-12-25

A compact board: every thread is one line, and a chevron unfolds the rest. Web 0.100.0.

### Added
- Web: ⌄ on a board card unfolds it in place: state and agent in words, the open question, the summary (up to 12 lines, it was 2) and your note to self. On a group's card it unfolds what every agent says

### Changed
- Web: board cards are one line on every device: state icon, title, repo, time. A note, Ready to merge and Closes when safe are icons there. In narrow columns the repo and time sit below the title
- Web: a group's card has one row per agent; one that asks you something shows three lines
- Web: a queued launch on the board takes two lines where they fit, it was four; one that failed keeps its full error
- Web, touch: hold a board card for its menu, as in the thread list. Its ⋯ is gone there; groups keep theirs
- Web, phones and upright tablets: the board's columns lose their tinted panels, and "Board" shares a line with shorter counts ("7 need you · 14 live · 2 loops")

### Fixed
- Web, iPhone and iPad: holding a board card did nothing; it opens the menu now

## 2.74.0 — 2026-12-25

Clones start from an up-to-date branch again, queued messages no longer wait for background shells, and the Usage page keeps itself current. Web 0.99.0.

### Added
- Web: New thread says under the picked repo how its default branch (main, master, whatever the remote calls it) compares to the remote: up to date, how many commits behind, commits not pushed. **⟳** pulls. Only a clean fast-forward goes through; diverged history, uncommitted edits or untracked files in the way, or a merge in progress leave the repo as it was and say why. With another branch checked out, only the default branch moves and your files stay. Admin only, git repos only

### Changed
- Usage: the estimated API cost uses current list prices. The host fetches them once a day from [models.dev](https://models.dev) (a plain download: no usage, model names or account data are sent), so price changes and new models no longer wait for a Babysit release. A price change applies to all 90 days
- Usage: offline or models.dev down? The last known prices stay in use, it retries every hour, and the page shows the day its prices are from. Nothing is fetched while the transcript archive is off
- Usage: costs now cover xAI, DeepSeek, Moonshot, Z.ai, MiniMax, Meta, Xiaomi, Mistral and Alibaba models too, at their maker's own price
- Web: an open Usage page updates every 5 minutes and when you come back to it

### Fixed
- Queue: a message or answer queued for the next idle never arrived while a background shell or subagent outlived the turn. A watcher waiting on you could hold your own answer forever. Messages from the web, `babysit queue`, answers and other threads now go out 5 seconds after the turn ends, background work or not. Loops, `on: idle` rules and `babysit.yaml` `idle` queue steps still wait for that work, and so do later `===` steps of a message
- Queue, Codex 0.180: messages queued for the next idle were never delivered, even with nothing running. Codex now draws lines around its input box and Babysit read the lower one as unsent text. A background terminal shows as waiting again too
- Clone: the update before cloning (2.59) silently did nothing for `git@github.com:…` repos on a host without an ssh key, so clones started from outdated history. The branch that is checked out is the one updated. A GitHub remote that refuses is now asked again over https with the host's GitHub login (`GH_TOKEN`, `GITHUB_TOKEN` or `gh auth login`). The token goes to github.com only and never into a command line
- Clone: a branch pushed without `-u` is updated from origin's branch of the same name instead of being skipped without a word
- Clone: files that were only touched (new timestamp, same contents) no longer block that update; a refusal names the file with uncommitted edits

### Notes
- Running sessions need `babysit restart` for the queue fixes; until then use **Send now** on the queued item
- After an Escape, and on Antigravity (which reports a turn's end only once its tasks finish), a message goes out once the screen has been still for 2 minutes; a running subagent's timer keeps it moving, so there it waits for the subagent. Agents that report no turns at all still wait for the background work

## 2.73.0 — 2026-12-25

The Artifacts list opens pages in a new tab, like the card in the thread. Web 0.98.0.

### Changed
- Web: **Open** in a thread's Artifacts list opens a new tab; the **Open here** icon opens the in-app viewer. Pages that want answers can be submitted from either

## 2.72.0 — 2026-12-25

Calmer phones: threads open with a one-line header, and New thread keeps to one line per thing. Launch later says what it waits for. Web 0.97.0.

### Changed
- Web: ▾ beside **Launch** reads "When all threads are closed" instead of "When no threads are running", and a launch queued on every repo reads "When all closed in every repo" instead of "When all repos are quiet". Idle threads always counted as open; what it waits for is unchanged
- Web, phones: a thread's header is one line (back, name, state, ⋯) from the start, also at the top of the thread. Tap the name for the full header; tap the name again, the conversation or the message box to close it. A chevron beside the name shows it opens. Your note to self is in the full header
- Web, phones: the agent sits beside the repo in New thread, so the message box keeps one line: ⚡ saved prompts and the microphone. Recording takes that line over and a finished clip takes the microphone's place; the box no longer grows
- Web, phones: several agents show as `Claude +1`. Tap for each one's model and effort, to add one or to drop one
- Web, phones: ⚡ opens the list of saved prompts (it had the last used one beside it)
- Web, phones: YOLO, Clone, Loop, Docker, Devices and mounts stay on one line that swipes sideways

### Fixed
- Web, phones: the full header's icons sit in one evenly spaced group; Rename floated alone in the middle. Back and ⋯ stay in place when the header opens, and a wrapped status no longer starts its line with a loose dot
- Web, phones: a tap on a switch could miss, because its hint line moved it away mid-tap
- Web, phones: tapping elsewhere in New thread with the repo list open could close the whole sheet
- Web: turning a phone, or resizing past the phone layout, no longer resets New thread, Settings or another app-wide dialog and what you typed in it

## 2.71.0 — 2026-12-24

Talk to your threads: record a voice message in the web app, your own server turns it into text. Web 0.96.0.

### Added
- Web: a microphone in the composer and in New thread. **Send** ends the recording and sends it in one tap; **Stop** puts it in the message box to listen to, add text or remove. Works with everything a typed message does: send, queue, at a time, wake, answer a note, launch now, later or as a group. Up to 10 minutes
- Web: a recording is saved on the device every second. A killed tab, a locked phone, another app or no network costs at most the last second: it is back in the message box when you return, and a sent one goes out by itself once you are online
- Web: recordings stay playable in the conversation for as long as the thread exists. Delete removes the sound; the text stays
- Speech to text on your own server with Whisper large-v3 (large-v3-turbo without a GPU), in a container without network. The admin's first tap on the microphone offers the one-time download (about 3 GB, plus 1 GB of tools)
- Agents that can hear get the recording too: Antigravity, and Codex with a model that takes audio (`gpt-6.3-astra`). Claude, OpenCode and other Codex models get the text
- Host requests `voice`, `voice_clip`, `voice_setup`; `GET /api/voice` and `GET /api/voice/:id` (audio, with ranges). Playing needs a login that can write; colleagues hear only their own

### Notes
- Needs a Linux host with an x86-64 processor. AMD and Intel GPUs are used; without one a message takes a bit longer than it lasts to transcribe
- Codex sessions from before 2.71 get the text until restarted, `--host` sessions always do
- A message typed while a recording is still being transcribed arrives before it

## 2.70.0 — 2026-12-24

Queue a thread for later, and close one when it is safe to. Web 0.95.0.

### Added
- Web: ▾ beside **Launch** in New thread starts it later: when no threads are running in the repo, after the threads you pick (queued ones too), after pull requests are merged or closed, or at a date or time
- Web: a **Queued** section in the sidebar, and dashed cards at the end of Idle on the board, say what each one waits for. Click to edit; ⋯ launches it now or removes it
- Web: a queued thread that could not start shows under Needs you with the reason
- Web: Close offers **Cancel · When safe · Close now**, for one thread, a selection or a whole group. "When safe" lets the agent finish: the thread closes itself once the safe-to-close check is green. Until then it wears a "Closes when safe" badge, and Close offers **Keep open**. Follow-up messages keep the mark; a restart or resume drops it. Loops and sandboxes never read as safe, so they stay open. Sessions started before 2.70 need a restart to offer it
- Dispatcher: `close_when_safe` host request. Right before closing it re-reads git, the queue, open asks and messages still on their way; any doubt leaves the thread open and it looks again five minutes later. The thread's history says when it closed itself, or why that failed

### Changed
- A thread that a restart closed and that did not come back is listed under Recover, with Resume

### Fixed
- Web: board columns with more cards than fit keep their heading
- Web: a message, key press or image sent from the web clears the safe-to-close verdict before it is typed, not a moment after
- A message for a thread that is closing no longer reads as sent and is then cut off: the web refuses it with the reason, and queued messages and answers stay queued for when you resume
- Web: two host changes in quick succession could leave the page on the older one until the next change

### Notes
- Idle threads count as running: they have to be closed. Loops don't count for "no threads are running"
- A crashed thread holds the queue until you recover or dismiss it. Anything the host cannot check, GitHub included, also waits
- Pull requests are read with the host's GitHub login (`gh auth login`)
- The queue lives on the host: it runs with the browser closed and survives a restart of the dispatcher

## 2.69.0 — 2026-12-24

Attach any file to a thread, phone threads have room to read and type, and the app fits tablets and larger text. Web 0.94.0.

### Added
- Web: the composer attaches any file type, not only images (up to 4 per message, 100 MB each by default). The agent gets `[Attached file: /tmp/babysit-attachments/<hash>/report.pdf (2.1 MB)]` with the original name, reduced to safe characters. Sessions running an older monitor take images up to 5 MB until restarted; `--host` sessions still take none
- Web: uploaded files are stored once on the host (`~/.babysit/files`, named by sha256). The paperclip lists recent ones, and picking a file any thread already got skips the upload. No session can see the store: a thread gets copies of only the files sent to it
- Web: with colleagues, each person sees and reuses only files they sent themselves; the bytes are still stored once
- Web: Settings › Files (admin only): largest file (1–1024 MB), days to keep unused files (default 30) and total storage (default 5 GB, least recently used go first)
- `GET /api/files`: stored files (name, size, sha256)
- `POST /api/uploads/:id/discard`: free an upload that won't be sent (the composer calls it when you remove a file)

### Changed
- `POST /api/uploads` takes any file as a raw body and streams it to disk; type is detected from the bytes, so `Content-Type` no longer matters. A reverse proxy with a lower body limit still applies
- Web: while files are copied into a session, later messages wait behind them in order; keys, freeze and queue edits go through at once
- Web: restarting or moving account is refused while files are being attached unless forced, and freezing refuses messages still waiting behind a copy
- Web: a message delayed by a copy waits while the agent has a question open, so its Enter never answers it
- Web, phones: a thread's header shrinks to one line (back, name, state, ⋯) once you scroll or type. Tap the name for the full header; it also returns at the top of the thread. The text you are reading doesn't move when it shrinks
- Web, phones: the message box rests as one row: saved prompts, message, queue, Send. Tap it to type; the tools then sit on one row under the text
- Web, phones: a button in the open box fills the screen for long messages, and the same button or Esc shrinks it again
- Web, phones: cards in a thread run to both screen edges, so lines are about 10% longer
- Web, phones: picking a saved prompt puts it in the message box, below anything typed, and opens the box to show it. Nothing goes out until you press Send

### Fixed
- Web: queueing, waking or answering with files attached sent the text without them. The composer now says files only go with Send. Resending a failed message asks for its files again
- Web: sidebar rows, headings and tools no longer run past the sidebar and over the page. 2.63.1 fixed the list, but the sidebar around it could still grow with a long account or thread name
- Web: the app no longer scrolls past its own end into empty space
- Web, tablet: Recent threads and the ranking on the Usage page fit beside the sidebar; the API page fits too
- Web, tablet: a thread's title keeps its room. Search, Artifacts and Close are in ⋯ when the header is narrow, and Resume and Recover in the sidebar show as icons
- Web: a section's view options open fully inside the sidebar
- Web, tablet: reply titles keep their width, with length and time below them. A colleague's long name is cut before a thread's title is
- Web: the open queue, the Settings menu in landscape and the ⋯ menus fit small screens with larger text
- Web: jumping to new replies moves only the conversation, not the header around it
- Web: the Board stacks its columns when it is itself too narrow, so larger text or an open sidebar no longer squeezes three columns
- Web, larger text (up to 150%): Send can always be reached, the sidebar stays under 40% of the window with its tools on their own line, and names keep their space before bars and icons do
- Web: on an iPhone the thread's header no longer slides off the screen while the keyboard is up
- Web: a menu opened from a button near the left edge stays on the screen
- Web: on an iPhone, error messages and menus show above the keyboard instead of off the screen

## 2.68.0 — 2026-12-24

Phones open on the full board; swiping is gone. Web 0.93.0.

### Changed
- Web: the Board on phones shows the same threads as the desktop board, as stacked columns (Needs you · Working · Idle) in one scrolling page. It replaces the one-card-at-a-time swipe deck

### Removed
- Web: swipe gestures, both on the phone Board and on Threads rows (right = mark read, left = archive). Mark read and Archive are in the thread menu: ⋯ on a card, long-press on a row

### Fixed
- Web: phone pages open at their top; Board and Threads used to inherit each other's scroll position
- Web: lifting your finger after a long-press on a row or card no longer presses the menu item that opened under it, and rows ask iOS not to open its link preview over the menu

## 2.67.0 — 2026-12-23

What your agents' work would cost at API prices, on the Usage page. Web 0.92.0.

### Added
- Web: **Estimated API cost** on the Usage page, beside the tokens. **API cost** in the header switches all three charts from tokens to dollars, by model, repo or user
- The estimate counts everything sent and written: fresh input, cache reads, cache writes (5 minutes and 1 hour), long-prompt prices and Claude's fast mode, at the list prices of Anthropic, OpenAI and Google
- A model without a known price is named on the page and left out, never counted as free

### Notes
- It is an estimate, not a bill: subscriptions cost what they cost. Today's prices apply to the whole range. Web search fees, regional surcharges and OpenAI's fast tiers are not in it
- The host reads the archive once more after the update, which can take a few minutes; until then the page says it is still counting. Work counted before whose transcript is gone since is priced for its output only. Going back to 2.66 afterwards makes it count from scratch

## 2.66.0 — 2026-12-23

A Usage page with who, what and where, plus the newest threads and who started them. Web 0.91.0.

### Added
- Web: **Usage** page (chart icon beside Settings): tokens your agents wrote per day, by hour of the week, and ranked with a 30-day trend, split by model, repo or user over 7, 30 or 90 days
- Web: **Recent threads** on the same page: the newest 30, live or closed, with who started each
- Usage counts for the owner of the thread. The admin sees everyone; colleagues see only their own usage and threads
- Host: the dispatcher counts from the transcript archive every 10 minutes at low priority (Claude, Codex, OpenCode, Antigravity). A reply copied into a fork counts once. The first count of a large archive can take a few minutes

### Notes
- `claude -p` runs started inside a session count for that session's repo from this version on; earlier ones show as **Unlinked** under Repo. Another agent's CLI run inside a session is not archived, so it is not counted
- With `transcript_archive` off there is nothing to count; the page says so
- A colleague's `--sandbox` work from before this version counts for the admin when its session record is gone: the archive did not note the owner yet
- With a remote archive, sandbox work that had already moved there (after 7 days) is not in the first count; work counted once stays counted
- `--host` sessions archive only their own conversation and its subagents, so `claude -p` runs inside them are not counted

## 2.65.1 — 2026-12-23

Picking a saved prompt no longer sends it. Web 0.90.1.

### Changed
- Web: in a thread, choosing a saved prompt from the ▾ puts it on the ⚡ button; pressing the button sends it. While the thread is open the button keeps your pick until you send it, even if another device picks a different one. Before, choosing one sent it right away

## 2.65.0 — 2026-12-23

Public links can sit behind a password. Web 0.90.0.

### Added
- Web: **Make public** has a Password switch (off by default, remembers your last choice). It suggests one like `maple-river-stone-42`, which you can edit; link and password are shown together once, with *Copy link + password*. Visitors get a small password page that says nothing about what is behind it, then see the page, site or file for 12 hours or until the link expires. Anyone logged in to Babysit skips it
- Web: *Set new password* / *Add password* on a live link, in its dialog and in Settings → Public links. The link stays the same; everyone who opened it before needs the new password
- `babysit share <n|id> --password` and `babysit share password <n|id>` do the same from the terminal
- Only a salted hash is stored, on the host. Wrong passwords are limited to 8 a minute per visitor and 30 a minute per link. Needs host and web on 2.65: an older companion answers a protected link with "not found", never with the page


## 2.64.2 — 2026-12-22

YOLO no longer depends on how Claude draws its permission dialogs.

### Fixed
- `--yolo` on Claude answers prompts for shell commands and file edits through Claude's `PermissionRequest` hook, subagents included, so a redesigned dialog no longer stops a session. The monitor log notes what it allowed, or which setting made it step aside
- The hook steps aside, and the dialog is read off the screen as before, when your Claude settings hold restricting permission rules (`deny`, `ask`, …), a sandbox, plugins or your own `PreToolUse`/`PermissionRequest` hooks, for any other tool, and on `--host --sandbox`/`--mudbox`. `yolo_approve_dangerous_commands: false` turns off both from the next launch
- Claude 2.1.353's side panel (edited files, diffs) hid dialogs, the composer and status from Babysit: YOLO stalled on a permission prompt. Babysit now reads only the conversation column
- The on-screen approver waits 4 s, so the hook goes first, and looks again right before pressing Enter

### Added
- `npm run test:claude-hook`: live check of the hook against the installed Claude

## 2.64.1 — 2026-12-22

Answer pages can be submitted from their own tab. Web 0.89.1.

### Fixed
- Web: an `--ask` page opened in its own tab had nowhere to send its answers. Open, New tab and the link `babysit artifact --ask` prints now open the viewer as a whole tab (`/artifact/<id>`), with Submit. The page stays in the same sandboxed frame, and only you can submit. Existing pages work unchanged; other artifacts still open raw. Older `/a/<id>/` links redirect there too, except on a plain-http origin, where browsers don't say how a page was opened
- Web, several people: an artifact you can't see now answers exactly like one that doesn't exist, also when its thread is closed, under a bad view key and when logged out. A copied view link no longer lets another logged-in person download the page's files

## 2.64.0 — 2026-12-22

Pick skills by typing `/`, a roomier New thread sheet, and a phone layout that shows everything. Web 0.89.0.

### Added
- Web: typing `/` in a thread's message box lists the skills its agent can run: yours plus the repo's, with descriptions. It filters as you type; ↑↓ and Enter/Tab or a tap pick, Esc closes. A pick fills in the call the way that agent expects (`/name` for Claude and Antigravity, `$name` for Codex, `@name` for OpenCode) and never sends. Other `/commands` still work by hand. Works in running threads once the host is on 2.64
- Host: the dispatcher publishes skill names and descriptions (`skills` feature), nothing else from the files. Colleagues see the skills in `~/.agents` and only the repos they may use; never your `~/.claude/skills`

### Changed
- Web: New thread and Fork are wider with a taller message box. The repo list shows every repo, one line each (name, path, last used), recent ones first
- Web, phone: the thread title has its own full-width line under the buttons, Settings shows all sections as an icon grid, and the repo list uses the space above the keyboard
- Web, Android: the page shrinks for the keyboard, so Send stays in view

## 2.63.1 — 2026-12-22

The thread list no longer runs off the screen on phones. Web 0.88.1.

### Fixed
- Web: a thread group with a long title (its first prompt, up to 80 characters) no longer widens the whole thread list, which cut off every row and scrolled sideways. The title now ends in "…". Also fixes the sidebar on tablets, on phones in landscape and with larger text, and the collapsed sidebar's flyouts
- Web: Board cards keep their full height on a phone in landscape instead of being squashed into slivers

## 2.63.0 — 2026-12-21

Set the Artificial Analysis key from Babysit Web, and colleagues get git identity defaults that a granted host value overrides.

### Added
- Babysit Web: Settings › **Babysit** (admin) sets or clears `ARTIFICIAL_ANALYSIS_API_KEY`. Write-only: the host stores it in `~/.babysit/settings.json` (0600, unknown entries kept, an unreadable file is never overwritten) and publishes only whether it is set (colleagues see nothing). It wins over `~/.babysitrc` and its exclusions on host commands and in every new session: Docker (a private upload the entrypoint installs 0600 for the agent user, never in a colleague's rc copy), `--host`, nested sessions, colleagues' included. Clearing it falls back to the rc. New admin-only host request kind `setting`; the pane updates with the receipt

### Changed
- Colleague git identity: `GIT_AUTHOR_NAME`/`GIT_COMMITTER_NAME` default to their Git name (else their name), `GIT_AUTHOR_EMAIL`/`GIT_COMMITTER_EMAIL` to their Git email. A host value now wins per variable when the admin grants that variable by name and the launch does not exclude it (unpicked chip, `--env-exclude`, `# default: false`; kept across resume, restart and fork) or isolate the host profile. The committer follows the resolved author unless its own host value passes. **Check existing grants**: a colleague whose rc grant already names a `GIT_*` variable now commits under the host's value. Ungranted host values still never reach them. Inside the container they stay ordinary env vars the colleague can override
- Missing benchmark key error now points at Settings › Babysit too

## 2.62.1 — 2026-12-21

Host Claude no longer refuses to start because a session left `/tmp/claude-1000` owned by root.

### Fixed
- Containers: Claude's temp dir moves to `/tmp/babysit-agent/claude-<uid>` (`CLAUDE_CODE_TMPDIR`). Its scratchpad used to share the host's `/tmp/claude-<uid>` path, so an agent with the Docker socket that bind-mounted a scratchpad path made the host daemon create `/tmp/claude-1000` as root, and every host `claude` then failed with "owned by uid 0, expected 1000". Applies to new and restarted sessions; restart running `--docker` sessions. To recover a host, check that `/tmp/claude-1000` is root-owned and holds only empty dirs (`sudo find /tmp/claude-1000 ! -type d` prints nothing), then remove it
- `--docker` sessions: the agent is told container paths such as `/tmp` and scratchpads do not exist on the host, so it mounts them through `/workspace`

## 2.62.0 — 2026-12-21

Babysit Web for several people: the admin keeps everything, trusted colleagues get their own key, only their own threads, and the powers you grant them.

### Added
- Colleagues: `babysit web user add|edit|list|invite|disable|enable` (every option asked, or flags + `--yes`) and an admin console (Settings › Account › Users) with invite links, grants, disable/enable, live sessions per person and recent activity
- Invite links: the invitee's browser makes their key, shows it once, sends only its hash; per-person login cookies (disabling or re-inviting one person signs out only them)
- Grants: folders (inside `web.roots`), device kinds, ports, `~/.babysitrc` variables one by one (deny by default), host env (your GitHub login), named mounts (read-only unless writable), logins (admin Claude accounts by name + agent logins), session cap. Host runtime, `--docker`, `--read-transcripts`, new projects, moving accounts are admin only. Every request is checked on the host, not just hidden in the app
- Colleague sessions: always a clone with `/original` and `~/.agents` read-only, no source pull, no GitHub token (unless granted host env: off blocks GH_TOKEN/GITHUB_TOKEN/GH_ENTERPRISE_TOKEN and the gh login even when the rc grant names them) or host agent settings, their own git identity and agent state volumes, only their granted logins; the agent is told it can push only if the repo's own `.env` holds a GitHub token
- Web: only your own threads, asks, artifacts, results and prefs (admin: all, with an **All users** toggle and owner pills); the New thread / Restart / Fork sheets offer only what you were granted
- Merge back: a colleague flags a clone **Ready to merge**; the admin's **Merge branch** fetches it into the source as `users/NAME/BRANCH` without touching the source's working tree
- Settings › Logins: paste a Claude `setup-token` for yourself (admin: also for the host)
- Disabling a colleague freezes their sessions, pauses their queues and wakes, and ends their web sessions

### Fixed
- Codex sessions that skip host preferences still get the shared `~/.agents/AGENTS.md` (seeded into `CODEX_HOME` instead of a nested bind Docker refused)

## 2.61.4 — 2026-12-21

Named commands from a project's `babysit.yaml` run inside the session container, as intended. Before this they ran on the host, where an agent that edited the file could run anything as you.

### Fixed
- `config.commands` from a project `babysit.yaml` or `--config` file run in the session's container (`docker exec` as `node` in `/workspace`), with the agent's environment (`~/.babysitrc` variables such as `$NOTIFY_URL`). Commands defined only in `~/.babysitrc.yaml` keep running on the host, from your home folder; a project file redefining one of those names runs its own version in the container. `--host` sessions run them in the session folder; `--host` sandbox/mudbox sessions refuse them (a host shell would escape the agent's sandbox)
- Named commands stop after 5 minutes, so a hung one no longer freezes rules and queue delivery. A failed command shows in the thread ("Command notify failed: exit 1" / "killed by SIGTERM" / "timed out"), not only in the monitor log
- Host-side git on agent-written repos (fork's parent read, clone) never runs a program the repo's own config names: `core.fsmonitor`, `core.pager`, `log.showSignature`, submodule descent, lazy fetches, and the repo's attribute drivers (`filter.*.clean/smudge/process`, `diff.*.textconv/command`) are switched off; fork's diff passes `--no-ext-diff`. Your own global filters (git-lfs, git-crypt) keep working

### Breaking
- A host-only command (`say`, `osascript`) in a project `babysit.yaml` or a `--config` preset now runs in the container and fails there. Move it to `~/.babysitrc.yaml`
- `~/.babysitrc.yaml` commands run from your home folder, not the project: use absolute paths there
## 2.61.3 — 2026-12-20

Named mounts protect the babysit binary itself, not its whole folder.

### Fixed
- Named mounts: a binary in a shared folder (`~/babysit`, `/opt/babysit`) no longer refuses every folder beside it. Folders that hold the binary, as run or where a symlink points, are still refused

### Changed
- Pull requests compile and run the Linux binary too, not only release builds. The smoke test no longer starts a background update, and checks that refusals exit non-zero with the right reason

## 2.61.2 — 2026-12-20

Release binaries report their version to the web; release builds are smoke-tested.

### Fixed
- Web: monitors started by a release binary now report their Babysit version (it was always blank, so the web could not tell an outdated monitor apart)
- `babysit update` from a release binary always downloads the new release, even on a host whose `/` is a git repository
- Named mounts: the folder a symlinked `babysit` binary really lives in is protected too

### Changed
- The release build runs the compiled Linux binary (`--version`, `mounts add/list/remove` and the refusals) before publishing

## 2.61.1 — 2026-12-20

Named mounts work in the released binaries.

### Fixed
- `babysit mounts add` and `--mounts` refused every folder in the compiled binaries (`source cannot hold Babysit's control files or a Docker socket (/)`): the check for Babysit's own code resolved to `/` inside the binary. The binary's own folder is still refused

## 2.61.0 — 2026-12-20

Named host mounts: offer host folders (e.g. a Samba share mounted on the host) to sessions by name. Web 0.86.0. The release binaries refused every folder: use 2.61.1 or later.

### Added
- `babysit mounts [list] | add NAME HOST_PATH [CONTAINER_PATH] [--read-only] | remove NAME`: definitions live as `mounts:` in `~/.babysitrc.yaml`, which no container sees; add/remove refuse inside a session, and a project `babysit.yaml` `mounts:` is ignored
- `--mounts NAMES` picks them per launch (default target `/mnt/NAME`); resume, restart, recovery and forks keep the names, dropping one that has vanished with a warning
- Web: one chip per mount in the New thread and Restart sheets (name, container path and read-only in the hint; host paths never leave the host)
- Safety: sources are stored as realpaths and re-checked at every start (and again right before `docker create`): a swapped-in symlink, an unmounted share (recorded `mountpoint`) or a source holding `~/.babysit`, `~/.babysitrc(.yaml)`, the web bridge or any known Docker socket is refused. Sources and targets may not overlap; targets stay out of `/workspace`, `/home` and system paths. Nested launches and workspaces holding Babysit's config get none
- Sources inside a writable session workspace, a writable named mount a session still holds, `~/.agents` or Babysit's own code are refused (swap race); remote daemons (`DOCKER_HOST` or Docker context) get none; `mounts add` and `list` apply the launch's checks
- `--mudbox` binds them read-only; moving into `--sandbox` (fork or restart) leaves them behind; removed names are forgotten by later starts; resume, recovery and forks ask again for mounts skipped while a share was down; a web restart checks picked mounts against the session's workspace before closing; live `resume --mounts` and `--config DIR/ --mounts` refuse
- Thread messages: a session may only message one whose folders (path + device/inode) it also binds, writable where the target's are. `--host` refuses `--mounts`

## 2.60.0 — 2026-12-18

Safe to close?: the thread header's Close icon shows whether closing would lose work. Web 0.85.0.

### Added
- Web: after two quiet minutes Babysit checks an idle thread and colors its header Close icon (and Close… in its ⋯ menu): green safe, amber unsure, pink would lose work, grey not checked yet or busy. The tooltip and the Close dialog list the reasons ("3 files not committed", "2 commits not pushed"); for a clone the dialog adds that Archive keeps it. Older monitors keep today's red icon
- The check: git in the clone, inside the session's container (never on the host against an agent-written repo; host clones run where the agent already does): uncommitted files, commits on any local ref (branches, tags, work-in-progress refs) that no remote has, stashes, a merge, rebase, cherry-pick or bisect in progress. Commits the clone started with never count, so your own unpushed source branches don't turn every clone pink. Messages still queued are lost work too, and queueing one clears a green verdict at once. Open asks, a loop, a stuck agent, files outside git, other worktrees, submodules, tracked files hidden from `git status` (assume-unchanged/skip-worktree), sandbox sessions, a check that fails and anything the probe could not read leave it amber, never green
- Only when all of that is clean, the side chat's model reads the thread's recent records and says whether something promised is unfinished (it can only turn green into amber). Its answer is cached until the records it read change; a failed call is retried at the next refresh, and after a fresh answer the files are read again before green shows. Facts are re-read every 5 minutes while idle; typing, a turn, a delivery or a freeze restart the two quiet minutes. Sessions in your own folder (no clone) keep their files on close, so only Babysit's own facts and the model count there

## 2.59.1 — 2026-12-17

Clones no longer fail when the source can't be updated, and the update never runs programs chosen by the repo's own git config.

### Fixed
- Clone: updating the source branch before cloning is best effort. Any failure (offline, no credentials, diverged history, local edits or untracked files in the way, a merge in progress, a busy lock) prints a warning and the clone starts from local history with your checkout unchanged. In 2.59.0 these aborted the clone, so a repo whose ssh key the host couldn't reach could not start clone sessions at all
- Clone: agents in a session's container can write the repo's `.git/config`, so the host-side update no longer trusts it:
  - the network fetch runs in a throwaway repository that reads only the host's git config (env, global, system), borrows the source's objects so only new ones download, and allows only https, http, ssh, git and file transports (no remote helpers)
  - ancestry is checked there first, so unrelated history never enters the source; the import is local-file only
  - the fast-forward is a compare-and-swap of the branch plus `read-tree`: no hooks, gc, signature checks (`gpg.program`) or merge config. Repos whose checkout could run a filter (LFS, git-crypt, any repo-defined driver, nested `.gitattributes` included), shallow and partial clones skip the update
  - a repo-local `core.sshCommand` (`ssh -i /workspace/.ssh_key`) contributes only its key paths, mapped from `/workspace` to the source; its program never runs. `core.fsmonitor` is off for every git call clone makes
- Clone: ssh runs with `BatchMode`, a 15 s connect timeout, keepalives and no connection master (appended to your own OpenSSH command too); https gives up on a stalled transfer after 15 s; the network fetch is capped at 30 s. A second clone of the same repo waits at most 15 s for the first one's update and copy, then clones without updating
- Clone: warnings name what failed (`Permission denied (publickey)`, `Host key verification failed`, the file in the way) instead of an ssh banner, with URL credentials and query strings masked

## 2.59.0 — 2026-12-17

New clones start from fresh history; repo pills in Solarized colors. Web 0.84.3.

### Added
- Clone: a new clone of a git repo root first fast-forwards the source's checked-out branch from its upstream, so the clone branch starts from current remote history. If that can't be done cleanly (diverged history, colliding local edits, a merge/rebase in progress, remote unreachable), the clone aborts and the source is untouched: the fetch goes to a private ref, `merge --ff-only --no-autostash --no-overwrite-ignore` runs without hooks (ignored local files like `.env` are never overwritten), and `origin/<branch>` moves only on success. Network git never prompts (SSH BatchMode, 15 s connect timeout). Skipped: no upstream, upstream is a local branch, detached/unborn HEAD, resumed clones, fork snapshots. Concurrent clones of one repo wait for each other's pull

### Changed
- Web: repo pills use the seven Solarized accent hues (magenta, orange, yellow, green, cyan, blue, violet) instead of nine hues around the wheel; tint strength unchanged. Nearly every repo gets a new color with this update. Two repos that hash to the same hue now land a few hues apart instead of next door; colors repeat past seven listed repos

## 2.58.2 — 2026-12-17

Council round 2 fixes. Web 0.84.2.

### Fixed
- Automatic updates: a legacy install outside `~/.local/bin` compares against its user-local copy's own version, so it no longer re-downloads and restarts the dispatcher every hour. A source checkout restarts the dispatcher only when `git pull` moved HEAD
- Automatic updates: taking over an abandoned update lock is atomic, so two updates can't both start. A manual `babysit update` counts for the hourly schedule. The dispatcher checks every 5 minutes (still at most one run an hour) and logs an update that ends badly
- New projects: a root anywhere inside a git work tree is refused, not only a repo root. The group marker is only read from a small regular file (never a link or a FIFO)
- Web: starting to name a new project clears the earlier pick, so Launch stays off until a new project or repo is picked. Option ids stay valid for roots with spaces

## 2.58.1 — 2026-12-17

Council fixes for 2.58.0. Web 0.84.1.

### Fixed
- Automatic updates: the dispatcher restarts only when new babysit code was installed. Before, a failed or offline update restarted it every hour. Automatic runs never downgrade a newer or dev build, and a migrated legacy install no longer re-downloads every hour
- Automatic updates: one `babysit update` at a time, manual or automatic (`~/.babysit/update.lock`). `babysit web serve` and `babysit auth check` (its oneshot timer could kill the update mid-install) no longer start updates; the dispatcher starts its own in a separate scope. The update log rolls over past 1 MiB
- Automatic updates reach existing installs: configs written before 2.58 stored `auto_update: false` as the old default, so v1 configs now read as on. Answer n to `babysit update --auto` to opt out (stored as config v2)
- New projects: a launch group's later agents, or a retry of the rest of the group, join the project the group made (a marker in its `.git`, which also survives dispatcher restarts). Any other request for that name gets "already exists"
- New projects: the root is re-checked right before use; a link left at the name is refused; a root that is itself a git repo is refused (no nested repos); cleanup after a failed `git init` only removes the folder made by that launch
- Web: while naming a new project, ⌘/Ctrl+Enter, ⌘/Ctrl+S and Tab never launch in or fall back to the previously picked repo; Shift+Tab and Escape leave naming mode cleanly
- Web: a taken project name says "already exists"; "No git repos match" sits above the create row; arrow keys never hide the highlighted repo under the pinned create row, and a fleet refresh no longer resets the arrowed highlight

## 2.58.0 — 2026-12-17

Create a new project from the New thread sheet, and automatic hourly updates. Web 0.84.0.

### Added
- Web: the repo list in New thread ends in a pinned **+ Create new project** row. Pick it, type a folder name (letters, digits, `.`, `-`, `_`; whatever you searched for carries over), then pick the launch root it goes under. Launch makes the folder, runs `git init` and starts the agent there; every agent of a multi-agent launch lands in the same new repo. Clone is hidden (nothing to clone yet). Needs a 2.58 dispatcher (`new_project` host feature)
- Dispatcher: a launch takes `project` + `root` instead of `repo_key`. The root must be one of the dispatcher's own web roots, the name a single plain folder name, and the folder must not exist yet; a failed `git init` removes the folder again

### Changed
- `babysit update` runs automatically, at most once an hour, on by default: any babysit command or the web dispatcher's hourly housekeeping starts it in the background (log: `~/.babysit/auto-update.log`). It refreshes agent CLIs, `~/.agents` and the image as well, not only new babysit releases. Installed binaries only (never source checkouts or agent containers); `babysit update --auto` → n turns it off
- `babysit update` restarts the web dispatcher only when it installed a new babysit binary

## 2.57.0 — 2026-12-17

Test muted patterns, share artifacts publicly from the terminal or the thread's artifact card, and much faster hot paths (50–99%) across the CLI, monitors, dispatcher and web. Web 0.83.0.

### Added
- Web: the artifact card in a thread has a share button (globe): Make public on a private artifact, the live link once shared. Same review dialog as the viewer
- `babysit share`: list artifacts with their public links; `babysit share <n|id> [--for 24h|7d|30d]` makes one public after showing its files (warns on secret-looking names) and asking y/N on a terminal, every time (no `--yes`); `babysit share revoke <n|id>` asks too, then takes the link down. The list ends with every live public link. Host only: refused inside managed sessions (and by the in-container helper), so agents cannot publish their own work
- Share and revoke events in thread journals say when they came from the terminal
- Web: Settings → Muted has a Test field: paste a reply or message to see which pattern matches it. The pattern you're typing is tried too, next to a saved match or a miss ("Matches idle; /x/ wouldn't"), but only while you could add it. A note explains what a match folds: a reply (with the loop prompt that started it) and your answered messages, never a loop's own prompt or another thread's message on its text

### Changed
- CLI cold startup: lazy-load subcommand handlers, fast-path `--version`/`mode`, replace shell `command -v` with pure-JS PATH lookup, and fast-path simple `~/.babysitrc` assignments (78–89% faster)
- Storage & journals: stat-cache `inspect_stored_sessions()` with 50 ms racy-mtime safety, cut redundant lock-directory `fsync` barriers (4→1), scan bounded `read_journal({ limit })` from the tail, skip dedupe scans on `source_id`-less `append_journal()`, and short-circuit/cache `poll_asks()` state scans (53–92% faster)
- Monitor, list & host dispatcher: replace per-tick SHA-256 idle hashing with string comparison, skip pre-capture `tmux has-session` on live captures, deduplicate `strip_ansi`/`shows_logout`, throttle unchanged idle `state/<id>.json` rewrites, skip `babysit list`'s 1 s wait when panes show explicit controls, guard `dispatcher` receipt rebuilds with `results_dirty`, and share `meta`/`queue` reads per `publisher` pass
- Launch, clone, prune & remote: chain `tmux` option commands in `create_session`/`mark_idle`/`set_session_model`, parallelize `handoff_to_monitor()` and `remote` / `docker prune` work, memoize batch `restart` lookups, and optimize `clone` tree audits, post-copy `.git` verification, and remote config reads
- Babysit Web server: add stat-cached `BridgeStore` + O(1) `session(id)` lookup (up to 99.9% faster), raw-equality caching in `AccessStore`/`ApiKeyStore` + HMAC key memoization, suppress `updated_at`-only SSE `sessions` frames, and add brotli/gzip + ETag/304 static asset caching and gzip level-4 + WeakMap-cached API JSON responses (72–98% smaller transfers)
- Babysit Web UI: fix `state.threads` unbounded refetch/memory leak with refcounted watchers + LRU cap, skip redundant `visibilitychange` polls when SSE is live, parallelize initial host-file loads with SSE, memoize `MarkdownMessage`/`Timeline`/`Composer`/`select_prefs` and unchanged `ThreadRow`s, switch `Shell`/`Settings`/`Overlays`/`UsageFooter`/`use_snooze_wake` to narrow selectors, make `Popover` menus lazy, cache `Intl.DateTimeFormat` singletons, and optimize `timeline_items`, `BubbleText`, `Palette`, `SidebarSearch`, and `use_draft` (72% lower SSE CPU)
- Make public and revoke share one implementation (`src/artifacts/share.js`) between Babysit Web and the CLI
- Web: Settings → Muted says that changes apply to messages already in your threads (they always did: adding or removing a pattern re-folds the open thread at once, now covered by an e2e test)

### Fixed
- Web: a plain pattern allows its own length + 64 characters, as on the host. A longer pattern in the list no longer stretches it (a heavily padded `idle` could fold on the web yet still mark the thread unread)

## 2.56.2 — 2026-12-16

### Fixed
- Web: repo pills are clearly colored (stronger tint and ink, light and dark) from nine hues spread around the wheel (only two blues)
- Web: repos on screen never share a pill color until there are more than nine of them

## 2.56.1 — 2026-12-16

### Fixed
- Antigravity: subagents or background tasks still running after the turn ends read `waiting`, not `idle` (`· N subagent(s)` / `· N task(s)` footer, `● Agent(…)` / `● […] running` panel rows)
- Antigravity: model readback works while subagents run (`· N subagent(s)` footer)
- Watchdog: check-in back-off works for Antigravity (bullet-less replies) and for Claude while subagents run (`● main` agent list below the composer no longer counts as the last reply)
- Watchdog: a check-in answered between two polls still counts (launch turn events), and agy answers count while background work keeps its turn open

## 2.56.0 — 2026-12-15

Readable card status. Web 0.82.0.

### Changed
- Web board cards (and group-card members): status is plain words beside a coloured icon, with a left-edge stripe in the sidebar's edge colors (was a tinted pill that was hard to read); resting cards (idle, frozen, snoozed) show only their border; group members get a 3px stripe; keyboard focus keeps the stripe. Thread header unchanged

## 2.55.0 — 2026-12-15

Repo pills on cards. Web 0.81.0.

### Added
- Web cards (board, group cards, inbox deck): the repo is a soft-tinted pill; one of 8 hues picked from the repo name, so a repo has the same color on every card and device (warm hues stay with status and notes)
- Web board: Working and Idle order their cards by repo name, one steady order for both (Needs you keeps its priority ranking)

## 2.54.0 — 2026-12-15

Drag board cards to Idle to snooze them. Web 0.80.0.

### Added
- Web board: drag a Needs you or Working card onto Idle to snooze it for 24 hours (Idle outlines and reads *drop to snooze 24h* while armed; toast says when it wakes). Group cards and hidden loops don't drag

## 2.53.3 — 2026-12-15

### Fixed
- Dialog footers keep bare-key hints (`n to add notes`) beside a real key hint, plus `ctrl+/` and `ctrl+x 1`
- A lone lowercase `esc to cancel` under Claude's composer border still counts as a dialog, not a free composer

## 2.53.2 — 2026-12-15

### Fixed
- Claude 2.1.341+ permission dialogs (`tab to amend · … · esc to cancel`) read as waiting for you, not `running`, so the watchdog stops nudging into them
- Footer key hints must start with a named or modified key (`1 to 5 minutes · esc to cancel` is not a dialog); also accept `ctrl++`, `ctrl+f1`, `tab/shift+tab`, `3 times`

## 2.53.1 — 2026-12-15

### Fixed
- YOLO answers Claude 2.1.346 dialogs whose footer reads `… · ctrl+x ctrl+k twice to stop background agents · esc to cancel` (the prompt stalled sessions; web question cards missed it too). Footer key hints now parse as a key-stroke grammar, so new chord hints need no code change

## 2.53.0 — 2026-12-15

Web 0.79.0.

### Changed
- Web: an artifact card's **Open** now opens the page in a new tab; the new **Open here** icon keeps the in-app viewer (use it to Submit `--ask` answers)

## 2.52.0 — 2026-12-15

Move a loop's next run to a time you pick; Snooze takes a typed time only. Web 0.78.0.

### Added
- Web: move a loop's next run. The queue badge (`next in 4m ▾`) and thread ⋯ → Organise → *Move next loop run…* open a typed time (`45m`, `14:00`, `tomorrow`, up to a week); *Usual wait* undoes it
- Loops: a moved run goes at that time, or the first settled idle after (never mid-turn), once; then the usual wait. Run now, new loop text or archiving clears it; a pause holds it; a move between `===` steps waits for the next cycle. Monitor refusals show as a toast
- Protocol: queue op `move_loop` (`at` ISO or null), repeat item `next_at`, monitor capability `loop_move`; session summaries carry `queue.repeat` and `queue.moved_to`

### Changed
- Web: a typed clock time (`14:00`) lapses if it passes before you submit, instead of rolling to tomorrow (Snooze and loop move)
- Web: Snooze has no presets. *Snooze…* opens the typed field (same one as the loop move); while snoozed, Snooze ▸ holds Unsnooze and Change time…

### Fixed
- Web: the server load popover no longer scrolls sideways and up/down at full size (its hover bridge added scroll room)
- Web: a badge's popover stays on-screen at phone width (its left edge is clamped)

## 2.51.2 — 2026-12-15

Web 0.77.1.

### Fixed
- YOLO never auto-answers an AskUserQuestion: since 2.51.1 a Claude 2.1.346 question whose first option was "Yes" could be accepted with Enter
- Claude 2.1.346 questions: the `Ask` tab bar and `Ask · X` header count only directly under the dialog's top border (a command or transcript line starting with `Ask` no longer cuts a permission card's context), never on OpenCode
- Only the exact `Submit answers` / `Cancel` pair reads as the Submit tab, however many answer rows sit above it
- Web answers: Enter is pressed after a short pause, never in the same burst as the arrow that moved focus; a lone multi-select's button reads "Submit"

## 2.51.1 — 2026-12-15

### Fixed
- Claude 2.1.346 questions: multi-select questions show as a card and hold back queued messages again (their footer `↑/↓ to navigate · space to toggle · esc to cancel` was not read as a dialog)
- Claude 2.1.346 questions: the new tab bar (`Ask  Database ✔   Color   Submit`) and lone-question header (`Ask · Color`) are read, so cards carry the full wrapped question and its tabs instead of only the question's last line with the tab bar as context
- Claude 2.1.346 questions: the Submit tab reads as "Review your answers", `Type something else` is marked free text, and a lone multi-select's continue button submits it (→ then Enter)

## 2.51.0 — 2026-12-14

Web 0.77.0.

### Added
- Host dispatcher publishes whole-host CPU, load average, RAM, swap and disk usage to `state/host/system.json` (served at `GET /api/system`, refreshed every 10 s)
- Web sidebar footer shows a single-line server load pill: quiet `OK` when calm, naming the tightest stressed metric (`CPU`, `RAM`, `Disk`, `Swp`) when warm/hot, with an upward hover popover for full details and click to `Settings → System`
- Collapsed sidebar rail shows three vertical micro-bars above Settings when the server is loaded; phone top bar adds a subtle dot on Settings only when loaded
- `Settings → System` displays whole-host CPU, memory/swap, and disk usage alongside container totals and account limits

## 2.50.2 — 2026-12-13

Web 0.76.2.

### Fixed
- Model pickers keep the default model as a pinnable row: `Codex default · gpt-6.3-astra` follows the default, `gpt-6.3-astra` pins it; a typed default slug is checked again
- Codex default respects the host `config.toml` active `profile`, and launches with "ignore host AGENTS.md" name Codex's own default
- Effort `(default)` level comes from the host (`fleet.defaults`), so web and host never disagree; the pill hides an explicit default level
- Typing a slug (`astra`) finds its pinnable row before the default row; a `config.toml` default missing from the catalog stays pinnable; Claude keeps `opus` named with "ignore host AGENTS.md" on

### Changed
- Fleet `default_models` (2.50.1) is now `defaults: { agent: { model, isolated_model, effort } }`

## 2.50.1 — 2026-12-13

Web 0.76.1.

### Fixed
- Web agent panel and Fork sheet name the default model instead of a bare "Codex default": `gpt-6.3-astra (default)` (Codex's priority-1 model or the host `config.toml` `model`; Claude `opus`), listed once at the top
- Web effort picker marks the default level (`medium (default)`) instead of a separate "Default" segment

### Added
- Host publishes each agent's default model in the fleet (`default_models`)

## 2.50.0 — 2026-12-12

Web 0.76.0.

### Changed
- Codex: no model pin; Codex picks its own newest default (`gpt-6.3-astra` today), or the `model` in `~/.codex/config.toml`. The old `gpt-6-astra` pin was the GPT-6.0 slug and skipped 6.2/6.3 Astra. Threads launched before 2.50 keep `gpt-6-astra` on restart/recover/fork
- Codex containers skip the new-model intro for every model in the host's Codex catalog cache
- Web thread header names the model the agent's footer shows when the launch had no model flag

### Added
- Web fork sheet: Codex model suggestions from the host's Codex catalog cache, in Codex's order (`fleet.models`)

## 2.49.3 — 2026-12-12

Web 0.75.3.

### Fixed
- Thread search: a reply hit lands in the reply even when it opens with the prompt's words; a long bubble opens before the landing measures it; link URLs in your messages are findable (they show verbatim)

## 2.49.2 — 2026-12-12

Web 0.75.2.

### Fixed
- Thread search: a landed card no longer pages out when new messages arrive; the match itself is centred (tall code blocks, long messages)
- Thread search: two prompts or events in one card land on the one picked, not the first; folded-line labels and Copy buttons no longer take the match
- Thread search: `__init__`, `**kwargs` and other text markdown would eat are findable; queries match across line breaks; `İ`-style text no longer breaks landing; thread messages match without their host header
- Thread search: picking a hit cancels a post-update scroll restore; a re-picked long bubble opens again; results stay visible above a phone keyboard

## 2.49.1 — 2026-12-12

Web 0.75.1.

### Fixed
- Thread search: hits on messages queued while a turn runs, and on messages in front of an older muted fold, land instead of doing nothing
- Thread search: a reply hit lands in the reply, not on the same word in the prompt; hits sort strictly newest first; "type more" shows only when results were cut; link URLs no longer match
- Thread search: a thread with history only on the host says search covers the loaded history

## 2.49.0 — 2026-12-12

Thread-wide search. Web 0.75.0.

### Added
- Web thread: search the whole thread from the header magnifier (phones: ⋯ → Search thread…). Hits list newest first with the match marked; picking one opens its card (paging back if needed), highlights every match and scrolls to the first

### Fixed
- Web thread menu (phones): ungrouped items no longer fold into a blank group once there are two of them

## 2.48.0 — 2026-12-12

Web 0.74.0.

### Changed
- Web: new app icon, a pram with a `>_` prompt on its side (favicon, home-screen and PWA icons)

## 2.47.2 — 2026-12-12

Web 0.73.2.

### Fixed
- Web New thread: an Effort tap right after typing a model no longer misses. The agent panel shows its model suggestions as a fixed list (no dropdown folding under your tap), keeps its size with no match, and tapping a suggestion doesn't raise the phone keyboard
- Web New thread: Escape in the agent panel always folds the panel, never the sheet

## 2.47.1 — 2026-12-12

Web 0.73.1.

### Fixed
- Web New thread on phones: the agent panel opens downward and keeps its model list inside, so the agent list, model box and every suggestion stay reachable (it overflowed past the sheet top)
- Web New thread: the agent panel scrolls into view as it opens or grows, is wide enough for all six effort levels, folds when focus moves out of it, and ↑/↓ walk only the agents

## 2.47.0 — 2026-12-12

Thread groups: one prompt in several agents, kept together. A calmer New thread. The "N new" pill counts down and goes away at the end. Web 0.73.0.

### Added
- Web: **thread groups**. New thread → **+ Agent** launches the same prompt in several agents (each with its own model and effort) as one group
- Web sidebar: a group is a header with its agents nested below; the whole group joins Needs you while any agent needs you
- Web board: a group is one card holding a small card per agent, in its most urgent agent's column
- Web: group ⋯ menu: Message all agents, Add an agent (same repo + prompt), Ungroup, Close whole group; a thread's ⋯ → Remove from group takes out just that one
- Host: launch takes `group`; new `group` request (join / leave) stored in thread meta, so groups survive restarts and closed threads keep theirs

### Changed
- Web New thread: model and effort live on each agent pill (searchable model list in its panel; they show on the pill only once changed); Devices is a ▾ list instead of a second chip row; smaller switch chips
- Web New thread, restart and fork: Mode moved under Advanced; a non-Regular mode shows as a chip and in the Advanced summary

### Fixed
- Web thread: the "N new" jump pill now goes away when you scroll to the end, even when the end was already on screen when the thread opened or the browser skips IntersectionObserver callbacks (iOS)
- Web thread: the pill starts at the new-card count and counts down as you scroll past them. It never goes back up; cards under the bottom fade or the iOS keyboard don't count as passed

## 2.46.0 — 2026-12-11

Sessions can read every Babysit transcript, local and remote archive, read-only (`--read-transcripts`, Advanced). Web 0.72.0.

### Added
- `--read-transcripts` (launch menu + web New thread/restart: Advanced): mounts the local transcript archive at `/transcripts/local` and the remote share (every host) at `/transcripts/remote`, read-only (`:ro`, kernel-enforced); remote only while bound and mounted; `BABYSIT_TRANSCRIPTS` + system prompt name the layout; sticky on resume/fork; refused with `--host`; nothing to mount refuses a fresh launch (resume warns)
- `--read-transcripts`: forks inherit it, terminal restart/fork menus keep it, live attach refuses adding it, threads without it can't message a session that has it; sandbox maps to the launcher's uid so 0700 archives are readable; web omits the key when off (older hosts)
- `--read-transcripts`: a restart newly adding it with nothing to mount refuses before closing the session

### Changed
- Remote archive also ships `host/` (other machines' host-runtime transcripts)

### Fixed
- Sandbox transcript copies stage outside the archive root, so credential files are never visible mid-copy; a failed or partial pass keeps the last good copy, reports failure and leaves the index alone

## 2.45.0 — 2026-12-11

New thread dialog picks model and effort, gets a bit more room, and tracks its saved prompt pill apart from running threads. `babysit model` opens with a per-provider overview; Antigravity status fixes. Web 0.71.0.

### Added
- `babysit model` now starts with a per-provider overview (`Logged in`, `Top` max-intelligence, `Workhorse` 2nd distinct family, `Cheap` lowest `$/point` excluding top/workhorse) computed across all rows of locally authenticated providers before the 35-row limit, followed by session models and the top-35 table; bare host `babysit model` includes the same overview
- `babysit model --benchmarks --json` now includes `overview: { top, workhorse, cheap }` alongside `logged_in` (invariant to `--sort` and `--limit`)
- Web New thread: select starting model (searchable suggestions per agent or any custom model id) and effort level alongside the chosen agent (`launch` host requests accept `model` and `effort`, gated on `launch_model`)

### Changed
- Web New thread (and Fork): roomier desktop dialog (`44rem` wide, `60rem` max height, taller message box) so model and effort sit comfortably on one row without cramping
- Web saved prompts: New thread tracks its own last-used prompt (`last_launch_prompt`, gated on `launch_prompt`) separately from running threads' composer (`last_prompt`)

### Fixed
- `safe_text` in benchmark sanitization now strips 7/8-bit ANSI escape sequences and Unicode BiDi overrides cleanly across cache ingestion and terminal formatting
- Antigravity: a stale braille line above an indented reply no longer locks an idle session as running; a wrapped `└ Tip` no longer hides the live spinner
- Antigravity: `/model` readback, the footer model name and `/model`/`/effort` confirmations work while background tasks run (`· N task(s) · /tasks` footer, task box rows)
- Antigravity: picker hints in old transcript text no longer block launch prompts

## 2.44.2 — 2026-12-11

### Fixed
- Claude 2.1.341+: YOLO auto-accepts bypass-immune dialogs again; the lowercase key-hint footer (`tab to amend · … · esc to cancel`) is recognised (#39)
- Claude 2.1.341+: queued messages and thread replies wait while a permission dialog is open, instead of reading the lowercase footer as no dialog (regression in 2.44.1)

## 2.44.1 — 2026-12-11

### Fixed
- Question detection: stop matching Antigravity's running-turn status bar (`esc to cancel`) and stale/cursor-less markdown numbered lists in transcripts as open questions or blocking dialogs; visible composers (empty or drafted) now also suppress question/dialog detection across agents
- Antigravity: a running turn with a queued message no longer reads as idle (agy 1.5.28+ swaps `esc to cancel` for `Press up to edit queued messages`); the queue footer or spinner row marks it running
- Antigravity: launch prompts and `babysit reset` no longer type into a turn that has a queued message
- Antigravity: a background task panel (agy 1.5.29) no longer hides the composer, so idle and drafts read correctly

## 2.44.0 — 2026-12-11

Notes save as you type; the thread's reading column is wider and resizable. Web 0.70.0.

### Added
- Web thread: drag either edge of the reading column to resize it (desktop; arrow keys nudge, double-click or the faint ↺ in the left gutter resets, dragging back near the default resets too). Remembered per browser. A narrow window never overwrites a wider saved width

### Changed
- Web note to self saves as you type: no Edit/Save/Cancel. Click the note's text (or the note icon, `n`, ⋯ → Add note) to type in place; a pause, leaving the field or thread, or hiding the tab saves it. An emptied note is only deleted once you leave the field (a window or tab switch never deletes). Escape / ⌘↵ just leave the field. Over the host's cap it stays open with the reason; a refused save keeps your text
- Web thread column a bit wider by default (52 → 54rem); replies fill their card instead of stopping at 65ch
- Web: offline writes toast "queued" once per kind, not per write

## 2.43.2 — 2026-12-11

`babysit artifact` prints full links; Claude threads with mixed background work no longer show idle. Web 0.69.2.

### Changed
- `babysit artifact` prints `Link: https://<your Babysit Web domain>/a/<id>/` instead of a bare path. Babysit Web writes its `BABYSIT_WEB_PUBLIC_ORIGIN` to `requests/origin.json` once it is listening and removes it when it stops; the host reads it from there. A host `BABYSIT_WEB_PUBLIC_ORIGIN` overrides it, and if that override is malformed links stay relative (never the companion's domain). Neither set → relative link. Needs the new Babysit Web image: run `babysit update` on the host

### Fixed
- Claude threads with a background shell plus a scheduled wakeup (Claude 2.1.34x footer `· 2 background tasks`) showed as idle instead of waiting. Running threads need `babysit restart`

## 2.43.1 — 2026-12-11

Council fixes for 2.43.0. Web 0.69.1.

### Changed
- Web: a muted message you sent no longer gets its own "1 muted message" line above an unmuted reply; it simply leaves that reply's card (muted lines still list your messages next to muted replies)

### Fixed
- Web: a muted message only takes its own queue delivery line with it (a proven match), never the loop's or another item's line
- Web: a muted line lists your messages above the replies they started, and dates itself by a message you can see
- Web: answering an ask with a muted text keeps the card's ask icon
- Web: messages from another thread never fold: muting is about what you send

## 2.43.0 — 2026-12-11

Muted patterns cover your own messages too. Web 0.69.0.

### Changed
- Web: Settings → Muted (was Muted replies) also mutes messages you send. An answered message matching a pattern folds into the muted line ("1 muted reply · 1 muted message"), its queue delivery line with it; open the line to read it. The agent's reply keeps its card unless it's muted too. Unanswered messages always show, so delivery status and Resend stay visible

## 2.42.4 — 2026-12-10

Model-council fixes for the 2.41 merge (artifacts, threads, new-thread sheet, web updates). Web 0.68.4.

### Fixed
- Web new-thread sheet: picking a workspace root no longer switches Clone off for good; a later repo (or preset) launches in a clone again
- Web new-thread sheet: opening it from an open ⋯ menu (`c`) puts focus in the repo search, so Enter keeps the repo instead of closing the sheet
- Web new-thread sheet: folding Advanced with a half-typed bad port drops it instead of holding Launch with nothing to fix; the footer names blocking reasons (over cap, ports) before the size heads-up
- Web new-thread sheet: a bad port no longer holds Launch under Host runtime (ports aren't sent there)
- Web Make public: the button is busy from the click, so a double-click can't publish twice (the second would revoke the first link)
- Web: working inside an open artifact page counts as activity; an update no longer reloads it as idle
- Web: an open artifact viewer comes back after an update reload; the Make public / Public link dialogs hold the update instead of closing; a viewer with saved, unsent answers still holds after its thread closes
- Web: submitting `--ask` answers ends the thread's snooze, as sending a message does
- Web: a message from another thread keeps its "From …" label (not shown as your bubble), also before a reply or above a muted one
- `babysit artifact answers`: the pending hint names `babysit artifact --status <id>`

## 2.42.3 — 2026-12-10

Elite-council fixes for 2.42.2. Web 0.68.3.

### Fixed
- Reverted 2.42.2's Docker initial-prompt parking: it also caught launches with a typed prompt whose agent was already busy (input blocked for the whole first turn, the prompt sent again later), and the parked text could outlive restarts and failed launches. Docker launches skip an initial prompt the agent never got ready for, as before 2.42.2. A Docker session started on 2.42.2 that still owes a parked prompt (input held): restart it
- Web Fork…: a clone thread can't fork as Mudbox (the fork would live in Babysit's clone store, outside the web roots, and could never be restarted or forked from the web); the sheet says so and the dispatcher refuses it
- Fork sheet's model placeholder says "Same as parent's launch": the parent's launch model is reused, not one switched to mid-session

### Known gaps
- A web fork's first message is dropped (with a warning in its log) when a Docker agent misses its ready screen, as CLI launches with a prompt always were

## 2.42.2 — 2026-12-10

Model-council fixes for 2.42. Web 0.68.2.

### Fixed
- Web Fork… of a Codex, OpenCode or Antigravity thread no longer fails with "no subscription accounts": only a Claude container parent's account is carried into the sheet. Forks no longer advertise the parent's ports (a fork drops them)
- A Docker launch whose agent misses its ready screen (slow start) parks the first message for the monitor to type once ready, as host launches do, instead of dropping it; recovery carries a parked prompt to the replacement, and a close removes it. Fixes a web fork's first message being lost on a slow container
- A fork that never launches leaves no thread record behind; an unnamed fork (unnamed parent) titles from its first message once it started
- A fork's op accepts only its own `<request>.message.txt`, never a sibling op's; an all-digit fork name is refused before anything starts, even with spaces around it
- Side chat: closing the modal right after ✎ New chat no longer throws
- README: duplicated Fork… line

## 2.42.1 — 2026-12-10

Merge-review fixes for 2.42.0. Web 0.68.1.

### Fixed
- Web Fork… of a Docker thread in a folder of repos: refused up front ("fork it as Mudbox") instead of failing after "Forking…"; the sheet starts such forks on Mudbox
- Host Antigravity threads (no native fork): Fork… is disabled with why, and the dispatcher refuses before writing anything
- A fork's first message never lingers on the host: read and removed before the fork's checks run, and swept when the fork never started; only the op's own `<request>.message.txt` is accepted
- Side chat: Retry of an opener cut off by the 2.42 update reload asks for the report again (not a plain answer); a typed question stays when the send didn't go out; a restart or resume mid-answer no longer blocks the new session's chat
- Fork sheet says "Summary only (another agent)" when switching agent drops the chat to a summary

## 2.42.0 — 2026-12-10

Combined release of PRs #44 (side chat) and #45 (web Fork…), both drafted as 2.35.0. Web 0.68.0.

### Added
- Web: **Fork…** on running threads (thread menu → Session). Copies the chat (native fork, or a handoff across agents) and the files (clone snapshot in regular mode; host threads share in place), then launches with agent, model, effort, mode, YOLO/Loop/Docker, account, DNS and name picked anew, plus an optional first message. The fork nests under its parent
- Fork sheet: Fork of chip says what carries over by the host's rule ("History" for a same-agent native fork outside a sandbox, else "History summary"; files copied, shared, read, or freshly cloned for a sandbox parent). Message box with Agent ▾, Model (free text + suggestions) and Effort (per agent; OpenCode has none) up front; mode and YOLO/Loop/Docker chips, Name, account and DNS under the shared launch options, starting as the parent's
- A fork's first message is part of its launch prompt, after any handoff, so the agent reads it before acting
- Dispatcher: `fork` host request kind (`babysit_id`, `epoch`, `agent`; optional `mode`, `yolo`, `loop`, `docker`, `name`, `account`, `dns`, `message`, `model`, `effort`). Model is one CLI value (no leading `-`, no spaces); effort must be one of the agent's levels. Both go through the agent's own flags. Refused up front: a parent with no conversation id yet, all-digit names, accounts for agents without them, and on host threads agent change, Docker/DNS/account and sandbox/mudbox. The child re-checks roots and needs the parent still running. Web hides Fork… on dispatchers without the kind and disables it (with why) without launch roots

### Changed
- Web: Status report → **Side chat**. Opening it asks nothing: the input starts on the default question ("What's going on in this thread?"), editable. Sent as is = the usual Done · Now · Needs · Next report; edited = your question. Bot-chat icon; ✎ New chat clears the chat and refills the default. Outdated · New report still asks in one click and keeps the chat above it
- Side chat on desktop: input focused with the opener selected (type to replace, Enter to send); phones don't pop the keyboard on open. The chat, its draft and Retry survive an update reload
- Monitor: a first question gets a direct answer instead of a status report with the answer folded in; only the bare opener writes Done · Now · Needs · Next (restart a session to pick it up)
- `babysit fork` honours a dispatcher-chosen session id and returns the fork's record when it does not attach; web forks take exactly the fenced launch (no native-id alias, no successor, refused once closed or replaced)

### Fixed
- Side chat: a failed send's bubble is no longer sent as context

### Known gaps
- An empty model/effort on a same-agent fork keeps the parent's launch value; the web cannot reset to the agent's default
- A Codex fork with an effort (`-c model_reasoning_effort`) is not auto-replayed by boot recovery (same as the CLI)

## 2.41.1 — 2026-12-10

Merge-review fixes for 2.41.0. Web 0.67.1.

### Fixed
- Web: an open artifact viewer holds an update reload only while an `--ask` page has answers to lose (not yet submitted, or a newer save), and only for a login that can submit; plain pages and files no longer pin a tab to the old version
- Web new-thread sheet: a bad port no longer marks the first message invalid; the footer says "Fix the ports under Advanced" while Launch is off
- Web: a first visit can no longer reload once for nothing when the new app worker claims the page before its registration is read
- `babysit artifact`: a slow copy that outlives its request says it may already be published instead of inviting a retry (no duplicate artifact)

## 2.41.0 — 2026-12-10

Combined release of PRs #43 (workspace sessions + `babysit threads`), #38 (saved prompts in the new-thread sheet), #42 (artifacts) and #41 (state-backed web updates, replacing 2.40.0's page scrape). Web 0.67.0.

### Added
- Workspace sessions: start in a folder of repos (e.g. `cd ~/dev && babysit`, or a web root). The agent is told it holds several repos (`git -C <repo>`); clone and clone-forks are refused there (they would copy every repo and drop their git)
- Web: workspace roots pinned first in the new-thread repo search (`~/dev · all repos · N`); picking one hides Clone. Their threads group as `<name> · all repos`
- `babysit threads` in workspace sessions (regular mode): list the threads in repos below the folder, `read <id>` their last messages/replies/TL;DRs (framed as data), `send <id> "…"` to queue a message for a live one. Sends are marked `[From thread …, not the user]`, one per target per 30 s, ≤3 waiting, a target with more access (host, `--docker`, YOLO or approval-bypass flags, device access) only from a sender with that access, checked again at delivery. Web shows them as "from <thread>". A folder holding Babysit's own state (e.g. `~`) is never a workspace
- Web new-thread sheet: saved prompts in the first-message box: ⚡ pill (last used) + ▾ (all, Edit prompts…), same prompts as the thread composer. A pick fills the message (appended below typed text); Launch starts it
- `babysit artifact <file|dir> [--title T] [--ask]`: agents (and subagents) publish pages, sites and files to Babysit Web; `babysit artifact answers [id]` reads what you submitted
- Web: artifact cards in the thread, a per-thread Artifacts list, and a viewer (full screen, new tab, download, delete, Submit for `--ask` pages; those rank in Needs you via the ask)
- Web serves artifacts at `/a/<id>/` in a CSP sandbox (opaque origin), login-only, with short-lived view keys for the page's own files
- Make public (web, write role only): frozen snapshot of the reviewed version at `/p/<id>/` for 24 h / 7 d / 30 d; Settings → Public links lists and revokes them
- `babysit prune` offers closed-thread artifacts older than 30 days

### Changed
- Web update reloads carry state instead of scraping the page: drafts (attachments, Queue-at, labels, palette, terminal text, saved-prompt edits, queue edit, status-report chat and follow-up, wake forms, note editor, muted pattern) and open thread dialogs (Where we're at, Status report, Thread info, queue, Artifacts list) come back exactly; closing a dialog drops its draft. A plain reload or new visit starts fresh; sign-out clears everything
- Web: a new app version takes over at once (`skipWaiting` + `clientsClaim`), so first-visit tabs update too; the transcript comes back at the exact spot you were reading while streaming replies land below
- Web update reload also waits for writes on the wire (Send now, terminal key bursts, uploads), pending launches, a status report being written, a rename in progress, a typed login key and an open artifact viewer
- Web new-thread sheet: first message is a composer box with Agent ▾ in its bar; Name and Preset moved under Advanced (threads name themselves); the Advanced line also shows a set name or preset
- Web ▾ menus share one keyboard model (focus on the checked item, ↑/↓, Tab out, Escape closes only the menu and refocuses its trigger); a pick keeps ⌘/Ctrl+Enter working
- In-session helpers answer faster: requests a host handler answers (`babysit threads`, ask) are taken back to back, up to 3, instead of one per 2 s; model/effort switches keep the 2 s pace

### Fixed
- Web: an interrupted status report offers Retry
- ⋯ menus: ↑/↓ no longer also move the thread-list cursor; a menu closes when a shortcut opens a sheet over it, and focus returns to its trigger
- New-thread sheet shows the byte count near the 16 KiB cap and won't launch a message the host or web server would refuse (size, escaped size, control characters)

## 2.40.3 — 2026-12-10

### Fixed
- Web: pinch-zoomed pages pan again over the thread timeline and Board columns (they were frozen there; you had to zoom out to move)
- Web: trackpad / Magic Mouse swipe-back works with the pointer over the thread timeline. Popovers, the queue panel, note peek and the status-report chat keep vertical scroll containment only

## 2.40.2 — 2026-12-10

### Fixed
- Web update reload waits while the New thread, Restart or Snooze sheet is open: their picks (repo, agent, switches, env groups, time) live only in the sheet and used to come back reset, so a launch or restart could go out with other options
- Web: signing out (or an expired login) closes overlays an update reload had just reopened; a pending confirm settles as "no"
- Web: snoozing toasts "Snoozed until …" (was "Moved to Idle", wrong for loops and phones)

## 2.40.1 — 2026-12-10

### Fixed
- Web: opening a woken snoozed loop clears its "Snooze ended" glyph at once (the host's `woke` no longer lingers until the next snapshot)
- Web sidebar: a snoozed row's words match its dimmed glyph (the need it holds back), next to "Snoozed until …"; a snoozed loop shows only the wake chip, not its countdown chip too (the ring stays)
- Web update reload: an open terminal comes back view-only, never live-typing, so keys pressed on return don't go to the agent; restored overlays are re-checked against the allowlist

## 2.40.0 — 2026-12-10

Combined release of PRs #35 (self-applying web updates), #36 (2.39.1 note fixes, folded in) and #37 (snooze). Web 0.66.0.

### Added
- Web: snooze a live thread from its ⋯ / right-click menu (board card, sidebar row, phone sheet, thread page): **Snooze ▸** 1 hour · 3 hours · Tomorrow 9:00 · Monday 9:00 · Pick time… (→ / ← step in and out)
- Pick time… takes how long or until when in one field (`45m`, `2h`, `3d`, `tomorrow`, `fri 14:00`, `18:30`, `tonight`, `tonight 9`) with a live read-back ("Already past" for a named day gone by); calendar picker as fallback; up to a year
- Snoozed threads leave Needs you (board: Idle column) with a wake-time chip (click to change or Unsnooze); their real state stays visible, dimmed
- When a snooze ends the thread tops Needs you as "Snooze ended" (even if idle or set to never notify, whatever the sort; the tooltip says what it was waiting on) until you open it on screen or mark it read; a message or answer that goes through ends a snooze (one queued for later doesn't); archiving, from the web or `babysit archive`, clears it
- Palette (⌘K): Snooze 1 hour / 3 hours / tomorrow / monday / at a custom time, Unsnooze
- Host prefs store `snooze` per thread (sanitized on read, clamped to a year, capped at 200: woken first out); the dispatcher advertises `host_features: snooze` (older hosts show Snooze disabled). API `views.needs` gains `woke`

### Changed
- Web app updates apply themselves and come back on the same page with open sheets/modals, typed text, focus, caret and scroll intact. Every open tab swaps at a natural break: when hidden, right as you move to another page, or after 10 min untouched. Never while reading, typing, composing (IME), with a yes/no question open or with unsent attachments
- Web looks for a new version every 5 min and on wake (tab shown, back online, live stream reconnect after a redeploy), not hourly
- Settings → "Update app" also keeps what was open

### Removed
- Sidebar/top-bar "Update" button (no longer needed)

## 2.39.1 — 2026-12-10 (not released separately)

### Fixed
- Web note editor: opening it before the page loaded never wipes or silently replaces the note that arrives (an untouched draft takes it; typed text lands below it). A save the host refuses keeps the editor open with your draft (cd56bcc, 328964c)
- Notes: the 2000-character cap needs a host on 2.40.0+ (dispatcher advertises `long_notes`); older hosts and a page that has not heard from the host this session keep 500. A changed note over the cap stays in the editor with the reason; Archive waits for it. An existing longer note is never cut
- Web sidebar note peek: it carries the row's title and facts (it replaces the tooltip), stays open while hovered (long notes scroll inside and stay on screen), skips the open thread's row, opens on keyboard focus of the row link only, and hides on Escape, resize, or a scroll that moves the row
- Web notes: links also work in the phone long-press menu; Tab onto a link hidden by the two-line clamp expands the note; "Show less" resets when the note changes
- Web: New thread button label shows its key `c` (was `n`, now the note key); the lit note icon keeps its hover color; the note icon and menu refocus an open editor
- Web server: logs once when it ignores an oversized published host file (was silent)

### Changed
- Web thread header on phones: the note icon shows only while there is no note (the post-it's Edit takes over)
- Sidebar row accessible names carry only the first 80 characters of a note

## 2.39.0 — 2026-12-10

### Added
- Web (0.65.0) thread header: note-to-self icon (first action, post-it yellow when a note exists) opens the note editor; `n` does the same on the open thread
- Web sidebar: rows with a note carry a small post-it mark; hovering (or keyboard focus) shows the note beside the row. Phone long-press menu shows the note on top
- Web notes: links in a note are clickable
- Every benchmark board opens with `Logged in: Anthropic · Google · OpenAI` (JSON: `logged_in`); kept even when benchmarks can't load (offline, no key)
- Host `babysit model` (outside any session) prints the top-35 benchmark board for your logged-in CLIs instead of failing with "Model control is unavailable"; `--sort/--limit/--json` work there too, a model name points at `babysit <agent> --model <id>`

### Changed
- Web: toasts (Launching…, errors, etc.) show top-center instead of bottom-center, clear of the composer and phone tab bar
- Web thread: the note post-it shows two lines with Show all / Show less (remembered per thread while the tab is open)
- Web board cards: the note chip shows up to two lines (was one)
- Notes to self hold up to 2000 characters (was 500)
- Web thread header: Archive moves into the ⋯ menu to make room

### Fixed
- `babysit model` / `--benchmarks` now list Google (Gemini) rows for an Antigravity login: agy nests its OAuth fields under `token`, which was read as logged out
- Host `babysit model --benchmarks` no longer hides OpenAI/Google when `codex`/`agy` are not installed on the host; credentials alone count there
- Antigravity launch gate reads the nested token as `usable`/`refreshable` instead of `unknown`
- Missing benchmark key error names `ARTIFICIAL_ANALYSIS_API_KEY`
- Benchmark providers count a refresh-only Codex login and `ANTHROPIC_AUTH_TOKEN`; on the host, providers come from each agent's launch gate on what a new container would be handed (a tokenless file or expired setup-token is not a login; a host `/login` never counts for Claude)

### Removed
- Web Brief: the board header button, the ⌘K "Open brief" command and the Brief sheet are gone
- Host: the dispatcher no longer publishes `brief.json` and deletes the last one on start; `GET /api/brief` is gone (404)
- Prefs: `brief_seen_at` and `last_active_at` (brief auto-open leftover) are dropped from stored prefs and refused in patches; a tab still open on an older version may toast an error on "Mark seen" until reloaded
- Web fixture server: `--away` flag

## 2.38.0 — 2026-12-10

### Added
- Web (0.64.0): Restart opens a restart sheet prefilled with the session's switches: mode (no Sandbox), YOLO, Loop, Docker, Devices, AGENTS.md, ports, env groups, DNS, account, plus "Continue after restart". Agent, clone and runtime show as fixed; Enter restarts. Restart all keeps each session's own switches
- Web: New thread and restart share chip switches in view (YOLO, Clone, Loop, Docker, Devices); Devices turns on every kind, kind chips (Android, iOS, Mac, Windows) show while not all are on, with an n/4 count. Advanced holds No host AGENTS.md, Host runtime (Claude/Codex), ports (chip input, validated), `~/.babysitrc` env groups (names only), account and DNS
- Host requests: `launch` takes `adb`/`ios`/`mac`/`windows`, `ignore_host_agents_md`, `host`, `ports`, `env_exclude`; `restart` takes the same switches (not clone/host/sandbox) plus `ports`, `env_exclude`, `dns`, `account`, `continue`. The dispatcher advertises `host_features: launch_options` and publishes `env_groups`; against an older host the web keeps the old four switches and an instant restart
- Monitors publish `launch: { clone, ports, dns, env_exclude, env_known }` for the restart sheet; on older monitors ports stay as launched (field locked) and DNS/env are kept unless changed
- Restart safety: env exclusions travel only when an env chip is touched (a default-off group added since launch stays out); a clone (legacy ones too) can't switch to Mudbox and a host-runtime session can't gain Docker, devices or ports, both refused before the close (terminal menu too); Sandbox threads get a "New thread here" instead
- Restart refusals moved before the close: host-runtime sessions never get a stored DNS or "No host AGENTS.md"; duplicate host ports refused; Docker + Mudbox restarts from the web don't wait on a terminal prompt (the sheet is the confirmation)
- Loop is locked on restart (looping follows the thread queue's repeat item); env exclusions resolve per key, so a key new to a default-off group stays out; port/env lists too long to publish whole show as unknown instead of being truncated on restart

## 2.37.0 — 2026-12-10

### Added
- Web (0.63.0): muted replies (⚙ Settings → Muted replies, host prefs `muted`, synced; default `idle`). A matching agent reply folds into one quiet "N muted replies" line you can open; loop prompts and loop delivery lines fold with it. Your own messages (and queued items, answers, and any prompt only guessed to be the loop's) always stay. Run numbers count muted runs. Board cards and the Brief never show a muted reply as their text; a muted last reply with no journal still gets its line. Only an exact text match or explicit metadata proves a prompt came from the loop: anything guessed stays visible. Muting applies only while the host advertises it (a downgraded host can't leave an uneditable list in force)
- Patterns: plain text = a literal match of the whole reply (only surrounding whitespace ignored: `idle` mutes "idle", not "Idle."); `/regex/flags` (i/m/s/u) tests replies up to 500 characters and keeps to a grammar a browser can't get stuck on: one repeat (`*` `+` `?` `{}`), never on a group, four `|` at most, no backreferences. Also rejected: no letter or digit, multi-line, over 200 characters, duplicates, more than 32. The host drops junk entries from a hand-edited store on read
- A turn whose replies are all muted no longer marks the session unread (no Needs you, no badge, no flash): the thread stamps unread itself once it has read the turn's replies; a turn with no reply read still goes unread
- The dispatcher advertises `host_features: muted`; against an older host the web mutes nothing and asks you to update

### Changed
- Web: `timeline_items` / `turn_cards` live in `web/src/modules/flow.js` (pure, unit-tested); Timeline.jsx re-exports them

## 2.36.4 — 2026-12-09

### Fixed
- Web: a loop waiting on a question shows the question glyph even with "+ Loops" off (the Needs-you toggle had hidden it); a dry queue stays routine on a loop
- Web Loops (Next run): order settles on the countdown only, so a timed message no longer moves a loop mid-run; a repo holds its place while one of its loops runs; a new loop slots in without displacing a running one

## 2.36.3 — 2026-12-09

### Fixed
- Web Loops (Next run): a running loop no longer walls off the loops around it; they settle past it while it keeps its slot. Repo groups settle by their soonest loop instead of freezing in place
- Web: a loop row's tooltip no longer says "Finished" while its glyph shows the loop

## 2.36.2 — 2026-12-09

### Fixed
- Web: loop rows glyph their live state like other threads (running, background work, question, stuck, frozen…) instead of a bare loop icon once the countdown ends; the loop icon (with its countdown ring) marks a loop at rest, and unread finished turns never show on a loop
- Web: Loops sorted by Next run settle instead of reshuffling each run: a loop passes the one above only when its next run is 5+ min sooner, a running loop (no countdown) keeps its place, repo groups keep the order shown

## 2.36.1 — 2026-12-09

### Changed
- Web status report: a bigger sheet (56rem wide, up to 44rem tall) and the normal body font size for the report, chat, chips and follow-up field instead of the small side-chat text

## 2.36.0 — 2026-12-09

### Added
- Web running card: a multi-step plan (2+ steps) draws as a timeline at the card's bottom, above the working line: done ✓, the current step haloed with what's happening now, pending muted. Replaces `Step 4 of 7 · …` in the working line
- Web: a plan that finished during the latest turn folds into a `✓ Plan done · N steps` chip on that card (slim rows too) that reopens the timeline; older finished plans show nowhere
- Monitor publishes `plan_at` (when the plan's steps or statuses last changed, from the transcript's own time) on sessions and thread documents, closed threads included
- Web: a running turn that finishes its last step keeps the rail until it ends; the chip then takes over

### Fixed
- Web: OpenCode journal times (epoch ms) were read as missing

### Changed
- Where we're at and the card share one plan rail; step status is read out to screen readers (`Done:` / `Current:` / `To do:`), long step text wraps

## 2.35.0 — 2026-12-09

### Added
- Web loop countdown: a lavender ring drains around a loop's icon in the sidebar, with the time to its next run at the row's end (`4m`, seconds in the last minute). The time drops on narrow rows, the ring stays. Only while the loop can actually fire: none while running, paused, frozen, waiting on you or with a message queued ahead of it; `now` once due. A later `===` step counts its 5s settle. Covers `--loop` repeat items and yaml `on: idle` loops
- Settings › Lists › Loop countdown switch (default on, synced as `view.loop_countdown`)
- Queue panel, loop item: "After idle __ min" sets this thread's own wait on live threads (30s–24h, empty = launch default; queue store only, never yaml) and a live "next in …" badge. Clicking a row's countdown opens the thread on its queue
- Run loop now (▷ on the loop item): previews exactly what will be typed (queued one-offs first, then the loop's next `===` step), then sends at the next settled idle. The loop keeps its steps and goes back to its usual wait. Refused while the queue is paused; a pause or new loop text cancels a pending Run now. Replaces the repeat item's "send a copy" on monitors with the new `loop_timer` capability

### Fixed
- Web loop timing never showed for real loops: the row tooltip, the Loops "Next run" sort and the Loops header's "next" time read `queue.next_at`, which only covers timed items. The host now publishes `queue.loop_at` + `queue.loop_idle_s` (protocol: queue op `run_loop`, repeat item `idle_s`). Running sessions need a restart to publish them

## 2.34.2 — 2026-12-09

### Fixed
- Web new-thread sheet: a repo search with no match no longer falls back to the earlier repo on Tab or ⌘/Ctrl+Enter (could launch in a repo you had typed away from)
- Web: a preference change the web server refuses resets the optimistic view to the host's copy (a quick second change could keep the refused value showing for 30 s); unconfirmed notes stay, the refused one goes
- Web: ⌘K / Ctrl+K ignores Shift/Alt chords (e.g. Firefox's Ctrl+Shift+K console)

## 2.34.1 — 2026-12-09

### Fixed
- Web: a repo group's "+" starts the new-thread sheet on that repo with the first message focused again (the keyboard-first search had taken over)
- Web: on a host dispatcher older than 2.34 (before `babysit update`), Needs you, Loops and Archive hide their sort/group controls and keep the default view instead of failing every toggle; Threads and Select are unchanged. The dispatcher now advertises `host_features: [prompts, sections]`
- Web on Mac: only ⌘K / ⌘B are shortcuts; Ctrl+K / Ctrl+B keep their text-editing meaning while typing. Elsewhere Ctrl+K / Ctrl+B, and help, palette and Settings say so

### Changed
- Palette and Settings "Sort" / "Group by repo" say they apply to Threads (other sections have their own View menu)
- Keyboard help lists ↑/↓ composer history

## 2.34.0 — 2026-12-09

Rolls up PRs #23–#26 (2.33.3 was never released separately).

### Added
- Web sidebar: Needs you, Loops and Archive each sort and group by repo on their own (folder toggle + View menu per section); defaults group all but Needs you
- Section sorts: Needs you Priority·Recent, Loops Next run·Recent·State, Archive Archived·Wakes next·Size
- Repo groups fold (chevron, remembered per device; folded rows leave j/k)
- Search tokens in every section: `repo:` `agent:` `label:` `is:pinned|loop|needs|running|waiting|idle|archived` (labels and pins match closed threads too)
- Collapsed-rail flyouts group like their section
- Web composer history: ↑ in an empty box or at the first character walks back through your sent messages, ↓ at the end walks forward; an unsent draft is kept and comes back past the newest. Edits to recalled messages stick until you send
- Web saved prompts: ⚡ pill in the composer quicksends the last used prompt (synced across devices, ✓ in its ▾); the ▾ sends another or opens the editor (name + body, up to 32). Shown once the host dispatcher advertises `host_features: [prompts]` (after `babysit update`). Last save wins across devices
- Web ⌘B / Ctrl+B: go to the board from anywhere, also mid-typing; an open dialog keeps it. Listed in help, Settings → Shortcuts and the palette

### Changed
- Web new-thread sheet is keyboard-first: opens on the repo search with the likely repo (open thread's, else most recent) highlighted; Enter or Tab keeps it and moves to the first message, typing + Tab takes the top match. No mouse needed
- Synced prefs gain top-level `sections`, `prompts` and `last_prompt` keys; section patches carry only the changed field and the host merges per section and field, so devices never revert each other
- Search placeholder hints the tokens; folded repo groups open while searching

### Fixed
- Antigravity (agy 1.5.27): the grey mode hint in an empty composer (`Auto mode: … (shift+tab to cycle)`, also Plan, Accept-edits, Best-of-N) read as a draft, so the session never went idle and the initial/queued prompt never arrived
- Web: image attachment previews were blank: the CSP's `img-src` blocked the composer's `blob:` URLs. The browser e2e fixture now serves the real CSP so this is covered
- Web: quick successive preference toggles no longer blink back until the host catches up; a change the web server refuses rolls back at once
- Web: a sort or grouping change shows at once, even while the pointer holds the list still
- Phone new-thread sheet: the repo field lifts above the keyboard reliably (the smooth scroll was cancelled by the focus scroll)

## 2.33.2 — 2026-12-09

### Fixed
- Status report: a custom prompt starting with `-` (markdown bullet) no longer breaks Codex/Claude CLI reports (prompt opens with a fixed `Instructions:` line)
- Outdated after a prompt change is exact: monitors publish the instructions a report used (`report.prompt`); saving during or just before a report no longer hides Outdated; old monitors get no false Outdated
- Report sections that are not text go to Retry instead of showing `[object Object]`

### Changed
- Report prompt editor: an untouched draft follows saves from other devices; an edited one warns ("Changed on another device … use theirs"); control characters block Save inline; a half-typed follow-up survives the ⚙

## 2.33.1 — 2026-12-09

### Changed
- Report prompt editor (council review of 2.33.0):
  - Only tone/focus/language is editable; the Done · Now · Needs · Next field meanings and the JSON ask are code-owned again and come last, overriding the instructions (follow-ups no longer carry them)
  - Unsaved drafts survive ⚙, ✕ and thread switches (dropped if the prompt changed on another device)
  - Saving marks the open report Outdated: one click for a report with the new prompt
  - Badge shows the saved prompt; body font; counter only near the 4,000 cap; label says "all threads"; hint says the prompt is visible inside session containers
- Monitors read the prompt through a type-checked `read_report_prompt()` (corrupt store → default)

## 2.33.0 — 2026-12-09

### Added
- Web Status report: ⚙ in the modal edits the report prompt's instructions (Default / Custom, Reset to default)
  - Stored in host prefs `report_prompt` (every device, every thread); `null` = default
  - Monitors read it when a report starts; thread records and the Done · Now · Needs · Next JSON contract stay fixed, so a custom prompt can't break parsing
  - New monitor capability `report_prompt`; sessions started before 2.33.0 keep the default until `babysit restart` (the editor says so)

## 2.32.0 — 2026-12-08

### Added
- Antigravity (`babysit agy` / `antigravity`, agy 1.5.26), Docker sessions (d907a36):
  - Login staged from host Keychain/Secret Service (go-keyring) or the token file; `GEMINI_API_KEY` uses the Gemini API route.
  - Host settings, MCP, hooks and finished onboarding are seeded; `/workspace` is trusted.
  - `babysit model` / `effort` drive native `/model` and `/effort` with readback; the status bar shows the model; `reset` = `/clear`.
  - Completion hooks (turn events, final reply), resume via `--conversation` (unknown ids refused), fork via handoff.
  - Web threads ingest per-step token usage; transcripts + conversation DBs are archived, the login is never archived.
  - `babysit usage` reads `agy usage --json`; Google benchmarks enabled when agy is logged in.
- Image: agy in its own `--link` stage keyed on the manifest version CI resolves (~+320 MB)
- `tests/e2e/antigravity.js`: real agy against a local Gemini fixture (no login)

### Changed
- Secret Service (`secret-tool`) is a credential source on Linux hosts
## 2.31.0 — 2026-12-08

### Changed
- Web thread header: action buttons (Terminal, Status report, Mark read, Archive, Close, ⋯) are fixed icon pills that no longer widen on hover; their names show as native tooltips after the browser's hover delay
- Web thread header: Terminal is a header icon instead of a ⋯ item; Where we're at moves into ⋯, first and ungrouped (list and board menus keep Terminal…)

## 2.30.2 — 2026-12-08

### Fixed
- Web: an unnamed thread is titled from the first message typed in the new-thread sheet, right at launch, never from the transcript (which could surface Babysit's own launch prompt as the title)

## 2.30.1 — 2026-12-08

### Fixed
- Web: long repo names in the new-thread sheet truncate with an ellipsis instead of widening the sheet past its edge (sideways scroll, clipped × and Launch)

## 2.30.0 — 2026-12-08

### Changed
- Web: "Where we're at" leaves the right-hand rail (and the phone strip) and opens as a modal from a header icon; the stream gets the full width
- Web: Status report is its own header icon and modal; the first open asks, reopening keeps the chat
- Web: phones keep Archive and Close in the ⋯ menu so the title has room

### Added
- Web: an "Outdated" pill on the Status report icon and in its modal once the thread moves on (plan step, finished turn, needs-you or stuck change); one click gets a new report

## 2.29.0 — 2026-12-08

### Changed
- Web: launching a thread never navigates; you stay on the page you were on

### Added
- Web: a new thread shows right away in the sidebar and on the board as "Starting…" (not clickable yet) and turns into the real thread once its session is live; a refused launch removes it

## 2.28.1 — 2026-12-08

### Fixed
- Web: confirm dialogs (Close, Archive, Restart anyway…) open with the confirm button focused, so Enter confirms (the dialog's × used to take focus)

## 2.28.0 — 2026-12-08

### Added
- Container DNS presets: sessions resolve through Cloudflare's malware-blocking 1.1.1.2/1.0.0.2 by default. `--dns cf-general|google|host` (host = Docker's default) picks another
- Launch menu: DNS row under Advanced; web new-thread sheet: DNS under Options
- The preset is stored on the session: resume, restart (menu prefilled), recovery and forks keep it. `--host` refuses `--dns`

### Changed
- Existing sessions switch to the malware-blocking resolvers on their next restart, resume or recovery unless launched with `--dns host`

## 2.27.0 — 2026-12-08

### Added
- Web queue: Send now on answers ("from ask"), so an answer waiting for idle can't get stuck. It goes out at once over work in progress or a screen Babysit can't read, never into a dialog, login or limit, and the ask is still marked delivered
- Queue items take `busy: now`; an answer sent with "Send now" from the composer or Asks uses it too (was `interrupt`, which still waited on unreadable screens)

## 2.26.1 — 2026-12-07

### Fixed
- Web: a launch no longer yanks you to the new thread if you moved to another page while it started

## 2.26.0 — 2026-12-07

### Changed
- Web: `c` opens a new thread (was `n`); ⌘/Ctrl+S launches from the new-thread sheet, like ⌘/Ctrl+Enter

### Removed
- Web: `x` close, `r` restart, `f` freeze shortcuts (still in the thread menu and ⌘K palette)

## 2.25.0 — 2026-12-07

### Added
- Image: Playwright (uses Chrome), `chromium` → Chrome, ffmpeg, ImageMagick, psql, CMake, PyYAML, `column`, `bc` (from a 3-week transcript audit; image ~+340 MB)
- Base prompt (Docker + host): brief worktree subagents to stay in their worktree; Playwright launches sandboxed (`chromiumSandbox: true`)

### Changed
- Image slimmer: 6.88 → 5.57 GB on disk, 1.96 → 1.50 GB pull (no npm cache, no unused OpenCode baseline binary) (9d63dc5)
- Image updates pull only what moved: Codex/OpenCode/Claude/Puppeteer+Playwright/Python tools each build in a `--link` stage keyed on a version CI resolves once for both arches (fails on a bad lookup); a Codex bump changes 4 layers, was 21 (9d63dc5)
- Tests: injectable control poll interval (terminal controls 4.4s → 1s), ~350 redundant lines dropped, build-arg and Puppeteer guards added (82b567c, 6a3d60f)

### Fixed
- GitHub SSH remotes: image trusts GitHub host keys; `git@github.com:` goes over HTTPS via `gh` (system git config, user config untouched) (was "Host key verification failed")

## 2.24.0 — 2026-12-04

### Added
- Web Recover rows: ✕ Dismiss, so an interrupted session can be given up on instead of sitting there forever (closes it like `babysit close`; a still-running session is refused). The row clears at once.

### Fixed
- Recover: sessions no longer stuck as "Docker daemon differs" (Recover button greyed out in web) when the saved daemon ID is wrong but the launch's container is on this daemon; the record is repaired on recovery. Cause: a `~/.babysit` copied from another machine served that machine's cached daemon ID for 24 h. The cache is now per host.

## 2.23.3 — 2026-12-03

### Fixed
- Release agent image publishes again: docker merge job no longer skipped by the skipped tests gate (2.23.2 shipped binaries + web image only)

## 2.23.2 — 2026-12-03

### Fixed
- Question cards: fingerprint covers how an answer is sent (preview, keys, next, editing), and the host re-reads the pane right before pressing, so a stale or duplicate answer is refused; an older web image's lone digit is mapped through the current option's keys
- OpenCode: options only from the live panel (a numbered list in the transcript can't pose as choices); long Confirm screens block interrupts; drafts that are indented, wrapped or blank count as editing; sidebar cut by terminal cells and only when the badge is on the last row
- Claude: a box drawn above an approval no longer clips its command; "Type something." is the only label losing its period
- Live header: Codex and OpenCode model/effort switches show up; names like "Opus (1M context)" reach the browser
- Web: "New since you left" is set from the fresh fetch, marks read only once you reach the end, ignores live arrivals and finds cards beyond the first 30; keypad clicks keep live typing; unread rows say so to screen readers
- CI: only main publishes the e2e base image (keyed by the assets tree); a registry outage never blocks tests; gates need a green main run for the exact commit and honour a newer failed re-run; image manifests must list amd64 and arm64; nightly builds the newest green commit; `test-all` adds build steps a suite needs; unit discovery matches bun's

## 2.23.1 — 2026-12-03

### Fixed
- CI: main test runs grouped per commit, so a queued run is never cancelled and the release gate holds; only a dedicated `e2e-base` job can write to GHCR (hash tag only, no `:latest`); weekly base image really refreshes; `:latest` image pushes wait for the commit's tests; releases only from main
- Header model/effort: listing models no longer wipes it; records the name the agent applied and Claude's silent effort reset
- OpenCode: sidebar cut needs its version badge and runs once at capture, so controls and rules see the same pane; overrun text marks a question truncated; the web terminal still shows the real pane
- Question cards: wrapped lines never joined on approval dialogs; OpenCode "editing" needs the real input row; no guessed Next key for Codex; source has no raw bidi characters
- Web: line chip from 3 lines; timeline stops recounting every card each poll; "New since you left" lands without a timer race; Keys while typing live ends typing; jump pill sits above the composer; card body no longer repeats its title; finished plan step aligned

### Changed
- Upgrade the host and the web image together: an older web image drops the new question-card keys
- Unit test shards stream their output with a `[shard n]` prefix

## 2.23.0 — 2026-12-03

### Added
- Web timeline: the latest card carries the working line and a terminal button while the agent runs; cards show a line count; short updates collapse to slim rows, reports get a kind icon; the latest card opens by default; "New since you left" divider + jump pill (b4e9279)
- Web header: "Claude Opus" + effort chip, following live model/effort switches made through babysit (142963b)
- Terminal opens from the sidebar row and board card menus (142963b)

### Changed
- Terminal: near-fullscreen peek, key pad + text field behind a Keys toggle; why-it's-here and tool calls moved to Thread info (142963b)
- Sidebar: one-line rows (glyph · title · repo); compact/comfortable density removed (142963b)
- Working timer counts from the turn start, not the last activity (b4e9279)
- Phone: Where we're at starts folded; board card ⋯ always visible on touch (142963b)
- CI: cached e2e base image, concurrent e2e suites, native arm64 Docker builds, 4-way sharded unit tests, release gated on the commit's test run (eafc91d)

### Removed
- "+ Loops" chip on the Board (sidebar chip stays) (142963b)

### Fixed
- Question cards, checked against live Claude 2.1.333 / Codex 0.172 / OpenCode 1.19.6: OpenCode questions detected with its sidebar on screen; multi-select always submittable (OpenCode tabs + Confirm); Claude preview questions answer with digit + Enter; digits refused while a free-text field is being edited; wrapped questions read whole; Codex context no longer pulls in the transcript (4d50dd3)
## 2.22.1 — 2026-12-03

### Fixed
- Asks created in the same millisecond keep their order when one is answered or dismissed. Ships the 2.22.0 web and agent images (that release run was cut short).

## 2.22.0 — 2026-12-03

### Added
- Web: numbered-choice dialogs (Claude AskUserQuestion, permission/limit prompts; Codex request_user_input; OpenCode question tool) show as a question card; tap an option to answer. Permission prompts show the command they approve; an answer is refused if the dialog changed before it arrived. Multi-select toggles, "Next question" moves on, free-text rows open the terminal.
- Needs you: new top reason "Waiting on your answer" while a question blocks the agent.
- Web terminal drawer: "Send keys…" and the debug drawer are one sheet (⋯ → Terminal…). Type into the live snapshot (every key incl. Esc/Tab goes to the agent), paste, a text field for phones, and a wider key pad (arrows, Shift-Tab, Space, Backspace).

### Changed
- Web thread header: Archive and a red Close replace ⓘ and Pin (thread info and pin now in ⋯). Thread menus nest Organise and Session in collapsible groups; Terminal…, Archive and Close stay up front. "Debug drawer" is now just "Terminal".
- Key requests accept single characters and more named keys (`typing` capability); running sessions need a restart for those, the old six keys still work. Keys are never queued offline.

## 2.21.3 — 2026-12-03

### Fixed
- Auto-title: a short custom launch prompt no longer swallows your first message ("Fix" vs "Fix login"); a thread-store hiccup can't skip that turn's summary; a cut emoji never ends on a joiner.

## 2.21.2 — 2026-12-03

### Fixed
- Auto-title never overwrites a rename that lands while the model thinks (decided and written under the thread lock; manual renames write meta, then the record).
- Auto-title skips text Babysit types itself: a custom `initial_prompt` without the marker, loop/watchdog prompts and rule actions (whole-message match, so "Keep going with …" from you still counts).
- Title sanitizer: stray zero-width joiners go, emoji (skin tones too) and ZWNJ scripts stay; titles fit the 80-unit name limit.
- CLI `--name` refuses bidi overrides like the web and `babysit rename`.
- Phone sheets size from the visible area, so a page panned by the keyboard never hides the sheet header.

## 2.21.1 — 2026-12-03

### Fixed
- Auto-title: older unnamed threads are never titled from a later message; the claim is atomic across monitors; a failed attempt is recorded (`failed`), not left pending.
- Names (every rename path, web included) refuse bidi overrides, line separators and half emoji; auto-titles also drop invisible characters, `all` and a leading `-`.
- Phone sheets: pinch-zoom no longer lifts the sheet like a keyboard; the repo list fits above the keyboard and footer; arrow keys scroll the list only.
- New-thread Name placeholder says blank names come from your first message.

## 2.21.0 — 2026-12-03

### Added
- Unnamed threads get a title from your first message (not Babysit's launch prompt): the summary model names it once; `--name`, `babysit rename` and web renames always win. Off with `web: { summaries: false }`.

### Fixed
- Web new-thread sheet on phones: the repo list flows inside the sheet instead of spilling under the footer and the soft keyboard; the search field scrolls to the top when the list opens. Phone sheets sit above the iOS keyboard.

## 2.20.4 — 2026-12-02

### Changed
- Web: the Brief no longer opens by itself after 2 h away, on any screen (2.19.3 only stopped it on phones); open it from ⌘K or the Board. The web app stops stamping presence.

## 2.20.3 — 2026-12-02

### Fixed
- Web: the Refresh button never showed against the real web server (its own action list dropped `summarize`; now shared with the monitor's protocol).
- Refresh: waits for a transcript re-read already queued; a plain refresh leaves the turn's text and TL;DR to the turn end; a failed model call gives its text back (5 s backoff); the 30 s floor applies to every refresh and only after one succeeded.
- A restarted monitor refreshes from the journal tail instead of "Nothing to summarize yet".
- A turn end after a mid-turn summary still rebuilds "where we're at" (no more stuck "still working").
- A paragraph-only summary replaces the stale structured one; the stamp falls back to the summary time.
- The button stops at once when the session never picks up the request.

## 2.20.2 — 2026-12-02

### Fixed
- Web "where we're at" Refresh: a refresh during a routine summary no longer rides that call (which could skip writing and leave the button spinning); it and a turn end queue one merged follow-up, so the turn-end summary and TL;DR pairing survive a mid-turn refresh.
- Refresh ends on the monitor's outcome (only the outcome is published now), with "Already up to date" / "Nothing to summarize yet" when nothing changed; a slow model is no longer reported as an error.
- One paid refresh per thread per 30 s, whoever asks; a monitor with nothing read yet makes no call; a freeze during the transcript read cancels the call.

### Changed
- The "Updated" stamp uses the real summary time only (not thread activity), ticks on its own, reads "Refreshing…" while busy, and the folded phone strip shows its age.

## 2.20.1 — 2026-12-02

### Added
- Web "where we're at": an "Updated 14:32 · 6m ago" stamp (rail footer on desktop, bottom of the open strip on phones); a closed thread reads "Last summary …".

## 2.20.0 — 2026-12-02

### Added
- Web "where we're at": a Refresh button (rail footer on desktop, beside the strip on phones) rewrites the summary and plan now instead of at the next turn end; spins until it lands, hover shows its age. New monitor action `summarize`; running sessions need `babysit restart` to offer it.

## 2.19.3 — 2026-12-02

### Changed
- Web on phones: the Brief no longer opens by itself after 2 h away; open it from the header when wanted. Desktop unchanged.

## 2.19.2 — 2026-12-02

### Added
- Web sidebar: a Group by repo toggle beside the Threads heading (same synced setting as the View menu).

### Changed
- Web sidebar: threads move up only when clearly fresher (5+ minutes) than the row above, so a busy list stops jumping; pins and the State sort's columns still apply at once. Loops settle the same way.

### Fixed
- Web: archived threads no longer also show under Recover.

## 2.19.1 — 2026-12-02

### Fixed
- `babysit update` restarts the web dispatcher service (systemd/launchd) when `babysit web init` installed it. Before, the dispatcher kept running the old version after an update, so new web requests (archive with a note, notes) could be refused or run old code until a reboot.

## 2.19.0 — 2026-12-02

### Added
- Web note to self: a per-thread post-it kept in host prefs, never seen by the agent. Archive dialog field, ⋯ → Add note…, thread header sticky (Edit · Clear), board card chip, Archive/History rows.
- Web Settings modal behind a gear at the sidebar's bottom left (phone: top right): Appearance, Lists, System (usage, host, versions), Shortcuts, Account. Replaces the side menu and the About page.
- Web sidebar footer: the tightest account limit as a one-line meter; click for Settings → System.
- Web collapsed sidebar: section icons only (Needs you, Threads, Loops, Archive, History), each opening a flyout; it never expands by itself.

### Changed
- Web Inbox renamed Board; running and waiting share one Working column; columns fill the window and scroll on their own; host and usage moved off it.
- Web sidebar: compact one-line rows by default (the need reason replaces the time); stored layouts reset to compact once. Search sits behind a magnifier next to New (`/` still opens it). One header row; Needs you hides when empty; Loops loses its count pill; section folding is remembered per device.
- Web: idle threads stay in their repo group, muted with a hollow glyph, instead of moving to a Quiet drawer; they reach Needs you like any thread. Swipe left now archives (with an optional note).
- Web Status report: sections and answers render as markdown.
- Web: with the sidebar collapsed, `/` opens the palette; collapsing clears the search filter.

### Removed
- Web Quiet drawer, + Quiet toggle and Move to quiet.
- Web Outbox and Asks pages (asks still show in their thread; `babysit ask` unchanged).

## 2.18.3 — 2026-12-02

### Changed
- Web sidebar: Needs you, Threads and Loops fold like Quiet and History (chevron on the right; the + Loops / + Quiet toggles never fold Needs you). Threads shows its count.

### Fixed
- Web sidebar: the Loops heading icon is the same size as the other section icons.

## 2.18.2 — 2026-12-02

### Fixed
- Web: loops driven by a yaml `on: idle` rule (babysit.yaml, `--config`, global) now show in the Loops section and stay out of Needs you. The monitor publishes its own loop verdict (idle rule or repeat item); before, only `--loop` launches counted. Running sessions need `babysit restart` to publish it.

## 2.18.1 — 2026-12-01

### Fixed
- Web: a paused loop reaches Needs you like any thread (it won't run again by itself); running loops still only surface when they ask, get stuck or are logged out.

### Changed
- README: illustrated quick start (launcher, web inbox, thread, phone).

## 2.18.0 — 2026-12-01

### Added
- Web thread view: one card per turn (TL;DR title, the prompt that started it, one-line preview), every card collapsed until opened; Babysit events fold into one line; the running turn is a live card with plan step and elapsed time; slim header with details behind an info button.
- Web "Where we're at" side rail: the plan as a vertical timeline, the current step with what's happening and what's needed from you, foldable (synced). Phones keep the strip.
- Web Status report: on demand, a side chat with the thread's workhorse model (Done · Happening now · Needs from you · Next, follow-ups). Never typed into the session. Needs the monitor's `report` capability (restart old sessions).
- Web sidebar: state-colored row edges, a Loops section, "+ Loops" / "+ Quiet" toggles on Needs you; loops reach Needs you only when they ask, get stuck or are logged out. Repo groups stay put (move up only when 30+ min fresher; frozen while the pointer is over the sidebar).
- Archive closes the session and frees its memory, keeping clone, transcript, paused queue, pins and labels. Archive drawer with disk sizes; Wake, Wake and send, wake on a date, Close for good; typing in an archived thread wakes it with the message. fleet.json publishes `host_kinds`; wake needs a 2.18 dispatcher.
- Web: collapse chevron on the sidebar's edge (out of View options; ⌘K keeps it).
- Web queue: Send now on each pending item. It waits for the monitor to confirm each step: out of the queue, then typed, and back in the queue if the message is refused. Not offered on dialogs, logins, startup, frozen, uncertain or multi-step items; asks first if the input box may hold text. A loop's repeat item sends a copy.
- Web inbox and board cards: the thread ⋯ menu on hover and right-click, like sidebar rows.
- Web debug drawer says why a thread is or isn't in Needs you (activity, unread, ready, block reason, monitor version).
- Web queue says why due items are on hold ("on hold: dialog open", input not empty, starting up, logged out, usage limit) instead of "next on idle".

### Changed
- Web "Where we're at" is open by default; folding it is remembered across threads and devices (synced view pref, rail and phone strip alike).
- TL;DRs and "where we're at" use each family's workhorse (Claude Opus, Codex/OpenCode `gpt-6.2-sol`) instead of the smallest model; `web.codex_summary_model` overrides (`codex_small_model` still read).
- Unread clears only on Mark read (web, watch space) or when a new turn starts from idle, no longer on any tmux input. A monitor's first look settles older stamps the old way once, so upgrading doesn't resurrect them.

### Fixed
- Queue items stuck on "waits for idle" and finished threads shown idle instead of Finished: Claude's dim suggested prompt was read as a draft, so the thread never counted as ready.
- Unread cleared by just moving the mouse over an attached terminal (Claude asks for every mouse motion).
- Running sessions need `babysit restart` for both fixes.

## 2.17.0 — 2026-12-01

### Added
- `babysit codex --host` (Linux, regular + clone): your own `~/.codex` login in place, `--no-daemon` (no shared app-server daemon), authenticated effort server, Codex trust/update dialogs held like Claude's, nested `codex`/`claude`/`babysit` resolve to the session's shims.
- `--host --mudbox` / `--host --sandbox` (Claude, Codex): agent works in a per-thread scratch dir under its own OS sandbox (Claude sandbox settings; Codex permission profile, network off, native TUI so no live `babysit effort`). Secrets, tmux/docker/D-Bus/ssh-agent sockets and other sessions' files are denied; MCP off; agent args allowlisted; settings that widen the sandbox refuse the launch. Guard rails, not isolation. Claude needs bubblewrap + socat.
- Host forks: same agent, same workspace (native `--fork-session` / `codex fork`).
- Host transcript archive: only the session's own transcripts (Claude + subagents, Codex rollout + descendants).
- Recovered host sessions run in their own systemd user scope, so close still stops detached children.

### Changed
- No Docker needed for `list`/`watch`/`open` or host sessions; runtime deps are checked once the session's runtime is known. `recover init` needs Docker only for recoverable Docker sessions.
- Host run dirs moved to `${XDG_STATE_HOME:-~/.local/state}/babysit/run`.

### Fixed
- Control queue writes no longer follow a planted temp-file link (Docker too).
- Codex 0.171/0.172 trust/update dialogs and the 0.172 welcome logo no longer eat or block the launch prompt (Docker too).
## 2.16.0 — 2026-12-01

### Changed
- Web "where we're at" is now a catch-up, not an overview: three sentences — what the agent is doing or waiting on, what it needs from you (or nothing), the work ahead. Rewritten fresh each turn, aware of whether the agent is working or idle.
- New-thread sheet: Name is always visible under the first message, no longer tucked into Options.

## 2.15.1 — 2026-12-01

### Fixed
- Web thread: your own send scrolls back to the bottom; the reply you were reading stays open when a new one lands; long messages of yours get Show more; the last reply shows even when only lifecycle events are journaled.
- Web sends: Resend keeps the failed message until the new one is in and ignores a double click; timed-out or uncertain sends only count as delivered on an exact match; text typed while a send is in flight is no longer wiped; a rejected send can't borrow an earlier message's Delivered; image sends show Sending… until actually sent.
- Web rename: Escape cancels, Enter saves once. Queue reorder lands in the right slot while delivered items linger.
- Web menus: Tab closes them; very short windows scroll the menu instead of cutting it off.
- New-thread sheet: a preset's repo shows as the chip; the repo is preselected when repos load late or from a closed thread; arrow keys keep the highlighted repo in view.

## 2.15.0 — 2026-12-01

### Changed
- Web sidebar: rows are title · time over repo · agent · labels; launch flags moved to the thread's meta; Needs-you rows say why. Grouped by repo by default. Labelled Inbox · Asks · Outbox nav; sort, grouping and select live in one View popover. Selected row is a tint with a brand edge; row ⋯ shows on focus and the open row, right-click opens it.
- Web desktop home shows the status board (needs you · running · waiting · idle). Brief lives only in the home header; the app menu holds app things only. Theme is a segmented control.
- Web thread page is a messenger stream: oldest to newest, latest reply at the bottom above the composer, follows new turns. A one-line "where we're at" strip expands on its own after you've been away. Lifecycle events fold into one row; a live "working…" line replaces the "previous reply" caption. The human title is the heading; Notify left the header (bell-off mark when muted).
- Sending: delivery status sits on your message, with Resend / Drop on failure; nothing stacks above the composer. The queue is a chip (amber when a delivery is uncertain) that opens the list; Send has a ▾ for queue options (Ctrl/⌘+Shift+Enter queues).
- Thread ⋯ menu grouped (Organise · Session · Advanced · Archive/Close), same in rows; Mark read and Pin are header buttons.
- New-thread sheet: repo combobox preselects the open thread's or most recent repo and collapses to a chip; the first message is the main field; options fold into one summary line; Preset ▾ menu; sticky Launch with Ctrl/⌘+Enter.

### Fixed
- Web: composer double focus ring, hard cut-off under the composer, disabled Send looking enabled, timeline entries only expandable via a tiny chevron, the open thread's row styled as the keyboard cursor.

## 2.14.0 — 2026-12-01

### Added
- Experimental `--host` (Linux, Claude, regular + clone): the agent runs on this machine inside babysit's tmux, no container. Same monitor, rules, loop, list/web, effort/stuck/exit, resume and boot recovery. Babysit credentials only (setup-token or a babysit-configured API route), never Claude's own `/login`; nested `claude` in any shell keeps the session's account. Teardown stops the pane's systemd scope, so detached children go too. Refused with `--docker`, devices, ports, `--sandbox`, `--mudbox`, fork and non-Claude agents.
- `host` badge in `babysit list` and the web sidebar.

### Fixed
- Claude 2.1.330+ folder-trust and API-key dialogs no longer swallow the launch prompt: it waits and is typed once Claude is ready (Docker too). Rules, the loop, the watchdog and web messages never press Enter into a startup dialog.
- Resumed or recovered Claude sessions with a short history became ready again (readiness read a past prompt as the composer).
- Completion capture: hook failures are logged to `hook-errors.log` instead of silently dropping identity and replies; zsh hook runners accepted; Python < 3.11 works for Claude.
- `--env-exclude` warns when it drops keys the rc excludes by default.

## 2.13.2 — 2026-11-30

### Fixed
- Web thread ⋯ menus float above the page: no longer clipped by the sidebar, never scroll internally (flip above the button when there is no room below).

## 2.13.1 — 2026-11-30

### Changed
- Web new-thread sheet starts with Clone on (work in a durable copy); switch it off per thread.

## 2.13.0 — 2026-11-30

### Added
- Web app rebuilt as a thread app: sessions are threads in a triage sidebar (**Needs you** first: asks, stuck, logged out/limit, finished+unread, queue ran dry), with sort/group/search, pins, labels, fork tree, quiet + history drawers, recovery panel, state board, ⌘K palette, keyboard shortcuts, phone tabs with a swipe deck. Prefs sync across devices via the host.
- Thread page: "where we're at" summary + plan, latest final reply, TL;DR timeline of substantial turns with lifecycle events, built from native transcripts (terminal input included). Summaries use each agent's smallest model on the session's own login; `web: { summaries: false }` turns them off.
- Per-thread message queue: on idle, at a time, or repeat on idle. `--loop` is now the repeat item; edits survive restart/resume/recover; interrupted sends ask Resend/Drop. `babysit queue`, `launch: queue:` seeds a new thread.
- `babysit ask "…"` inside sessions: non-blocking questions for you, kept per repo, answered from the web and delivered on the agent's next idle.
- Web lifecycle via a host dispatcher service (`babysit web init` installs it, `--remove` uninstalls, `babysit web serve` runs it): launch, close (always confirms), resume, recover, restart, freeze, archive, rename, move account, bulk. Launches only inside allowed folders (`babysit web roots add ~/dev`); presets from repo `babysit.yaml`.
- Brief: what finished, open asks and stuck threads since the last brief you saw; on demand or after 2 h away.
- Live updates over SSE (`/api/stream`), retry-safe request ids, send keys, image attachments, offline outbox. New endpoints: threads, fleet, asks, brief, prefs, results, host, uploads.
- `babysit web roots [add|remove PATH…]` manages the allowed launch folders without editing YAML; `babysit rename`, `babysit restart --no-continue`.

### Changed
- `test:all` runs suites concurrently; e2e cases run in a bounded pool (`BABYSIT_E2E_CONCURRENCY`, comma lists in `BABYSIT_E2E_ONLY`/`SKIP`); CI runs as a 4-job matrix. New `test:slice` covers web launch → queue → ask → close.

### Removed
- Built-in Pushover alerts (logged-out and 90% usage pushes, account-switch notes) and `PUSHOVER_*` handling. `babysit auth check` still quietly re-verifies logins; a session pane showing a lost login still re-stages the host login and requests a check. Use a YAML rule with a `command:` action for your own notifications.

## 2.12.2 — 2026-11-29

### Fixed
- Claude model switch no longer aborts when a picker redraw briefly drops the cursor (2.12.1 regression).

## 2.12.1 — 2026-11-29

### Fixed
- `babysit model` on Claude Code 2.1.330 failed with a false "picker is clipped" (main thread and subagents alike): the picker's new un-numbered `▸ More models` row hid the cursor from the scanner. Listing now expands it and sees the full catalog (older models such as Opus 4.6, Fable 5.1); switching steps across it. Running sessions need `babysit restart`.

### Changed
- Claude model/effort results say "for the main Claude thread (subagents keep theirs)": a subagent's call drives the root session.

## 2.12.0 — 2026-11-20

### Added
- NPU passthrough: `/dev/accel/accel*` nodes (e.g. AMD XDNA on Strix Halo) join the GPU passthrough; `BABYSIT_NPU=1` marks it. `config.npu_memlock: true` lifts memlock for XRT's pinned buffers (opt-in: rootless Docker refuses it). XRT userland is not in the image.

## 2.11.0 — 2026-11-20

### Added
- Host GPU passthrough: Linux hosts with `/dev/kfd` or `/dev/dri` (AMD, Intel) pass each GPU node into every session with its device group (local daemon only: Docker Desktop's VM and remote hosts are skipped); `BABYSIT_GPU=1` marks it. Image ships Mesa Vulkan drivers + `vulkaninfo` (RADV verified on Strix Halo, gfx1151). `config.gpu: false` opts out. NVIDIA not covered.

### Fixed
- `--group-add` groups (Docker socket, `~/.agents`, GPU) now reach the agent user; `gosu` used to drop them, so `--docker` needed `sudo docker`.

## 2.10.1 — 2026-11-19

### Fixed
- Remote transcript archive hardening:
  - Binding refuses a bare mountpoint on `/`, even when the local archive has its own disk.
  - Shipping re-checks the share's device per file, so an unmount mid-ship stops instead of writing locally.
  - Pruning compares bytes; a partial walk, symlink or temp file keeps the sandbox.
  - Credential files and anything outside `volumes/`, `sandbox/`, `sessions/` never ship.
  - A timed-out ship keeps its lock until stale.
  - Rebinding starts a fresh status.

## 2.10.0 — 2026-11-19

### Added
- Remote transcript archive: `babysit config --transcripts-remote PATH` binds a mounted share (Samba/NFS). Sessions keep writing the local archive; every 10 min it ships to `PATH/<hostname>/`. Binding writes (or adopts) a `.babysit-archive` identity on the share, and shipping only runs while it is there, so an unmounted share never fills the local disk. Shipped sandbox copies idle for 7 days leave the local archive. `babysit config` shows the last ship or the failure.

## 2.9.0 — 2026-11-17

### Added
- Launch menu **Environment ▸** section: choose which `~/.babysitrc` variables each session gets. Variables are grouped by the comment above them (→/← expand, Space toggles a variable or a whole group); a `# default: false` line keeps a group out unless picked. Picks are remembered per workspace and kept through resume, restart and forks.
- `--env-exclude KEYS` (comma list; empty passes all) for scripted launches. Without it, plain `babysit <agent>` honours `# default: false` groups.

### Changed
- Excluded variables never reach the container: it gets a filtered rc copy, and credential discovery (Claude accounts, API keys, Git identity) skips them. Unpicking `GH_TOKEN` skips GitHub credentials entirely.

## 2.8.2 — 2026-11-17

### Fixed
- Babysit Web **Move to idle list** (and every other … menu action) failed with "Invalid request schema" on sessions whose monitor started before 2.8.0. Monitors now publish the actions they run; for older ones the menu shows only Open with a note, and the API answers 409 instead of queueing a request the monitor rejects. Restart those sessions on the host to enable web actions.
## 2.8.1 — 2026-11-16

### Fixed
- Web restart only forces (`--force`) after the second confirmation; a plain restart can no longer cut off a turn that started after the click.
- `prompts:` texts are typed as written: a prompt like `enter`, `Read AGENTS.md` or a command name is no longer read as an action.
- A session frozen before web access was enabled (or whose monitor started frozen) now appears on the web and can be unfrozen there.
- A finished web restart no longer brings a closed session back to the web list.
- An invalid `babysit:` rule in `~/.babysitrc.yaml` warns and is skipped instead of failing every launch.
- The web image builds its static app natively; the arm64 build crashed under QEMU, so 2.8.0 shipped no web image.

## 2.8.0 — 2026-11-16

### Added
- Babysit Web matches `babysit watch`: newest opened first, unread dots, an **Idle** list below (idle over a day or moved there), a **Show task titles** toggle, and a **…** menu per session (Open, Mark read, Move to idle list, Freeze/Unfreeze, Restart, asking twice unless idle). Frozen sessions stay listed so they can be unfrozen. New `POST /api/sessions/:id/actions`. Resume sessions to load the updated monitor.
- `prompts:` in babysit.yaml overrides the texts Babysit types on its own: `loop`, `watchdog`, `check_in`, `recovery`, `account_switch`. The generated yaml links to the defaults in `src/babysit/prompts.js`.
- Global `~/.babysitrc.yaml`: defaults < `~/.babysitrc.yaml` < `babysit.yaml` (or `--config`) < CLI flags. `config:` and `prompts:` merge key by key; a workspace `babysit:` list replaces the global one; `launch:` stays per workspace. `babysit init --global` writes it, asking Y/n before overwriting. `babysit config` shows it.

### Fixed
- `babysit init` prints what it wrote (its messages were hidden at the default log level).

## 2.7.2 — 2026-11-15

### Fixed
- `babysit mac unlock` on a Mac that is already unlocked types nothing (it used to type the password into the focused app, then press Return).
- Mac unlock preparation only runs for a real `unlock` step: a `run` script that merely mentions the word (typed text, a file name, a comment) no longer changes the Mac's settings, and scripts piped on stdin now get it too. A failed preparation makes the command fail.

## 2.7.1 — 2026-11-15

### Fixed
- `babysit mac unlock` now keeps the Mac unlocked. macOS relocked the screen the moment the Screen Sharing connection that unlocked it closed, which looked like a failed password. Unlock first sets `RestoreMachineState` off over ssh, then submits with Return instead of clicking a lock-screen arrow whose position differs between macOS versions (it missed on Monterey).
- Mac passwords (`password`, `unlock`) type slower: 0.5 s per character, `BABYSIT_MAC_SECRET_KEY_DELAY` to tune. Image update needed.

## 2.7.0 — 2026-11-14

### Added
- Reboot notice: `babysit recover init` now also installs `babysit-reboot-notice-<uid>.service`. Before a clean shutdown or reboot (automatic update reboots included) every live agent is told to stop and save a note, and the host waits until they are idle, two minutes at most. Crashes, power loss and forced reboots (`systemctl reboot --force`) give no notice. Raises logind's `InhibitDelayMaxSec` to 150s. Rerun `babysit recover init` to get it.

## 2.6.0 — 2026-11-14

### Added
- `--windows`: remote Windows PCs over OpenSSH (key) and Remote Desktop (built-in RDP, encrypted; FreeRDP + xdotool in the image), like `--mac`. `babysit windows add|list|check|enable|disable|forget` on the host (installs the key, admin accounts included); in session `ps` (PowerShell), `ssh`, `scp` (`win:` paths) and the GUI commands. `--devices` includes it. Image update needed.
- Windows users may be a Microsoft account email; `babysit windows ps` errors and output are plain text (no CLIXML)
- `babysit mac` / `babysit windows` open a form for name, host, user and password (hidden), with the setup steps shown below it. Re-adding prefills; an empty password keeps the stored one. Flags and pipes remain for scripts.

### Fixed
- `babysit mac list` and GUI commands no longer hang when a machine is off or unreachable (socket left open; VNC connect had no timeout).

## 2.5.1 — 2026-11-13

### Fixed
- Restart menu: Sandbox is refused (it has no conversation storage, so the resumed agent started blank); Agent and Clone show as fixed rows instead of failing on Enter; the session's Log setting is prefilled; a cleared Name or unchecked "Ignore host AGENTS.md" now sticks instead of reverting to the stored value.

## 2.5.0 — 2026-11-13

### Added
- `babysit restart <n>` in a terminal opens the launch menu prefilled with the session's switches, so Docker, devices, YOLO, loop, mode, name, ports or agent arguments can be added or dropped on restart. The agent and clone workspace stay; Esc cancels before anything closes. Batches, `watch` and scripts restart unchanged.

## 2.4.2 — 2026-11-11

### Changed
- `e` in `babysit watch` (and the post-detach list) leaves the cursor in place: it moves to the next session (the previous one, for the last row) instead of following the shelved session down to the idle list.

## 2.4.1 — 2026-11-11

### Changed
- `babysit watch` is navigable in any terminal, exactly like the list you land on after detaching: arrows + enter, numbers, space, `e`, `f`, `r`/`rr`, `i`, `?`. `--interactive` still forces the keys when stdin is not a terminal; piped output stays a plain live view.
- The idle list keeps sessions of the same repository next to each other (repositories ordered by their newest-opened session, sessions within by recency); `babysit open` numbers follow.

## 2.4.0 — 2026-11-11

### Changed
- Session numbers are one list everywhere: `list`, `watch`, `open`, `close`, `archive`, `restart`, `freeze` and `fork` all order sessions by when you last opened them, with sessions idle over 24h (or shelved with `e`) at the end, so `babysit open 3` opens the row `watch` calls 3. Numbers move when you open something. `babysit list` shows the same "Idle resumable sessions" section as watch. Sessions you never opened sink.
- Claude sessions default to the `opus` model (explicit `--model` and yaml still win). Saved sessions keep their stored model.
- Watchdog check-ins back off while the agent answers them with a bare `idle`: 15 → 30 → 45 → 60 min (multiples of `watchdog_waiting_s`), and start over after any other reply or when you type. Audit bullets in both nudges are now on their own lines. Running sessions need `babysit restart` to pick the nudges up.
- `babysit prune` only touches Babysit's own Docker resources: images of the Babysit repositories (never the current or in-use ones), stopped containers made from them, and the build cache. The global image and network prune is gone.

### Added
- The tmux status bar shows the model the agent is using (right side), read from the agent's screen: Claude's header and statusline (`◆ Opus 5.5`), Codex's footer. Needs the new image for Claude's statusline; running sessions need `babysit restart`.

### Fixed
- Claude's "initial prompt ready" check no longer needs the `Claude Code vX` banner, which a resumed conversation scrolls off (sessions reported "Agent input did not become ready"). The dangerous-command dialog test accepts Claude 2.1.322's new "automatically block" wording.
- A task title saved as a placeholder (host name, directory name) is hidden in `watch` instead of shown until the agent sets a real one.
- The pre-commit hook stages the lint fixes it makes.

## 2.3.2 — 2026-11-11

### Changed
- Help pages: `babysit watch --help` documents the ordering, the idle list and every key; `shell-init` and the overview mention `sit` and tab completion. (`babysit --help` is the full overview and `babysit <command> [subcommand] --help` the command's own page, as before.)

## 2.3.1 — 2026-11-11

### Fixed
- `babysit watch` saved tmux's default pane title (the host name) as a session's task title before the agent had set one; the host name now counts as no title. Shell-init completion is now checked in real zsh and fish. A session saved with the host name as title replaces it with the agent's next title.

## 2.3.0 — 2026-11-11

### Added
- `sit`: short name for `babysit` (`sit open`, `sit watch`). The installer and `babysit update` link it next to the binary (an existing different `sit` is left alone); `shell-init` defines it too, so `sit open` still moves your shell.
- Tab completion: `eval "$(babysit shell-init)"` (bash, zsh, fish) now also completes commands, agents, flags and subcommands, generated from the same registry as the parser. `babysit op<TAB>` completes to `open`/`opencode`. Re-run `shell-init` (reload your shell) to pick it up. zsh and fish are untested.

### Changed
- `babysit watch` (and the list after detaching): ↑/↓ select a session, enter opens it, space marks an unread one read, `e` moves it to the idle list (until its next finished turn); `f` freezes/unfreezes, `r` restarts (`rr` unless the session is idle, then forced), `?` lists the shortcuts; `i` shows/hides each session's task title (the agent's own terminal title, saved on the session record); typing a number still works. Sessions sort by when you last opened them (never by activity; never-opened ones sink), so numbers move when that changes (the cursor follows its session). Sessions idle over 24h (unread ones keep their dot) move to a condensed `folder/repo - name - Nd Nh` list ("Idle resumable sessions:") below the tree. `list`/`open`/`close` numbering is unchanged. On a terminal, the `Detached. Re-attach with…` / `To resume…` lines no longer print before the watch opens; the watch shows them as a dim line until the first key. Scripts keep the plain print.

## 2.2.1 — 2026-11-10

### Added
- `babysit mac password NAME` (also a `run` step) types the stored password into the focused field, so agents can answer macOS admin/auth dialogs without seeing it. The `--mac` prompt now says such dialogs are fine to answer. Needs an updated image.

### Removed
- `babysit model --benchmarks`: `Coding`/`Agentic` columns and `--sort coding|agentic`. Artificial Analysis retired both indexes (always null). Needs an updated image.

## 2.2.0 — 2026-11-08

### Added
- `--mac` (and `--devices`, now adb + ios + mac): remote Macs over SSH key + Screen Sharing (VNC). Register with `babysit mac add NAME HOST --user U` (password from a pipe or `--password-env`), then agents use `babysit mac ssh|sudo|scp|run|shot|click|type|key|scroll|unlock`. Passwords and keys stay in `~/.babysit/macs` (0700) and are uploaded into a session only when it asks for `--mac`/`--devices`, into a memory-only tmpfs; `babysit mac disable NAME` keeps a Mac from ever being uploaded. The agent is instructed never to destroy other users' data on the Mac.
- `babysit mac run NAME 'click 10 20; type hi; shot'` chains GUI actions on one connection (each call otherwise logs in again and typing waits ~2.5 s). Screenshots are shrunk to a 1568 px long edge and click coordinates map back; `shot --full` keeps the screen size.

### Changed
- The `--mac` agent prompt is ~1/3 the length: capabilities and guardrails, with details left to `babysit mac --help`.
- Device kinds (`adb`, `ios`, `mac`) come from one table (`src/devices/kinds.js`): flags, `--devices`, menu, yaml keys, audit questions, mode, prompt and container env derive from it.

## 2.1.0 — 2026-11-07

### Added
- OpenCode borrows the Codex ChatGPT login for its `openai` provider (access token only, refreshed from Codex, never written back to the host); its own OpenAI login still wins. With a ChatGPT subscription available, OpenCode defaults to it over OpenRouter. Nested `claude` and `codex` in OpenCode sessions stay logged in.

## 2.0.0 — 2026-11-07

### Breaking
- Antigravity (`agy`) support removed. Its stored sessions list but cannot resume, with a clear message.
- Claude in containers runs only on a setup-token (or an API key / Bedrock / Vertex / Foundry route); the rotating host `/login` and Keychain item are never copied in. No token: a Claude launch stops and names the fix. Import without a host `claude` or TTY: `echo "$TOKEN" | babysit auth init --claude-token --token-stdin [--name NAME]`.
- Launches make no model call to check logins: a local per-agent gate (usable / refreshable / unknown / missing) only stops a launch with no login at all. `babysit doctor --auth` and the scheduled checker still probe; the checker now enrolls every agent whose credentials are present.

### Added
- Transcript archive: every session's native agent transcripts (all messages, tool calls, tool results, per-turn token usage, subagents included) are mirrored to `~/.babysit/transcripts` every 10 min and at session end. Configure with `babysit config --transcripts PATH|off|default`; see README "Transcript archive".
- Claude account hot swap: on a limit, sessions switch subscriptions in place (token rewritten in Claude's credentials file, Esc + continue prompt), with no restart, even while attached (you type the continue). Needs the new image; sessions already running keep restart-based switching.
- Codex and OpenCode sessions carry a Claude account too (picked by headroom from cached readings), so nested `claude` calls are logged in.
- Per-launch event channel (`events.jsonl`) from agent hooks: turn start/end, session id, permission prompts, exit. The monitor uses it for running/idle, segment pacing (waits end when the turn ends) and session ids; pane reading stays as the fallback. Codex turn boundaries need the new image.

### Changed
- Help and README flag tables come from one flag/command registry; in-session commands are listed under their own heading; `--account` and `--token-stdin` documented everywhere.
- Credential sync state lives under `~/.babysit/credential-sync/` (survives reboots and tmp cleanup).
- Internal: one credential setup routine for macOS/Linux, launch split into phases with one failure handler, per-agent knowledge in adapters, shared inline readers.

## 1.68.1 — 2026-11-04

### Fixed
- Host `babysit help` names intelligence as the default benchmark sort.

## 1.68.0 — 2026-11-04

### Changed
- `babysit model` benchmarks default to intelligence sort (was coding); bare `babysit model` shows 35 rows (was 30). `--sort coding` restores the old order. Needs an updated image.

## 1.67.1 — 2026-11-03

### Changed
- Watchdog check-in nudge for waiting agents: audit the full process tree, subagents and their output files without filtering by name; for each live job say what it waits for and whether that can still happen, kill it if not; reply `idle` when all is well. Running sessions need `babysit restart`.

## 1.67.0 — 2026-11-03

### Changed
- Blue unread ● now clears on input, not on attach: typing or mouse-scrolling in the session (or replying from babysit-web) marks it read; just attaching or looking does not. A turn that ends while a terminal is attached is marked unread too, so a forgotten open terminal no longer hides it. Running sessions need `babysit restart`.

## 1.66.0 — 2026-11-03

### Changed
- `babysit watch`: sessions with an idle rule (`on: idle`, `--loop`) show the time to their next automated turn as grey `hh:mm` in STATUS while idle. Launch-yaml flags (`config:`, `on:`) are hidden unless `--all`; `babysit list` keeps them. Running sessions need `babysit restart` for the countdown.
- `frozen` status is grey, like `idle`.

## 1.65.0 — 2026-11-03

### Added
- `babysit list`/`watch`: a dot before idle session names. Blue ●: the agent finished a turn (running or waiting → idle) while no client was attached; it clears on the next attach, so the dashboard shows which sessions want a check-in. Grey ●: idle over 24 hours with nothing unread. Running sessions need `babysit restart` to load the markers.
- `babysit watch` clears the terminal when quit with Ctrl+C or q, leaving a clean prompt; opening a session is unchanged.
- `babysit archive` without selectors lists the grey-dot sessions and asks `Archive N sessions? [Y/n]`; `--yes` skips the question (required without a terminal).

### Fixed
- `babysit archive` printed its confirmations at debug level only; they show again.
- `babysit prune` keeps the clone (and so the image) of an archived session even after its tmux, monitor and container are gone.

## 1.64.0 — 2026-11-02

### Changed
- `babysit watch` warns on disk pressure instead of a flat build-cache size: a disk holding clones or Docker data that is under 15% free while Babysit's clones plus build cache take over 20% of it (clears at 20% free), or that is under 10 GB and under 15% free. The warning names the disk, its free space, and the split between clones and build cache. Clone sizes are now measured too (hourly, in the background, with `du`); free space is read live. The build-cache warning remains for caches over 200 GB (was 100 GB) since those stall launches whatever the disk size.
- `babysit prune` first shows what is reclaimable and where: build cache unused for 7 days, unused images (as a range: bytes no other image shares to the summed sizes), stopped containers, clones per age policy, interrupted-prune leftovers, and free space per disk. The Docker question and each clone policy carry their size; afterwards it reports the space actually freed per disk. `prune --list` shows the same table without prompts. Docker cleanup is skipped when Docker cannot be listed.

### Fixed
- `babysit prune` re-reads saved sessions right before deleting Docker containers and images, so a session saved while the confirmation prompt waited keeps its resources. Images tagged in several repositories (which `docker image rm <id>` refuses) are no longer attempted or counted.

## 1.63.0 — 2026-11-01

### Changed
- Web: sending is never blocked. The Send button reads "Interrupt" while the agent runs, the message goes into the active turn. The "Sending paused" pill, the `busy` API field and the 409 are gone. Running sessions need `babysit restart`: older monitors still reject messages during Babysit actions.

## 1.62.0 — 2026-10-31

### Added
- Web: Sessions tree under repository banners, like `babysit list`. Phone rows are one line (name, agent, status icon), so a large phone fits about 12 sessions instead of 4. CPU, RAM and attachment moved to the session page on phones; desktop keeps its columns.
- Web: a running agent shows a warning above the composer and sending stays enabled.

### Fixed
- Web: idle sessions showed "Running · Sending paused" indefinitely. A recovered session whose continuation failed (`blocked`) or was left uncertain (`sending`) held the input lock, and the lock was published as `running`. Activity is now always the observed state, a failed readiness probe no longer blocks web messages, and a delivered message settles it so rules resume. Uncertain deliveries and identity mismatches stay paused until `babysit recover <id> --no-continue`. Running sessions need `babysit restart` to pick up the monitor change.

## 1.61.0 — 2026-10-30

### Added
- `babysit update` also pulls a running `babysit-web` container's image and, when it changed, recreates the container through its own Compose project. Automatic updates do the same. Tag, bridge dir, proxy network, UID/GID and `BABYSIT_WEB_*` are recovered from the running container, so a fresh shell cannot fall back to defaults. Stopped containers stay stopped, `:local` builds are skipped, containers not started by Compose are pulled and need a manual recreate.

## 1.60.2 — 2026-10-29

### Fixed
- `babysit exit`: a failed keystroke into the pane (tmux timeout) no longer stops the monitor and cancels the forced close; a forced close that leaves the tmux session open is retried.

## 1.60.1 — 2026-10-29

### Fixed
- `babysit exit` left sessions open: Claude answers `/exit` with a "Background work is running" menu while shells or tasks run, and nothing answered it. Babysit now picks "Exit and stop tasks". The 30 s forced close counts from `/exit` (was from the request, so a long final turn could be cut off), stops the session's own container and pane directly instead of through the user close (whose workspace lock and ownership checks could refuse it), and retries 4 times instead of failing once. A turn that never ends is forced after 10 min.
- Detached monitors log to `~/.babysit/monitor-logs/<id>.log` (was `/dev/null`, which hid the failed forced close). Running sessions need `babysit restart` to pick both up.

## 1.60.0 — 2026-10-29

### Changed
- Agent containers no longer swap on Linux: memory limit = host RAM, zero swap allowance (macOS unchanged: Docker Desktop's VM is smaller than the Mac). An idle session pushed to swap took up to 34 s to show the first keystroke. Running sessions need `babysit restart` to pick it up.
- Launch no longer queues behind a busy Docker daemon: reachability uses `docker version` (was `docker info`, which stalled up to 92 s and aborted launches as "Docker is not running"), the daemon ID is cached per endpoint for a day (an expired one still beats a stalled daemon), the image ID and bootstrap-gate label come from one shared inspect that falls back to the last known ID after 1.5 s (gate then treated as unsupported), and the Watchtower check runs alongside the launch.
- Multi-account launches wait at most 1 s for usage headers, then pick from the last known reading (unknown when none) (a throttled usage endpoint cost every launch a round trip).
- `babysit prune` clears all build cache unused for 7 days (was dangling cache only, which let one host reach 425 GB).

### Added
- `babysit watch` warns when Docker's build cache tops 100 GB, measured hourly in the background, and points at `babysit prune`.

## 1.59.1 — 2026-10-29

### Fixed
- Containers now inherit the host timezone (`TZ` set to the host's IANA zone) instead of always running in UTC. Running sessions need `babysit restart` to pick it up.

## 1.59.0 — 2026-10-28

### Changed
- Stall watchdog: an agent waiting on background shells or subagents is no longer judged from its screen (a hung poll looks identical to a healthy one, and one "parked" verdict silenced two 10-hour stalls). Every `watchdog_waiting_s` (now 15 min, was 60) it is asked to check in on its background jobs, repeating until it runs again. Idle agents keep the Haiku judge. Running sessions need `babysit restart` to pick it up.

## 1.58.0 — 2026-10-28

### Added
- `babysit reset` (inside a session): once the current turn ends, clears the agent's context (`/clear` for Claude, `/new` for Codex and OpenCode) and types the configured initial prompt again, re-read from the yaml. Antigravity is refused.

## 1.57.0 — 2026-10-28

### Changed
- OpenCode with nothing signed in or configured (no stored login, provider config or `*_API_KEY`) now launches on `opencode/glm-5.3-flash-free`, the top free model by Artificial Analysis coding index, instead of OpenCode's own pick. Any login, provider setting or API key keeps the old behaviour; `--model` still wins.

## 1.56.1 — 2026-10-27

### Fixed
- Launch menu Account row: a mistyped `--account` stays selected so the launch rejects it (it fell back to auto); a failed quota probe shows `usage unknown` instead of a stale reading; a fork's auto reads `inherit` (it keeps the parent's account).

## 1.56.0 — 2026-10-27

### Added
- Launch menu: Advanced → Account row picks the Claude subscription (`auto` or a named one) and shows its % used; cached reading first, refreshed by one probe the launch reuses.
- `babysit list` / `watch` FLAGS show the session's yaml rules (`on:idle/30m`, `on:/error/i`, `on:"text"`) and `--config` file name; recorded at launch/resume.

## 1.55.3 — 2026-10-23

### Fixed
- YOLO auto-approval of Claude's bypass-immune prompts (dangerous `rm` etc.) works again on Claude Code 2.1.309, which can show a status notice (`+1 file edited before this session`) between the options and the footer. Running sessions need `babysit restart` to load the fix.
- The Claude dialog contract check reads the real Claude binary instead of Babysit's in-container `claude` shim.

## 1.55.2 — 2026-10-23

### Fixed
- `babysit freeze`: an interrupt after the pause was sent keeps the mark (reconciliation settles it) instead of leaving a paused container unmarked.
- A quick unfreeze + freeze between monitor ticks is acknowledged; stale-mark cleanup never erases a newer freeze; overlapping freeze batches wait for each other's locks instead of deadlocking.

## 1.55.1 — 2026-10-23

### Fixed
- `babysit freeze` waits for the session monitor to acknowledge it stood down (a babysit action still typing finishes first; 30s limit, then the freeze is rolled back) instead of a fixed delay.
- Freeze/unfreeze run under a per-session lock, so concurrent runs cannot leave a paused container unmarked.
- Ctrl+C during freeze rolls back marks not yet backed by a pause; monitors re-check every 30s whether Docker still backs a mark, keep it when Docker cannot answer or a freeze is still in progress, and clear it otherwise.

## 1.55.0 — 2026-10-23

### Added
- `babysit freeze <number|id|name|all>...` pauses session containers in place (`docker pause`: every process stops mid-step, nothing is killed); `babysit unfreeze` resumes them where they left off. Host only (`babysit mode`), Docker sessions only.
- While frozen the monitor stands down (no idle nudges, watchdog verdicts or auto-approvals queued into the paused pane) and restarts its timers on unfreeze. `babysit list`/`watch` show `frozen`; the tmux bar says `FROZEN`; `open` warns.
- `close`/`restart` unpause before stopping; recovery treats a paused container as alive; a monitor starting on a container that is no longer paused (reboot, Docker restart, outside unpause) drops the stale mark.

## 1.54.1 — 2026-10-23

### Fixed
- `watch --interactive`: Alt+digit no longer opens a session.

## 1.54.0 — 2026-10-23

### Added
- `babysit mode` prints `container` inside a babysit agent container and `host` everywhere else (keys off `BABYSIT_MODIFIERS`, not `/.dockerenv`).

## 1.53.2 — 2026-10-23

### Fixed
- `watch --interactive`: keys that send escape sequences (Delete, Page Up, modified arrows) no longer open the session matching their digits.
- Ctrl+C (or SIGTERM) cancels a selection still waiting on a redraw; a half-typed number resets when the list changes under it.

## 1.53.1 — 2026-10-23

### Fixed
- `watch --interactive` opens the session that was on screen even if the list shifted before the next redraw (picks by session id, not position).
- Ctrl+C always wins over a pending second digit; pasted or buffered keys are read one at a time.
- Quitting watch, or handing an attach to the shell wrapper, no longer waits on in-flight usage requests; SIGTERM/SIGHUP restore the terminal too.
- Live watch status: redraws triggered milliseconds apart no longer mark a running session idle.

## 1.53.0 — 2026-10-23

### Added
- `babysit watch --interactive`: type a session number to open it ("Press any number to open the session, or ctrl+c to close"); multi-digit numbers settle on Enter or a short pause.
- Detaching (ctrl+b d) or a session closing lands on `babysit watch --interactive` after `babysit open`, a session start or `fork`, on a terminal. The `babysit shell-init` wrapper loops there too; re-run `eval "$(babysit shell-init)"` (new shells pick it up).
- `babysit update --auto` asks "Enable automatic updates? Y/n". When on, any babysit command that knows of a newer release runs `babysit update` once in the background (log `~/.babysit/auto-update.log`, retried a day later on failure). Off by default.

### Changed
- `babysit watch` is live: panes sampled every second (was ~3s), instant redraw when a session starts, closes or is archived, drawn in place on the alternate screen and only when something changed, so no flicker.

## 1.52.1 — 2026-10-22

### Fixed
- `babysit open` (and the attach after `babysit fork`) now moves your shell to the session's base directory, the one it was started from, never its `--clone` copy, and does it before attaching, so detaching or backgrounding leaves you there. The old behavior cd'd into the clone after detaching. Needs the `babysit shell-init` wrapper; without it the `cd` line is printed (now labeled "Session directory").

## 1.52.0 — 2026-10-22

### Added
- `babysit clean --config FILE|DIR/`: strips full-line comments and blank lines from configuration yaml in place and keeps inline comments, for a config you are done editing. A directory means every `*.yaml|yml` in it. Multi-line values are untouched and a file is only rewritten if it parses to the same values; `--dry-run` reports without writing.

## 1.51.0 — 2026-10-22

### Changed
- The launch menu has a top-level **Devices** switch (ADB + iOS) in place of separate ADB and iOS rows, and a collapsible **Advanced** section: ADB, iOS, Ignore host AGENTS.md, Ports, Log and Args. Every `launch:` key now has a row, so `babysit init` can capture ports, log and agent arguments too.
- Only the top-level switches are remembered per workspace (Devices included); Advanced values never are. A remembered ADB-only default is dropped; ADB + iOS becomes Devices.
- Flags typed or read from `--config` prefill their rows and open Advanced when needed.

## 1.50.1 — 2026-10-22

### Fixed
- `babysit --port 5173 --name Blog` (flags, no agent) printed the help screen. It now opens the launch menu with the name, ports, log and switches (`--yolo`, `--docker`, ...) prefilled; `babysit fix --yolo` names the session `fix`.
- An unrecognized flag without an agent now says which flag it was and that agent flags go after the agent (`babysit claude --bogus`), instead of showing help.

## 1.50.0 — 2026-10-21

### Added
- `--ios`: sessions can drive an iPhone (iOS 16 and older) over the LAN through WebDriverAgent. `babysit ios add|up|list|forget` keeps a registry and the pair record in the shared `babysit-ios` volume; every `--ios` session starts a supervisor that relaunches the runner whenever it goes down. The image gains `pymobiledevice3` and `facebook-wda`.
- `--devices`: one flag for every device kind (`--adb` + `--ios`, future kinds later). The session prompt tells the agent which device powers it has.
- Launch `yaml` keys `ios` and `devices` (and an iOS row in the launch menu); `babysit audit` asks about them and `babysit init` writes them.

## 1.49.5 — 2026-10-21

### Fixed
- The shell-init wrapper's handoff files could leak: a wrapped babysit that started the tmux server passed their paths to every pane, so a babysit run there could write into another shell's wrapper. babysit now drops them from its environment at startup.
- Session names ending in a space lost it in the bash/zsh wrapper's attach.

## 1.49.4 — 2026-10-21

### Fixed
- Detaching (ctrl+b d) from `babysit open` or `babysit fork` could take 10–30s on a host under memory pressure: the babysit process waiting on the attach got swapped out and had to page back in. Under the shell-init wrapper babysit now exits before the attach and the shell runs `tmux attach` itself. Re-source the wrapper (open a new shell) to get it; without it nothing changes.

## 1.49.3 — 2026-10-21

### Fixed
- A `> quote` line inside an unsent multi-line Claude draft counted as a prompt marker, which could hide a real logout alert. Only `❯` (Claude) and `›` (Codex) count now.

## 1.49.2 — 2026-10-21

### Fixed
- 1.49.1 suppressed every Codex session logout alert: Codex's empty input box shows `› Ask Codex to do anything`, which read as a prompt typed after the error. An unsent Claude draft hid real logouts the same way. The live input box no longer counts; only a prompt submitted after the error means the session recovered.

## 1.49.1 — 2026-10-21

### Fixed
- The scheduled auth check could still rotate a running session's token: staging credentials ran Claude's `--version` pre-flight, which refreshes near-expiry tokens, before the deferral was decided. Staging now skips that pre-flight while sessions run.
- The rotation guard trusted the credential kinds the cached launch had. A launch with an env token, checked later without one, would probe the file and could rotate the token. It now checks the env this probe actually gets.
- `close`, `restart` and `archive` with several numbers read the session list once, so a session exiting mid-command can't shift later numbers.
- Session logout alerts fired for sessions that had recovered (the old 401 was still on screen) and for Codex prose quoting its error. The error now has to be the agent's latest output near the composer, with no prompt submitted after it, and Codex's error must start its line.

## 1.49.0 — 2026-10-21

### Added
- `babysit restart all --account NAME` (and with several numbers): moves the Claude sessions in the batch to that subscription and restarts the others as they are.
- `babysit archive 2 5 6` archives several sessions; numbers resolve against the list before the first archive.
- A session that shows a lost login gets the host login re-staged into its container, then its own Pushover alert if it is still logged out 15 minutes later. This covers a container token dying while the host login is fine. Only the agent's own error line counts, so a transcript that quotes logout messages never alerts.
- Claude on macOS (Keychain): the offline logout check now reads the Keychain item, like the Linux file check.

### Fixed
- Claude account auto-switch missed real limit screens. Checked against Claude 2.1.304's own rendering, it now catches the bare `You've hit your limit` (overage or unclaimed limits), the `●`/`⚠ Usage limit reached` lines, and the Opus limit picker.
- Pane checks for limits and lost logins counted raw rows. Claude pins its composer to the bottom, so a short transcript left the error above the scanned window and it was never seen. They now count non-blank lines.
- OpenCode 1.19.3 sessions never got their initial prompt or fork handoff: its composer placeholder changed from `...` to `…`. The `/update` banner was harmless.
- The scheduled auth check could rotate a refresh token a running session holds. Its container probe now waits while a session holds a near-expiry token, and each token rotation a session makes keeps the launch cache warm, so launches don't probe either.

## 1.48.1 — 2026-10-21

### Fixed
- `babysit restart N` no longer asks about a continue prompt for a session it will refuse anyway (sandbox, no captured session id, `--account` on a non-Claude session). The busy check still runs right before the close.

## 1.48.0 — 2026-10-21

### Added
- `babysit restart 1 6 3` and `babysit close 3 4 5` take several sessions. Numbers are resolved against the list before anything closes, so renumbering mid-batch can't hit the wrong session. Several restarts run detached like `restart all`. One refusal or failed close doesn't stop the rest.
- `babysit restart` without `--continue` asks once: `Do you want to send a continue command after restart? y/N`. Only a terminal is asked; scripts and the account switcher get no.

### Changed
- `babysit restart` moves Claude sessions to the subscription with the most headroom instead of keeping their current one. `--account NAME` still forces one.

## 1.47.1 — 2026-10-20

### Fixed
- Claude sessions with a running background shell showed `idle` instead of `waiting`. Claude 2.1.302 shortened its footer to `⏵⏵ bypass permissions on · 1 shell` (no `← for agents`), which babysit no longer recognised. Idle rules and `--loop` could then nudge an agent that was only waiting on its own background work.

## 1.47.0 — 2026-10-20

### Added
- `babysit open` moves your shell into the directory the agent works in (its clone, for `--clone` sessions) when you detach. A program can't change its parent shell's directory, so install the small wrapper once: `eval "$(babysit shell-init)"` in `~/.bashrc` / `~/.zshrc`, or `babysit shell-init fish | source` in fish. Without it, `open` prints the `cd` line.

### Fixed
- `babysit audit` described `launch.docker` as "run inside Docker". It now asks whether to give the session the host's Docker daemon, which is what it does (agents always run in a container). The `babysit.yaml` template comments the key too.
- Babysit Web no longer sits on "Opening Babysit…" forever when the server is unreachable. The cached app shell still loads offline, so it now says "Can't reach the Babysit server" (or shows the HTTP error) while it keeps retrying, then opens normally once the connection is back.

## 1.46.0 — 2026-10-18

### Added
- Read-only API keys for Babysit Web: `babysit web key add|list|remove NAME`. Send `Authorization: Bearer <key>` to any GET endpoint (`/api/status`, `/api/sessions`, `/api/sessions/:id`, `/api/me`); keys can't send messages. Only hashes are stored, changes apply without a restart, and `babysit web init` keeps them.
- API docs page in the Babysit Web menu, with copyable curl examples for your own origin.

### Changed
- Babysit Web redesign for calm and clarity: sessions come first (table-like rows on desktop, compact rows on phones), host totals and account usage move below. Limit names read `5-hour` / `7-day` instead of `five_hour`. Status shows as small tinted pills with icons. Buttons are small pills with full-size tap areas, and the menu is a tidy list with icons. Hairline surfaces replace heavy borders. Dark mode uses deep Solarized blue. Focus shows as a soft halo, and the first load shows skeleton rows.

## 1.45.0 — 2026-10-18

### Changed
- `babysit watch` shows only the session tree (with its USAGE column); the account usage panel moved behind flags. `--usage` shows the panel alone, `--all` shows both (the previous view). Diagnostic columns (tmux, IDs) are now `babysit list --all` only.

## 1.44.6 — 2026-10-18

### Changed
- `babysit watch` USAGE column draws the usage panel's bar (worst rate window, filled by share used) instead of a `low 19%` label.

## 1.44.5 — 2026-10-18

### Fixed
- `babysit restart` refused an idle Claude session with "shows no idle control". Claude 2.1.287+ has no idle-only footer, so restart now re-checks the pane after 1.5s: an unchanged composer footer is idle, a redrawing spinner is running.

## 1.44.4 — 2026-10-18

### Fixed
- Web interface account usage showed one Claude entry however many accounts you had. The host refresh now splits Claude per account (`babysit auth accounts`), and the panel labels each one (`Claude · work`).

### Changed
- The web Account usage panel is collapsible (open by default).

## 1.44.3 — 2026-10-18

### Changed
- `launch:` keys now default: a directory launch needs only the section and its `agent`; omitted keys take their defaults. `babysit init` writes keys at their default commented out and non-defaults live; `config:` already ships commented.
- `babysit audit` asks about unset keys that change behaviour (`mode`, `yolo`, `docker`, `adb`, `clone`, `loop`, `ignore_host_agents_md`): non-default answers are written live, defaults as commented lines that later runs skip. It no longer offers optional keys (`name`, `config:` tuning, `babysit:` rules), and `--yes` / non-TTY runs add nothing.

## 1.44.2 — 2026-10-18

### Fixed
- Nested `claude -p` inside a session now uses the session's Claude account, not the host login. Claude strips `CLAUDE_CODE_OAUTH_TOKEN` from the environment of everything it spawns, so sub-agents silently fell back to the default subscription (and its low usage). The image ships a `claude` shim ahead of the real one on PATH that reloads the chosen account (or the rc token) like the agent's own launch does. Needs a new image: `babysit update`, then new or restarted sessions.

## 1.44.1 — 2026-10-17

### Fixed
- `babysit watch` USAGE column showed the `default` account's headroom for a session on a newly added Claude account until the next 5-min refresh. Watch now refreshes as soon as accounts are added or removed, and a single-account reading never counts for a session on a named account (dash instead).

## 1.44.0 — 2026-10-17

### Added
- `babysit fork <number|id> [agent] [flags]`: continue a session in a new one. Share the tree or take a full clone snapshot (uncommitted, untracked, unpushed; mid-merge/rebase falls back to copy), chosen interactively with state-aware defaults (`--share`/`--clone`). Same agent forks its native chat; another agent gets a transcript handoff (`--no-history` skips). Inherits modes, config, model/effort, Claude account; `--regular`, `--no-yolo|docker|adb|loop` drop inherited switches. `--takeover` closes the parent. Launcher: `f`.
- `list`/`watch` nest forks under their parent at any depth; an exited parent stays as `exited` while a fork lives.
- `babysit watch` USAGE column: worst remaining rate window per session as `critical` (<5%), `low` (<20%), `fine` (<40%) or `plenty`. Extra usage, spend caps and balances don't count.
- `babysit audit --config FILE|DIR/`: fill missing `launch:` keys, fix bad values and unknown keys per item, offer optional defaults; diff before write, comments kept. Non-TTY reports only; `--yes` applies required fixes.
- Claude accounts: `babysit auth init --claude-token --name NAME`, `babysit auth accounts [remove NAME]`, `--account NAME`. Launch picks the account with most headroom; a limit hit restarts the session on the next account with chat resumed. `claude_account_auto_switch: false` turns switching off. Named tokens reach their container as a private file, never `docker -e`. `usage`/`watch` show one row per account.
- `launch:` yaml section: agent, name, mode, yolo, docker, adb, clone, loop, ignore_host_agents_md, ports, log, args.
- `babysit --config DIR/`: compose-style start of every `DIR/*.yaml`, detached, after an overview and `[y/N]` (`--yes` skips). Every key but `name` required; name defaults to the file name. Files whose session is still live are skipped, never duplicated. Runs in the current directory.
- Directory launches follow symlinked yaml, count sessions using an implicit `./babysit.yaml`, re-check right before each start, and name all-digit files by their full file name (`01.yaml`).
- `babysit --config FILE` opens the launch menu prefilled from `launch:`; ports, log, args and ignore_host_agents_md carry through.

### Changed
- `babysit init` opens the launch menu and writes its choice as a live `launch:` section; the rest stays commented.

## 1.43.0 — 2026-10-17

### Changed
- YOLO now accepts any Claude prompt that still blocks the session when its default answer is a plain yes (Yes, Continue, Accept, Allow, Proceed, Trust, …). Before, it only answered two fixed rm-safety wordings, so every new variant blocked until a release (e.g. `possibly-empty variable path`). Prompts are matched by their shape at the bottom of the pane, not by wording.
- Never accepted for you: model swaps (fallback or usage-limit offers), billing or extra-usage prompts, prompts whose default is not yes, and prompts raised by your own deny rules. `yolo_approve_dangerous_commands: false` still leaves every prompt to a person.

## 1.42.4 — 2026-10-16

### Fixed
- A single failed tmux liveness check no longer ends the monitor. One hiccup ended every monitor at once while their agents kept running unwatched: no YOLO approvals, no nudges, and the session listed as exited. The monitor now confirms over ~5s before it treats a session as gone. Repair already orphaned sessions with `babysit recover`.

## 1.42.3 — 2026-10-15

### Fixed
- YOLO: also answer Claude 2.1.296's bypass-immune `This shell -c script runs rm and could not be checked` prompt, including from subagents (`Bash command · from the <agent>` header, boxed command). It has no auto-deny countdown, so it blocked sessions until answered. Prompts caused by a person's deny rule stay manual.
- YOLO approval reads the dialog strictly from the pane bottom: question, Yes, No and footer must be the last four lines, and the reason must sit below the command box. Earlier versions could be tricked by an older dialog still visible above, or by warning text inside the command.

## 1.42.2 — 2026-10-14

### Changed
- `babysit watch` usage shows metered limits only, each with a meter: OpenRouter daily budget and free-model requests now get bars from used ÷ limit. Credit balances, lifetime spend, the `no credentials` line and the `babysit open` hint are gone from the dashboard; `babysit usage` keeps the full detail.

## 1.42.1 — 2026-10-14

### Fixed
- `babysit watch`: unlimited balances show `unlimited` next to the amount (`0 credits left` alone read as exhausted). The fold-up line reads `no credentials:`, not `signed out:`: keyring-only Codex logins land there because their reader can rotate tokens.

## 1.42.0 — 2026-10-14

### Added
- `babysit watch`: live dashboard, redrawn every 2s. The `list` tree without archived sessions (numbers unchanged) plus account usage: one row per limit window with meter, % used, time to reset; signed-out agents fold into one line. Usage refreshes every 5 min in the background, read-only (no Codex app-server).

### Removed
- `babysit list --watch`: now exits 1 pointing at `babysit watch`.
- Session list after detaching from or exiting a session (`babysit <agent>`, `babysit open`); only the re-attach or resume hint prints.

## 1.41.1 — 2026-10-14

### Fixed
- `babysit restart all` stops at the first session that closed but failed to resume (e.g. a broken image) instead of closing the rest, and names the `babysit resume` command to recover it. Skip reasons now print at the default log level; each session's metadata is reloaded right before its turn.

## 1.41.0 — 2026-10-14

### Added
- `babysit restart all`: restarts every unarchived active session, detached. Refusals (busy, sandbox, no native id) are skipped and listed; `--force` applies to all.

### Changed
- Watchdog nudge asks for action instead of `Status report`: collect finished background agents/shells and clean up, resume without asking, or reply `idle`. Fewer long summaries from healthy agents; the judge treats an `idle` reply as parked.

## 1.40.0 — 2026-10-13

### Added
- Web companion `GET /api/status`: one JSON document with live sessions, container CPU/MEM totals against the Docker host, and account limits per signed-in agent. `/api/sessions` entries gain `container`.
- Sessions page overview: Containers (running, CPU, memory with load meters) and Account usage (per-limit meters, reset times, read errors); each card shows its container's CPU · MEM.
- Monitors publish cached container usage into the bridge and refresh account limits every 5 min, once across all sessions.

## 1.39.2 — 2026-10-12

### Fixed
- Watchdog: a nudge waiting behind other input is dropped if you started typing after the verdict.
- Codex `waiting` requires the full native `N background terminal(s) running · /ps to view` line, so a reply quoting it stays `idle`.

## 1.39.1 — 2026-10-12

### Fixed
- Watchdog review fixes:
  - A nudge is dropped if you typed while the judge was thinking, or if the session became `stuck` or got an idle rule meanwhile.
  - Web companion input restarts the quiet stretch.
  - A judge that errors retries after a full threshold, not every second.
- The judge runs with the agent's own environment (`~/.babysitrc`, staged credentials, `CLAUDE_CONFIG_DIR`), so token-only logins work. Its timeout now kills the judge inside the container too.
- Codex `waiting` only reads the background-terminal line directly above the composer, not tool output quoting it.

## 1.39.0 — 2026-10-12

### Added
- Stall watchdog, on by default. Agents sometimes say they'll wait for a subagent, then never resume once it finishes. After 30 min idle (`watchdog_idle_s`) or 60 min waiting (`watchdog_waiting_s`), Claude Haiku reads the last 150 terminal lines inside the session container (Codex as fallback). If the agent stalled mid-task, babysit types `Status report`. One judgment per quiet stretch, so a session left alone for days gets one cheap check and no message unless it stalled. Skipped while `stuck`, and for idle when an idle rule or `--loop` already nudges; typing restarts the clock. `0` disables either threshold.

### Fixed
- Claude sessions with running background subagents show `waiting` instead of `idle`, so `--loop` no longer nudges while subagents work.
- Claude background shells stay `waiting` when the footer carries extra segments such as `· 1 feedback draft`.
- Codex sessions with a background terminal running show `waiting`.

## 1.38.0 — 2026-10-11

### Added
- `--adb` sessions remember devices. `babysit adb pair HOST:PORT CODE` pairs a phone once and records it in the shared `babysit-adb` volume (`devices/devices.json`). Every later `--adb` session reconnects it in the background at launch.
- Reconnect order: port 5555 → last Wireless debugging port → a scan of Android's dynamic range (37000–50000, about 2 s on a LAN). After a Wireless debugging connect, babysit runs `adb tcpip 5555` so later sessions connect directly until the phone reboots (`--no-tcpip` opts a device out).
- In-session `babysit adb [up|list|add|pair|forget]`. Launch log: `/tmp/babysit-adb-up.log`.

## 1.37.0 — 2026-10-11

### Removed
- Automated Claude re-login (`babysit auth relogin`, the browser driver, and the `GMAIL_USER`/`GMAIL_APP_PASSWORD` mail path). Cloudflare challenges the automated email sign-in, so it needed a human anyway; the one-year setup-token from `babysit auth init` covers it. Leftovers you can remove: the `babysit-relogin` Docker volume, `~/.babysit/relogin.json`, and the Gmail vars in `~/.babysitrc`.

### Fixed
- Usage alerts no longer repeat every 10 minutes once a limit is high. Claude's reset time drifts by a fraction of a second on every read, which counted as a new window each check. A window is now remembered until it resets, and each check sends at most one push listing every limit that crossed 90%.

## 1.36.0 — 2026-10-10

### Added
- Automated Claude re-login. With `GMAIL_USER` and `GMAIL_APP_PASSWORD` in `~/.babysitrc`, a confirmed Claude logout makes the checker log back in through a throwaway browser container before alerting. It mints a new setup-token or `/login` and installs it. It runs once per logout, at most 3 times a day, and `BABYSIT_RELOGIN=0` turns it off.
- `babysit auth relogin [--session-key]` runs it by hand. `--session-key` first seeds the browser with a pasted claude.ai session.
- Safeguards:
  - A login that lands on a different Claude account is never installed.
  - Every new login is proven with a container check.
  - Login emails count only when Gmail verified the sender's own DKIM signature, and each email is used once.

## 1.35.0 — 2026-10-10

### Added
- Every command and subcommand has its own help page, with what it does and examples: `babysit auth --help`, `babysit auth init --help`, `babysit claude resume --help`, or `babysit help <command> [sub]`. Inside a session, `babysit help [command]` covers effort, model, exit, stuck, loop, and usage.

### Fixed
- `babysit <agent> --config FILE` no longer also forwards `--config FILE` to the agent CLI. Codex rejected it, because its `--config` expects `key=value`.
- `auth init` no longer edits your own `CLAUDE_CODE_OAUTH_TOKEN` lines in `~/.babysitrc`. It replaces only the block it wrote earlier and appends the new one last, so it wins.

## 1.34.0 — 2026-10-10

### Added
- `babysit auth init` sets up the one-year Claude token: runs `claude setup-token`, verifies the pasted token with one prompt, saves it to `~/.babysitrc`. `--claude-token` replaces it, `--no-claude-token` skips.
- Claude usage keeps working on a setup-token: when the `/login` token cannot read usage, one 1-token Haiku request reads the session/weekly quotas from rate-limit headers, so 90% usage alerts keep firing.

### Changed
- A Claude logout alert under a setup-token says to rerun `babysit auth init --claude-token` (a fresh `/login` would not help).

## 1.33.0 — 2026-10-10

### Added
- Claude accepts a `claude setup-token` login: put `export CLAUDE_CODE_OAUTH_TOKEN=…` in `~/.babysitrc` and every session uses the one-year token instead of the rotating `/login` token.

### Fixed
- `babysit usage` reads Claude usage with the `/login` token first and falls back to `CLAUDE_CODE_OAUTH_TOKEN`; setup-tokens cannot read usage.

## 1.32.0 — 2026-10-10

### Added
- Faster logout alerts. The auth checker now runs every 10 minutes (rerun `babysit auth init` to pick up the new schedule) and checks in layers, cheapest first:
  - Offline, every run: a deleted credential file, or a Claude refresh token past its own expiry. Applies only when that file was the login's sole source, never for Keychain/Secret Service logins.
  - Host CLI probe once the last proof is an hour old, for logins that use the credential file alone: one ~3s prompt through your own `claude`/`codex` with every customization off (`--safe-mode`, no MCP, no tools, no session record). It only detects logouts; the 6h container check still feeds the launch cache. While a Babysit session runs, it waits until the access token is fresh enough that the probe cannot rotate a token the session holds; `--force` waits too.
  - Session monitors watch the pane: when the agent prints its own logged-out message, they run `babysit auth check <agent> --force` (at most every 15 min while it is still visible). The probe, not the pane, decides whether to alert.
- `babysit auth check [agent] [--force]` checks one agent right away.

### Fixed
- Pushover logout alerts now name the evidence, and a pending alert is dropped once the agent verifies again, so no stale "log in again" goes out after you fix the login.
- Claude's `Not logged in · Please run /login` / `OAuth session expired` probe output now counts as logged out (it was a generic failure, which never alerts). An MCP connector's `401` no longer does.

## 1.31.0 — 2026-10-10

### Added
- Every host `babysit` command sources `~/.babysitrc` at boot (bash, `set -a`, output discarded), so the hourly auth checker reads `PUSHOVER_*` and other keys from it without re-running `babysit auth init`. Child babysit processes skip re-sourcing.

## 1.30.0 — 2026-10-09

### Added
- `--adb` flag and launch-menu `ADB` toggle. Every session reuses one adb key pair from the shared `babysit-adb` volume, so a phone authorises babysit once, not once per container. The key is minted once under a lock, validated, and published atomically. Each session gets its own copy in `~/.android`, so sessions with different uids never fight over ownership. Also maps `host.docker.internal` (on Linux too). Network devices only (`adb pair` / `adb connect`); USB is not passed through.
- Image ships Android tooling by default: `adb`/`fastboot` 34 (new enough for `adb pair`), plus system-wide Python `uiautomator2` + `adbutils` for taps, swipes, text, element queries, and screenshots.

- Pushover alerts from the hourly `babysit auth check` daemon. It alerts when a verified agent logs out, and once per window when any usage limit (session, daily, weekly, credits) reaches 90%. It is a no-op unless `PUSHOVER_TOKEN` and `PUSHOVER_USER` are set; rerun `babysit auth init` to put them in the schedule.

### Fixed
- Babysit Web no longer logs you out on restarts, redeploys, or flaky connections. Sessions are signed cookies, not in-memory state. They last 30 days and renew on use. Only a real 401 shows the login page; other errors retry.

### Changed
- Image base `node:24-slim` (Debian 12 bookworm) → `node:24-trixie-slim` (Debian 13, current stable; Python 3.13). The codename is pinned so the base no longer drifts with the `slim` tag.

## 1.29.0 — 2026-10-09

### Changed
- Claude sessions now launch with `--model default` (Claude Code's recommended model, Opus 5.5 today) instead of `--model best` (Fable 5.1). Fable has its own much smaller weekly cap, and at the default medium effort Opus 5.5 scores higher on the Artificial Analysis intelligence index (51.2 vs 48.9) at under half the cost per task. Pass `--model best` to opt into Fable; an explicit `--model` always wins.

## 1.28.0 — 2026-10-09

### Changed
- `babysit usage` renders each agent as a table (`limit · used · remaining · resets`) instead of dot-separated lines. Used and remaining percentages are colored green below 50%, yellow below 70%, red above. Resets read `in 2d 6h` / `in 3h 12m` / `now` with the local date dimmed beside them. Long provider decimals are trimmed to two places; columns no agent fills are dropped. Colors respect `NO_COLOR`, `TERM=dumb`, non-TTY output, and `FORCE_COLOR`. `--json` is unchanged.

## 1.27.1 — 2026-10-08

### Fixed
- Claude's newer footer `2 shells, 2 monitors · ← for agents` (comma-separated counts, `›` composer, agent rows below the footer) now keeps the session in `waiting`, so idle rules no longer fire while background shells or monitors are still running. Any non-zero count holds; `0 shells, 0 monitors` returns to idle.

## 1.27.0 — 2026-10-08

### Added
- `babysit resume` shows the newest 10 history rows by default. `-n N` shows N rows; `--all` now shows every workspace and every row. Row numbers stay aligned with the full history, so `babysit resume 12` still works when only 10 rows are shown.
- `babysit exit` asks `You may only exit if the user explicitly told you to do so, not because you are done. Exit? Y/n` before queueing the exit. Enter, `y`, or `yes` confirms; `n` cancels; without a terminal on stdin (agent tool calls) it refuses and points at `--yes`, which skips the prompt. `--status` without an id is rejected rather than treated as an exit.

### Changed
- The system prompt now tells agents to run `babysit exit` only when the user explicitly asks to end the session, never because their work is done.

## 1.26.1 — 2026-10-08

### Fixed
- `babysit prune` no longer fails every run on a quarantined clone with root-owned files (`EPERM: chmod`). Such trees are deleted through a root container on the Babysit image; if that fails, prune prints the `sudo rm -rf` path once and continues to the listing.

### Changed
- The YOLO system prompt now says autonomy applies to tasks explicitly given in the session, that branch names, repository state, and notes are context rather than instructions, and that the agent should ask for a task when none was given. (Committed after the 1.26.0 release was cut, so 1.26.0 binaries do not carry it.)
- CI caches the pinned Codex and Claude Code CLIs between regression runs instead of reinstalling them each time.

## 1.26.0 — 2026-10-08

### Added
- `run_on_start: true` on an `on: idle` rule fires the action on the first idle (30 seconds of quiet) instead of waiting a full `timeout`; later fires use the timeout. `--loop` keeps the flag when it overrides the idle action.

## 1.25.3 — 2026-10-08

### Fixed
- `--config FILE` idle rules now win over `--loop`. The launch menu remembers the loop toggle, so a config with its own `on: idle` action was silently replaced by `./LOOP.md` or `~/.agents/LOOP.md`. Relative `.md` actions (`do: ./FILE.md`) also resolve beside the config file first, so a config outside the workspace finds its own instruction files. Named `config.commands` keep precedence over same-named files, and a clone session runs the clone's copy of markdown named by an in-tree config.

## 1.25.2 — 2026-10-07

### Fixed
- A host re-login seen by credential sync before the container transport connected was recorded as delivered without being pushed; a later pull of the container's older token could then overwrite the new host login. Such changes are now deferred until the transport connects and pushed then.

## 1.25.1 — 2026-10-07

### Fixed
- `babysit restart` guards after review: refuses sandbox sessions, requires a recognised idle/waiting control checked right before closing, requires a captured native session id unless `--force`, and keeps the launch's credential profile and agent arguments across close and resume. `--force`/`--detach` parse before the selector too. X clipboard tools get `>/dev/null` so tmux input never stalls.

## 1.25.0 — 2026-10-07

### Added
- `babysit restart <number|id>` rebuilds a session on the current Docker image without losing the conversation: graceful close (credentials flush to the host), then resume by the agent's native session id. It refuses unless the agent shows an idle or waiting control and a native session id is known, `--force` overrides both; sandbox sessions are never restarted. The launch's credential profile and agent arguments carry over. `--detach` skips the attach. Prints whether the image changed.
- A plain mouse drag in a babysit tmux session now copies to the system clipboard and leaves copy mode, no Option or Shift needed. Uses `pbcopy`, `wl-copy`, or `xclip`/`xsel` under X when present, and tmux's OSC 52 forwarding otherwise (needs a terminal that allows clipboard writes). Scroll-wheel scrollback is unchanged.

## 1.24.1 — 2026-10-07

### Fixed
- Credential sync now connects before the bootstrap gate opens, so a lost release acknowledgement can no longer drop a token the agent rotated. Headless probes never defer their upload.

## 1.24.0 — 2026-10-07

### Changed
- Launch uploads credentials and generated config into the *running* container instead of the stopped one. A stopped-container `docker cp` mounts the rootfs and took 5 to 10 seconds on a busy daemon; into a running container it takes milliseconds. The image entrypoint now parks on a bootstrap gate until the launcher has staged files and registered credential recovery, then releases it with one `docker exec`. Images without the `babysit.bootstrap-gate` label (older pulls, pinned recovery images) keep the previous stopped-container path. Pull the new image with `babysit update` to get the faster start.

## 1.23.0 — 2026-10-07

### Added
- `babysit list` prints an orange "New babysit version available" line when GitHub has a newer release. The check is cached for six hours in `~/.babysit/latest-version.json` and refreshes in the background, so listing never waits on the network.

### Changed
- `babysit list` CPU figures are a share of the whole Docker host, not per core: 150% on a four-core host shows as 37.5%. The totals row and its color follow.
- Session monitors poll less: the native identity probe idles to every 30s once an identity is known and the web completion reader polls every 5s. Each poll is a `docker exec`, and eleven sessions were putting ~14 execs per second on the daemon.

## 1.22.1 — 2026-10-07

### Fixed
- `babysit list --watch` says when every running session is archived instead of claiming there are none.
- `babysit model --help` no longer promises only complete benchmark rows.

## 1.22.0 — 2026-10-07

### Changed
- `babysit model` no longer drops models that lack a coding or agentic score; missing metrics show as `—` and sort last. `--all` is accepted but changes nothing.

## 1.21.0 — 2026-10-07

### Changed
- `babysit list --watch` hides archived sessions; selector numbers stay the same as in the plain list, so `babysit open <n>` is unaffected.

## 1.20.0 — 2026-10-07

### Added
- `babysit loop` inside a session toggles `--loop` live: the idle rule, the FLAGS column in `babysit list`, the tmux bar label, and resume all follow. It prints "Looping is now enabled" or "Looping is now disabled".

## 1.19.1 — 2026-10-07

### Fixed
- `babysit --config FILE` (no agent) opens the launch menu and keeps the config file for the chosen session.

## 1.19.0 — 2026-10-07

### Added
- `--config FILE` uses any YAML file instead of `./babysit.yaml`; the path is stored on the session so the monitor, resume, recovery, and clone creation read the same file.
- `babysit init` asks for the config file name (or takes it as an argument) and prints the matching `--config` hint.

## 1.18.1 — 2026-10-07

### Changed
- `babysit init` writes a fully commented `babysit.yaml` that documents every setting and rule form; nothing in it is active until uncommented.

## 1.18.0 — 2026-10-07

### Changed
- Launching no longer writes a `babysit.yaml` into the workspace; a missing file means the defaults. `babysit init` writes the commented default file on request and refuses to overwrite one.

## 1.17.0 — 2026-10-06

### Added
- `babysit list --watch` redraws the listing in place every 2 seconds with full colors. External `watch` pipes the output and older versions drop the 256-color orange and greys.

## 1.16.2 — 2026-10-06

### Fixed
- Archived rows and the idle status use fixed 256-color greys, so they stay visible and subdued under remapped palettes such as Solarized.

## 1.16.1 — 2026-10-06

### Added
- `babysit archive <number|id|name>` dims a session and moves it to the bottom of its workspace in `babysit list`; a workspace whose sessions are all archived is dimmed and moved to the bottom of the list. `babysit open` un-archives. `open`, `close`, and `archive` numbers follow the displayed order.

## 1.16.0 — 2026-10-06

### Added
- `babysit exit` inside a session ends it gracefully: the session is marked intentionally closed, the agent receives `/exit` once its composer is idle, and a forced close follows after 30 seconds if it never quits. The system prompt tells agents it exists.
- `babysit stuck` inside a session shows the session as red "stuck" in `babysit list` until the user types into its tmux session or sends input from the web companion.

### Removed
- `on: plan` and `on: choice` rules and the per-agent pattern tables behind them. Every supported agent has a native bypass mode and plan UI; the patterns had been frozen since May and misfired on current Claude footers.
- `do: shift_tab` and `do: accept`; `enter` is the only key action.
- `config.lines_for_literal_match` and `config.lines_for_regex_match`; literal and regex rules always look at the last 10 pane lines.
- `timeout` on literal and regex rules (they fire as soon as they match; a timeout there now warns). Idle rules keep theirs.

### Fixed
- `--loop` keeps a custom `timeout` on the idle rule instead of silently reverting to `idle_timeout_s`.

## 1.15.1 — 2026-10-06

### Fixed
- Git-mode clones keep every branch, tag and remote-tracking ref, read dirtiness without touching the source, carry wholly ignored folders as a unit instead of walking dependency trees, and fall back to copying when the repository declares attribute filters such as LFS.
- The monitor's usage sampler finishes an in-flight sample before shutdown, never blocks on the session record lock, and retries a failed host capacity read only every ten minutes.

## 1.15.0 — 2026-10-06

### Added
- `babysit list` colors the status column (grey idle, green running, orange waiting) and ends with a totals row colored against the Docker host's cores and memory (green under 50%, yellow under 70%, red above).

### Changed
- Container CPU/MEM are cached on the session record by each session's monitor every 30 seconds; `list` reads the cache instead of calling Docker. Memory shows whole MiB with a space before the unit. Sessions started before this version show `-` until relaunched.
- The TMUX attachment column moved to `list --all`.

## 1.14.0 — 2026-10-06

### Added
- `--clone` on a repository clones its committed state with `git clone` instead of copying the working tree, then carries untracked and ignored files matching `config.clone.carry` (`.env`, `.env.*`, `.notes`, `babysit.yaml` by default). A 285 MB workspace now clones in about a second instead of twenty.
- `config.clone.changes: true` carries uncommitted edits (staged and unstaged state kept) and untracked files; `config.clone.depth` clones shallow history; `config.clone.mode: copy` keeps the working-tree copy.
- `config.clone.exclude` skips names at any depth in both modes; `node_modules` by default.
- macOS working-tree copies use APFS file clones when the filesystem supports them.

### Changed
- The clone prompt tells the agent that dependencies and ignored build output are absent.

## 1.13.2 — 2026-10-06

### Fixed
- `babysit list` samples only running Babysit containers, so CPU/MEM no longer show `-` on daemons with many containers where a full sample exceeded the deadline.

## 1.13.1 — 2026-10-05

### Changed
- `babysit list` gives the container usage sample a 4-second deadline so a sluggish Docker daemon cannot stall the listing; usage shows `-` instead.

## 1.13.0 — 2026-10-05

### Added
- `babysit list` shows each session container's CPU and memory usage, sampled with `docker stats` alongside the pane check.

## 1.12.1 — 2026-10-03

### Added
- Session listings separate workspace trunks with a blank line.
- A launch that had to run a real authentication probe suggests `babysit auth init`; `babysit config` shows whether the checker is installed.
- `babysit auth init` enables user lingering on Linux so the checker runs while logged out; `--no-linger` opts out.

## 1.12.0 — 2026-10-03

### Added
- `babysit auth init` installs an hourly host-level authentication checker (systemd user timer on Linux, launchd agent on macOS); `babysit auth check` re-verifies cached logins older than 6h and yields to a starting session; `babysit auth status` shows cache ages.
- Launch shows a live `Starting <agent>: <step>` line and names any startup step slower than 5 seconds.

### Changed
- The base system prompt tells agents to read `~/.agents/AGENTS.md` first, before anything else.
- Authentication cache identity hashes only the login-identity fields of `~/.claude.json`, not the whole file.
- Running sessions re-stamp the authentication cache each time they write a rotated token back to the host.
- A launch waiting behind another authentication check now says so instead of appearing hung.
- Startup asks the Docker daemon for its identity once instead of twice.

## 1.11.0 — 2026-10-02

### Changed
- Render `list`, `open`, and `close` session listings as a tree: one trunk per workspace directory, numbered session leaves beneath it.
- Verify only the launched agent's authentication at startup; `doctor --auth` still covers every installed agent.
- Upload staged credentials as one tar stream instead of one `docker cp` per file; symlinks in staging are refused.
- Recognise Claude Code 2.1.287's permission-mode footer when waiting for the initial prompt.
- Skip the fixed startup grace delay once the agent's TUI is on screen.

### Fixed
- Watchtower inspection no longer times out: `docker ps` runs without per-container size computation.
- Startup no longer stalls 60 seconds and drops the initial prompt on current Claude Code versions.
- Startup no longer re-probes an unauthenticated bystander CLI on every boot.

## 1.10.2 — 2026-10-01

### Changed
- Default Claude to medium effort; preserve explicit effort overrides.

## 1.10.1 — 2026-09-30

### Fixed
- Show only the image version in update output; omit the image hash.

## 1.10.0 — 2026-09-30

### Added
- Show downloaded image versions and IDs; distinguish unchanged images.

### Fixed
- Give Docker pulls the full 120-second update timeout.

## 1.9.4 — 2026-09-30

### Fixed
- Preserve populated cache ownership during authentication probes.

## 1.9.3 — 2026-09-30

### Fixed
- Avoid shared cache initialization races during parallel authentication.

## 1.9.2 — 2026-09-30

### Fixed
- Scope Claude effort readback to its live picker.
- Compile storage tests for the Docker image architecture.

## 1.9.1 — 2026-09-30

### Fixed
- Preserve Linux clone metadata with rsync, including hard links and xattrs (#2).
- Reject stale Claude model/effort confirmations (#3).
- Recognize combined and persistent dim styling in Claude suggestions (#4).

## 1.9.0 — 2026-09-30

### Added
- Show `waiting` while Claude background shells outlive its foreground reply.
- Preserve waiting status in CLI and web; defer idle-rule triggers while waiting.

### Fixed
- Relocate Claude worktrees created at Docker’s `/workspace` mount.

## 1.8.3 — 2026-09-30

### Fixed
- Clone repositories containing Claude worktrees without linking back to source.
- Preserve nested worktree isolation across host and container paths.

## 1.8.2 — 2026-09-30

### Fixed
- Keep bundled OpenCode outside the persistent npm volume so image updates take effect.

## 1.8.1 — 2026-09-30

### Fixed
- Explicitly install latest agent CLIs and refresh image layers on reruns.
- Log bundled agent versions; test Codex 0.159.2 and Claude Code 2.1.285.
- Dismiss initially clipped Claude pickers; follow the current native catalog.
- Install OpenCode through npm to avoid GitHub release lookup failures.

## 1.8.0 — 2026-09-30

### Added
- Append 30 coding-ranked benchmarks to bare `babysit model` listings.
- Preserve available models when benchmark retrieval fails or lacks a key.

## 1.7.1 — 2026-09-30

### Changed
- Shorten container prompts; keep mode boundaries and essential tool hints.
- Remove conflicting workspace and host-isolation claims.

## 1.7.0 — 2026-09-30

### Added
- Add model benchmarks, coding-first sorting, cost/task and cost/point.
- Filter authenticated CLI providers; use `--all` for incomplete metrics.
- Add benchmark limits, JSON output and a shared 15-minute container cache.

### Fixed
- Keep host benchmark caching active when `flock` is unavailable.

## 1.6.1 — 2026-09-29

### Fixed
- Resolve Claude versioned/dated model IDs from live family descriptions.
- Dismiss clipped Claude model pickers instead of leaving the modal stuck.
- Recognize wrapped confirmations and mid-turn notices on narrow terminals.
- Preserve dim composer borders when ignoring Claude prompt suggestions.

### Added
- Real Claude picker regressions in CI; optional subagent control smoke test.

## 1.6.0 — 2026-09-29

### Added
- `--clone` lists unreadable source paths with the exact `chmod`, offers to run it, and retries.
- YOLO answers Claude's bypass-immune "Dangerous rm operation" prompt (`yolo_approve_dangerous_commands`).
- `npm run test:claude-dialog`: live drift report for that prompt after Claude updates.

### Fixed
- Web: stop the orphan sweep dropping a queued message when a slow disk ages its file.
- Keep agent-requested Claude `/model` from orphaning its picker on slash autocomplete.
- Confirm Claude model/effort switches made mid-turn instead of reporting timeouts.
- Treat Claude's dim suggested prompt as an empty composer, not a user draft.
- Scan Claude 2.1.283's wrapping, scrolling picker; reject update-only models.
- Accept Claude API model IDs (e.g. `claude-opus-5-5`) and list ambiguous matches.

## 1.5.1 — 2026-09-26

### Fixed
- Sync Codex host re-login promptly through a debounced credential watcher.
- Retain credential state during incomplete host login writes.
- Respect host Codex logout without restoring credentials or blocking cleanup.

## 1.5.0 — 2026-09-24

### Added
- Prune unused Docker resources while preserving saved sessions and volumes.

## 1.4.0 — 2026-09-24

### Added
- Resume sessions by history number, including explicit-agent and `--all` forms.
- Recover sessions by the numbers shown in `recover --dry-run`.

### Fixed
- Preserve literal agent arguments after `--` without forwarding resume selectors.

## 1.3.0 — 2026-09-23

### Added
- Close active sessions by their `babysit list` number: `babysit close 1`.

## 1.2.2 — 2026-09-23

### Fixed
- Avoid duplicate Escape during native-control cleanup and handle nested effort dialogs.

## 1.2.1 — 2026-09-23

### Fixed
- Preserve queued web input during terminal-control polls.
- Close owned native dialogs after a control request times out.

## 1.2.0 — 2026-09-23

### Added
- Add session-scoped model switching and native Claude/Antigravity effort controls.
- Queue terminal controls safely with expiry and request status.
- Add host/container account usage for Claude, Codex, and OpenRouter.

## 1.1.2 — 2026-09-20

### Fixed
- Capture completed Codex replies after resuming app-server threads natively.
- Wait for the resumed test agent before sending its exit command.

### Added
- Verify real Codex completion capture across normal and YOLO resumes.

## 1.1.1 — 2026-09-20

### Fixed
- Preserve Codex resume/fork permissions through native launch.
- Follow historical resume IDs to their current live or retryable launch.
- Wait for native Antigravity exit before test cleanup.

### Added
- Exercise real Codex resume and permission changes in CI.

### Removed
- Remove Antigravity-specific setup from README.

### Changed
- Condense README into a command-first quick reference.
- Use native Codex resume with permissions; omit live effort controls.

## 1.1.0 — 2026-09-11

### Added
- Show effective paths, menu defaults, and setup status with `babysit config`.
- Report recovery installation, enablement, and runtime state separately.

## 1.0.0 — 2026-09-11

### Breaking
- Replace Gemini CLI with Antigravity (`babysit antigravity` / `babysit agy`).
- Reject legacy Gemini sessions; start a new Antigravity conversation.

### Added
- Carry native Antigravity credentials, settings, hooks, and conversation state.
- Verify interactive completion and exact resume with the real `agy` binary.
- Preserve accepted workspace trust and native keyring credential origins.

## 0.44.0 — 2026-09-10

### Added
- Support `BABYSIT_HOME` for host storage, boot recovery, and web Compose mounts.
- Check storage access as the service account before installing boot recovery.

## 0.43.5 — 2026-09-10

### Fixed
- Preserve clone lock write errors instead of reporting false contention.
- Keep temporary lock cleanup from masking storage errors or stranding an acquired lock.
- Publish complete clone lock records; leave no phantom lock after ENOSPC.

### Changed
- Test interactive prune and recovery from real filesystem exhaustion.

## 0.43.4 — 2026-09-10

### Fixed
- Discover live sessions when web access is initialized after launch.
- Deliver queued web messages fairly and tolerate concurrent request claims.
- Keep web messages pinned to the agent pane after terminal pane switches.
- Keep background Codex diagnostics out of the interactive terminal.
- Replace the hamburger dropdown with a full-height sliding drawer.

### Changed
- Gate CLI and web changes with browser, tmux, and Docker regression tests.

## 0.43.3 — 2026-09-09

### Fixed
- Validate boot executables and Docker access with the service account’s environment.
- Use absolute Ubuntu administration paths through sudo.
- Include boot dependency directories in required service mounts.

## 0.43.2 — 2026-09-09

### Fixed
- Prompt for sudo authentication when installing boot recovery from a terminal.
- Explain how to authorize unattended recovery-service installation.

## 0.43.1 — 2026-09-09

### Fixed
- Prefer verified plain Chrome indexes when compressed repository metadata lags.

## 0.43.0 — 2026-09-09

### ✨ Added
- Add manual `babysit recover [id]`, dry-run/JSON output, and optional continuation suppression.
- Add `babysit recover init` to install per-account Ubuntu boot recovery.
- Add `babysit close <id>` for intentional closure across reboots.

### Fixed
- Persist recovery intent, native conversation identity, and crash-safe registry updates.
- Resume exact conversations with original launch settings; repair missing monitors without duplicate agents.
- Retain interrupted clone workspaces and recover boot-stale locks and credential scratch files.
- Report uncertain continuation delivery and unsupported recovery prerequisites.
- Honor completed-before-shutdown exits and saved credential profiles.
- Let close resolve original IDs through replacement recovery launches.

## 0.42.0 — 2026-09-08

### ✨ Added
- Add a keyboard launch menu for bare `babysit` and session-name arguments.
- Remember menu settings per workspace, with global fallback for new projects.

## 0.41.0 — 2026-09-08

### Added

- Add persistent light/dark/system themes and fluid text with size controls.
- Add mobile Reply shortcut, busy-state drafting, and code copying.
- Show heartbeat freshness and identifiable message delivery feedback.

### Changed

- Refine colors, typography, card density, and mobile app navigation.
- Keep terminal output below the reply flow; constrain desktop reading width.

### Fixed

- Preserve unknown activity and disable sends during connection failures.
- Bound stalled requests and prevent older polls replacing newer state.
- Retain request IDs so delivery results match their queued messages.

## 0.40.0 — 2026-09-08

### ✨ Added
- Add `babysit effort [level]` for managed Codex and OpenCode sessions, with model-specific levels and changes between requests in a running turn. OpenCode uses a plugin override; `default` restores its TUI selection.

### 🐛 Fixed
- Fix activity publication and session parsing with older tmux versions that require exact pane targets and sanitize tab separators.
- Refresh `babysit list` activity from live panes; recognize idle controls despite countdown redraws and keep static interrupt controls running. Report unreadable panes as `unknown`.
- Honor explicit agent model flags without also injecting a default model.
- Preserve existing Codex TOML settings when staging container configuration; handle equivalent key syntax and report invalid input before staging.
- Show only the latest completed agent reply in the web interface; keep terminal output in a separate collapsed view.
- Show the active-session list after agent exit (including `/exit`), as well as detach.
- Show a concise failure message when `babysit update` cannot pull `~/.agents`, without Git's multiline error output.

## 0.39.2 — 2026-09-07

### Changed
- Default Codex to `gpt-6-astra` with `medium` reasoning.

### 📚 Documentation
- **The README is now a focused operator quick reference.** Installation,
  modes, session commands, supervision, web setup, and development remain easy
  to scan without implementation history.

## 0.39.1 — 2026-09-04

### 🐛 Fixed
- **Babysit-web setup now uses Docker Compose throughout.** `babysit web init`
  prints a complete Compose service, and local HTTP development uses a hardened
  loopback-only Compose file instead of a standalone `docker run` command.

## 0.39.0 — 2026-09-04

### ✨ Added
- **Babysit now has a mobile web companion.** The separately published
  `actuallymentor/babysit-web` PWA lists live sessions, renders their latest
  stable output as restricted Markdown, and sends text back to the exact agent
  pane through a narrow host filesystem bridge.
- **`babysit web init` creates the bridge capability.** It prints a
  cryptographically random access key once, stores only its hash, and prepares
  private state, request, and host-only inflight directories for Compose.

### 🔒 Security
- **The web container receives no machine-level control surface.** It mounts
  sanitized session state read-only and a validated request queue read-write;
  tmux, Docker, home, workspace, session-registry, and inflight access remain
  on the host.
- **Browser and request boundaries fail closed.** Rotatable read/write access,
  short-lived secure cookies, same-origin writes, rate limits, strict request
  schemas, bounded queues, exact pane targeting, and control-character
  filtering protect both the web app and tmux delivery path.

### ♻️ Changed
- **Long Babysit actions no longer pause monitor heartbeats.** The monitor keeps
  capturing the pinned agent pane while serialized actions own its input.

## 0.38.0 — 2026-09-04

### ✨ Added
- **Tmux sessions show their launch context.** A bottom status bar displays the
  optional session name, compact source directory, and active launch flags.

### ♻️ Changed
- **Detaching prints the current active-session list.** Fresh launches,
  `babysit open`, and live resumes reuse the normal `babysit list` output.

## 0.37.0 — 2026-09-04

### ✨ Added
- **Clone copies can be inspected and pruned safely.** `babysit prune --list`
  reports clone sizes and activity, while interactive prune supports a 30-day
  default, all-unused cleanup, and custom retention periods.
- **Confirmed prune operations survive interruption.** Clone-family liveness,
  strict ownership checks, final lock-time revalidation, and journaled
  quarantine deletion keep active or uncertain workspaces protected.

### 🐛 Fixed
- **Pruned sessions no longer appear resumable.** Explicit resume attempts now
  explain when their clone was removed, and normal exits record last-use time.

## 0.36.0 — 2026-09-03

### ✨ Added
- **Clone sessions isolate active work in durable copies.** `--clone` copies the
  full workspace to `~/.babysit/clones`, mounts it at `/workspace`, exposes the
  source at `/original`, and creates an isolated Git branch when applicable.
- **Clone resumes survive detached and interrupted sessions.** Durable metadata,
  token-aware monitor ownership, and container recovery preserve the same clone
  across ordinary exits, monitor loss, and abrupt host shutdowns.

### 🐛 Fixed
- **Session records are replaced atomically.** Resume readers no longer observe
  partial JSON when foreground and monitor processes update launch state.

## 0.35.1 — 2026-08-27

### 🐛 Fixed
- **Startup diagnostics stay separate from authentication progress.** Debug,
  warning, error, stack-trace, and multiline output now clear and restore the
  live spinner instead of joining its current line or duplicating progress.

## 0.35.0 — 2026-08-26

### ✨ Added
- **Resume history is workspace-aware.** Bare `babysit resume` prefers sessions
  from the current workspace, falls back to all history when none match, and
  labels filtered output with its workspace. `babysit resume --all` always
  shows every workspace.

## 0.34.0 — 2026-08-24

### ✨ Added
- **Common coding-agent tools are ready in every container.** The image now
  bundles native-build, process, socket, ACL, filesystem-watch, shell-format,
  Git history, source-index, and PDF-structure utilities.

## 0.33.0 — 2026-08-23

### ✨ Added
- **Headful browser automation works out of the box.** The image includes Xvfb,
  X authentication, and X11 diagnostics for sandboxed Puppeteer sessions.
- **Coding agents can inspect and render PDFs.** Poppler's command-line tools
  are preinstalled alongside the browser stack.

## 0.32.3 — 2026-08-22

### 🐛 Fixed
- **Session windows close promptly after `/exit`.** Authentication progress
  restores fresh terminal input to a non-flowing state, so the foreground CLI
  no longer stays alive after printing its resume hint.

## 0.32.2 — 2026-08-22

### 🐛 Fixed
- **OpenCode auth probes recover from opaque server errors.** Probes print
  error-level OpenCode logs and retry its exact generic server wrapper once in
  the same prepared container. Explicit credential failures still fail
  immediately, and one deadline bounds both attempts and credential recovery.

## 0.32.1 — 2026-08-22

### 🐛 Fixed
- **OpenCode uses the provider that owns its credentials.** Explicit and
  configured models still win; otherwise direct OpenAI and OpenRouter auth
  select equivalent provider-qualified frontier models for both startup and
  authentication probes. Provider enable/disable lists are honored, while the
  unpinned fallback lets OpenCode route models and keys loaded inside the
  container from `.babysitrc`, project `.env` files, or config templates.

## 0.32.0 — 2026-08-21

### ✨ Added
- **Coding agents can browse with bundled Chrome and Puppeteer.** The
  multi-architecture image provides one globally importable Puppeteer package
  backed by current Google Chrome Stable, with Chrome's sandbox retained.

### Changed
- **Daily image builds refresh browser and agent tooling together.** BuildKit
  cache invalidation now covers Chrome, Puppeteer, and every bundled coding
  agent; `babysit update` pulls the refreshed runtime.
- **Browser sessions receive stable shared-memory capacity.** Containers use a
  1 GiB `/dev/shm` and a Docker-default-derived seccomp profile that opens only
  Chrome's required namespace calls from a private launch-scoped path, without
  granting `SYS_ADMIN` or passing `--no-sandbox`. Every launch now crosses an
  acknowledged `docker create` boundary before deleting that private profile,
  and cancelled creates reap only their Babysit-generated container name.

## 0.31.1 — 2026-08-21

### 🐛 Fixed
- **Codex startup prompts target its stable composer.** Optional banner/footer
  text no longer causes a silent 60-second wait; blocked screens still reject
  injection and Codex's visible readiness deadline is now 15 seconds.
- **Startup probes only relevant host CLIs.** The active agent is always
  checked, while non-active agents run only when their CLI exists on host PATH.
- **Enter skips the entire startup auth decision.** Completed failures and
  final-probe races no longer resurrect the `Exit?` confirmation.
- **OpenCode auth checks use the real route without tools.** Probes pin the
  effective model, stage sanitized provider routing, disable agent tools, and
  distinguish missing login from model/configuration failures.

## 0.31.0 — 2026-08-21

### ✨ Added
- **Startup verifies every coding agent.** Claude, Codex, Gemini, and OpenCode
  cache misses run concurrently so nested agent calls have real auth coverage.
- **Concurrent launches share authentication work.** A cross-process lease
  prevents duplicate refresh-token use and lets waiters reuse warm results.

### 🐛 Fixed
- **Auth probes stage only their own credentials.** Provider/account state and
  `.babysitrc` remain intact while unrelated secrets and instructions stay out.
- **Probe deadlines cover Docker preparation.** Host preflight and full probe
  setup are bounded without abandoning credential recovery or false-failing
  slow but successful Docker cleanup.
- **Credential rotations reconcile before reuse.** Cache trust and source
  replacement are tracked independently for every supported agent.
- **Slow auth recovery cannot lose lease ownership.** Live launches remain
  serialized through credential pull/removal, while abandoned state recovers.
- **Loaded Docker daemons retain warm auth results.** Image inspection gets a
  realistic bound, and transient container-start inspection timeouts retry
  without delaying hard Docker failures.

### Changed
- **Non-interactive startup now verifies cache misses and fails closed.** It no
  longer silently launches without current all-agent authentication evidence.

## 0.30.1 — 2026-08-21

### 🐛 Fixed
- **Startup prompts reach the active composer exactly once.** Claude and Codex
  reject splash, loading, update, trust, and onboarding screens; bracketed
  paste settles before one Enter so Codex cannot turn submit into a newline.
- **TUI readiness uses a real wall-time bound.** Transient tmux capture errors
  retry until a monotonic deadline, exited sessions stop immediately, and
  `BABYSIT_DEBUG=1` prints the final blocked screen.

## 0.30.0 — 2026-08-20

### ✨ Added
- **Startup authentication is active-agent scoped and skippable.** Successful
  checks use a 12-hour credential/image-bound cache; Enter cancels safely,
  non-interactive misses warn, and `doctor --auth` runs explicit checks.
- **OpenCode prompt delivery waits for its real composer.** Sanitized loading,
  ready, provider, authentication, and model-error screens lock the boundary.

### 🐛 Fixed
- **Session close releases tmux when the agent exits.** A randomized supervised
  exit marker avoids Docker's 10–30-second bookkeeping tail while detached
  cleanup preserves final credential recovery and container removal.
- **Credential preflight runs only where it rotates state.** Claude retains its
  host preflight; Codex, Gemini, and OpenCode skip the serial no-op command.

### Changed
- **Startup phases expose opt-in timings.** `BABYSIT_DEBUG=1` reports dependency,
  Docker, authentication, TUI, tmux, and detached cleanup durations.

## 0.29.0 — 2026-08-19

### ✨ Added
- **Active session launch flags are always visible.** `babysit list` now shows
  comma-separated `FLAGS` such as `yolo,docker` without requiring `--all`;
  sessions without recorded flags show `-`.

## 0.28.1 — 2026-08-18

### 🐛 Fixed
- **Active session status follows viewport activity.** `STATUS` now switches
  from `running` to `idle` after one unchanged monitor interval instead of
  waiting for the idle-supervision timeout.

## 0.28.0 — 2026-08-18

### ✨ Added
- **Active sessions report coding-agent activity.** `STATUS` shows `running`
  or `idle` using the same timeout as Babysit's idle supervision.
- **Verbose active-session diagnostics are opt-in.** `babysit list --all`
  restores the separate ID and full tmux session-name columns.

### Changed
- **The default active-session table is compact.** `NAME` falls back to the
  session ID, tmux attachment state lives under `TMUX`, and the raw session
  name is replaced by the deepest two working-directory levels.

## 0.27.0 — 2026-08-07

### ✨ Added
- **Host agent profiles can be isolated per session.**
  `--ignore-host-agents-md` omits host instructions, skills, preferences, and
  global loop context while retaining credential-only state and project-local
  context, including active GitHub Enterprise authentication. The setting
  persists across both `babysit resume` forms. GitHub's isolated profile uses a
  `docker create`/`docker cp` transport shared by generated agent config,
  credential files, and secret environment values. It works through nested
  Docker daemons without exposing secrets in Docker `Config.Env`/inspect or
  bind-mount metadata, keeps refreshed OAuth files synchronized, refuses unsafe
  live-session isolation upgrades, and removes stopped containers only after
  the monitor's final credential flush. Failed probe/startup flushes now retain
  recoverable containers and sync files, while serialized sync checks prevent a
  slow Docker pull from overwriting a concurrent host reauthentication. The
  foreground connects before container start and finishes its final pull before
  the monitor takes ownership. Durable recovery markers protect captured files
  even before the main container exists, macOS Keychain handoffs preserve the
  transferred baseline, and signal cleanup removes static-secret-only containers.

## 0.26.2 — 2026-08-07

### 🐛 Fixed
- **Fresh configurations are inert until enabled.** Generated examples no
  longer reference a missing `IDLE.md` or run placeholder notifications.
- **Semantic acceptance sends Enter.** `accept` no longer emits Shift+Tab, and
  resume tests never write to the user's session registry.

### Changed
- **Agent defaults match current CLIs.** Claude uses `xhigh`, Gemini uses
  `--approval-mode=yolo`, and OpenCode uses `openai/gpt-5.6-sol`.
- **Pinned build tools are current.** Container utilities, Bun, nvm,
  actions/cache, and the transitive browser database helper were refreshed.

### Removed
- **Obsolete project scaffolding is gone.** Removed the superseded self-update
  module and unused Babel preset.

## 0.26.1 — 2026-08-07

### 🐛 Fixed
- **Watchtower registry aliases are recognized consistently.** Compatibility
  checks now normalize Docker Hub registry prefixes before matching images.

## 0.26.0 — 2026-08-06

### ✨ Added
- **Watchtower compatibility checks protect active sessions.** Babysit now
  recognizes confirmed-safe Watchtower images and registry aliases, while a
  prominent startup warning identifies unknown or unsafe legacy variants that
  may replace the agent container.

## 0.25.1 — 2026-08-06

### 🐛 Fixed
- **Active sessions are protected from unattended replacement.** Babysit now
  labels agent containers so Watchtower leaves their stateful tmux sessions
  running.

### Changed
- **Dependencies are current and vulnerability-free.** The YAML runtime was
  updated to 2.9.0, and compatible development dependencies were refreshed to
  resolve the outstanding audit advisories.

## 0.25.0 — 2026-08-06

### Changed
- **Numeric selectors now follow the active-session list.** `babysit list`
  numbers every row, and `babysit open N` opens that global row from any
  directory instead of using a current-directory ordinal.

## 0.24.1 — 2026-08-06

### Changed
- **Active-session tables prioritize readable metadata.** `babysit list` and
  numbered `babysit open` tables align name, status, agent, ID, and session
  columns in that order.

## 0.24.0 — 2026-08-04

### ✨ Added
- **Bare `babysit resume` now lists persistent session history.** The table
  shows names, agents, workspaces, start times, Babysit IDs, and captured native
  Codex/Claude session IDs, with the newest launches first.

### 🐛 Fixed
- **Repeated native session IDs resolve to the latest Babysit launch.** Resumed
  conversations now restore the newest saved workspace and launch settings.
- **Explicit-agent resumes retain dependency preflight checks.** Only the local
  bare-resume history listing skips Docker and tmux checks.
- **Null legacy timestamps display as unknown.** Session history no longer
  renders missing dates as the Unix epoch.

## 0.23.0 — 2026-08-04

### ✨ Added
- **Active sessions can have human-readable names.** Start one with
  `babysit <agent> --name "feature 1"`; `babysit list` shows the name and
  `babysit open "feature 1"` reattaches by exact name. Names survive resume.
- **Current-directory session choices are numbered.** When `babysit open`
  finds several active sessions, it prints numbered rows that can be selected
  with `babysit open N`.

## 0.22.0 — 2026-08-01

### Changed
- **Claude and Codex now use the current frontier defaults.** Claude remains on
  `--model best --effort max`, selecting Fable 5 where available and otherwise
  the latest Opus. Codex now launches with `--model gpt-5.6-sol` and
  `model_reasoning_effort="xhigh"`; GPT-5.6's deeper `max` effort stays opt-in.

## 0.21.0 — 2026-07-08

### ✨ Added
- **`babysit open` can infer the current workspace session.** Run it without
  an id to attach to the only active session for the current directory, or see
  matching sessions when several are active.

## 0.20.0 — 2026-07-07

### ✨ Added
- **`~/.babysitrc` can define agent environment variables.** When the host file
  exists, Babysit mounts it read-only into the container and sources it as the
  coding-agent user before launch, exporting both `KEY=value` and
  `export KEY=value` assignments.

## 0.19.0 — 2026-07-06

### Changed
- **Claude now defaults to the strongest available model.** Babysit launches
  Claude with `--model best --effort max`, selecting Fable 5 where available
  and otherwise the latest Opus.
- **Codex max defaults were re-verified.** Babysit continues to launch Codex
  with `--model gpt-5.5` and `model_reasoning_effort="xhigh"`.

## 0.18.0 — 2026-06-28

### ✨ Added
- **`babysit config` configures startup auth checks.** Choose checked agents
  with `--auth-check-agents`; defaults are Codex and Claude.

### Changed
- **Startup auth checks now use configured agents.** Babysit no longer selects
  agents from active/recent auth evidence.

## 0.17.0 — 2026-06-28

### ✨ Added
- **`--port` publishes container ports.** Use `--port 663:12345` to map a host
  port to a different container port, or `--port 80` to map the same port on
  both sides.

## 0.16.0 — 2026-06-28

### ✨ Added
- **LOOP.md can reuse the startup prompt.** Put `%initial_prompt%` in
  `LOOP.md` to paste the configured `config.initial_prompt` as part of a loop
  segment.

## 0.15.6 — 2026-06-28

### 🐛 Fixed
- **Startup now fails before tmux when Docker is not reachable.** Babysit
  checks the Docker daemon before creating a session, so stopped Docker
  Desktop prints the real connection error instead of tmux `no sessions`.
- **Fast container exits now show startup output.** Babysit captures a
  short-lived tmux diagnostic log during launch and prints it when the agent
  exits before attach.

## 0.15.5 — 2026-06-22

### 🐛 Fixed
- **Startup auth checks now use Babysit's Dockerized agent CLIs.** Babysit
  mounts credentials first, probes the agent inside the image, and avoids host
  agent binaries for auth validation.
- **Nested Docker sessions skip container-only GitHub CLI config binds.** Babysit
  still passes extracted `gh` tokens through, but avoids mounting paths the host
  Docker daemon cannot see.
- **Timed-out auth probes now reap their Docker containers.** Babysit removes
  the named probe container after the SIGTERM grace window.

## 0.15.4 — 2026-06-22

### 🐛 Fixed
- **`--docker` now works on macOS without the `/var/run/docker.sock` symlink.**
  Babysit resolves Docker Desktop's user socket, `DOCKER_HOST`, or the active
  Docker context before launching the agent container.

## 0.15.3 — 2026-06-12

### 🐛 Fixed
- **Startup auth checks now use the requested boot copy.** Babysit prints
  `Checking agent auth status...` before host agent auth checks run.

## 0.15.2 — 2026-06-12

### 🐛 Fixed
- **Startup auth checks now skip unused legacy agents.** Babysit always checks
  the requested agent, but checks other agents only when they have recent auth
  evidence or a recent successful auth-check cache entry.

## 0.15.1 — 2026-06-10

### 🐛 Fixed
- **Host auth boot checks now show which agents are being checked.** Babysit
  prints `Checking authentication status for claude, codex, gemini, opencode`
  and keeps those checks launched as a parallel batch.

## 0.15.0 — 2026-06-09

### ✨ Added
- **Startup now verifies host agent authentication before Docker launch.**
  Babysit calls Claude, Codex, Gemini, and OpenCode with a tiny `ok` prompt
  and asks whether to exit if any host agent cannot answer.

## 0.14.3 — 2026-06-08

### 🐛 Fixed
- **Host `gh` authentication now works inside Babysit containers.** Babysit
  now mounts the host GitHub CLI config read-only and passes the active host
  `gh auth token` into the container as the appropriate GitHub token env var.

## 0.14.2 — 2026-06-07

### 🐛 Fixed
- **`babysit codex` no longer trips Codex's nested bubblewrap sandbox.**
  Non-YOLO Codex sessions now disable only Codex's internal sandbox while
  preserving approvals; Docker remains the outer isolation boundary.

## 0.14.1 — 2026-06-07

### 🐛 Fixed
- **`babysit codex` no longer exits immediately with `no sessions`.**
  Codex credential and shared-instruction mounts now prepare or seed nested
  files inside the writable `CODEX_HOME` tmpdir before Docker starts.

## 0.14.0 — 2026-05-27

### ✨ Added
- **Active sessions now receive credentials for every supported agent.**
  A Codex session can invoke Claude, Gemini, or OpenCode inside the Babysit
  container using the host credentials for those tools, and the monitor keeps
  every mounted credential tmpfile synced back to the host.

## 0.13.3 — 2026-05-17

### 🐛 Fixed
- **Codex loop prompts now submit instead of becoming multiline drafts.**
  Babysit now bracket-pastes every automated prompt before pressing Enter, so
  Codex's paste-burst heuristic does not turn the submit key into a newline.

## 0.13.2 — 2026-05-06

### 🐛 Fixed
- **`babysit resume` now preserves native session state for every agent.**
  Codex, Gemini, and OpenCode now get persistent resume-state volumes like
  Claude already did, and Codex/OpenCode session ids are captured more reliably.
- **Explicit `babysit <agent> resume <id>` handles Babysit ids safely.**
  Stored metadata ids now restore the original workspace and translate to the
  agent-native id before invoking the agent CLI.

## 0.13.1 — 2026-05-06

### 🐛 Fixed
- **Claude startup prompts now wait for the TUI before pasting.** This stops
  `babysit claude --yolo` from echoing the launch prompt multiple times during
  Claude startup.

## 0.13.0 — 2026-05-06

### ✨ Added
- **Repeatable Docker/tmux E2E protocol.** `npm run test:e2e` now builds a
  fake-agent Babysit image and drives real tmux/Docker sessions through
  startup prompts, monitor rules, logging, nested Docker, mount modes,
  dependency isolation, and credential sync.

### 🐛 Fixed
- **Nested Docker bind mounts now remap every `/workspace` source.** Credential
  tmpfiles, injected config dirs, globals, and loop-deadline mounts now use
  `BABYSIT_HOST_WORKSPACE` path mapping when they live under `/workspace`, not
  only the primary workspace mount.

## 0.12.2 — 2026-05-05

### 🐛 Fixed
- **Codex startup prompts no longer render duplicated or partially submitted.**
  Babysit now waits for Codex's TUI before sending the launch prompt and
  pastes multi-line prompts through tmux bracketed paste.

## 0.12.1 — 2026-05-05

### 🐛 Fixed
- **Legacy `babysit.yaml` files receive the startup prompt again.** Existing
  configs that omit `config.initial_prompt` now fall back to Babysit's
  generated launch prompt, while explicit `null` or `""` still disables
  startup prompt typing.

## 0.12.0 — 2026-05-05

### ✨ Added
- **`--docker` enables Docker-outside-of-Docker sessions.** Babysit now mounts
  the host Docker socket, sets `DOCKER_HOST`, exports `BABYSIT_HOST_WORKSPACE`
  for nested Babysit bind mounts, and installs Docker CLI/buildx/compose
  tooling in the agent image.
- **`--docker --sandbox` and `--docker --mudbox` now warn before launch.**
  These combinations are allowed, but outside YOLO they require an explicit
  `Y` because Docker socket access can bypass the modes' filesystem
  expectations through sibling containers.

## 0.11.2 — 2026-05-05

### 🐛 Fixed
- **`babysit resume <id>` no longer passes Babysit timestamp ids to agents.**
  When no native agent session id was captured, Babysit now resumes the latest
  agent session from the original workspace instead of sending the metadata id
  to the agent CLI.
- **Resumed sessions no longer receive the startup prompt as a new message.**
  The configured `initial_prompt` still applies to fresh starts, but resume now
  reopens existing context cleanly.

## 0.11.1 — 2026-05-05

### 🐛 Fixed
- **Docker image builds no longer fail while installing `just`.** Babysit now
  installs `just` from upstream multi-arch release assets instead of relying on
  apt package availability in the slim Node base image.

## 0.11.0 — 2026-05-05

### ✨ Added
- **Babysit containers now include more agent-friendly project tooling.** Added
  Bun, Corepack shims for pnpm/yarn, nvm, pip/pipx, just, file, and explicit
  findutils coverage, with Dockerfile smoke checks for the new commands.

## 0.10.1 — 2026-05-05

### 🐛 Fixed
- **`config.initial_prompt: null` now sends no startup prompt.** Fresh
  `babysit.yaml` files include Babysit's generated default prompt directly,
  so `null` or `""` can be used as explicit opt-out values.

## 0.10.0 — 2026-05-05

### ✨ Changed
- **Initial prompt delivery is now uniform across all agents, including Claude.**
  Babysit no longer passes its launch prompt through Claude's
  `--append-system-prompt` or other agents' prompt CLI flags. Instead,
  `config.initial_prompt` in `babysit.yaml` is typed into the tmux pane after
  the agent starts.

## 0.9.9 — 2026-05-04

### ✨ Added
- **Babysit now keeps macOS awake while sessions are active.** The detached
  monitor starts `caffeinate -dimsu -w <pid>` on macOS and stops it when the
  supervised tmux session ends, so long-running agents are not interrupted by
  system sleep after you detach.

## 0.9.8 — 2026-05-04

### 🐛 Fixed
- **Changing Codex's default model inside a Babysit container no longer fails
  to persist `config.toml`.** Babysit now mounts Codex's injected config as a
  writable temp `CODEX_HOME` directory instead of bind-mounting
  `config.toml` as a single file, so Codex's atomic write-and-rename persist
  path works. Auth and `AGENTS.md` mounts are layered into that directory
  afterward.
- **Codex now defaults to extra-high reasoning effort.** The default
  `model_reasoning_effort` override changed from `high` to `xhigh`, matching
  the highest Codex effort level.

## 0.9.7 — 2026-05-03

### 🐛 Fixed
- **Docker image builds now fail when required CLI installs fail.** Agent and
  uv installers no longer mask errors; the image uses shell `pipefail` and a
  final `command -v` gate for expected tools.

## 0.9.6 — 2026-05-03

### 🐛 Fixed
- **Babysit container images now include `rg` on arm64.** The Dockerfile
  installs `ripgrep` through Debian apt instead of guessing an upstream
  `${ARCH}.deb` release asset that only exists for amd64.

## 0.9.5 — 2026-05-03

### 🐛 Fixed
- **`babysit codex --yolo` now respects host `CODEX_HOME`.**
  Codex auth/config capture reads `${CODEX_HOME}` when set instead of always
  copying `~/.codex`, preventing stale auth mounts for users who keep Codex
  state in another directory such as `~/.agents`.

## 0.9.4 — 2026-05-03

### 🐛 Fixed
- **`babysit codex --yolo` no longer loses fast startup token refreshes.**
  The monitor now receives safe credential capture hashes from the foreground,
  so a Codex refresh that happens before monitor sync starts is written back to
  host `~/.codex/auth.json` instead of being overwritten by the stale host copy.

## 0.9.3 — 2026-05-03

### ✨ Changed
- **Dead-session resume hint is now triple-click selectable.** Old: ``To resume this session, run `babysit resume <id>` `` (single line, command wrapped in backticks). New: `To resume this session, run:` followed by the bare `babysit resume <id>` on its own unquoted line — same pattern the live-session `babysit open` hint already uses, so a triple-click selects the command cleanly for paste. SPECIFICATION.md and PLAN.md updated to match.

## 0.9.2 — 2026-05-03

### 🐛 Fixed
- **`babysit codex` (and gemini/opencode) no longer fails with "refresh token was already used"** on first launch — for real this time. The 0.8.0 fix established `start_credential_sync` as bidirectional, but the monitor daemon was silently neutralising it: `cmd_monitor` called `setup_credentials(agent)` with no options, which made `copy_host_file_to_tmpfile` mint a brand-new tmpfile (the path bakes in `Date.now()`). The container kept writing OAuth refreshes to the foreground's tmpfile, while the monitor's sync watched its own — so nothing ever propagated back to the host's `~/.codex/auth.json`. Fix: `setup_credentials` now accepts `{ existing_tmpfile }`, and `cmd_monitor` passes `session.creds_tmpfile` so its sync watches the same file the container is mounting. Darwin's keychain check is preserved verbatim so the keychain-vs-fallback-file branch decision still routes correctly. Regression test in `tests/credentials_setup.test.js`. Users with already-invalidated host tokens still need a one-time re-auth (`codex auth login` etc.).

## 0.9.1 — 2026-05-03

### 🐛 Fixed
- **`--log` no longer consumes the next agent passthrough flag.** Bare `--log`
  now uses the normalized argv for passthrough collection, so
  `babysit claude --log --model sonnet` still forwards `--model sonnet`.
- **Dead-session resume no longer enables logging unless `--log` is passed.**
  Resume flag merging now preserves `log: false` while still honoring bare
  `--log` as the default-path sentinel.
- **`--log` now starts the tmux pipe before the agent command runs.** Fast
  startup output is captured without echoing the docker boot command into the
  pane or logfile.

## 0.9.0 — 2026-05-03

### ✨ Added
- **`--log` flag** appends all tmux pane output to a logfile. Three call shapes accepted:
  - `babysit claude --log` → default path `.YYYY_MM_DD_HH_MM.babysit.log` in cwd (hidden, named after session start time)
  - `babysit claude --log=path.log` or `--log path.log` → custom path
  - Absolute and `~/`-prefixed paths supported.

  Each new session prepends a `Babysit session start: YYYY-MM-DD HH:MM:SS` line so the same file can host multiple sessions without ambiguity. Logging is implemented via `tmux pipe-pane` (server-side, survives detach), so the file keeps growing while you're reattached, detached, or running headless. Files are append-only — never truncated. tmux writes raw bytes including ANSI; pipe through `sed -E 's/\\x1B\\[[0-9;?]*[a-zA-Z]//g'` for plain text. Implementation: `src/utils/log_file.js` (path resolution, header) + `start_pipe_pane` in `src/tmux/capture.js`.

## 0.8.0 — 2026-05-02

### 🐛 Fixed
- **`babysit claude --yolo` no longer shows the "Bypass Permissions mode" warning dialog at every launch.** Claude only suppresses the warning when `skipDangerousModePermissionPrompt: true` is persisted in user-scope `settings.json`; the `--dangerously-skip-permissions` CLI flag alone doesn't dismiss it. Babysit now injects that key into the merged settings tmpfile (`build_claude_settings_tmpfile` in `src/agents/setup.js`) when yolo is on, threaded through `claude_extra_mounts` and `get_extra_mounts`. The host's `~/.claude/settings.json` is still untouched — only the in-container view gets the override. Mac was the most visible case because most fresh hosts haven't accepted the dialog locally yet.
- **`babysit codex` (and gemini/opencode) no longer fails with "refresh token was already used" inside the container.** Cause: credential sync was one-way (host → container). When the in-container agent rotated its OAuth refresh_token (one-time-use on OpenAI / Google), the new state landed in the bind-mounted tmpfile but never flowed back to the host's `~/.codex/auth.json` (or `oauth_creds.json`). Next babysit session copied the stale, server-invalidated token forward and the container's first refresh attempt blew up. Pre-flight `<agent> --version` was assumed to rotate tokens like it does for claude, but codex/gemini/opencode only refresh on real API calls — silent no-op. Sync is now bidirectional: `start_credential_sync` takes a `write_destination` callback; on every tick + on `stop()`, container-side updates get pushed back to the host source. Conflict policy: source wins (host re-auth beats container refresh). Keychain-backed claude on darwin keeps one-way sync. **Recovery for users hitting this now**: re-auth on the host (`codex auth login` / `gemini auth login` / `opencode auth login`); the bidirectional sync only prevents *future* invalidations.

### 🔥 Removed
- **Auto-update sweep on every command is gone.** Previously every `babysit start` / `resume` / `list` / `open` triggered a parallel `git pull` on the babysit repo, `git pull` on `~/.agents`, `docker pull`, and (in some local versions) a host-agent CLI upgrade pass. Convenient when it worked, surprising and slow when it didn't — flaky networks turned a 1s session start into a 15s timeout cascade, and stable installs got nothing from the daily churn. Updates are now explicit: run `babysit update` to refresh everything in one sweep. The dep check still runs on every command — that's cheap and catches a missing docker/tmux before we hit a confusing downstream error.
- **`--no-update` flag.** Existed solely to skip the implicit auto-update; with the auto-update gone, the flag has no purpose. Anyone still passing it will see the token forwarded to the agent CLI as passthrough.

### ✨ Added
- **`babysit update` now also upgrades host-installed coding agent CLIs.** New Step 4 in the narrated sweep loops over `claude` / `codex` / `gemini` / `opencode`, skips agents not on PATH, and tries the registered strategies in order (`self_update` → `npm` → `brew`, gated by realpath detection so an npm-installed agent never accidentally triggers brew). Per-agent strategies declared on each adapter; runner lives at `src/deps/agent_update.js`. Step labels updated `[1/3]` → `[1/4]` etc.

## 0.7.0 — 2026-05-01

### ✨ Changed
- **Install target moved from `/usr/local/bin` to `~/.local/bin`** so neither the installer nor `babysit update` ever needs sudo. `scripts/install.sh` now `mkdir -p`s the user-local bin, drops the binary there, warns if `~/.local/bin` isn't on PATH (with the exact line to add to a shell rc), and warns if a legacy `/usr/local/bin/babysit` is still around shadowing the new install. `babysit update` follows the same convention via a `USER_INSTALL_DIR` constant kept in sync with the installer. The previously-required `sudo mv` fallback in update.js is gone.
- **Migration path for users with the old `/usr/local/bin` install**: `babysit update` detects when `process.execPath` lives in a non-user-writable dir, writes the fresh binary to `~/.local/bin/babysit` instead, and prints a one-time notice with the exact `sudo rm` command to clear the legacy copy. Babysit itself never escalates — the only sudo in the whole flow is the manual cleanup the user chooses to run. New tests in `tests/update.test.js` cover the `is_on_path` PATH-ordering check that gates the warning.

## 0.6.3 — 2026-05-01

### 🐛 Fixed
- **Codex emitted `codex_apps` MCP token_expired warning on every container startup.** The `apps` feature (default-on per `codex features list`) spawns the codex_apps MCP, which demands a fresh OAuth access token from OpenAI's hosted-connectors endpoint at startup. Babysit's pre-flight refresh (`<agent> --version`) does NOT actually rotate the codex token — confirmed empirically that none of `codex --version`, `codex login status`, `codex mcp list` modify `auth.json`. So any container started >1h after the host's last interactive codex run reliably hit `MCP client for codex_apps failed to start: token_expired`. Babysit now writes `[features]\napps = false` into the mounted `config.toml` (equivalent to `codex --disable apps`), suppressing the connector entirely. The connectors are useless inside a sandboxed coding-agent container anyway; users who need them can re-enable per-session with `babysit codex -- -c features.apps=true`. See GOTCHAS.md #37.
- **Codex warned `Codex could not find bubblewrap on PATH` on every container startup.** The `node:24-slim` base image doesn't ship bubblewrap, so codex fell back to its vendored copy with a noisy heads-up. Added `bubblewrap` to the Dockerfile apt-get list. See GOTCHAS.md #38.

## 0.6.2 — 2026-05-01

### ✨ Added
- **`babysit update` now also refreshes the compiled binary.** Step 1 picks the right path automatically: `git pull --ff-only` for source checkouts, or for compiled installs (the `scripts/install.sh` path) it hits the GitHub Releases API, picks the `babysit-${os}-${arch}` asset matching the current platform, downloads it via curl, and `mv`s it over `process.execPath` (with a `sudo mv` fallback for root-owned install dirs like `/usr/local/bin`). Skips the download when the latest tag matches the running version. Tests in `tests/update.test.js` lock in the platform-tag mapping and the compiled-binary detection.

## 0.6.1 — 2026-05-01

### 🐛 Fixed
- **Claude still popped the theme picker on fresh containers**, despite the v0.6.0 onboarding-bypass mounts. Claude ≥ 2.1.x added a `lastOnboardingVersion` gate: if the installed version is newer than the recorded one, claude reruns the version-delta onboarding (theme picker) even when `hasCompletedOnboarding: true`. Because the Dockerfile pulls the latest claude on every image build, the host's recorded version was almost always behind the container's. Babysit now also pins `lastOnboardingVersion` to a sentinel (`9999.0.0`, exported as `ONBOARDING_VERSION_SENTINEL`) high enough to outpace any plausible future release. New regression test in `tests/setup.test.js`.

### ✨ Added
- **`babysit update` — verbose self-update.** Runs the same three steps as the silent pre-flight (git pull on the babysit checkout, git pull on `~/.agents`, docker pull on the babysit image), but narrates each step (`[1/3] … ✓ succeeded`) with absolute paths and skip reasons so the user can see what's local-only, what's a compiled-binary install, and which step failed. Sequential rather than parallel so the output reads top-to-bottom. Excluded from the pre-flight wrapper to avoid double-pulling.

## 0.6.0 — 2026-05-01

### 🐛 Fixed
- **Claude rendered a blank pane forever in supervised sessions.** Tmpfiles babysit bind-mounted into the container were created with `writeFileSync(path, content, { mode: 0o666 })` — but Node masks the mode arg by the host umask, so the file landed at 0o644 / 0o664 and the container's `node` user (uid 1000, neither owner nor group) lost write access. Claude updates `.claude.json` in place during init; the silent EACCES left the TUI hanging mid-render. Fix: explicit `chmodSync(path, 0o666)` after every `writeFileSync` for bind-mounted tmpfiles, hoisted into `src/utils/tmpfile.js` (`copy_host_file_to_tmpfile`, `build_tmpfile`, `rewrite_tmpfile`). All five callers (`credentials/{linux,darwin,refresh}.js`, `agents/setup.js`) now route through it.
- **Claude pops the theme picker + workspace-trust dialog on every fresh container.** `.claude.json` was never mounted, so claude treated each session as a brand-new install. Neither has a CLI flag override (`--dangerously-skip-permissions` only affects tool approvals). Babysit now copies the host's `~/.claude.json` to a tmpfile, injects `hasCompletedOnboarding: true` and `projects[/workspace].hasTrustDialogAccepted: true`, and bind-mounts it.
- **Codex pops "Do you trust the contents of this directory?" + "Try new model" intros on every fresh container.** Trust state lives in `~/.codex/config.toml` per-directory; model nags live in `[tui.model_availability_nux]`. Babysit now copies + injects `[projects."/workspace"] trust_level = "trusted"` and pre-marks every model in `CODEX_KNOWN_MODELS_FOR_NUX` as seen.
- **Codex `installation_id` mount triggered "Failed to create session: Operation not permitted"** on `/home/node/.codex/sessions`. Discovered empirically; cause unclear. Babysit explicitly does NOT mount installation_id; regression test in `tests/setup.test.js` locks this in.
- **Gemini ignored its OAuth tokens and dropped into the auth-method picker.** `~/.gemini/oauth_creds.json` alone isn't enough — gemini reads `auth.selectedType` from `settings.json`. Babysit now mounts `settings.json`, `google_accounts.json`, `installation_id`, `state.json`, plus a synthesized `trustedFolders.json` with `/workspace: TRUST_FOLDER`.
- **Forced `gemini-pro-latest` 404'd for free-tier users.** Pro routing was restricted to paid plans (Code Assist for Individuals returns "Model not found"). Removed the babysit default for gemini's model — gemini's own agent router picks based on the user's plan.
- **Opencode's default `gpt-5.5-pro` is rejected by ChatGPT-account auth** with "model not supported when using Codex with a ChatGPT account", which stalled the session on the first message. Babysit's opencode default is now `openai/gpt-5.5`, which works for both OAuth and API-key paths. Anthropic / Google users override via `--model`.
- **Claude `~/.claude/{projects,plans,todos}` bind mounts had silent host perm bleed.** When claude tried to write, EACCES; when claude worked around it with `sudo chown -R node:node`, the chown propagated back to the host bind mount and silently changed ownership of the user's host dirs. Switched to named docker volumes (`babysit-claude-{projects,plans,todos}`) — claude has full write access, host dirs aren't touched, `babysit resume` still works because the volume persists across container restarts.

### ✨ Added
- **`extra_args(mode)` field on the agent adapter shape** — per-agent CLI args that aren't covered by `--yolo` / `--append-system-prompt` / `--model` / `--effort`. Used by `gemini` to pass `--skip-trust` under `--yolo` (where the user has explicitly opted into "trust this run, no questions"). Outside yolo, the `trustedFolders.json` mount is the source of truth and the flag is omitted.
- **`src/agents/setup.js`** — per-agent `*_extra_mounts` builders (`claude_extra_mounts`, `codex_extra_mounts`, `gemini_extra_mounts`, `opencode_extra_mounts`) consolidated into one file. `docker/run.js` now dispatches via `get_extra_mounts(agent.name)()` and the giant claude block in run.js is gone.

### ♻️ Refactored
- Pulled `build_claude_settings_tmpfile` and the new `build_claude_json_tmpfile` out of `src/statusline/render.js` (which was the wrong home — they're agent-config builders, not statusline concerns) and into `src/agents/setup.js`. `statusline/render.js` is now just `write_loop_deadline` + `LOOP_DEADLINE_PATH`.
- Replaced the if-chain dispatcher in `setup.js#get_extra_mounts` with a registry map.
- `inject_codex_first_run_bypass` is now a separately-testable helper that's idempotent and works on empty input (so a fresh-install user with no `~/.codex/config.toml` still gets `/workspace` trust + nux suppression).

### 📚 Patterns
- Rewrote all four `src/patterns/<agent>.js` based on real captures from triggering plan mode in each agent. Claude's structured numbered prompt (`Yes, and use auto mode` / `manually approve edits` / `refine with Ultraplan`) and codex's `Implement this plan?` dialog are now matched literally; gemini and opencode have no structured plan UI and rely on free-form `Would you like me to proceed?` patterns. `tests/patterns.test.js` exercises each agent against real fixture strings (and asserts a normal chat reply does NOT match plan patterns) so a vendor UI change surfaces as a test failure rather than a silent supervisor regression.

### ✅ Tests
- `tests/setup.test.js` (new) covers `build_claude_settings_tmpfile`, `build_claude_json_tmpfile`, the `*_extra_mounts` builders, the codex `installation_id`-exclusion regression, and asserts each tmpfile lands at chmod 666.
- `tests/agents.test.js` extended with model-defaults coverage (opencode `openai/gpt-5.5`, gemini empty, claude/codex unchanged) and `gemini.extra_args` mode-gating.
- 151 tests across 13 files (was 125).

## 0.5.1 — 2026-04-29

### 🐛 Fixed
- **Rules with `timeout:` never fired while the agent was busy.** The monitor was gating non-idle rules (literal/regex/plan/choice) on whole-pane `idle_seconds`, which meant a `- on: /error/i\n  timeout: 05:00` rule would only ever fire if the *entire* pane went silent for 5 minutes — exactly the case the user already gets from `on: idle`. The spec is "the match is the latest seen output for longer than the timeout" — i.e. time the *match* has persisted, regardless of unrelated output churn. Now tracks `first_matched_at` per rule and gates on that, so a busy agent that's been showing an error for 5 minutes does trip the notify rule. Idle rules are unchanged because their timing is already correct via `IdleTracker`.
- **Resume-hint wording now matches the spec literally** — `"To resume this session, run \`babysit resume <session_id>\`"` instead of the previous `"Session ended. Resume with \`babysit <agent> resume <id>\`"`. Both forms work, but the spec calls out the bare-resume form (which looks the agent up from session metadata) as the canonical one.

### ✨ Added
- **Container parity with sir-claudius's apt set.** Spec calls for "the dependencies that sir-claudius has in the image as well"; we were missing `less`, `shellcheck`, `sqlite3`, `tree`, `unzip`, `gh` (GitHub CLI), and `scc` (LOC counter). Added all seven and refreshed `AGENTS.md` so the container reference doc surfaces them.
- `should_fire_rule` is now exported from `src/babysit/monitor.js`. Splitting the gate logic out of the monitor loop made it unit-testable; the new `tests/monitor.test.js` (12 cases) exercises each rule type and the per-rule timer behaviour.

## 0.5.0 — 2026-04-29

### ✨ Added
- **Auto-attach to tmux on session start.** `babysit <agent>` now drops the user straight into the supervised tmux session instead of leaving them at the babysit cli prompt with the monitor running in the foreground. The supervision loop is forked into a detached `babysit __monitor <id>` daemon that outlives the foreground, so detaching with Ctrl+B d exits the cli but keeps the agent + supervisor running. Re-attach later with `babysit open <id>`. This is what the spec ("the user can detach and re-attach to the session as needed") implied — the previous flow forced the user into a second terminal to actually see the agent.
- The detached monitor sets up its own credential sync loop, so OAuth tokens keep refreshing after the user detaches. The foreground sync is stopped on hand-off to avoid both processes racing on the same tmpfile.

### 🐛 Fixed
- **`babysit resume <id>` ignored the original session's working directory.** `cmd_resume` delegated to `cmd_start` without `chdir`-ing first, so resuming from a different cwd would load whatever `babysit.yaml` happened to be next to the user (or write a fresh default), and `./IDLE.md` / `./LOOP.md` would resolve relative to the wrong place. Now restores `session.pwd` before re-launching, with a warning if the directory has been deleted in the meantime.
- **`config.commands` actions blocked the supervisor while running.** The action executor used `execSync`, which freezes Node's event loop — a slow `notify_command` (curl, network) would suspend pane capture and rule evaluation for the whole duration. Switched to async `spawn` so the monitor keeps ticking.
- **`cmd_open` interpolated session names directly into a shell string.** Names with shell metacharacters (rare but possible if a workspace path is unusual) could break out of the tmux argument. Now delegates to the existing `attach_session` helper, which JSON.stringifies the name for shell safety.

### 🔥 Removed
- `creds_sync_pid` field from session metadata. Never populated — credential sync runs as a `setInterval` inside the babysit process, not as a child PID — so the field was dead weight that mostly served to mislead anyone reading the JSON.

### ✅ Tests
- New `parse.test.js` case locks in the internal `__monitor` verb so future refactors can't silently drop it from the dispatcher.
- New `tests/resume.test.js` covers the chdir behaviour: cmd_resume must restore `session.pwd` before delegating, and must skip the chdir (with a warning) when the original directory has been deleted.

## 0.4.0 — 2026-04-29

### 🐛 Fixed
- **Three credential adapters silently dropped working host logins.** Each surfaced as "babysit launches the agent unauthenticated even though I logged in on the host" — easy to mistake for a network issue.
  - `opencode` on macOS: the darwin layer only handled `keychain_service` + `fallback_file`, so an adapter that declared just `file:` (which is exactly opencode's setup — opencode doesn't use Keychain) was silently skipped. Added a standalone `file:` branch so file-only credentials work on darwin.
  - `codex` OAuth: only `CODEX_API_KEY` / `OPENAI_API_KEY` env vars were forwarded. Anyone who'd run `codex auth login` (which writes `~/.codex/auth.json`) had no creds in the container. Added the file path to the codex adapter and a container target at `/home/node/.codex/auth.json`.
  - `gemini` OAuth: same pattern — only `GEMINI_API_KEY` was passed. Added `~/.gemini/oauth_creds.json` so OAuth-authed users now flow through.
- **Pre-flight token rotation now actually runs.** The sir-claudius lesson was documented in `.notes/GOTCHAS.md` but the code went detect → capture without the rotation step, which meant a near-expiry token would ride the container for 5 min until the sync daemon noticed. Both darwin and linux now invoke `<agent> --version` on the host between detect and capture so the agent's own refresh logic fires before we copy the file.
- **Claude crashed on first session-state write in `--sandbox`.** `~/.claude/{projects,plans,todos}` were bind-mounted read-only when sandbox was set; claude tried to write session JSON on startup and aborted. Now those mounts are skipped entirely in sandbox mode so claude writes ephemerally inside the container.
- **`bun.lock` (Bun 1.2+ text format) wasn't detected as a Node project signal.** Only the legacy `bun.lockb` binary form triggered `node_modules` volume isolation, so newer projects were getting host bind-mounts and the cross-platform binary mismatch the volume isolation was supposed to prevent.

### ✨ Added
- Container image now pre-creates `/home/node/.codex`, `/home/node/.gemini`, `/home/node/.config/opencode`, and `/home/node/.local/share/opencode` with `node:node` ownership. Without these, docker auto-creates the parent dirs as root when the credential file mounts land, blocking the `node` user from writing refreshed tokens or prompt files.
- `mount_credential_file` helper in `credentials/darwin.js` shares the tmpfile + sync setup between the keychain-fallback path and the standalone-file path.

### ✅ Tests
- New `agents.test.js` cases cover credential coverage per agent: codex/gemini OAuth file declared, opencode declares its file on darwin (no Keychain), each adapter declares an absolute container target for `creds`.
- New `docker.test.js` cases assert sandbox skips the writable claude dirs, and `detect_dependency_volumes` recognises `bun.lock`.

## 0.3.3 — 2026-04-29

### 🐛 Fixed
- Codex was reading nothing from babysit's system prompt — the prompt was being written to `${CODEX_HOME}/instructions.md`, a legacy filename current codex no longer honors. The real global-scope path is `${CODEX_HOME}/AGENTS.md` (or `AGENTS.override.md`), so the babysit-generated prompt has been silently dropped on every codex session since v0.3.0. Switched to the correct filename.

### ✨ Added
- Each agent adapter now declares an `home: { env_var, dir }` block — `CODEX_HOME` for codex, `GEMINI_CLI_HOME` for gemini, `CLAUDE_CONFIG_DIR` for claude, `OPENCODE_CONFIG_DIR` for opencode. `build_docker_command` bakes the env var into the docker run, so babysit has a single source of truth for where the agent reads global instructions / credentials / sessions from. This also stops a stray host-side value from leaking through and redirecting the agent to a path the container never mounts.

### ✅ Tests
- New `tests/docker.test.js` cases assert that each adapter's home env var is set in the rendered docker command and that the `system_prompt_file` lives under the declared `home.dir`. The codex case explicitly rejects `instructions.md` to lock in the bug fix.

## 0.3.2 — 2026-04-29

### 🐛 Fixed
- Codex was launched at the wrong reasoning effort in yolo runs — `-c reasoning_effort=high` is silently ignored by codex (the real config key is `model_reasoning_effort`). Switched to `-c model_reasoning_effort="high"`.
- Codex skip-permissions was `--full-auto`, which only skips approvals — its workspace-write sandbox stayed active and blocked edits inside our own docker sandbox. Switched to `--dangerously-bypass-approvals-and-sandbox` so `babysit codex --yolo` actually has full autonomy.
- Default codex model `gpt-5-codex` was not a real model id. Updated to `gpt-5.5` (the latest GA frontier model as of April 2026; users on API-key auth without ChatGPT sign-in can override with `--model gpt-5.4`).
- Default gemini model was the now-superseded `gemini-2.5-pro`. Switched to the rolling `gemini-pro-latest` alias so the spec's "always auto-selects ... latest model" rule keeps holding.
- Container `PATH` didn't include `~/.local/bin` or `~/.opencode/bin`, the install paths used by claude's and opencode's install scripts — `claude`/`opencode` would have resolved to "command not found" at runtime.
- Credential refresh interval kept the event loop alive — if the user interrupted the cli before the tmux session ended, the process would hang on the unfired `setInterval`. Now `unref()`'d.

### 🔥 Removed
- Orphaned mode helpers `src/modes/{yolo,sandbox,mudbox}.js`. They mutated a `context` object that no caller ever passes — the actual mode application is inlined in `docker/run.js` and `modes/prompt.js`.

### ✅ Tests
- `tests/docker.test.js` updated for the corrected codex defaults (effort key, skip-permissions flag, model id) and now asserts `model_reasoning_effort="high"` survives shell-quoting into a single arg.

## 0.3.1 — 2026-04-28

### 🐛 Fixed
- `--no-update` was silently ignored — mri normalises `--no-X` to `{X:false}` rather than `{'no-X':true}`, so `args['no-update']` always missed. Self-update ran on every command, including when the user explicitly opted out
- Compiled binary crashed on startup with `ENOENT: /$bunfs/package.json` — version was read at runtime via `readFileSync(__dirname/../package.json)`, but bun-compiled binaries resolve `__dirname` to `/$bunfs`. Switched to JSON import attribute so the file embeds at build time
- Compiled binary crashed when building the system prompt — `src/modes/prompt.js` read `system_prompt/*.md` via the same `__dirname`+`readFileSync` pattern. Converted the fragments to JS-exported string constants in `src/system_prompt/index.js` so they bundle into the binary

### 🔥 Removed
- `get_statusline_path` — unused export with the same `__dirname`/`readFileSync` issue. The container's statusline.sh path is hard-coded into the Claude settings tmpfile, so the function had no callers
- `src/system_prompt/{base,yolo,sandbox,mudbox}.md` — content moved into `src/system_prompt/index.js`

### ✅ Tests
- New `tests/prompt.test.js` covers each mode flag → fragment combination
- New `parse.test.js` cases lock in `--no-update` recognition

## 0.3.0 — 2026-04-28

### 🐛 Fixed
- Docker image namespace mismatch — `src/docker/update.js` was pointing at `babysit/babysit` but the publish workflow ships `actuallymentor/babysit`, so `docker pull` and `docker run` would both fail at runtime
- `codex resume` now uses the interactive subcommand — previously routed through `codex exec resume`, which is non-interactive and can't be supervised through tmux
- `build_docker_command` shell-quotes every value before joining — multi-line system prompts, env values containing spaces / `$` / quotes, and paths with spaces are no longer mangled by `sh -c`
- `parse_args` rejects `--sandbox --mudbox` instead of silently picking one — the mount strategies are contradictory
- `babysit resume <id>` keeps unknown passthrough flags — `--model sonnet` and friends were previously dropped on the agent-less form
- `cmd_resume` errors out informatively when no stored session is found — used to silently fall back to claude

### ✨ Added
- System prompt is now injected for codex / gemini / opencode (previously only claude got one) — passed via `BABYSIT_SYSTEM_PROMPT` env, the entrypoint appends it to the agent-specific config file (`AGENTS.md` for codex/opencode, `GEMINI.md` for gemini)
- Codex defaults: `--model gpt-5-codex` and `-c reasoning_effort=high`, per spec "always auto-selects the maximum effort and latest model"
- `babysit list` and `babysit open` now run the dependency check and self-update pre-flight (with `--no-update` to opt out), per spec "On any babysit command"
- `scripts/install.sh` now offers to install missing dependencies via the detected package manager (brew / apt-get / dnf / pacman) instead of just printing hints

### ♻️ Changed
- `base.md` system-prompt wording aligned with the spec ("Docker container", not "Babysit Docker container")
- `src/tmux/session.js#create_session` no longer accepts an `env` parameter — the dead code path had its own (broken) quoting
- Codex / gemini / opencode adapters now declare a `container_paths.system_prompt_file` so the docker run can target the right path

### ✅ Tests
- New `tests/docker.test.js` covers: docker image name, codex resume shape, system-prompt-file paths, and shell-quoting of values with spaces / quotes / `$`
- Parse test covers sandbox+mudbox rejection and resume passthrough preservation

## 0.2.0 — 2026-04-28

### 🐛 Fixed
- `babysit resume <id>` is now wired to the resume dispatcher (was crashing with "Unknown agent: null")
- `send_shift_tab` now sends the tmux key name `BTab` instead of the unrecognised literal `\x1b[Z`
- `babysit <agent> resume <id>` no longer duplicates the session id between the agent's resume flag and passthrough
- `codex` resume honours the supplied session id (previously always used `--last`)
- `parse_args` no longer halts on the first unknown flag (mri's `unknown` callback returns the callback's value, not the parsed object)
- `send_text` uses tmux `send-keys -l` so `$`, `!`, and backticks pass through as literal text
- `cmd_resume` flag merge — explicit user flags now win over stored modifiers, so `babysit resume <id> --yolo` actually adds yolo

### ✨ Added
- Statusline path is now end-to-end wired: `BABYSIT_MODIFIERS` env, idle countdown file (`/tmp/babysit-loop-deadline`), and a Claude `settings.json` tmpfile that merges host settings with the babysit override (no host mutation)
- `IdleTracker.get_deadline( timeout_s )` publishes the next idle deadline so the statusline can render a countdown
- Self-update pre-flight now also pulls the babysit repo when installed via `git clone`

### ♻️ Changed
- `babysit/yaml.js` now imports `parse_timeout` from `babysit/timeout.js` instead of carrying a near-duplicate inline parser

### ✅ Tests
- New tests for `parse_args` (covers session-id de-duplication and unknown-flag passthrough)
- New tests for `build_claude_settings_tmpfile` and `write_loop_deadline`
- New tests for `IdleTracker.get_deadline`

## 0.1.0 — 2026-04-28

### ✨ Initial release

- **Multi-agent support** — Claude, Codex, Gemini, and opencode behind a unified adapter interface
- **Declarative supervision** — `babysit.yaml` with `on/do` rules: idle, plan, choice, literal string, and regex triggers
- **Docker isolation** — single container image with all four agent CLIs, passwordless sudo, and common dev tools
- **Tmux sessions** — detachable sessions with history, mouse support, and named sockets
- **Mode flags** — `--yolo`, `--sandbox`, `--mudbox`, `--loop` with combinable behavior
- **Credential passthrough** — platform-specific (macOS Keychain / Linux file) with background sync daemon
- **Dependency isolation** — hash-based Docker volumes for `node_modules` and `.venv`
- **Session management** — `babysit list`, `babysit open`, `babysit resume`
- **Self-update** — preflight `git pull` + `docker pull` on every command
- **Segment execution** — `===`-delimited markdown files with idle-wait between segments
- **Statusline** — Claude Code statusline showing modifiers, repo, branch, and loop countdown
- **Cross-platform binaries** — bun-compiled static binaries for linux/darwin × x64/arm64
- **Installer script** — cross-platform `install.sh` with dependency checking
