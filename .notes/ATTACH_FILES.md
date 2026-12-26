# Attach several files: New thread + messages (2026-12-26): options stage, nothing built

- Ask (voice): attach files in New thread; attach several, there and in messages. UX options first
- Page: `babysit artifact answers d6f9b962863b325d8994c5f49fde741b`; source `artifacts/attach-files/`, pictures redrawn into the real app by `artifacts/attach-files-shots.mjs` (needs a web build)
- Payload `{ picks: { look, pick, limit, drop: { pick, comment } } }`. Recs: look=`tiles`, pick=`split`, limit=`10`, drop=`yes` (extra, not asked for)

## Why it felt like "one file"
- Messages already take 4 (`MAX_ATTACHMENTS`), but the menu says "Upload a file…" and closes after each recent file

## Promised on the page, whatever is picked
- Each agent of a group gets all files; files also go with voice messages, queued messages, answers and waking (all refused today); a thread scheduled for later keeps its files until it starts
- `--host` threads stay without files; New thread says so when that switch goes on

## Watch out when building
- First messages, wakes and answers travel through the thread queue, which is text only: the queue item needs files, and stored files must outlive pruning until delivered
- Pending uploads are capped at `max_mb * MAX_ATTACHMENTS` and `UPLOAD_MAX_FILES` = 20, and expire after 1 h (`UPLOAD_TTL_MS`)
- Phone message bar has no room for "5 files ⌄": icon + number only, or Send wraps

## Council on the page (2 rounds, 7.0 and 7.0; round 2's solid finds fixed, not re-scored)
- Changed: no "Add" square beside the paperclip, name labels on one swipe line on phones, `split` (paperclip = device, ▾ = recent files) replaced "same list, clearer words"
- Kept against advice: the drag and paste question (marked as an extra), files with voice/queued/waking messages
