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
- Saved prompts on phones fill the box: an icon-only ⚡ has no pill to load a pick onto, and a pick may never send (2.64+ decision)
- The full header is still the 2.64 "rows" pick (title on its own line); shrinking happens on scroll in either direction, because scrolling up is how a thread is reread

## Verified on the test iPhone (iOS 16.7, Safari, fixture build over a cloudflared tunnel)
- Fold, typing, full screen, Done, saved prompts, send from the resting row, note editing. Not tested: installed PWA, Android phone
