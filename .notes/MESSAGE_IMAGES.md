# Images in messages (2.79.0 / web 0.104.0)

Asked by voice: an attached image (or several) must show in the web app; run in real browsers and through the council.

## Decisions
- The agent's own text line (`[Attached image: /tmp/babysit-attachments/<hash12>/<name>]`) is the only link between a message and its image. No journal field, so old messages, forks and every agent work.
- Access = a folder per person, like voice messages. Hard links to the file store: no extra disk, gone when the store drops the file.
- Non-image files keep their text line: not asked for.

## Accepted limits
- Full-size files, no thumbnails (would need an image library on the host). Loaded lazily, cached by the browser.
- A colleague sees a name instead of a picture for images someone else (the admin) sent into their thread.
- Blob copies of sent images stay until 40 newer sends, Drop or sign-out.
- HEIC, SVG and AVIF count as files.

## Checking
- WebKit: `sudo env PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright playwright install --with-deps webkit`, then the global playwright module against `web/dev/fixture-server.js`.
- Steps in `web/test/app.e2e.js` share one page and lean on each other's open panels: a step that reloads needs its own `open_page()`, and `ONLY=` on a part of the suite can fail for that reason alone.
