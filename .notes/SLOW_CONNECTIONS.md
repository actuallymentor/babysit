# Web app on slow connections (2.78.0)

Goal (user, 2026-12-25): feel instant at 50 KB/s; at least 50% better on every aspect; nothing insanely complex. UI that only *feels* faster counts.

**Measure first**: `npm run bench:slow --prefix web` (synthetic state) or `-- --state DIR` (a copy of a bridge state; private conversations, never commit or send it anywhere). `--app DIR` runs another checkout for a before/after. One run ≈ 1 min.

## What costs time here
- Round trips count as much as bytes: at 300 ms, a chain of 3 requests is a second.
- The server has no database: every document is a file that changes a little, often. Sending only what changed (`server/delta.js`) beat every other idea, also for lists trimmed at the front and after server restarts.
- The proxy in front of the owner's server spoke HTTP/1.1 (6 connections, headers repeated each time). HTTP/2 there is free speed; it is not in our hands.

## Decisions
- A thread opens with its newest entries; older ones on request (button, search, Thread info). Not fetched automatically: it was the largest part of the traffic.
- The app opens as the last signed-in person before the server answers. Writes that waited (outbox, voice) go out only once `/api/me` confirmed who it is.
- Known limit of that: someone whose login ended still sees what this browser had until the server answers (a week at most when it can't be reached). Signing out clears it all, in other tabs too.
- A sent message is in the outbox from the tap on: a phone killing the page loses nothing.
- Never wait for the browser's own storage: on a real Android phone IndexedDB took 4 s while the service worker was installing.
- The stream uses gzip, not brotli: every proxy and browser streams it, and with deltas the difference is small.
- Refused actions must come back whole: message into the box, sheet as it was left, row to normal.
- A thread's messages go out one at a time, in order; the composer never waits for them.
- Not done: loading a thread on press or hover (every scroll starts with a press: 25 KB for about 80 ms), leaving the terminal text out of session details (30 ms, and the terminal would open slower).
- Not done: optimistic queue edits and freeze (the host answers in about 1–2 s and can refuse), service-worker data caching (the app keeps its own copies), HTTP/3.

## Waking up (2.88.0)
- User asked for faster recovery after a phone lock; picked A (better reconnect) + C (HTTP/2 on the proxy, done by the agent of that server: handover given 2026-12-30). Not now: one catch-up request (only if weak signal still feels slow), HTTP/3. WebSockets rejected: iOS drops them the same way, and WebKit bug 308073 reports new ones hanging after resume (iOS 26.3).
- Before: 3 s when the connection was closed, over 25 s when it died silently. After: 0.13 s in both (`web/test/wake.e2e.js`, local, no latency). Not yet timed on the iPhone.
- After a freeze the browser reuses dead idle connections one by one. Giving up a request closes its connection (HTTP/1.1), so waking gives up six at once. Under HTTP/2 that has no effect: the browser itself must notice a dead connection. Measured in Chrome with HTTP/2 in front: silently dead connections sometimes took 28 s to recover (old version: over 58 s). So time A on the iPhone first, then switch HTTP/2 on and compare; roll back if waking gets slower.
- Beats must go out next to other frames: a page gets no event for a thread frame it doesn't listen to.

## Real devices
- Chrome on the Android phone and Safari on the iPhone (iOS 16.7) both stream the compressed updates. The phones reach a test server that runs on ArjunMacbook (its LAN port is open; the container's is not): portable Node in our home folder there, removed afterwards.
- Vite's `modulepreload` polyfill made iOS 16 download every part twice: it is off.
- An iPhone showed threads stuck on their placeholder in 3 of 5 opens: a part that lands between React's drawing and its effect. Desktop Chrome never reproduces it, so recheck `later.jsx` changes on a phone: open threads by their address, with the code cached.
- A benchmark that swallows navigation errors times the old page: the first reload figure published was too good.
- The benchmark's proxy must hang up only after everything it holds was delivered, and not much later: a 5 s wait there made the old version's first visit look 4 s worse than it is.
- Every page opened through WebDriver on the iPhone is a new Safari tab: they pile up between the owner's own. Close them one by one, checking the address each time.
- Browser tests are flaky when the host is busy (load over 100 on 32 cores): look at `uptime` before hunting a one-off, and use fewer workers.

## Ideas left for later
- A closed or archived thread that is resumed or woken could show Starting… at once, as New thread does (Neon).
- The outbox deserves its own file before `store.js` gets another feature (three reviewers).
