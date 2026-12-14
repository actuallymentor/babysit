# Sidebar server load indicator (2026-12-13) — options stage

- Ask: subtle, at-a-glance server load indicator (CPU, RAM, disk, etc.) in the bottom-left sidebar alongside `UsageFooter`
- Babysit artifact (`--ask`, id `1ee04d3fb0e93c908d3f0e67ad024f55`): https://babysit.mylentor.life/a/1ee04d3fb0e93c908d3f0e67ad024f55/
- Read answers: `babysit artifact answers 1ee04d3fb0e93c908d3f0e67ad024f55`
- Source: `.notes/artifacts/server-load-options/index.html`
- Decisions & ★ recs:
  1. `presentation`: **Mini triple bars** ★ (`CPU` / `RAM` / `Disk` 2-tier 4px bars above `UsageFooter`; dynamically adds `Swp` column if swap ≥ 25%) vs. Micro-sparklines, Single-line pill, Border heat strip, Unified two-line block
  2. `interaction`: **Hover popover + click to System** ★ (upward popover with load avg, GiB, swap, disk free + clones/cache, top threads; click → Settings → System) vs. Click opens Settings → System, Inline expandable drawer
  3. `metrics`: **Whole host (CPU · RAM · Disk, Swap in details)** ★ (host dispatcher samples `/proc/stat`, `/proc/meminfo`, `os.loadavg()`, `statfs` every ~10–15s) vs. Core four always visible, Babysit containers + Disk only
  4. `calm_rail`: **Muted when calm + micro-bars in rail** ★ (neutral below 60%, amber 60–79%, coral ≥80%; 3 tiny vertical bars above gear in 64px rail; dot on phone gear only when warm/hot) vs. Always brand-blue + hide in rail, Collapse to "OK" until loaded
- Code touchpoints for implementation once picked:
  - Frontend: `web/src/components/organisms/Shell.jsx` (`SideFoot`), `web/src/components/molecules/UsageFooter.jsx`, `web/src/components/molecules/Overview.jsx`, `web/src/modules/usage.js`, `web/src/modules/data.js`, `web/src/modules/triage.js`
  - Backend: `src/web_host/publisher.js`, `src/disk_health.js`, `src/disk.js`, `web/server/views.js`

## Picks (2026-12-14) → built 2.51.0 (web 0.77.0)
- `presentation`: `single-pill` (quiet `OK` beside `UsageFooter`, names tightest metric when warm/hot)
- `interaction`: `popover` (upward hover/tap details card with CPU/load/RAM/Swap/Disk/storage/top threads; click → Settings → System)
- `metrics`: `whole-host` (`src/web_host/system.js` → `state/host/system.json` → `GET /api/system`, 10s throttle; `/proc/stat` + `/proc/meminfo` with `os` fallbacks + `statfs` + `disk_health.json`)
- `calm_rail`: `auto-hide` (`OK` pill when calm, rail 3-bar micro-meter & phone gear dot only when warm/hot; thresholds 60%/80% for CPU/RAM/Disk, 25%/50% for Swap)
