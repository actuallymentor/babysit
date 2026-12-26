# Voice messages (2.71.0 / web 0.96.0)

## Picked by the user (page `18d38c67fc32733a4df3d5433e34df6e`)
- Send ends and sends in one tap; Stop keeps it in the box.
- Speech to text on their own server only: "Use a good model, not a smaller one. A whisper large or something."
- Recordings kept as long as the thread, plus Delete.
- Unopposed defaults: 10 min, messages typed meanwhile may overtake, hearing agents get audio + text, New thread included, write logins only play, download asked once.

## Speech quality (word error rate, whisper.cpp on the AMD GPU)
- 24 short FLEURS clips: large-v3 8.6% nl / 5.3% en, turbo 9.4% / 6.9%.
- ~110 s clips: whole file at once loses up to 47% of the words; `-mc 0`, Whisper's own `--vad` and cutting on VAD are all worse than what ships: level, cut at the quietest moment every 12-28 s, VAD only to drop parts without speech. 7.0% nl, 7.3% en, 14.2% mixed languages. 112 s in 22 s; 5 s in ~3 s.
- CPU: large-v3 unusable (20 s of audio > 50 s), turbo 25 s for 20 s.

## Agents
- agy hears a file by its path. Codex only through app-server `localAudio`, only models whose `model/list` says audio (gpt-6.3-astra on 0.178). Seen live: the TUI shows the message and answers from the sound, also as a thread's first message.
- Claude Code 2.1 and OpenCode 1.19 refuse audio.

## iPhone (iOS 16.6, Safari, real device)
- Kill: loses under a second. Home screen, other app, screen lock: keeps recording. Phone call and Android: not tested.

## Known limits, accepted
- x86-64 Linux host; NVIDIA counts as no GPU. `--host` sessions and answers delivered in another thread: text only. One recording at a time. A crash between claiming and running a send shows as failed, Retry sends it.

## New thread and launches on their way (2.80.0)
- Reported by the user: the last launch's recording and transcript sat in the next New thread. It was built that way on purpose
- Now: hidden while its Starting… row stands in for it, and once the host sends it out. Held up (offline, server unreachable, no speech model yet) it shows with its status and Cancel. Accepted: no Cancel while it is just being transcribed. Without a row (queued, retried, after a reload, on another device) New thread is the only place that shows it, so it stays there
- Tried first and dropped: hiding by age (5 minutes). All six reviewers found recordings that were then visible nowhere

- Known limits, accepted: an upload the server keeps refusing with 5xx while the live stream is up stays hidden up to 5 minutes; without a GPU a long recording has no Cancel for as long as it is transcribed
- Council, 4 rounds: avg 5.8 → 6.8 → 7.0 → 7.3 (cap reached; no blocking finds in the last one)

## Council
- Plan, 4 rounds: 5.5, 6.3, 6.3, 6.3.
- Code, 4 rounds: 6.7, 7.4, 7.3, 7.8 (cap reached; round 4's solid finds fixed, not re-scored). Left open: a wake whose resume fails shows as sent, its words wait in that thread's queue. Most real finds were about launches: the clip must stay until the launch child has an outcome.
