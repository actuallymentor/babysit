# Attach several files: New thread + messages (2026-12-26): built in 2.81.0

- Ask (voice): attach files in New thread; attach several, there and in messages. UX options first
- Page: `babysit artifact answers d6f9b962863b325d8994c5f49fde741b`; source `artifacts/attach-files/`, pictures redrawn into the real app by `artifacts/attach-files-shots.mjs` (needs a web build)
- Payload `{ picks: { look, pick, limit, drop: { pick, comment } } }`. **Picked: look=`tiles`, pick=`split`, limit=`20`, drop=`yes`** (no comments)

## Why it felt like "one file"
- Messages already take 4 (`MAX_ATTACHMENTS`), but the menu says "Upload a file…" and closes after each recent file

## Promised on the page, whatever is picked
- Each agent of a group gets all files; files also go with voice messages, queued messages, answers and waking (all refused today); a thread scheduled for later keeps its files until it starts
- `--host` threads stay without files; New thread says so when that switch goes on

## How it was built
- Files become `[Attached …]` lines in the message text at the host (`src/web_host/intake.js`), so queues, voice and launches stay text only. The monitor copies whatever a queued text names just before typing it
- Files a waiting message names are never pruned (`src/threads/held_files.js`)
- Old and new mix: monitor capability `many_files`, host feature `message_files`. Without them the web keeps 4 files, Send only
- A retried request finds its uploads again for 1 h (memory of the dispatcher)
- Web: one hook (`use_attachments`) and one component file (`Attachments.jsx`) for Composer, New thread and Fork

- `launch()` in the web store waits until the host accepted a launch with files (its claimed receipt names the thread), not until it has booted

## Accepted limits
- A voice message kept offline for over an hour loses its uploads: it says so, attach again
- A failed voice message can't be given new files: Retry or Delete. One recording for threads of two different owners (the web never sends that) hands files to the first only
- 20 files at the size limit leave no spool room for a recording beside them
- An answer picked up by another thread of the repo that runs on the host names files it can't open
- A refused queued message has used its uploads up: queue it again works, a plain Send then needs them attached again
- A launch or recording that failed for good keeps its files stored until it is deleted
- The admin's "Add an agent" on a colleague's group shows that prompt's files, but the new thread can't read them (not the admin's files); same once the host has dropped them
- A file for a colleague's thread is handed over right after the message is queued, not before: a monitor that looks in that same instant sends the text without it
- A copy into the container that fails shows as "delivery uncertain", though nothing was typed
- Closed host-runtime threads still show the paperclip; sending says why not
- Big files hold the dispatcher or monitor for seconds while they are copied
- A file gone from the store at delivery is left out, with a log warning

## Watch out (from before building)
- First messages, wakes and answers travel through the thread queue, which is text only: the queue item needs files, and stored files must outlive pruning until delivered
- Pending uploads are capped at `max_mb * MAX_ATTACHMENTS` and `UPLOAD_MAX_FILES` = 20, and expire after 1 h (`UPLOAD_TTL_MS`)
- Phone message bar has no room for "5 files ⌄": icon + number only, or Send wraps

## Council on the page (2 rounds, 7.0 and 7.0; round 2's solid finds fixed, not re-scored)
- Changed: no "Add" square beside the paperclip, name labels on one swipe line on phones, `split` (paperclip = device, ▾ = recent files) replaced "same list, clearer words"
- Kept against advice: the drag and paste question (marked as an extra), files with voice/queued/waking messages
