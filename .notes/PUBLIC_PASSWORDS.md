# Password-protected public links (2.65.0)

User picks (2026-12-23): password page on the existing `/p/<pid>/` link (not Basic auth). Generated password, editable. Off by default, last choice remembered. Shown once; "Set new password" later. Anyone logged in to Babysit skips it.

## UX
- **Make public dialog**: `Password` switch under Expiry. On → text field holding a generated `maple-river-stone-42`. Once the host's receipt confirms it: link + password (this once), `Copy link`, `Copy link + password`.
- **Update public copy** of a locked link: "the link and its current password", no switch. The host inherits the lock when none is sent; the dialog and CLI also send `keep_lock`, refused when that link ended meanwhile. So no path silently turns a locked link open.
- **Live link dialog + Settings → Public links**: "Set new password" (locked) / "Add password" (open), one shared dialog. Same URL; everyone unlocked before is locked out. No "remove password": revoke and share again.
- **Visitor**: "This page is password protected", one field, Open, and "Logged in to Babysit? Continue". No title, file name or thread. Wrong → inline error. Too many → "Wait a minute". Unlocked for 12 h or until the link expires.
- **CLI**: `babysit share <n|id> --password` (generated, printed once) and `babysit share password <n|id>` (new password on a live link). `--password` on an already public version points at the latter.

## Data
- Verifier `lock`: `scrypt1:<salt 16B hex>:<hash 32B hex>` (N=2^15, r=8, p=1, explicit maxmem 64 MiB, async). The companion hashes the browser's `password` in `/api/host` BEFORE the request is spooled (a client-sent `lock` is refused); the CLI hashes itself. Plaintext never reaches disk, spool, journal, receipt or log. Web password requests use `{ queue: false }`, never the offline outbox (localStorage).
- Password rules, one shared pure module: NFC, trimmed, 10–128 chars, no control characters. Generator: 3 words of 256 + 2 digits via `crypto.getRandomValues` (~30 bits; at 30 guesses/min ≈ 0.1% in the longest link's 30 days, and the 128-bit link id is needed to guess at all).
- Protocol: `artifact` op `publicize` takes optional `lock`; new `public_link` op `protect { public_id, lock }`. Host feature `public_passwords` gates the UI.
- **Version skew fails closed and leaks nothing**:
  - Host index: locked links in their own `locked: []` list, so an older dispatcher never publishes them.
  - Published: locked links go to their own file `state/host/locked_links.json`, which older companions neither read nor serve (link = 404). `artifacts.json` never mentions them.
  - `artifacts/store.js` merges on read and splits on write; other host code sees one `document.public` with a `lock` on locked links. A `locked` entry without a valid verifier is dropped, never treated as open.
- Companion: `bridge.host_file( 'artifacts' )` itself merges in locked links as `{ …link, locked: true }`, verifier stripped, so every API/stream/scope reader is safe by default. One named raw accessor, `bridge.locked_links()`, for the `/p/` handler. An id in both files is locked. The `artifacts` marker covers both files.
- Publisher writes `artifacts.json` first, then `locked_links.json`: stopped halfway, a newly locked link is a 404 for every companion version, never still open. `artifacts[].public_id` holds open links only; the companion fills in locked ones.
- **"Protected" is only reported once in force**: for a new password on a live link a publish failure fails the receipt (a new link that isn't published is just a 404 until the next pass); the CLI waits for the published file to hold the new lock and otherwise says loudly it is not active yet.
- `publicize` with a lock on either side of a same-version race is refused (unless it is the same request's own lock).

## Serving locked links (`web/server/artifacts.js`)
Mirrors `/a/`: cookie for documents, path key for what the sandboxed page loads (opaque origin → sends no cookie; verified in Chrome).
- Unlocked = valid Babysit session (any person) OR unlock cookie.
- `GET /p/<pid>/`: unlocked → shell; else 401 password page (`default-src 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, noindex).
- `POST /p/<pid>/`, urlencoded ≤4 KiB, only on that exact path of a live locked link (else 405/404 as today). Order: `Sec-Fetch-Site` present and neither same-origin nor none → 403 (Origin is `null` on this form because of `no-referrer`, so it can't be the check) → limiter → scrypt → 303 + cookie. Wrong 401, throttled 429.
- `babysit_unlock=<exp>.<hmac>; Path=/p/<pid>/; HttpOnly; SameSite=Lax; Max-Age`; `Secure` by the app's own `secure_cookie` rule; plain HTTP without the insecure flag gets the login's "HTTPS is required" answer.
- Cookie and path key are HMACs keyed on the verifier over `purpose|pid|exp`; purposes differ, so a path key is not a cookie. New password or revoke kills both; a companion restart doesn't. Path key expiry ≤ the cookie's/session's own.
- `raw/<path>`: unlocked → downloads served, else 302 to absolute `/p/<pid>/raw/~<key>/<path>` (query kept). Locked → document 302 to `/p/<pid>/`, iframe a plain "Reload the page to unlock it again", rest 401.
- A login missing on a click from a sandboxed raw page is fetched by the same one refresh, on that address.
- `raw/~<key>/<path>`: valid key serves everything non-document; HTML/SVG *documents* also need cookie/session, or iframe dest + `frame-ancestors` self (as `/a/`). `fetch('partial.html')` works. A path key is a ≤12 h bearer credential for that snapshot, readable by the page itself: the document rule only stops accidental URL sharing in browsers (same accepted limit as `/a/`).
- Strict login cookie isn't sent on a click from another site: with `Sec-Fetch-Site: cross-site` and no `?again`, the answer is a page that refreshes to `?again` once, now same-origin. Unlocked + `?again` → 303 to the clean URL. Verified in Chrome; elsewhere "Continue" does the same by hand.
- Limits (own limiter instances, separate maps): 8/min per client per link, then 30/min per link; successes are refunded. Max 2 verifications at once.
- Open links behave exactly as before.

## Tests
Host: split/merge, malformed lock, old-reader view of both files, inherit on update, publicize/protect races, publish failure fails the receipt, protocol, CLI. Web: every path × state (locked, wrong, unlocked, session, expired, rotated, key as cookie, forged iframe dest, HEAD/Range/download, POST to open/raw/`/a/`), HTTP mode, big/odd bodies, limiter isolation, no verifier in any `/api` answer for any identity, sentinel plaintext in no file. Browser: real host code + companion + Chrome: dialog → publish → visitor unlock → site with CSS, fetch, partial and second page → download → cross-site click while logged in → rotate.

## Details that bite
- Password: 10–128 characters after NFC + trim (`link_lock.js` and `link_password.js` are twins in host and web, tested).
- The field says `autocomplete="one-time-code"`: password managers would offer, or overwrite, the Babysit login of the same origin.
- `Sec-Fetch-Site: none` may POST; only `cross-site` and `same-site` get 403.

## Known limits (accepted)
- A path key made from a login session outlives the logout by at most 12 h.
- Anyone holding the link can keep it on "Too many tries" (30 wrong guesses/min across addresses). A cap that can't be used up is no cap.
- The verifier is a credential, not just a hash: whoever reads `locked_links.json` or the spool can sign an unlock cookie. They can already read the files (0600, host only).
- Not unlocked in this browser, a `target=_blank` page link inside the sandboxed page shows a password form that can't work (the popup inherits the sandbox: no login cookie, POST is cross-site): it says to copy the address into a new tab.
- An html page framed inside the sandboxed page doesn't show, as under `/a/` (`frame-ancestors` meets the opaque parent).
- A proxy that passes on http without `X-Forwarded-Proto` can't be told from one that ends TLS: redirect http at the proxy. Http visitors behind an https origin get no form when the header says so.
- Behind a proxy without `BABYSIT_WEB_TRUST_PROXY`, all visitors share one address, so one bucket of 8 tries/min.
- 30 guesses/min per link: fine for the generated password, weak for a guessable own one.
- An update of the same artifact makes a new link id, as for open links; the password moves along. A republished file is a new artifact: its own switch decides, and the old snapshot stays up until revoked, as for open links.
- Hashing in `/api/host` has no cap of its own: only write logins reach it, and they can start agents.
- A new link's receipt can say "Public until…" up to one publish pass (~3 s) before the link opens; it is a 404 until then.
- Two password checks at once over all links; a third visitor reads "Busy for a moment".
- Browsers without Sec-Fetch-* (Safari before 16.4, plain-http setups): pages, SVGs and `fetch( 'x.html' )` inside a locked site go to the password page, as under `/a/`. Open links don't have this.
