# Repository pictures (built 2026-12-26, CLI 2.81.0, web 0.106.0)

**Picked:** `art: drawn`, `card: avatar`, `thread: banner`, `motion: working`. Mid-build the owner added: must work for people without Codex, across models. So no image API at all: any text model answers an SVG.

- Host: `src/web_host/pictures.js` (who draws, prompt, one at a time, retries, store `~/.babysit/pictures.json`), `picture_svg.js` (checks the answer, still copy). Web: `modules/pictures.js`, `atoms/RepoPicture.jsx`, tint in `ThreadView.jsx`, `server/pictures.js`.
- Order: the thread's own agent, then claude, codex, antigravity, opencode. In the thread's container, or on the host for a host thread.
- Real runs, all four (2026-12-26): Claude 12–18 s, OpenCode 18 s, Codex 25–41 s, Antigravity 28–34 s with `--effort low` (161 s without).
- OpenCode: `run` uses its *default* model, which a ChatGPT login may refuse (`Unsupported service_tier: flex`), so the launch's `--model` is passed. `OPENCODE_PERMISSION={"*":"deny"}` takes its tools away (tried: it had no shell).
- **A README is untrusted, so the artists have no tools.** Tried with a planted secret: plain `agy --print` read a file outside its folder and printed it; `codex exec -s read-only` kept a shell. What works: agy `--settings '{"permissions":{"deny":["read_file(*)",…]}}'` (a bare `"*"` does nothing), codex `-c features.shell_tool=false` and friends, claude `--tools ''`, opencode `OPENCODE_PERMISSION`. After changing a CLI's flags, plant a secret and try again.
- Never drawn from a sandbox thread; a redraw runs only on the admin's own threads, one at a time per repo.
- 2026-12-27: the owner wants them gone, see AVATAR_STYLE.md.
- Seven colors (`PICTURE_COLORS`), never red or yellow, least used first; an eighth repo shares one.
- `prefers-reduced-motion` inside an SVG shown through `<img>` did not stop it in Chrome 157 (frames compared): the page picks the still copy itself.
- Copies of copies (`<use>`) and masks in masks grow by a power per level: five mask levels cost 0.3 s a frame, so `picture_svg.js` refuses nesting.
- Models write `!important` in their own reduced-motion rule: taken out, not refused, or good drawings are lost.
- `web/src/modules/data.js` `normalize_fleet` keeps only fields it knows: a new fleet field needs a line there, or nothing shows and nothing complains.
- Fixture pictures: `web/dev/pictures/`.

## Options stage

- Ask (voice): every repo its own generated, perhaps animated picture; like profile pictures on the board; theme the thread. Options page first.
- Page: https://babysit.mylentor.life/?artifact=51693ef9feb8dd314ba02ab29edd7df0 → `babysit artifact answers 51693ef9feb8dd314ba02ab29edd7df0` → `{ picks: { art, card, thread, motion }, comments, general }`
- Source: `artifacts/repo-pictures/`. `look.js` holds every option as CSS + DOM on the real app; `artifacts/repo-pictures-snapshot.mjs` refreezes the app.

| Decision | ★ | Others |
| --- | --- | --- |
| `art` | `painted` | `mascot`, `drawn` |
| `card` | `avatar` (36px, status as a 20px badge) | `right` (thumbnail before the chevron), `cover` |
| `thread` | `banner` (picture + tint in the header) | `small`, `room` |
| `motion` | `working` | `always`, `never` |

## Measured
- Codex's built-in image tool works headless with the ChatGPT login: `codex exec --skip-git-repo-check -s danger-full-access "<prompt>" </dev/null`, about 45 s, 1254px PNG. Eight at once worked.
- Second pose = same tool with the first as input: `codex exec "<prompt>" -i file.png` (**prompt before `-i`**, the flag is variadic). 45–80 s, lines up almost exactly. That gives blinks without any animation model.
- Sizes: 128px webp 2–5 KB, 512px 15–35 KB per pose. Claude Sonnet's animated SVG: 20 s, about 3.5 KB.
- Without a color in the prompt every SVG came out navy: always pass the repo's color.

## Findings for the build
- A thread's tint must avoid red and yellow (they mean trouble): a coral header beside "Stuck" read as an error.
- Wide crops pan, squares sway: a tilted wide crop shows its corners.
- On phones only the one-line bar stays on screen, so the picture goes there.
- Agent-made SVG is untrusted: show it through `<img>`, never inline. An `<img>` SVG can't be paused, so keep a still copy.
- At 36px, pictures need clearly different *backgrounds*: two dark ones with an orange subject read as the same tile. A pale status tint disappears on a 20px badge, so it is filled with the status color.
- Council, 2 rounds: 7.2, then 6.9 (changes made after round 2 were not scored again). Reviewers would cut `cover`, `room` and `always`; kept, because the owner asked for vibe and it is their call. A README sent to OpenAI must be said out loud.
