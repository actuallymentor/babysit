# Web threads redesign (pre-plan)

2026-11-29: user wants babysit web → chat-like thread app (desktop sidebar, sessions as threads, launch/close/fork from web), likely primary interface. No code yet.

- Options menu artifact: https://claude.ai/artifact/8zkWue5onq8xxgGdB3Dpdh (source copy: scratchpad, may be gone; re-read via Artifact read)
- User picks live in its db: `ArtifactData list collection=picks` (doc id = item id, `{v: want|maybe|no|<choice key>, note}`; `_global` = free-text notes; `fav-*`/`d-*` = radio choices)
- Next: read picks → write plan (shapeshift before/after, phoneafriend all personalities)

Constraints to carry into the plan:
- Web container stays sealed (GOTCHA 125): launch/close/fork need a host-side dispatcher consuming bridge requests
- Bridge publishes only last reply + raw screen; thread history needs transcripts or a rolling bridge log
- iOS 16 JS limits; web push needs iOS 16.4+ home-screen PWA
