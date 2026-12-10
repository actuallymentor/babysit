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

## Councils (2026-12-10) → PR #38 commits db8e056, 43600b3, 76d1473, a1061db
- Persona council (5) + model council (Opus/Haiku/Sol/Terra; elite Fable/Astra; Gemini 429 quota → Neon queued later)
- Shared `use_menu_keys` (Popover.jsx) now drives Popover + InlineMenu: checked item focused, ↑/↓ (stopPropagation, else sidebar cursor moves), Tab, Escape capture+preventDefault (dialog cancel suppressed), focusin/pointerdown outside closes
- Size check = raw ≤ MAX_TEXT_BYTES AND exact `host_op('launch', fields).body` JSON ≤ MAX_REQUEST_BYTES (17,408, web/server/app.js); UNSAFE_TEXT shared with Composer
- Skipped: Composer escaped-body cap (pre-existing), dialog-bounds sizing of up-menus
- Gemini round (Hydrogen 9.5, Neon 9, Carbon 8.5) → menus focusable (tabIndex -1: scrollbar/padding clicks keep them open), ⋯ revealed by :has(:focus-visible) not :focus-within (mouse-pick refocus left ⋯ stuck over timestamps), footer status wraps, Sheet focus falls back into the sheet below when its opener unmounted. Skipped: Palette over an open menu, size check before a repo is picked.
