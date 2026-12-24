# Roomier mobile thread view (2026-12-24): options stage, nothing built

- Ask: thread view too cramped on a phone when reading and typing; collapse the header on scroll, maybe padding. Options only.
- Artifact (`--ask`): `f57b454f8d5c4e32d4dc03fdd7afc07b` → `babysit artifact answers f57b454f8d5c4e32d4dc03fdd7afc07b`
- Source: `.notes/artifacts/mobile-thread-options/index.src.html`; `node build.mjs` there injects lucide icons → `index.html`
- Keys and ★: `header` shrink★/hide/line · `composer` line★/bubble/trim · `typing` compact★/writer/both · `space` edge★/tight/today

## Measured (fixture app, 390×844, running thread with a queue)
- Header 92, composer 168 (dock 188), thread 564. Keyboard simulated as a 508px viewport: composer 185 (dock 205), thread 211. Text 324 wide
- ★ set in the mock: 736 reading, 340 typing, text 358

## Watch when building
- Scrolling UP is how you reread a thread: don't use the usual "show header on scroll up" for `shrink`
- Header must overlay the transcript (no height change), else pin/follow and `use_unseen` geometry shift
- `Phone` is `100dvh` and the textarea caps at `40vh`: neither follows the iOS keyboard (Sheet.jsx uses `visualViewport` for that). Not tested on a device; check on a real phone first
