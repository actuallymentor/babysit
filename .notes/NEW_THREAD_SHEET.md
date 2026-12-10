# New thread sheet: saved prompts + trim (2026-12-10) — options stage

- Ask: trigger saved prompts from the first-message box (like the thread composer ⚡ pill); simplify the sheet. User never types names (auto-naming), almost never uses Preset, Mode = Regular 99% → both under "Advanced"
- Options artifact (picks in its db, doc `picks/main`, keys layout/prompts/behaviour/name/summary → {pick, comment}): https://claude.ai/artifact/4UwuuBvr8LCdca3g5Q5GL9 (slug 1c3256aa-14ab-4bdb-9bf1-08c120e5c4c2)
- Source: `.notes/artifacts/new-thread-options/` (index.html + before.jpg, real fixture screenshot)
- ★ recs: Trim layout, composer pill, tap fills message, Name under Advanced, Advanced line shows only non-defaults
- Code touchpoints: web/src/components/organisms/NewThreadSheet.jsx, Composer.jsx (Quick pill, prompt_options), host_features `prompts` gate

## Picks (db v5, 2026-12-10) → built 2.35.0 (branch feat/new-thread-prompts)
- layout **composer** (not ★ trim), prompts pill, tap fills, Name under Options, summary **as today** (label stays "Options", full summary)
- Composer+as-today reconciled: Options summary line kept below the box (no in-box Advanced pill); summary also shows a set name/preset since both are now hidden
- Menus inside the sheet are inline (`InlineMenu`), never Popover: portals land behind the modal <dialog>. Bar menus open upward (footer clips downward ones)
