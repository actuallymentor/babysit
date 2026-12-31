# Condensed host usage + nudge before a weekly limit resets (2026-12-31): options stage

- Ask: CPU/RAM/disk in Settings as compact as the account rings; see how long until each limit resets; a sign in the normal view when a subscription resets soon with a lot left, so big prompts can use it up.
- Page: https://babysit.mylentor.life/?artifact=1a1fca2f0ef0dd54566b0bca981a32b4 (`babysit artifact answers 1a1fca2f0ef0dd54566b0bca981a32b4`)
- Source: `artifacts/usage-resets/`, pictures from `artifacts/usage-resets-shots.mjs` (35 s; needs a web build)
- Payload `{ picks: { system, resets, cue, tap, early } }`, each `{ pick, comment }`

| Decision | ★ | Others |
| --- | --- | --- |
| `system` | `rings` | `lines` (small bars), `strip` (one line of numbers) |
| `resets` | `labels` (rings + time below) | `timeline`, `list` (bars of what is left) |
| `cue` | `chip` (beside New thread; phone: by the gear) | `foot` (sidebar usage line), `banner` |
| `tap` | `new` (New thread, subscription preselected) | `queue` (also a "when about to reset" launch condition), `card` |
| `early` | `day` (last 24 h of the week) | `two` (48 h), `both` (also 5-hour) |

## Promised on the page
- At least 25% of the general weekly limit left; one nudge, earliest reset first; none when numbers are over 15 min old, the 5-hour limit is full, or it is paused.
- Limits get read without a running thread too. Today only session monitors do (`refresh_account_usage` in `bridge.js`).
- Colleagues: only Claude subscriptions shared with them (they cannot pick others).

## For the build
- The usage document keeps one `fetched_at` for the report, not one per account (council, not checked): an old reading can look fresh.
- Council, 3 rounds: 7.2 → 6.8 → 7.3. ★ `cue` moved from `foot` to `chip`: `foot` hides current usage and changes what a click does.
