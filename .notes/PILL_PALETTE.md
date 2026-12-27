# Repo pill palette (2026-12-17) — decided: B Solarized, shipped in 2.58.3

> Hues replaced in 2.82.0 (no orange or yellow): AVATAR_STYLE.md

- Decision page (babysit --ask): https://babysit.mylentor.life/a/877fbfdd540d4fb5748e75bc81f20418/ · source `.notes/pill-palette.html`
- Read picks: `babysit artifact answers 877fbfdd540d4fb5748e75bc81f20418` → state { pick, palette, hues, light{fill,ink}, dark{fill,ink}, comment }
- Scope: RepoPill colors only (REPO_HUES in web/src/modules/repos.js, --repo-fill/--repo-ink in web/src/index.jsx); shape and distinct-hue logic stay
- Options: A current 2.56.2 · B Solarized (7 hues) · C soft · D jewel ★ · E clear of status (6 hues) · F labels
- First version wrongly targeted status pills: branch was behind origin/main (repo pills landed in 2.55/2.56.2). Fetch main before UI audits.
