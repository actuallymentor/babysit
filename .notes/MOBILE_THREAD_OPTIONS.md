# Roomier mobile thread view (2026-12-24): built in 2.69.0 (web 0.94.0)

- Ask: thread view too cramped on a phone when reading and typing; collapse the header on scroll, maybe padding. Options only.
- Artifact (`--ask`): `f57b454f8d5c4e32d4dc03fdd7afc07b` → `babysit artifact answers f57b454f8d5c4e32d4dc03fdd7afc07b`
- Source: `.notes/artifacts/mobile-thread-options/index.src.html`; `node build.mjs` there injects lucide icons → `index.html`
- Keys and ★: `header` shrink★/hide/line · `composer` line★/bubble/trim · `typing` compact★/writer/both · `space` edge★/tight/today

## Measured (fixture app, 390×844, running thread with a queue)
- Header 92, composer 168 (dock 188), thread 564. Keyboard simulated as a 508px viewport: composer 185 (dock 205), thread 211. Text 324 wide
- ★ set in the mock: 736 reading, 340 typing, text 358

## Picks → built
- header **shrink**, composer **line**, typing **both** (against ★ compact), space **edge**
- Saved prompts on phones fill the box: an icon-only ⚡ has no pill to load a pick onto, and a pick may never send (2.64+ decision). Since 2.80.0 each prompt also has its own send button (voice request: one tap to send on mobile); the pick itself still never sends. New thread has no such button: there it would launch
- The full header is still the 2.64 "rows" pick (title on its own line); shrinking happens on scroll in either direction, because scrolling up is how a thread is reread

## Verified on the test iPhone (iOS 16.7, Safari, fixture build over a cloudflared tunnel)
- Fold, typing, full screen, Done, saved prompts, send from the resting row, note editing. Not tested: installed PWA, Android phone

## Changed 2026-12-26 (2.81.0, voice request)
- Close is pinned in every thread header, the one-line phone header included; the rename pencil is gone, Rename lives in ⋯ only. Do not bring either back to save title room

## Changed 2026-12-24 (2.72.0, web 0.97.0): collapsed by default
- User changed their mind on the **shrink** pick: the phone header is one line from the start, the top of the thread included; only a tap on the name opens it
- Closing (name again, conversation, message box) was my choice, so the open header never stays over the text. The chevron too: Terminal has no ⋯ item inside a thread, so the full header is its only door
- A note to self shows only in the open header; no mark on the small one (not asked)
