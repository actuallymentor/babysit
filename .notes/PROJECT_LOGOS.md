# Project logos on board cards (2.84.0 / web 0.109.0, 2026-12-28)

- **Picked:** `corner`, `30`, `letter`, `ai`, and "perhaps reduce the padding?": card inset 0.75 → 0.5rem, logo fills its tile up to 2px.
- Host `src/web_host/logos.js`, server `web/server/logos.js`, browser `web/src/modules/logos.js` (trims, picks the tile) and `RepoLogo.jsx`. The host has no image library, so all pixel work is in the browser.
- **Only the thread's own agent and login is asked**, never the next provider: the owner picked that login, and a README is private. All six reviewers of round 1 flagged the fallback chain.
- A pick stands while its file is there. Asking again whenever images change would cost a question per screenshot added, and could flip the logo.
- All four CLIs kept a planted secret against a hostile README (OpenCode with `--model openai/gpt-5.6-luna`). After changing a flag, plant one again.
- On a branch without images a repository keeps its logo; with other images it is asked again, and "none" clears it.
- A thread with options we don't replay (`launch_spec.unsupported`: Codex profile or provider, local model) is never used to ask.
- Council on the build: 6.2 → 6.7 → 6.8 → 6.9 (fixes after each, the last ones not scored). Most lasting objection: Codex and Antigravity can only have tools switched off by name.
- Overrides (asked for after the build): admin-only host kind `logo`, dialog `LogoSheet.jsx`. The browser draws an upload down to a 96 or 64 px PNG that fits in the request itself, so no upload spool, no SVG on the host, and the base64 lives in `logos.json`. Config file off beats the web's switch and hides it.
- Council on that (6.9 → 7.0 → 7.3 → 7.3, fixes after each, the last not scored): fields new in the fleet are missing from a cached snapshot, so read them with `?.`; no file names in the fleet, an older web server passes unknown fields on to colleagues; `logos.json` holds uploads now, so an unreadable one is never overwritten.
- Left as is: an API key set only in the launching shell is unknown to the service; a thread started in a subfolder counts as its own project, as everywhere on the board.
- No `.ico`, nothing over 512 KB, only files in git.

# How it got here


- Ask (voice): the project's own logo instead of the state icon on board cards, found by an AI once per repository; the 24px circle slightly bigger.
- Page: https://babysit.mylentor.life/?artifact=ed951ac1f53258540ff423ed5e962057 → `babysit artifact answers ed951ac1f53258540ff423ed5e962057` (only from the thread that published it) → `{ picks: { state, size, missing, finder }, comments, general }`
- **The page's source is not in git: this repository is public, and the page shows logos and thread titles of private projects.** The published artifact holds all its files. Same for any page made with real threads.
- `artifacts/project-logos-find.mjs <out dir> <owner/repo…>` compares ways to find logos.

| Decision | ★ | Others |
| --- | --- | --- |
| `state` | `line` (state + agent under the title) | `corner`, `none`, `today` (keep the board as it is) |
| `size` | `30` | `36`, `44` |
| `missing` | `letter` | `state` |
| `finder` | `ai` | `rule` |

## Findings
- 6 of 10 running projects have a logo, 4 have no usable image at all.
- 17 repos with images, one run each, judged by eye: Sonnet 17 usable (2–3.6 s), name rule 16, GPT-6 Luna 16 (3–4 s), Haiku 10 (answers "none" too often). Use Sonnet, not Haiku. Input: image paths + sizes, first 1500 characters of the README.
- White or black logos on transparent vanish on tinted or dark cards: put a tile behind transparent ones. Trim transparent borders, or the logo looks small.
- Card heights: 36px keeps them on desktop; on a phone 1 of 14 titles took an extra line. 44px makes one-line cards 5px taller.
- A pale state tint disappears on the corner badge: fill it with the state's color.
- Repository SVGs are untrusted: only through `<img>`, with the headers `serve_picture` had (commit `edbe9940`, `web/server/pictures.js`). The old host store and one-at-a-time queue there (`src/web_host/pictures.js`) fit this too.
- `docker exec` as root makes git say "dubious ownership": use `-u node`.
- One project's logo is a check mark, which reads as "finished": an argument against `none`.
- Council, 3 rounds: 7.5 → 7.2 → 7.3; the last fixes were not scored. It moved the ★ from 36 to 30 ("slightly bigger"). About half would take the name rule over the AI.
- A preview scaled to 80% on a phone makes 30px look like today's 24: size choices need real size.
