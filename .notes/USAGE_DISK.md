# Account usage + disk space window (2026-12-28): picked and built in 2.84.0

- Ask: account usage readable at a glance in Settings and in the sidebar hover; click Disk to see which folders fill it (ncdu list or squares, low effort, thread copies included, help with what can go).
- Built directly in 2.83.1, no options: Search and Artifacts icons into ⋯; one repo order for all three board columns (most columns first, then name; ranking kept inside a repo).
- Page: https://babysit.mylentor.life/?artifact=141adcd510d4b1281192efe5689ff805 (`babysit artifact answers` reads the newest)
- Source: `artifacts/usage-disk/`, pictures drawn into the real app by `artifacts/usage-disk-shots.mjs` (25 s; needs a web build).
- Payload `{ picks: { look, hover, view, scope, clear } }`, each `{ pick, comment }`.

| Decision | ★ | Others |
| --- | --- | --- |
| `look` | `table` (account × 5 hours / week) | `lines` (fullest limit only), `rings` |
| `hover` | `own` (card for usage) | `joined` (with the server card) |
| `view` | `strip` (bar of the whole disk + folding list) | `list`, `blocks` (treemap) |
| `scope` | `whole` disk | `ours` (Babysit + projects) |
| `clear` | `hint` (what `babysit prune` would offer + the command) | `buttons`, `none` |

- **Picked 2026-12-28**: `rings`, `joined`, `blocks`, `whole`, `hint` (★ matched on the last two only: visual and all-in-one beats dense).
- Council, 2 rounds: page 6.3 → 6.7, change 7.7 → 8. Kept against advice: ★ `whole` (four of six wanted `ours`: less work, but it cannot explain a large rest).
- The credit balance in the pictures is made up: never copy real `babysit usage` numbers into this public repo.

## Build facts
- A `<button>` centers its content: block titles are absolutely placed, or they land on the inner folders.
- `du` prints a folder after its content, so partial maps are right as far as they go. Folders < 0.1% of used space are never kept: that bounds memory and the document at any depth.
- btrfs subvolumes and APFS volumes have their own device number but the same totals: merged into one disk.
- "Same login" = different agents, same provider, all numbers and resets equal. Never two accounts of one agent.
- Not yet run on a real full host disk (no host access from the build session): check the time it takes and the size of "Not measured" after deploy.
- Known limits, on purpose: ZFS datasets that hold no known folder are not walked; two different disks with equal size and nearly equal free space would merge; sizes here are 1024-based (`disk_size`), `babysit prune` prints 1000-based, so 101 GB here is 108 GB there; a refresh keeps the old map until done.
- Council on the build, 3 rounds: 6.6 → 7.2 → about 7.3, four of six at 8. Left alone: rings for limits without a week or 5-hour window (their name says what they are), credits and resets in the card (the page promised them).
