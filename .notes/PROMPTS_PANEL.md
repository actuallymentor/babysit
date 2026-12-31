# Settings › Prompts (2.88.0)

Asked (2026-12-31): side chat opener "Catch me up"; `safeclose` + `remindme` as default menu prompts; bigger Settings; a panel with every bundled prompt, (i), override, reset to defaults.

- The texts of `safeclose`/`remindme` came from the owner's own sent messages (68× and 4×, word for word the same), not from the live prefs: no server access in that session
- `remindme` is first on purpose: on desktop the menu's button sends the first prompt in one click, and `safeclose` can end the session
- Only new installs get them by themselves. An existing store already holds a list (often empty), which can't be told from "deleted them": **Add defaults** in the panel adds them
- Host-wide and admin only, like Settings › Babysit: colleagues' threads use the admin's texts. The side chat text stays per person (prefs `report_prompt`), shown in the panel too
- Nudge layers: default < ~/.babysitrc.yaml < web < workspace yaml. An own opening prompt saved in the web also beats that file's `initial_prompt` (`web_start`), per kind (container / --host). The panel shows the yaml's text as "default" when it has one, Babysit's own behind the (i)
- Not changeable: the marker line (transcript readers), model prompts' data and answer format, the safe-to-close criteria (earlier owner decision: a person's text never steers that check; shown read-only). Not listed: the "respond with just ok" login probe
- The side chat's opener itself ("Catch me up") is not editable in the panel: sent unchanged it means "status report"
- When a change applies differs per group: a restart resumes the chat and sends no opening prompt, so start and switch texts only reach new threads; nudges are read when the monitor starts, but a running loop keeps the text seeded in its queue; model prompts are read on every use
- Not listed either: a fork's notes (`fork_prompt_notes`), facts about that one fork rather than a fixed text
- Council: 4 rounds, 7.2 → 7.5 → 7.8 → 8.0
