# Plan: voice messages in Babysit Web

## Goal
Record in the browser, store locally while recording, send when done. Works for agents that can and cannot hear. Audio stays playable in the thread's history. Promise: every chunk the browser has committed survives a backgrounded, killed or offline browser until the host confirms it holds the clip. Two limits we state openly: a phone may stop the microphone when the page leaves the screen (a web page cannot override that), and clearing site data deletes unsent clips.

## Measured
- agy with a Gemini model hears wav, webm/opus and m4a from a path in the message.
- Codex 0.178 with gpt-6.3-astra hears all three through app-server `localAudio`: from a second client on the same thread, both `turn/start` when idle and `turn/steer` mid-turn. `model/list` reports `inputModalities`; only gpt-6.3-astra lists audio. Paths typed in the terminal do not work.
- Claude Code and OpenCode reject audio files (OpenCode even with gpt-6.3-astra).
- Parakeet v3 int8 on CPU: 50 s of audio in 6.8 s; 8.2% word error on 12 real Dutch FLEURS clips after 32 kbps opus.
- Files cut at 60%: webm and fragmented mp4 decode up to the cut; plain mp4 decodes nothing.

## Phase 0, gate before building the rest (real iPhone and Android)
Throwaway page: record, lock, switch app, phone call, kill. Check which chunks were committed and that they decode. If iOS writes an unrecoverable mp4, Safari records PCM through an AudioWorklet into the same store and we encode wav. Also check that the Codex TUI shows a turn started by a second client, and completion and ingest still fire.

## Browser
1. `modules/recorder.js`, outside React. MediaRecorder mono ~32 kbps, 1 s timeslices, each its own IndexedDB transaction with `durability: strict`. The timer counts only completed transactions. A failed write stops recording and says so. Mic hidden when `!isSecureContext`.
2. States: `recording` -> `draft` -> `pending_send`; the row is deleted on host confirmation. The target thread/ask is stored when recording starts and typed text as it changes, so a killed clip knows where it belongs. Only the person's Send moves a clip to `pending_send`, which freezes one envelope (voice_id, target, trigger, text). Only that state is uploaded or retried. Any later login on that browser may send it: babysit has roles, not personal accounts. Wait for the recorder's final event and its commit before freezing.
3. Interrupted or killed: on boot, a `recording` row whose Web Lock is free becomes a `draft` with play, send, delete. Never auto-sent.
4. `can_swap()` checks `recorder.is_active()` before its hidden-page shortcut; `force_update()` asks, finalises to `draft`, then reloads. An expired login finalises the recording to `draft` and keeps it; sign-out with unsent clips asks first. Request `storage.persist()`. We say plainly that a browser may evict storage (Safari: weeks unused, unless installed), so unsent clips get a visible badge.
5. One clip per message, max 10 min. Byte cap 20 MB, PCM fallback resampled to 16 kHz mono (10 min = 19.2 MB). Build the fallback only if phase 0 needs it. CSP adds `media-src 'self' blob:`.

## Upload and storage
6. `POST /api/voice/<voice_id>` (existing origin + write-role checks), streamed to a temp file with a byte cap, its own client timeout (api.js aborts at 10 s), own spool dir, count/total caps and sweep. The host request is written only after the upload is complete.
7. Dispatcher kind `voice`: pin_directory + O_NOFOLLOW + nlink checks; host computes sha256 and does magic bytes only. Writes audio, then `voice.json` (envelope, hash, target, state `transcribing`), fsync file and directory, then acks. The record itself is the durable job: a startup sweep resumes any clip not yet handed over. Same id + hash + envelope = same answer; anything else is refused.
8. Clips are published under the host-owned read-only `state/voice/<id>/`. `GET /api/voice/<id>` gives state + sha256; the browser deletes its copy only on a match, however many days later. Deleting audio leaves a small tombstone, so a late retry cannot send twice.
9. Audio is served to write-role browser logins only (not API keys, not read-only), `private, no-store`, fixed MIME, `parse_range` exported from artifacts.js, HEAD supported (iOS audio). Transcripts follow normal thread-text rules.

## Transcription
10. One job at a time, outside the dispatcher tick, fed over stdin/stdout or a unix socket: a container without network cannot publish a port. Model download is a separate, visible step. The container also validates format and duration, so only validated audio reaches agents or browsers. An HTTP endpoint is built only if the engine decision picks cloud.
11. Unsafe control characters are stripped, not refused. If text + typed text exceeds 16 KB in UTF-8, the transcript opens as an editable draft to trim. The agent sees it marked as a machine transcript.
12. Failure: Retry on the clip. A hearing agent gets audio alone; others wait for Retry; other messages keep flowing. Retrying never re-sends a delivered clip.

## Delivery
13. Nothing enters the queue until it is deliverable. After transcription (3 min deadline, counted from job start) one host-only `enqueue_voice()` adds an ordinary `pending` item carrying `voice_id`, exempt from the item cap. Messages sent meanwhile may arrive first; the clip shows "Turning into text" in the thread. So a stuck clip can never block a queue or loop. Send now = `trigger: at` (due) + `busy: now`. Items with a voice cannot be edited, only removed.
14. Asks keep their own id, generation and claim rules. The ask is answered normally once the transcript is ready, with `voice_id` as metadata; the ask store owns delivery. New thread sends one launch per agent: persist each launch and its thread id before spawning, so a retry never launches twice. Wake re-checks whether the thread woke meanwhile. Audio-only sends need a marker line, since both protocol copies refuse empty text.
15. The queue alone owns delivery (`sending` -> `uncertain` as today). Remove, clear and drop write a `dropped` receipt, or the sweep would revive the clip. Receipts are per target and written under the json-store lock. `voice.json` holds media facts, transcript, and one final receipt per target, written through the existing `on_sent` hook. The sweep skips any id already in the queue or with a receipt; `sending` without a receipt is `uncertain` and the person decides.
16. Build order, all in this round: transcript to every target; then agy audio (docker cp, or a copy into the session's own temp dir in host mode); then Codex `localAudio` through a helper beside the existing rpc client (it runs inside the session; the bearer token stays in the session's environment, never on disk; both hearing agents share one stage_audio helper, new for host mode), behind the same dialog/freeze/readiness checks and with the exact active turn id. Only the explicit "no active turn" refusal is retried once as start; `localAudio` never interrupts a turn.
17. A clean refusal falls back to transcript; anything ambiguous becomes `uncertain`.

## History
18. The delivered text carries `[Voice message <voice_id>]`. Ingest attaches the clip to the user entry it already writes, only if the host record for that id names this thread. Until then the pending clip shows from `voice.json`. No second journal entry and no text matching.
19. Forks show the transcript and link to the same clip; once the clip is deleted they say "recording deleted". No reference counting.

## Tests
Unit: state machine, crash between each host write, envelope conflict, routing table, echo match. Browser e2e with fake mic: kill, second tab, offline, thread switch, playback. Live: four agents, Docker and host mode, all five targets, Dutch mixed with code words.

## Decisions for the owner
A what finishing a recording does; B local transcription or cloud; C how long audio is kept.
Stated defaults: 10 min limit, audio + transcript to hearing agents, New thread included, model downloaded on first use after a prompt.

Final council round (4 of 4) averaged 6.3; its fixes are included above but were not scored again.
Open for phase 0: Safari recordings after a kill, playback without duration, Codex TUI showing a turn from a second client.
