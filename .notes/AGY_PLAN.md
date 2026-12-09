# Antigravity (agy) re-add — plan (2026-12-08)

User asked to bring agy back with full feature parity (model switching, token archive, …). Removed in 2.0.0 (`2b5fbe2` = blueprint, pre-refactor shape).

Verified live on agy 1.5.26 against a local Gemini SSE fixture (`GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL` + settings `modelProvider: gemini`). Facts → RESEARCH.md "Antigravity 1.5.26".

## Scope
- Adapter `antigravity` (CLI alias `agy`), Docker only (`--host` refused like OpenCode)
- Creds: linux Secret Service (`gemini`/`antigravity`, one-way) → file `~/.gemini/antigravity-cli/antigravity-oauth-token`; darwin Keychain (go-keyring envelope) → file; env `GEMINI_API_KEY`
- State volume `/home/node/.gemini/antigravity-cli` (workspace scoped) → archive + resume; token file excluded from archive
- Seeds: settings.json (trust merged in entrypoint), onboarding.json (only if host complete), config.json/mcp_config.json, hooks.json (+ completion hooks)
- Screen: activity, trust/onboarding startup dialogs, composer draft, owned pickers, `/model <slug>` + `/effort <lvl>` controls w/ readback, model in status bar
- Completion capture: SessionStart / PreInvocation / Stop hooks; reply from transcript_full.jsonl; root-only (`conversationId == rootConversationId`)
- Transcript check + handoff readers; `/clear` reset; fork → handoff
- `babysit model` catalog via `agy models`; `babysit usage` via `agy usage --json` (schema unverified without a login)
- Dockerfile install (manifest + sha512), self-update `agy update`, help/README/launcher/web lists, tests
