# Artifacts — implementation contract (shared by host, web server, SPA)

Design rationale: `.notes/PAGES_RESEARCH.md` (FINAL DESIGN + PUBLIC SHARING). This file is the wire contract.

## Ids + vocabulary (web/server/protocol.js ≡ src/web_bridge/protocol.js, already added)
- `ARTIFACT_ID` / public id: `/^[0-9a-f]{32}$/` (randomBytes(16) hex). Never reused.
- `ARTIFACT_VERSION`: sha256 hex of the manifest: sorted lines `<path>\0<size>\0<sha256(file)>\n`.
- `ARTIFACT_MAX_BYTES` 50 MiB, `ARTIFACT_MAX_FILES` 2000, `MAX_ARTIFACT_ANSWER_BYTES` 16 KiB.
- Host kinds:
  - `artifact { artifact_id, op: submit|delete|publicize, payload?, version?, expiry? }`
    - submit: `payload` (object ≤16 KiB)
    - delete: no extra fields
    - publicize: `version` + `expiry` (`24h|7d|30d`, `PUBLIC_EXPIRY_MS`)
  - `public_link { public_id, op: revoke }`

## Bridge layout (host writes, web reads; `state/` is mounted read-only into the companion)
```
web-bridge/state/artifacts/<id>/<relative paths…>     private files (exact tree published)
web-bridge/state/public/<public_id>/<relative paths…> frozen public snapshot (sibling dir, never nested)
web-bridge/state/host/artifacts.json                  the ONE index doc (publish_host_file('artifacts', …))
```
Dirs 0700, files 0600 written by the host user (same uid as companion's 1000 mapping — same as other state files).

### `state/host/artifacts.json` (publisher rebuilds every pass from the host index; publish_if_changed)
```js
{ protocol: 1, kind: 'artifacts', published_at,
  artifacts: [ {
    id, thread_id, babysit_id, agent,
    title,                 // agent text ≤200 chars — render as TEXT only
    kind: 'page'|'site'|'file',  // page = single .html; site = dir with index.html; file = anything else
    entry,                 // relative path opened by default ('index.html', 'report.html', 'data.csv')
    files: [ { path, size } ],   // ≤ ARTIFACT_MAX_FILES, sorted by path
    bytes, version, created_at,
    ask_id: string|null,   // set when published with --ask (an open ask in the asks store)
    answers: 'none'|'waiting'|'submitted',  // none = not an --ask page
    serving: boolean,      // thread live or archived → true; closed/unknown → false (fail closed)
    public_id: string|null // live public link of this artifact, if any
  } ],                     // newest first; deleted artifacts are absent
  public: [ { public_id, artifact_id, thread_id, title, kind, entry, files, bytes, version, created_at, expires_at } ]  // unexpired only
}
```
The companion authorises `/a/<id>/…` only if `artifacts[].id === id && serving`, and `/p/<pid>/…` only if a `public[]` entry exists and `Date.parse(expires_at) > now` (check at serve time — the publisher also prunes expired ones + their dirs).

## Host-side stores (host only, never mounted)
- `~/.babysit/artifacts/index.json` via `mutate_json_store`: `{ rev, artifacts: [{…same fields minus serving/public_id…, source /* agent's path, for republish */, deleted_at? }], public: [...] }`.
- `~/.babysit/artifacts/answers/<id>.json`: `{ id, status: 'waiting'|'submitted', payload, submitted_at }` (written by dispatcher on submit).

## CLI (in-session; works in container `bin.mjs` and host mode `src/cli/main.js`)
- `babysit artifact <path> [--title T] [--ask]` → prints
  `Published "<title>" (…). Open it in Babysit Web → this thread → Artifacts.` + `Link: <origin>/a/<id>/` (`--ask`: `<origin>/?artifact=<id>`). Origin = host env `BABYSIT_WEB_PUBLIC_ORIGIN` when set (fails closed: malformed → relative), else `requests/origin.json` `{ origin }` that the companion writes at startup from its own `BABYSIT_WEB_PUBLIC_ORIGIN` (temp + rename; removed when unset and on clean shutdown; host reads it via `read_private_file`, ≤1 KiB, must parse to an http(s) origin; not counted in the request queue cap). Neither → relative `/a/<id>/`.
  - Republish of the same absolute `source` path in the same thread → new id, old artifact deleted (latest only), old ask dismissed.
  - `--ask`: creates an ask in the asks store (`text: "Answer the page: <title>"`, `artifact_id: <id>`), so Needs you + the ask card + idle delivery reuse the asks pipeline.
- `babysit artifact answers [id]` → JSON `{ id, title, status: 'waiting'|'submitted'|'none', payload|null, submitted_at|null }`. No id = newest `--ask` artifact of this thread.
- Control ops: `artifact` (new record field `path` ≤4096 chars + optional `title` via `text`? — see host lane) and `artifact_answers`.
- Pointer delivered on submit (typed on idle via the existing ask response path): `Decisions answered. Run: babysit artifact answers <id>`. Never page-controlled text.

## Journal
- New entry kind `artifact`: `{ kind: 'artifact', text: <title>, source_id: 'artifact:<id>', meta: { artifact_id, kind, entry, bytes } }`.
- New event type `share`: text `Made "<title>" public until <date>` / `Revoked public link for "<title>"`.

## Web server routes (companion)
- `/a/<id>` → 301 `/a/<id>/` (relative Location).
- `/a/<id>/<path>`: cookie session required (read or write role). If authorised → 302 to `/a/<id>/~<viewkey>/<path or entry>`.
- `/a/<id>/` or its entry, with a session, `Sec-Fetch-Dest: document`, `ask_id` set, no `?download` → 302 `/?artifact=<id>` (what the CLI prints for `--ask` too; the SPA turns it into `/artifact/<id>`, the viewer as a whole tab. Older cached apps open their sheet; its iframe loads `/a/<id>/` with dest `iframe`, so no loop).
- `/a/<id>/~<viewkey>/<path>`: viewkey valid → serve. HTML documents (`.html`) ALSO need the cookie. Expired/invalid key: HTML/navigation → 302 `/a/<id>/<path>`; else 401.
- `?download` on any file → `Content-Disposition: attachment`.
- viewkey = `<family>.<exp_base36>.<hmac_b64url>`, HMAC-SHA256(per-process random secret, `id|family|access_id|exp`), exp = min(12 h, session expiry). Valid only while the family isn't revoked and the access id is current. Top-level names starting with `~` are reserved (rejected at publish).
- Bearer read keys: `/a/<id>/<path>` served directly as attachment.
- `/p/<pid>/` → public shell (static, server-escaped text, no JS): bar "Shared via Babysit · made by an AI agent · view only · expires <date> · Open raw" + sandboxed iframe of `raw/<entry>`. File kinds: the shell shows a Download link instead of an iframe.
- Links behind a password (2.65.0) live in `host/locked_links.json`, never in `artifacts.json`; serving rules: PUBLIC_PASSWORDS.md. The rest here is about open links.
- `/p/<pid>/raw/<path>` → no auth; artifact header set + `X-Robots-Tag: noindex, nofollow`.
- Every `/a/` and `/p/raw/` response (all statuses incl. 30x/4xx/5xx/HEAD and thrown errors) carries ONLY the artifact header set, never `security_headers`. The `/p/<pid>/` shell + 401 interstitial use app headers (+ `frame-src 'self'` for the shell).
- Artifact header set: CSP `sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; default-src <origin> data: blob:; script-src <origin> 'unsafe-inline' 'unsafe-eval' blob: https:; style-src <origin> 'unsafe-inline' https:; img-src <origin> data: blob: https:; font-src <origin> data: https:; media-src <origin> data: blob: https:; connect-src <origin> https:; frame-src <origin> data: blob:; base-uri 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Cross-Origin-Resource-Policy: cross-origin`, `Access-Control-Allow-Origin: *` on viewkey/public paths only.
- 410 when the artifact exists in the host doc with `serving: false` ("This thread is closed. Resume it to view.").

## Page ↔ viewer messaging (documented for agents)
```js
const babysit = { save: state => parent.postMessage( { type: 'babysit:save', state }, '*' ) }
```
Viewer accepts only `event.source === iframe.contentWindow`, `type === 'babysit:save'`, JSON ≤16 KiB; latest wins; Submit (write role) shows + freezes that exact payload → `host('artifact', { artifact_id, op: 'submit', payload })`.

## SPA
- `/api/artifacts` host doc (new HOST_FILES name `artifacts`, already added to publish.js/bridge.js/app.js).
- Thread journal card, header Artifacts pill + sheet, viewer sheet, ask card "Open page" (ask.artifact_id), Make public dialog, Settings → Public links.
- Gate UI on `fleet.host_kinds.includes('artifact')`.

## Host lane decisions (implemented)
- Folder without top-level `index.html` → `kind: 'file'`, `entry` = first file by sorted path (never null); `files[]` lists every file. Single non-.html file → `file`; single `.html`/`.htm` → `page`.
- Names: segments non-empty, no `.`/`..`, no control chars, ≤255 bytes, path ≤1024 chars, depth ≤32; a top-level segment starting with `~` is refused at publish. `files[]` is exact, sorted, `/`-separated, relative to the artifact root.
- Container copy = `docker exec --user node <cid> tar --hard-dereference -C <dir> -cf - -- <name>` (not `docker cp`, which reads as root and would let an agent publish files it cannot read). Strict streaming reader (src/artifacts/tar_reader.js), 45 s bound.
- Control ops: `artifact` { path (abs, ≤4096), text = title (one line ≤200, optional), value = `ask`|`plain` }; `artifact_answers` { value = id? }. CLI waits ≤62 s (`wait_ms`).
- `--ask` only for page/site. Ask carries `artifact_id`; asks.json entries now have `artifact_id: string|null`.
- Resubmit: answers overwritten; if the ask's delivery was already delivered/dropped it is re-queued (`redeliver_ask`), pending/queued is left alone.
- Publicize re-hashes the copied snapshot and refuses if it no longer matches `version`. Replaces a previous link of the SAME artifact id only (a republished artifact has a new id, so its older public link stays until revoked/expired).
- Prune: unserved artifacts (thread closed, or no launch records and not archived) older than 30 days, one y/N question in `babysit prune`, revalidated with fresh tmux/session state under the index lock.
- Share events + artifact cards on a LIVE thread appear when its monitor next republishes (artifact publish marks it dirty; dispatcher shares do not).
