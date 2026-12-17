# Babysit artifacts (agent-published pages + files) — research + design

## FINAL DESIGN (v8 + v9, all user decisions answered 2026-12-10) — build from this

# Babysit artifacts — plan v8 (v7 + user's final picks)

## User picks (final)
- Surface: thread card for everything; Needs you only for pages awaiting answers; PLUS a per-thread "Artifacts" list in the thread view (header icon / ⋯ → Artifacts) listing everything published in that thread.
- Opening: new tabs allowed (raw page in its own tab is fine), BUT pages open and files download only for a browser logged in to Babysit. Viewer stays the default.
- Lifetime: live + archived threads serve their artifacts. A closed thread's artifacts stop being served but are kept; `babysit prune` reclaims them with the thread's clone (same rule: prune skips archived). Resume/wake/restore → served again.
- Network: any https (CDNs, fetch).
- Earlier: build ✓, freeform ✓, answers = fixed pointer + `babysit artifact answers` JSON ✓.

## Auth: "logged in only" (spike-verified in Chrome)
Spike: the document request carries the session cookie (Strict + Lax) for an iframe from the SPA (same-origin), a new tab from an SPA link (same-origin) and a typed URL (site none). An external link (cross-site) wasn't tested; per spec Strict isn't sent there. Subresources the sandboxed page loads (script/img/fetch) are cross-site and carry NO cookie.
Design:
1. `GET /a/<id>/[path]` (navigation, Sec-Fetch-Mode navigate or Dest document/iframe/absent) requires a valid session cookie (read or write role; read-only Bearer keys also OK for downloads via `Authorization`). No session → plain 401 page "Log in to Babysit to view this" with a login link (artifact header set).
2. Authorised → 302 to `/a/<id>/~<viewkey>/<path>`. viewkey = HMAC(domain-separated key derived from the current access secret, id + expiry), 12 h. Rotating the login token kills all view keys.
3. Everything under `/a/<id>/~<viewkey>/` serves without a cookie if the viewkey verifies (subresources, fetches, in-page downloads). Relative URLs keep working because they resolve under the view prefix.
4. Downloads (Download button, direct link) are navigations → cookie → served as attachment directly (no redirect needed).
Consequence: a pasted stable link `/a/<id>/` needs login; a view URL copied from the address bar works for ≤12 h. `<id>` no longer has to be a secret (still random).
Strict cookie on an external link (e.g. clicking the link in Slack): first navigation is cross-site → Strict not sent → 401 page → "Log in / Continue" button (same-site click) → works. Lax would avoid the extra click; keep Strict (existing app choice).

## Serving (unchanged from v7, all still required)
/a/ handled first incl. errors/redirects; one header set (CSP sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; explicit origin; https: for script/style/img/font/media/connect; no frame-ancestors/form-action), nosniff, no-referrer, no-store, ACAO * only on viewkey paths; correct MIME map (js/css/fonts/wasm inline), unknown → attachment; serve-time containment (id + viewkey regex, decode in try, no symlinks, regular files); Range; SW bypass + auto-activate. Sec-Fetch-Dest gate dropped (user allows new tabs).

## Lifecycle
- Store `web-bridge/state/artifacts/<id>/` + host index `~/.babysit/artifacts/<thread>.json` (title, kind, size, files, answers, status).
- Serving check per request: artifact's thread is live or archived (from published thread docs); closed → 410 "This thread is closed. Resume it to view."; files kept.
- `babysit prune`: lists closed-thread artifacts with their clone as reclaimable; archived skipped. Thread resume/wake/unarchive → served again, no copy needed.
- Host copy: dir-fd walk, O_NOFOLLOW every component, fstat, copy from fd, entry/byte caps, atomic publish, link printed once ready.

## UI
- Thread stream card (Download / Open ▸), Needs you only for answer-collecting pages.
- Thread "Artifacts" list: header icon with count → sheet listing title, kind, size, published time, status (answers wanted / submitted), actions Open · New tab · Download · Delete.
- Viewer: label + Full screen (wrapper) + New tab + Download + Delete + Submit (when page saved state).

# v9 delta over v8 (auth + lifecycle fixes after round 5)
1. View key = HMAC(key derived from the login secret, artifact id + session family id + expiry 12 h). Verification also checks the session family isn't revoked (logout/rotation kills keys). Scoped to ONE artifact id.
   Threat argument for accepting page-readable keys: the only party that can script-read the key is the artifact's own page, written by the agent that already has those exact files and the network; leaking the key gives an outsider nothing the agent couldn't send directly. What the key bounds is accidental leaks (copied URL, screenshot): ≤12 h, one artifact, dies on logout.
2. Path rule, not Sec-Fetch: no valid view key ⇒ cookie (or Bearer) required for any request. Expired/invalid key on a navigation ⇒ 302 to /a/<id>/<path> (re-auth by cookie); on a subresource ⇒ 401.
3. 401 interstitial is a server-generated page with NO agent content, served with the normal app security_headers (unsandboxed, same-origin); its button goes to the SPA route /#artifact/<id>, which opens the viewer. No loop.
4. Authoritative lifecycle: the host writes artifacts/<id>/meta.json { thread_id, state: live|archived|closed|deleted, title, kind } on every lifecycle transition (launch/resume/wake/archive/close/unarchive/delete), atomically. Companion checks meta.json on every request incl. view-key paths; missing/unknown ⇒ fail closed (404). History (unarchived, not running) = closed. Ids never reused.
5. Prune: own category "artifacts of closed threads" (not tied to managed clones), revalidated under a lock right before deletion, so a concurrent resume wins.
6. iOS PWA / separate cookie jars: SPA "New tab" opens a freshly minted view URL instead of the bare /a/<id>/.
7. SameSite=Strict is now load-bearing (comment + test); never Lax.
8. CSP keeps 'unsafe-inline' + 'unsafe-eval' for scripts (v8 text was abbreviated).

## v9 final adjustments (round 6: Astra/Sol 7, Fable 8.5; personas 8–8.5)
- Page documents (HTML navigations) ALWAYS need the session cookie, even on a view-key URL (spike: navigations carry it). View keys only authorize subresources and attachment downloads → a copied/leaked URL opens no page without login; worst case ≤12 h access to that artifact's files (the agent page is the only scripted reader, and it already has them).
- View-key HMAC secret = random per companion process + bound to session family + artifact id + 12 h → logout, token rotation and companion restart all kill keys (no persisted revocation needed). Expired key on navigation → 302 to /a/<id>/<path>; viewer re-mints on focus.
- Lifecycle: one per-thread state file `state/artifacts/threads/<thread>.json` (live|archived|closed), artifacts' meta.json holds only thread_id; host reconciles at startup; fail closed if missing. Prune: own "closed-thread artifacts" category, same lock as resume.
- 401 interstitial: server-generated, app headers, button → SPA /#artifact/<id>. Viewer handles a blocked iframe with its own error state.
- Submit only in the viewer (write role). PDFs → attachment (Chrome's viewer refuses sandboxed docs). SameSite=Strict load-bearing (test + comment).


## PUBLIC SHARING (2026-12-10, user-only)
# Babysit artifacts — public sharing (delta over final v9)

## Requirement
The user can make an artifact public (no login needed). The agent must NOT be able to do it; it needs a manual action by the user in Babysit Web.

## Who can flip it (the trust chain)
- Only `POST /api/host { kind: 'artifact_publicize', id, expiry }` from a cookie session with the **write role** + the existing exact-Origin check (web/server/app.js:252/286). Read-only Bearer keys → 403.
- 2026-12-17 (2.57.0): host CLI `babysit share` added by user request; refused when BABYSIT_CONTROL_ID is set (courtesy check; real boundary = container agents can't run the host CLI or write ~/.babysit). Still no control op / SDK message.
- (original) No CLI command, no control op, no SDK message for it. The control-op allowlist (src/control/bridge.js) never gains it, so a container agent has no path: it can't reach the web cookie, the bridge `requests/` spool isn't mounted into sessions, and its pages run at an opaque origin (no cookie, `Origin: null` → rejected).
- The host dispatcher is the only writer of public state.
- Honest limits: an unrestricted `--host` agent runs as you and could write the spool or read the login secret; a `--docker` agent controls the host daemon. Those modes are already "trusted-equivalent"; the UI shows the session mode next to the toggle. Container (incl. mudbox/sandbox) and host mudbox/sandbox agents can't.

## What gets published
- **A frozen snapshot** of the version you were looking at, copied by the host into `state/artifacts/public/<public-id>/`. The agent republishing afterwards does NOT change the public copy (otherwise it could swap content after you approved). The viewer shows "Public copy is older · Update public copy" → same manual confirm.
- `<public-id>` = new 128-bit random id, unrelated to the private id (revoking one never affects the other; the public URL leaks nothing about the thread).
- Confirm dialog (trusted UI): file list with sizes, total size, a warning chip on secret-looking names (`.env*`, `*.pem`, `id_*`, `*.key`, `credentials*`), "Anyone with the link can view and download. Made by an AI agent; review it first." Expiry select. One click "Make public" (no typed confirmation).

## Serving `/p/<public-id>/…` (no auth)
- Same artifact header set (CSP sandbox, nosniff, no-referrer) + `X-Robots-Tag: noindex, nofollow` + `Cache-Control: public, max-age=300` (immutable snapshot; revocation visible within 5 min, or no-store if instant revocation matters).
- HTML opens in a tiny static **public shell** by default: a slim "Shared via Babysit · made by an AI agent" bar + sandboxed iframe of the snapshot (`?raw` serves the raw page). Keeps strangers from mistaking an agent page for a babysit login. Read-only: no Submit; the SDK `save` is a no-op.
- No view keys needed: everything under the public id is public.
- Visitors logged in to babysit get the same sandbox, so no change to the app-takeover analysis.
- Abuse: per-IP rate limit on `/p/` in the companion (e.g. 60 req/min, bursts), size caps already bound bandwidth; expiry bounds exposure.

## Lifecycle
- Expiry options: 24 h · 7 days (default) · 30 days · never. Revoke anytime (instant delete of the snapshot dir + index entry).
- Independent of the thread: survives close/archive (it's a deliberate share). Thread delete/prune asks "also revoke N public links?" (default yes).
- Settings → "Public links": every live public link, artifact, thread, created, expires, views count, Revoke. One place to audit.
- The thread journal records "You made <title> public (expires …)" and revocations.

### Public sharing — council fixes (personas 8–8.5, Fable 8, Opus 7.5, Astra 6)
- Bind Make public to the reviewed version hash; host copies exactly that from host-owned store (no-follow), refuses on mismatch.
- Public store is a sibling dir (not under private artifacts/), strict hex ids in both handlers, same containment code.
- no-store (instant revoke), expiry checked by the companion at serve time. Public shell = static, textContent only (it's unsandboxed on the app origin → agent strings there = XSS → self-publish). Confirm dialog + Settings list render agent strings as text.
- Cut: views count (unauth write path), secret-filename chips, ?raw, per-IP limiter (leave to proxy).
- Public HTML only as iframe (Sec-Fetch-Dest) inside the shell; files download directly.
- Open user decisions on the artifact (ids p-net, p-raw, p-expiry, p-thread).

## Previous direction (v7, superseded by the final design above)
User picks: build ✓, freeform artifacts ✓ (not a fixed spec), answers = fixed pointer + JSON pull ✓. User wants arbitrary artifacts incl. downloadable files (CSV…), hosted on a SUBDIRECTORY of the same babysit domain, pragmatic security ("don't over-index, don't hamper function"). All picks answered (artifact db, collection answers).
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
