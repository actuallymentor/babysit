# Condensed host usage + nudge before a weekly limit resets (2026-12-31)

- **Built in 2.88.0 / web 0.113.0.** Picked: `rings`, `labels`, `banner` (not ★ `chip`), `new`, `day`. No comments.
- Rules live in `web/src/modules/resets.js`. A nudge only names what `launch_accounts` offers, so paused logins and what a colleague cannot pick drop out by themselves.
- Providers' `resets_at` moves a little per reading: a closed bar matches within an hour, never exactly.
- Limits without a thread: `serve.js` asks `refresh_account_usage` with a 10 min age limit; monitors keep 5 min, so they win when a thread runs.
- Council on the code, 3 rounds: 7.3 → 7.0 → 7.1; simple points fixed each round. Left on purpose: Claude readings can be 5 min older than the report; the bar hides at 96% of the 5 hours; New thread's note keeps the percentage from when it opened; a reading of the CLI's `/login` stands for a lone setup-token.
- Not checked: whether the 1-token Claude reading starts a 5-hour window on an idle account.

# How it got here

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
- Limits get read without a running thread too.
- Colleagues: only Claude subscriptions shared with them (they cannot pick others).

## For the build
- The usage document keeps one `fetched_at` for the report, not one per account. Checked: per-login readings are cached 5 min at most, so that is fine.
- Council, 3 rounds: 7.2 → 6.8 → 7.3. ★ `cue` moved from `foot` to `chip`: `foot` hides current usage and changes what a click does.
