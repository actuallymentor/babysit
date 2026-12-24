# Voice messages in Babysit Web: options round, 2026-12-24

- Ask: record in the browser, never lose audio (phone backgrounded), native audio where the model hears, keep audio in history. Plan + council + decisions only; nothing built.
- Decision page: Babysit artifact id `18d38c67fc32733a4df3d5433e34df6e` (`babysit artifact answers <id>`); keys finish / engine / keep -> { pick, comment }. Source: `artifacts/voice-messages/`. ★ send, local, thread.
- Plan: [VOICE_PLAN.md](VOICE_PLAN.md).

## Measured 2026-12-24 (synthetic English speech; wav, webm/opus, m4a)
- agy 1.6.3 (Gemini Hydrogen) hears all three from a path in the prompt.
- Codex 0.178: path in the prompt fails. App-server input `{ type: 'localAudio', path }` works with gpt-6.3-astra, from a second client, for `turn/start` and mid-turn `turn/steer`. gpt-6.2-sol: hears nothing. `model/list` -> `inputModalities`: only gpt-6.3-astra lists audio.
- Claude Code 2.1.358 Read and OpenCode 1.19.6 (even gpt-6.3-astra, path or `-f`) refuse audio.
- Local STT, CPU: Parakeet v3 int8 (onnx-asr) 50 s audio in 6.8 s; 8.2% WER on 12 Dutch FLEURS clips after 32k opus. Whisper large-v3-turbo (8 threads) 20.5 s; Dutch run did not finish in 70 s.
- File cut to 60%: webm + fragmented mp4 decode to the cut; plain mp4 decodes nothing. Safari's MediaRecorder output on a real iPhone NOT tested: phase 0 gate.

## Council
- Averages of rounds 1-4: 5.5, 6.3, 6.3, 6.3 (target 8 not reached; round 4 fixes are in the plan, unscored). Lessons: `busy: now` needs `trigger: at`; the web protocol rejects queue `meta`; the executor only sees `pending`; echoes carry no host id; host mode has no attachment staging; managed Codex endpoint/token live only in child env.
