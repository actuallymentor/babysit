# Babysit artifacts (agent-published pages + files) — research + design

## CURRENT DIRECTION (2026-12-10, supersedes the v5 "native spec" design below)
User picks: build ✓, freeform artifacts ✓ (not a fixed spec), answers = fixed pointer + JSON pull ✓. User wants arbitrary artifacts incl. downloadable files (CSV…), hosted on a SUBDIRECTORY of the same babysit domain, pragmatic security ("don't over-index, don't hamper function"). Open picks in the artifact (db collection answers, ids a-surface, a-open, a-life, a-net).
Spike (headless Chrome, real node server): CSP sandbox header on /a/ → origin null in iframe + top-level; cookie/localStorage throw; parent DOM blocked; fetch /api fails; own data.csv fetch works ('self'+ACAO *); cdnjs script loads; event.source check works.
Gotchas found: catch-all in web/server/app.js emits security_headers (no sandbox) → /a/ must be handled first incl. errors; SW registerType 'prompt' keeps old navigateFallback → auto-activate + runtime bypass; serve-time containment (token regex, decode in try, no symlinks); Sec-Fetch-Dest absent on insecure-HTTP LAN origins → refuse only explicit 'document'; fullscreen the viewer wrapper not the iframe; host copy must walk by dir fd + O_NOFOLLOW + fstat + copy-from-fd (symlink swap → publish ~/.ssh); store under state/artifacts/ (no compose change); 'self' → explicit origin for Safari; no frame-ancestors (nested own frames).

# Babysit artifacts — plan v7 (same-domain subdirectory; v6 + council round fixes; core claims spike-verified in Chrome)

Spike (headless Chrome, real server): a `/a/` response with the CSP sandbox header → opaque origin (`null`) both in the iframe and top-level; document.cookie/localStorage throw; parent DOM blocked; `fetch('/api/me')` fails; external fetch blocked; the page's own `data.csv` fetch works ('self' + ACAO *); a cdnjs script loads; the parent's `event.source === iframe.contentWindow` check works.

## Model
- `babysit artifact <path> [--title T]`: an HTML file, a dir with index.html, or any file (download). Prints the web link. Republish of the same path from the same thread = **overwrite + new token** (latest only; the old link dies; answers bound to a token).
- `babysit artifact answers [id]` → JSON `{ status: not_viewed|viewed|submitted, payload }` via a control op (host store; no re-materialising into launch dirs).
- Thread card for every artifact. Only pages that collect answers (called `babysit.save`) rank in Needs you; downloads never do.

## Serving `/a/<token>/<path>`
- Handled FIRST in the top-level request handler (before api/static routing and in the catch-all): normalise the path, decode inside try, resolve + prefix-check under `artifacts/<token>/`, lstat (no symlinks, regular files only), open before writing headers, handle stream errors, Range/206/416 support, bare `/a/<token>` → 301 to `/a/<token>/`. Every response (incl. 301/4xx/5xx/HEAD) gets the artifact header set and never `security_headers`.
- Headers: `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; default-src <origin> data: blob:; script-src <origin> 'unsafe-inline' 'unsafe-eval' blob: https:; style-src <origin> 'unsafe-inline' https:; img-src <origin> data: blob: https:; font-src <origin> data: https:; media-src <origin> data: blob: https:; connect-src <origin> https:; frame-src <origin> data: blob:; base-uri 'none'` (explicit public origin instead of 'self' for Safari; no frame-ancestors so nested own frames work; no form-action), `nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `ACAO: *`.
  - Honest: the CSP is not an exfil or phishing barrier (images/popups leak). The boundary is the opaque origin; everything else is hygiene. Allowing `https:` keeps CDNs and API fetches working.
- HTML/SVG/XML served only when `Sec-Fetch-Dest` is iframe/frame (browser-set, so it's cheap anti-phishing, not a boundary): the agent page never owns the address bar. Other types: inline for images/media/json/txt/csv(text/plain), else `Content-Disposition: attachment` (lowercased extension map; .htm/.xhtml/.pdf/extensionless → attachment; filename sanitised). Download buttons link directly.
- Service worker: `/a/` added to navigateFallbackDenylist AND excluded from precache/runtime caching; this release ships with an auto-activating SW (skipWaiting) so stale clients don't keep serving the shell; the viewer detects a shell-in-iframe and shows "reload to update".

## Viewer (trusted SPA chrome)
Title · "Made by <agent> in <thread>" · Download · Copy link (downloads only) · Delete · Full screen (Fullscreen API on the iframe, chrome stays) · Submit (only when the page called save; shows and freezes the exact payload; write role + Origin check). iframe `sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"`. postMessage: `event.source` check, `{type:'save', state}` ≤16 KB, latest wins. SDK = a documented 5-line snippet (no served file). Agent docs: storage APIs throw in the sandbox → use babysit.save.

## Transport + storage
- Control op carries `{ staged, kind }`; thread from the launch-bound queue. The host copies (never hardlinks) staged regular files into host-owned storage as a detached task outside the control poll loop, time-bounded, 50 MB per artifact, global cap (e.g. 2 GB, oldest-first GC).
- One store: `web-bridge/state/artifacts/<token>/` (existing read-only `state` mount → no compose change; the bridge's own state readers are non-recursive). Answers in host store `~/.babysit/artifacts/<thread>.json`.
- Lifetime: tied to the thread (archive keeps, prune/delete removes) + Delete button. (Alternative for user: 14-day TTL.)

## Accepted residual risks
One header bug on /a/ = app takeover (mitigated: single entry point + per-status tests + SW handling). Same renderer process (a while(1) freezes the tab). Capability-link leakage. Phishing inside the frame (trusted chrome label). Nothing new for a prompt-injected agent that already has the network.


---
# Earlier v5 design (rejected by user: too restrictive)

2026-12-10. Exploration only, no code. Options artifact (user picks in its db, collection `answers`, doc id = decision id): https://claude.ai/artifact/1Lk6zvMircbAGhe5abTTHv (slug 02c1b1ef-6579-4c8b-b384-dcfdc23956cd). Read picks with db_list before building.

## Converged direction (5 personas ×2, 10 models ×3 tiers; final 7.5–8.5)
- v1 = JSON decision spec + raster previews rendered natively by the SPA. No agent markup/JS in the browser. HTML mockups → screenshotted in-container (agent image ships Chrome).
- Answers: Submit via /api/host → dispatcher commits atomically; fixed pointer typed on idle; agent reads JSON via `babysit page answers`.
- Scripted pages ever: only on a dedicated cookieless separate site (MCP Apps SEP-1865: host + sandbox MUST be different origins). Never loosen the SPA's script-src.

## Codebase facts reviewers surfaced (verify before building)
- Companion reads only the bridge dir (state mounted read-only); writes are spooled requests → 202, outcomes async via dispatcher results.
- web/server/bridge.js MAX_PUBLISHED_BYTES 2 MiB (oversize → null/404); web text cap 16 KiB; request_body ~17 KB.
- control-store record 128 KB, result message sliced at 32 KB; `value` ≤160 chars; only `ask` carries text. New op needs control-store field list + bridge allowlist + web protocol contract.
- src/utils/exec.js run() buffers stdout unbounded; bridge checks 256 KB after exit → need streaming cap.
- Control dirs are per-launch and removed at teardown → persist answers host-side, re-materialize per launch.
- Host mudbox/sandbox may write only scratch + control_dir.
- Workbox navigateFallback (web/vite.config.js) only denylists /api and /healthz — any future /p/ route must be denylisted.
- asks fall back to other repo threads; pages must be thread-bound.
- Read-only Bearer keys: strip answers/comments (precedent: report stripped).
- Container `node` has sudo and writable /opt/babysit-effort → container-side checks are courtesy only.

## Final plan (v5)

## Core: native decision form + pixels. No agent-authored markup or JS ever reaches the browser.
- Agent publishes a **JSON decision spec** (no YAML): decisions[{id, title, why, details, recommended, options[{id, label, summary, pros[], cons[], details, preview?}]}]. Strict schema, unique `[a-z0-9-]{1,32}` ids, ≤8 decisions × ≤6 options, field length caps. SPA renders it natively (textContent only, no markdown/links-as-text). Matches user's decision-page prefs: ★ recommended + why, i-details, ± tradeoffs, collapsible overview, comment per decision, no preselection.
- **Previews = raster only** (png/jpg/webp; magic bytes + decoded dimensions ≤ 2880×1800 checked host-side; SVG rejected), rendered via `<img>` at full desktop width with option tabs. Convenience: `preview` may point at an `.html` file — the in-container CLI screenshots it with the image's Chrome (1440 wide @2x) inside the agent's own sandbox, so only PNG bytes leave the container. Host mode without Chrome: PNG required.
- Later (separate decision, not v1): scripted/interactive pages only on a dedicated cookieless separate site with trusted controls in babysit.

## CLI (any agent/subagent in the session)
- `babysit page publish spec.json` → host-issued immutable page id (`p_<rand>`) + thread URL printed. One live page per thread: publishing supersedes the previous unanswered page (it stays readable, marked superseded); no names, no merge.
- `babysit page answers [id]` → JSON only `{ id, status: pending|answered|superseded, answered_at, decisions:[{id, pick, comment}] }` (comments ≤1000 chars, control chars stripped, labelled user-supplied data). Defaults to the latest page of this thread.

## Transport (host enforces everything; container is hostile)
- Thread id derived on the host from the launch-bound control queue, never from the request.
- New control op `page_publish` with a validated `{ staged, size }` field (added to control-store field list, bridge allowlist, web protocol contract). CLI stages files in the per-launch control dir (host mode: the 0700 `control_dir`, which mudbox/sandbox may write).
- Host pulls bytes with a dedicated runner that **caps stdout/stderr while streaming** (abort on overflow; existing `run()` buffers unbounded) + time limit; the container helper's O_NOFOLLOW/fstat checks are courtesy only. Re-validate schema + images on the host.
- Caps: serialized page doc ≤1.5 MB (companion's published-doc cap is 2 MiB incl. base64), or previews as separate published files; per-thread cap; GC with thread delete/prune.
- Canonical state in locked `~/.babysit/pages/<repo>/<thread>/` (like asks); bridge `state/` gets a published copy the companion reads; StreamHub/thread doc updated so the UI is live.

## Answers
- Submit → `/api/host` (write-role cookie + Origin check, works for closed threads) → dispatcher. Host atomically: page is current & unanswered → commit answers; else failed receipt ("agent republished"). First answer wins; same request_id replays receipt. UI: submitting → answered (on host receipt) → delivered.
- Host writes `answers.json` into the container's control dir (host mode: control_dir) so `babysit page answers` reads locally — no control-queue polling.
- Push: fixed, thread-bound pointer queued on next idle: `Decisions answered. Run: babysit page answers p_xxx`. Uses the thread queue's delivery/uncertain states; never another thread; closed thread → delivered on resume/wake.
- Read-only Bearer keys: no comments/answers (like `report`).

## Surfacing
Thread stream card ("4 decisions waiting · Open") + Needs you reusing the `ask` reason ("Agent asked"). Page = full-width view, phone = stacked sheet.

## Cut
YAML, names, versions/history, merge, HTML/srcdoc previews in browser, CDN, /p/ route, tokens, postMessage, SSE reload, per-repo quota (per-thread cap instead).

## Final-round must-haves
Per-page answers in host state, re-written into each launch; O_EXCL|O_NOFOLLOW temp+rename via dir fd for host writes into agent-writable dirs; header-only image dims, single-frame, re-encode isolated, fixed Content-Type + nosniff; host submit validation (exactly one valid pick per decision) under the supersede lock; answer+receipt+pending pointer in one crash-safe commit; cap staged file count; thread-scoped `answers`; HTML→PNG only inside agent sandbox, no network, timeout.
