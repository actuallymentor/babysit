# Thread groups + calm New thread (2026-12-11) — options stage

- Ask artifact: id `17c19e3bd8c0885d49688377546fedf9` ("Thread groups + calm New thread"); read picks with `babysit artifact answers 17c19e3bd8c0885d49688377546fedf9`
- Source: `.notes/design/thread-groups-options.html` (republish same path to replace; rerun headless render check first)
- Decisions: launch (multi-agent picker), sidebar group, board group (cards-in-cards), group actions (multi, optional), sheet layout, agent/model/effort, switches, mode
- Recs: launch C (agent chips + per-agent model/effort), sidebar A (header + nested agents), board A (outer card in most-urgent column), extras close_all only, layout A (repo in title, one quiet line), agent A (hint "default model · default effort"), switches A (active-only + Options popover), mode B (Advanced, token when not Regular)

## Facts found while designing
- New thread launch has no model/effort today; only Fork sends them (dispatcher already forwards `model`/`effort` flags for launch at src/web_host/dispatcher.js ~434 — verify launch path honours them before building)
- No group concept exists anywhere (launch = one request, one thread); needs a group id on launch records + views grouping
- Artifact iframe has no state restore: --ask page state lives only in the open frame

## Picks (pasted by user 2026-12-11)
- launch C (agent chips, per-agent model/effort) · sidebar A · board A
- group actions: message_all, close_all, ungroup, add_agent — ungroup must work per thread (pull one thread out, rest stay grouped)
- layout B (today's order decluttered: repo field stays) · agent B (hint only when changed) · switches C (smaller chips, Devices ▾) · mode B (Advanced, token when not Regular)

## Built (2026-12-11, branch feat/thread-groups)
- Group id = thread meta `group` (uuid from the web); launch takes `group`/`model`/`effort`; host op `group {thread_id, group?}` (no group = leave). Features `groups`, `launch_model` gate the UI
- Client: triage `cluster_groups`/`board_items`/`group_members`; GroupRow (sidebar), GroupCard (board, role=group div — a <section aria-label> collides with board column selectors), group_menu.js, GroupMessageSheet; ThreadRow/ThreadCard `member` variants
- Needs you: a needy member pulls its siblings in (count shows only real needs)
- Sheet: AgentChip panel (agent/model/effort; pick closes; Esc captured at document so the dialog never cancels), Devices ▾ menu, Mode under Advanced + chip when not Regular
- Group title = first member's title (no stored group title)
