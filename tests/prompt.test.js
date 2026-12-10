import { describe, it, expect } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { build_system_prompt, ensure_clone_safety_prompt } from '../src/modes/prompt.js'
import { BABYSIT_PROMPT_MARKERS, HOST_PROMPT_MARKER, base, clone, host_guard_rails, mudbox_host, sandbox_host } from '../src/system_prompt/index.js'
import { load_monitor_config, prompt_paths } from '../src/cli/monitor.js'
import {
    is_initial_prompt_ready,
    read_startup_log_tail,
    resolve_initial_prompt,
    resolve_initial_prompt_ready_timeout,
    startup_diagnostic_log_path,
    wait_for_initial_prompt_ready,
} from '../src/cli/start.js'
import { claude } from '../src/agents/claude.js'
import { codex } from '../src/agents/codex.js'
import { opencode } from '../src/agents/opencode.js'

const read_opencode_fixture = name => readFileSync(
    new URL( `./fixtures/opencode/${ name }.txt`, import.meta.url ),
    `utf8`
).replaceAll( `[ESC]`, `\x1b` )

const make_clock = () => {

    let current = 0

    return {
        advance: milliseconds => {
            current += milliseconds 
        },
        now_fn: () => current,
        wait_fn: async milliseconds => {
            current += milliseconds 
        },
    }

}

describe( `build_system_prompt`, () => {

    it( `returns the spec base prompt when no mode flags are set`, () => {
        const prompt = build_system_prompt( {} )
        expect( prompt ).toContain( `Running inside a Babysit container` )
        expect( prompt ).toContain( `Puppeteer and Playwright are installed` )
        expect( prompt ).toContain( `xvfb-run -a` )
        expect( prompt ).toContain( `never \`--no-sandbox\`` )
        expect( prompt ).toContain( `Never add Co-Authored-By commit lines` )
    } )

    it( `teaches babysit artifact, its sandbox and the answers flow`, () => {
        const prompt = build_system_prompt( {} )
        expect( prompt ).toContain( `\`babysit artifact <file|dir> [--title T] [--ask]\` publishes a page or files to the user in Babysit Web` )
        expect( prompt ).toContain( `no cookies/localStorage, use relative URLs` )
        expect( prompt ).toContain( `parent.postMessage({ type: 'babysit:save', state }, '*')` )
        expect( prompt ).toContain( `babysit artifact answers <id>` )
    } )

    it( `appends YOLO fragment when mode.yolo is set`, () => {
        const prompt = build_system_prompt( { yolo: true } )
        expect( prompt ).toContain( `YOLO mode:` )
        expect( prompt ).toContain( `complete the tasks you are given autonomously` )
    } )

    it( `appends SANDBOX fragment when mode.sandbox is set`, () => {
        const prompt = build_system_prompt( { sandbox: true } )
        expect( prompt ).toContain( `Sandbox:` )
        expect( prompt ).toContain( `/workspace is empty` )
    } )

    it( `names the repos of a regular workspace session`, () => {
        const repos = [ `a`, `b`, `grp/c` ]
        for( const mode of [ {}, { host: true } ] ) {
            const prompt = build_system_prompt( mode, { workspace: `/dev`, workspace_kind: `workspace`, repos } )
            expect( prompt ).toContain( `Folder of git repos (a, b, grp/c); not a repo itself: use git -C <repo>.` )
            expect( prompt ).toContain( `\`babysit threads read <id>\` and \`babysit threads send <id> "…"\`` )
        }
    } )

    it( `caps the workspace repo list at 30 names`, () => {
        const repos = Array.from( { length: 31 }, ( _, index ) => `r${ index }` )
        const prompt = build_system_prompt( {}, { workspace_kind: `workspace`, repos } )
        expect( prompt ).toContain( `r29, …);` )
        expect( prompt ).not.toContain( `r30` )
    } )

    it( `leaves the workspace line out of repos, folders, sandbox and mudbox`, () => {
        const repos = [ `a` ]
        expect( build_system_prompt( {}, { workspace_kind: `repo`, repos } ) ).not.toContain( `Folder of git repos` )
        expect( build_system_prompt( {}, { workspace_kind: `folder`, repos } ) ).not.toContain( `Folder of git repos` )
        expect( build_system_prompt( {} ) ).not.toContain( `Folder of git repos` )
        expect( build_system_prompt( { sandbox: true }, { workspace_kind: `workspace`, repos } ) ).not.toContain( `Folder of git repos` )
        expect( build_system_prompt( { mudbox: true, host: true }, { workspace_kind: `workspace`, repos, scratch: `/s`, workspace: `/w` } ) ).not.toContain( `Folder of git repos` )
    } )

    it( `appends MUDBOX fragment when mode.mudbox is set`, () => {
        const prompt = build_system_prompt( { mudbox: true } )
        expect( prompt ).toContain( `Mudbox:` )
        expect( prompt ).toContain( `read-only` )
    } )

    it( `describes clone workspace boundaries`, () => {
        const prompt = build_system_prompt( { clone: true } )
        expect( prompt ).toContain( `/workspace is a copy of /original` )
        expect( prompt ).toContain( `Work in /workspace` )
        expect( prompt ).toContain( `Modify /original only when explicitly instructed` )
    } )

    it( `combines yolo and mudbox fragments`, () => {
        const prompt = build_system_prompt( { yolo: true, mudbox: true } )
        expect( prompt ).toContain( `read-only` )
        expect( prompt ).toContain( `complete the tasks you are given autonomously` )
    } )

    it( `appends Docker socket guidance when mode.docker is set`, () => {
        const prompt = build_system_prompt( { docker: true } )
        expect( prompt ).toContain( `Host Docker access enabled` )
        expect( prompt ).toContain( `BABYSIT_HOST_WORKSPACE` )
    } )

    it( `appends adb guidance only when mode.adb is set`, () => {
        expect( build_system_prompt( { adb: true } ) ).toContain( `ADB enabled` )
        expect( build_system_prompt( { adb: true } ) ).toContain( `babysit adb pair HOST:PAIRPORT CODE` )
        expect( build_system_prompt( {} ) ).not.toContain( `ADB enabled` )
    } )

    it( `appends ios guidance only when mode.ios is set`, () => {
        expect( build_system_prompt( { ios: true } ) ).toContain( `iOS enabled` )
        expect( build_system_prompt( { ios: true } ) ).toContain( `waitForIdleTimeout` )
        expect( build_system_prompt( { ios: true } ) ).not.toContain( `ADB enabled` )
        expect( build_system_prompt( { adb: true } ) ).not.toContain( `iOS enabled` )
        expect( build_system_prompt( {} ) ).not.toContain( `iOS enabled` )
    } )

    it( `describes host-profile isolation when requested`, () => {
        const prompt = build_system_prompt( { ignore_host_agents_md: true } )
        expect( prompt ).toContain( `Host instructions, skills, and preferences are omitted` )
        expect( prompt ).toContain( `authentication remain available` )
    } )

    it( `does not embed sandbox text when sandbox is false`, () => {
        const prompt = build_system_prompt( { yolo: true } )
        expect( prompt ).not.toMatch( /^Sandbox:/m )
    } )

} )

describe( `host system prompt`, () => {

    const workspace = `/home/me/projects/app`
    const original = `/home/me/src/app`
    const container_only = /\/workspace\b|\/original\b|sudo|xvfb|Puppeteer|host\.docker\.internal|container/i

    it( `keeps the Docker base byte-identical to SPECIFICATION.md`, () => {
        const spec = readFileSync( new URL( `../SPECIFICATION.md`, import.meta.url ), `utf8` )
        const [ , documented ] = spec.match( /The coding agent is provided this system prompt:\n\n```\n([\s\S]*?)\n```/ )
        expect( base ).toBe( documented )
        expect( build_system_prompt( {} ) ).toBe( base )
        expect( build_system_prompt( { clone: true }, { workspace, original } ) ).toBe( `${ base }\n\n${ clone }` )
    } )

    it( `describes the real machine and path, with no container text`, () => {
        const prompt = build_system_prompt( { host: true }, { workspace } )
        expect( prompt.startsWith( HOST_PROMPT_MARKER ) ).toBe( true )
        expect( prompt ).toContain( `Workspace: ${ workspace }.` )
        expect( prompt ).toContain( `the user's real machine` )
        expect( prompt ).toContain( `Nothing isolates you` )
        expect( prompt ).toContain( `read ~/.agents/AGENTS.md` )
        expect( prompt ).toContain( `Never add Co-Authored-By commit lines` )
        expect( prompt ).toContain( `babysit exit` )
        // Its only mentions: saying there is no container and no sudo
        expect( prompt.replace( `No container:`, `` ).replace( `never use sudo`, `` ) ).not.toMatch( container_only )
    } )

    it( `briefs worktree subagents about the real workspace, not /workspace`, () => {
        const prompt = build_system_prompt( { host: true }, { workspace } )
        expect( prompt ).toContain( `the main checkout (${ workspace })` )
        expect( base ).toContain( `the main checkout (/workspace)` )
    } )

    it( `uses real paths in host clone and yolo prompts`, () => {
        const prompt = build_system_prompt( { host: true, clone: true, yolo: true }, { workspace, original } )
        expect( prompt ).toContain( `Clone: ${ workspace } is a copy of ${ original }. Work in ${ workspace }. Modify ${ original } only when explicitly instructed.` )
        expect( prompt ).toContain( `YOLO mode:` )
        expect( prompt ).not.toContain( `/workspace` )
        expect( prompt ).not.toContain( `/original` )
    } )

    it( `exports both markers for transcript readers`, () => {
        expect( BABYSIT_PROMPT_MARKERS ).toEqual( [ `Running inside a Babysit container.`, HOST_PROMPT_MARKER ] )
        expect( base.startsWith( BABYSIT_PROMPT_MARKERS[ 0 ] ) ).toBe( true )
    } )

    it( `guards host clones with the real paths, once`, () => {
        const mode = { host: true, clone: true }
        const guarded = ensure_clone_safety_prompt( `Custom task`, mode, { workspace, original } )
        expect( guarded ).toBe( `Custom task\n\nClone: ${ workspace } is a copy of ${ original }. Work in ${ workspace }. Modify ${ original } only when explicitly instructed. Dependencies and ignored build output are not copied; install them before use.` )
        expect( ensure_clone_safety_prompt( guarded, mode, { workspace, original } ) ).toBe( guarded )
        expect( ensure_clone_safety_prompt( build_system_prompt( mode, { workspace, original } ), mode, { workspace, original } ) ).toBe( build_system_prompt( mode, { workspace, original } ) )
        expect( ensure_clone_safety_prompt( ``, mode, { workspace, original } ) ).not.toContain( `/original` )
        // Docker keeps its fixed text
        expect( ensure_clone_safety_prompt( `Custom task`, { clone: true } ) ).toBe( `Custom task\n\n${ clone }` )
        expect( ensure_clone_safety_prompt( `Custom task`, { host: true } ) ).toBe( `Custom task` )
    } )

} )

describe( `host mudbox and sandbox prompts`, () => {

    const workspace = `/home/me/projects/app`
    const scratch = `/home/me/.local/state/babysit/sandboxes/t1`
    const paths = { workspace, scratch }

    // SPECIFICATION.md documents each fragment with <scratch>/<workspace> placeholders
    const documented = intro => {
        const spec = readFileSync( new URL( `../SPECIFICATION.md`, import.meta.url ), `utf8` )
        const [ , text ] = spec.match( new RegExp( `${ intro }[^\n]*\n\n\`\`\`\n([\\s\\S]*?)\n\`\`\`` ) )
        return text.replaceAll( `<scratch>`, scratch ).replaceAll( `<workspace>`, workspace )
    }

    it( `mirrors SPECIFICATION.md verbatim`, () => {
        expect( host_guard_rails( scratch ) ).toBe( documented( `its second paragraph is replaced with these guard rails:` ) )
        expect( mudbox_host( scratch, workspace ) ).toBe( documented( `In host mudbox mode this is APPENDED` ) )
        expect( sandbox_host( scratch ) ).toBe( documented( `In host sandbox mode this is APPENDED:` ) )
    } )

    it( `mudbox works in the scratch, reads the project by absolute path, and is guarded`, () => {
        const prompt = build_system_prompt( { host: true, mudbox: true, yolo: true }, paths )
        expect( prompt.startsWith( HOST_PROMPT_MARKER ) ).toBe( true )
        expect( prompt ).toContain( `Workspace: ${ scratch }.` )
        expect( prompt ).toContain( host_guard_rails( scratch ) )
        expect( prompt ).toContain( `guard rails, not isolation` )
        expect( prompt ).not.toContain( `Nothing isolates you` )
        expect( prompt ).toContain( `read ${ workspace }/CLAUDE.md and ${ workspace }/AGENTS.md first` )
        expect( prompt ).toContain( `YOLO mode:` )
        expect( prompt ).not.toContain( `/workspace` )
        expect( prompt ).not.toContain( `Sandbox:` )
    } )

    it( `sandbox gets an empty scratch and no project`, () => {
        const prompt = build_system_prompt( { host: true, sandbox: true }, paths )
        expect( prompt ).toContain( `Workspace: ${ scratch }.` )
        expect( prompt ).toContain( sandbox_host( scratch ) )
        expect( prompt ).not.toContain( workspace + `.` )
        expect( prompt ).not.toContain( `Mudbox:` )
    } )

    it( `appends the guard rails and mode fragment to a custom or empty prompt, once`, () => {
        const mudbox = { host: true, mudbox: true }
        const guarded = ensure_clone_safety_prompt( `Custom task`, mudbox, paths )
        expect( guarded ).toBe( `Custom task\n\n${ host_guard_rails( scratch ) }\n\n${ mudbox_host( scratch, workspace ) }` )
        expect( ensure_clone_safety_prompt( guarded, mudbox, paths ) ).toBe( guarded )
        expect( ensure_clone_safety_prompt( ``, { host: true, sandbox: true }, paths ) ).toBe( `${ host_guard_rails( scratch ) }\n\n${ sandbox_host( scratch ) }` )
        // The generated prompt already carries both
        const full = build_system_prompt( mudbox, paths )
        expect( ensure_clone_safety_prompt( full, mudbox, paths ) ).toBe( full )
        // Docker mudbox/sandbox keep their prompts untouched
        expect( ensure_clone_safety_prompt( `Custom task`, { mudbox: true } ) ).toBe( `Custom task` )
    } )

    it( `the monitor rebuilds the prompt with the recorded scratch`, () => {
        const dir = mkdtempSync( join( tmpdir(), `babysit-host-mudbox-config-` ) )
        try {
            const { config } = load_monitor_config( { pwd: dir, runtime: `host`, run_workspace: scratch, modifiers: [ `host`, `mudbox` ] } )
            expect( config.initial_prompt ).toContain( `Workspace: ${ scratch }.` )
            expect( config.initial_prompt ).toContain( `the project ${ dir } is read-only` )
        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }
    } )

} )

describe( `load_monitor_config`, () => {

    it( `uses the original mode-aware prompt for legacy configs`, () => {

        const dir = mkdtempSync( join( tmpdir(), `babysit-monitor-config-` ) )

        try {
            writeFileSync( join( dir, `babysit.yaml` ), `
config:
    idle_timeout_s: 60
babysit:
    - on: idle
      do: "keep going"
` )

            const { config } = load_monitor_config( {
                pwd: dir,
                modifiers: [ `yolo`, `docker`, `loop`, `ignore-host-agents-md` ],
            } )

            expect( config.initial_prompt ).toContain( `YOLO mode:` )
            expect( config.initial_prompt ).toContain( `Host Docker access enabled` )
            expect( config.initial_prompt ).toContain( `Host instructions, skills, and preferences are omitted` )
        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

    it( `keeps the workspace prompt and repo list (babysit reset)`, () => {

        const dev = mkdtempSync( join( tmpdir(), `babysit-monitor-workspace-` ) )

        try {
            for( const repo of [ `api`, `group/web` ] ) mkdirSync( join( dev, repo, `.git` ), { recursive: true } )

            const { config } = load_monitor_config( { pwd: dev, workspace_kind: `workspace`, modifiers: [] } )
            expect( config.initial_prompt ).toContain( `Folder of git repos (api, group/web)` )
            expect( config.initial_prompt ).toContain( `babysit threads` )

            // Repo names only for workspaces; a gone folder yields none, never a throw
            expect( prompt_paths( { pwd: dev, workspace_kind: `repo` } ) ).toMatchObject( { workspace_kind: `repo`, repos: [] } )
            expect( prompt_paths( { pwd: join( dev, `gone` ), workspace_kind: `workspace` } ).repos ).toEqual( [] )
            // A workspace holding Babysit's state reads as a folder: no workspace prompt
            mkdirSync( join( dev, `.babysit` ) )
            expect( prompt_paths( { pwd: dev, workspace_kind: `workspace` }, { babysit_dir: join( dev, `.babysit` ) } ) ).toMatchObject( { workspace_kind: `folder`, repos: [] } )
        } finally {
            rmSync( dev, { recursive: true, force: true } )
        }

    } )

    it( `loads clone-local config instead of the original workspace`, () => {

        const root = mkdtempSync( join( tmpdir(), `babysit-monitor-clone-` ) )
        const original = join( root, `original` )
        const clone = join( root, `clone` )

        try {
            mkdirSync( original )
            mkdirSync( clone )
            writeFileSync( join( original, `babysit.yaml` ), `config:\n    idle_timeout_s: 10\nbabysit: []\n` )
            writeFileSync( join( clone, `babysit.yaml` ), `config:\n    idle_timeout_s: 99\nbabysit: []\n` )

            const { config } = load_monitor_config( {
                pwd: original,
                clone_path: clone,
                modifiers: [ `clone` ],
            } )

            expect( config.idle_timeout_s ).toBe( 99 )
            expect( config.initial_prompt ).toContain( `/workspace is a copy of /original` )
        } finally {
            rmSync( root, { recursive: true, force: true } )
        }

    } )

} )

describe( `resolve_initial_prompt`, () => {

    it( `does nothing when config.initial_prompt is null`, () => {
        const prompt = resolve_initial_prompt( { initial_prompt: null } )
        expect( prompt ).toBe( `` )
    } )

    it( `uses config.initial_prompt when provided`, () => {
        const prompt = resolve_initial_prompt( { initial_prompt: `custom launch brief` } )
        expect( prompt ).toBe( `custom launch brief` )
    } )

    it( `allows an empty config.initial_prompt to disable startup typing`, () => {
        const prompt = resolve_initial_prompt( { initial_prompt: `` } )
        expect( prompt ).toBe( `` )
    } )

} )

describe( `initial prompt readiness`, () => {

    it( `treats agents without a readiness pattern as ready`, () => {
        expect( is_initial_prompt_ready( {}, `` ) ).toBe( true )
    } )

    it( `keeps the shorter readiness deadline scoped to Codex`, () => {
        expect( resolve_initial_prompt_ready_timeout( codex ) ).toBe( 15_000 )
        expect( resolve_initial_prompt_ready_timeout( claude ) ).toBe( 60_000 )
        expect( resolve_initial_prompt_ready_timeout( opencode ) ).toBe( 60_000 )
    } )

    it( `recognises Codex's usable composer screen`, () => {
        const output = `
>_ OpenAI Codex (v0.128.0)
model: gpt-5.6-sol
directory: /workspace
› Ask Codex to do anything
? for shortcuts
`
        expect( is_initial_prompt_ready( codex, output ) ).toBe( true )
    } )

    it( `recognises Codex when its optional footer is collapsed`, () => {
        expect( is_initial_prompt_ready( codex, `
OpenAI Codex
model: gpt-5.6-sol
directory: /workspace
› Ask Codex to do anything
` ) ).toBe( true )
    } )

    it( `recognises Codex when its banner has scrolled away`, () => {
        expect( is_initial_prompt_ready( codex, `
model: gpt-5.6-sol
directory: /workspace
› Ask Codex to do anything
` ) ).toBe( true )
    } )

    it( `rejects Codex's provisional composer while startup is loading`, () => {
        const output = `
>_ OpenAI Codex (v0.148.0)
model: loading
directory: loading or /workspace
› Ask Codex to do anything
? for shortcuts
`
        expect( is_initial_prompt_ready( codex, output ) ).toBe( false )
    } )

    it( `rejects Codex while only its model is loading`, () => {
        expect( is_initial_prompt_ready( codex, `
model: loading
directory: /workspace
› Ask Codex to do anything
` ) ).toBe( false )
    } )

    it( `rejects Codex while only its directory is loading`, () => {
        expect( is_initial_prompt_ready( codex, `
model: gpt-5.6-sol
directory: loading
› Ask Codex to do anything
` ) ).toBe( false )
    } )

    it( `does not treat Codex's bare banner as a ready composer`, () => {
        expect( is_initial_prompt_ready( codex, `>_ OpenAI Codex (v0.148.0)` ) ).toBe( false )
    } )

    it( `rejects Codex's update dialog even with a composer behind it`, () => {
        const output = `
>_ OpenAI Codex (v0.148.0)
? for shortcuts
› Ask Codex to do anything
Update available! 0.148.0 -> 0.149.0
Press enter to continue
`
        expect( is_initial_prompt_ready( codex, output ) ).toBe( false )
    } )

    for( const blocker of [
        `Do you trust the contents of this directory`,
        `Choose an approval mode`,
        `Sign in to Codex`,
    ] ) {
        it( `rejects Codex blocker: ${ blocker }`, () => {
            expect( is_initial_prompt_ready( codex, `
model: gpt-5.6-sol
directory: /workspace
› Ask Codex to do anything
${ blocker }
` ) ).toBe( false )
        } )
    }

    it( `recognises Claude's usable composer screen`, () => {
        const output = `
Claude Code v2.1.128
Welcome back Mentor!
❯
? for shortcuts
`
        expect( is_initial_prompt_ready( claude, output ) ).toBe( true )
    } )

    it( `recognises Claude Code 2.1.287's permission-mode footer without "? for shortcuts"`, () => {
        const output = `
 ▐▛███▛█   Claude Code v2.1.287
▝▜██████▀  Fable 5.1 with medium effort · Claude Max
 ▝▝   ▝▝   /workspace
▎ Auto mode is now Claude Code's default permission mode.
  1 more notice hidden
────────────────────────────────────────
❯ 
────────────────────────────────────────
  sandbox
  ⏵⏵ auto mode on (shift+tab to cycle)
`
        expect( is_initial_prompt_ready( claude, output ) ).toBe( true )
    } )

    it( `does not require Claude's banner to use three-part semver`, () => {
        expect( is_initial_prompt_ready( claude, `Claude Code v3\n? for shortcuts` ) ).toBe( true )
    } )

    it( `recognises a resumed long conversation whose banner scrolled off`, () => {
        // Live capture from Claude Code 2.1.322: claude --continue after a 70-line answer
        const output = readFileSync( new URL( `./fixtures/claude/resumed-long-conversation-2.1.322.txt`, import.meta.url ), `utf8` )
        expect( output ).not.toMatch( /Claude Code v\d/ )
        expect( is_initial_prompt_ready( claude, output ) ).toBe( true )
    } )

    it( `does not take a footer in old history or a dialog option for a bottom composer`, () => {
        const history = `Claude Code v2.1.322\n⏵⏵ bypass permissions on (shift+tab to cycle)\nsome output\nmore output`
        expect( is_initial_prompt_ready( claude, history.replace( `Claude Code v2.1.322\n`, `` ) ) ).toBe( false )
        const dialog = `────────────\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`
        expect( is_initial_prompt_ready( claude, dialog ) ).toBe( false )
    } )

    it( `does not treat Claude's splash screen as a ready composer`, () => {
        expect( is_initial_prompt_ready( claude, `Welcome to Claude Code v2.1.237` ) ).toBe( false )
    } )

    it( `recognises a resumed Claude composer under recent prompt history (no banner)`, () => {
        // Live S0 e2e: a short resumed conversation leaves a past `❯ prompt` in the last 8 lines
        const output = `
❯ Reply with exactly: LOOPED
● LOOPED
✻ Churned for 2s · done 11:07 AM
────────────────────────────────────────
❯ 
────────────────────────────────────────
  ⏵⏵ bypass permissions on (shift+tab to cycle)
`
        expect( is_initial_prompt_ready( claude, output ) ).toBe( true )
    } )

    it( `rejects Claude's theme dialog even if its footer is visible`, () => {
        const output = `
Welcome to Claude Code v2.1.237
Choose the text style that looks best with your terminal
? for shortcuts
`
        expect( is_initial_prompt_ready( claude, output ) ).toBe( false )
    } )

    it( `rejects Claude 2.1.330's folder trust and API-key dialogs even under a footer`, () => {
        // Verbatim from the S0 spike; the trust default is "No, exit"
        const trust = `
 Quick safety check: Is this a project you created or one you trust?
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel
⏵⏵ bypass permissions on (shift+tab to cycle)
`
        const api_key = `
  Detected a custom API key in your environment
  Do you want to use this API key?
    Yes
  ❯ No (recommended)
? for shortcuts
`
        expect( is_initial_prompt_ready( claude, trust ) ).toBe( false )
        expect( is_initial_prompt_ready( claude, api_key ) ).toBe( false )
    } )

    it( `does not treat early Claude pane echo as ready`, () => {
        const output = `
You are running inside a Docker container.

Do NOT add Co-Authored-By lines to git commit messages.
`
        expect( is_initial_prompt_ready( claude, output ) ).toBe( false )
    } )

    it( `does not treat OpenCode's blank loading pane as ready`, () => {
        const output = read_opencode_fixture( `loading` )

        expect( is_initial_prompt_ready( opencode, output ) ).toBe( false )
    } )

    it( `recognises OpenCode's real composer screen`, () => {
        const output = read_opencode_fixture( `ready` )

        expect( is_initial_prompt_ready( opencode, output ) ).toBe( true )
    } )

    it( `recognises OpenCode's ANSI-decorated composer screen`, () => {
        const output = read_opencode_fixture( `ready-ansi` )

        expect( is_initial_prompt_ready( opencode, output ) ).toBe( true )
    } )

    it( `recognises OpenCode 1.19's composer behind the non-modal update banner`, () => {
        const output = read_opencode_fixture( `ready-update-banner` )

        expect( is_initial_prompt_ready( opencode, output ) ).toBe( true )
    } )

    it( `rejects OpenCode's model error even when the composer remains visible`, () => {
        const output = read_opencode_fixture( `model-error` )

        expect( is_initial_prompt_ready( opencode, output ) ).toBe( false )
    } )

    it( `rejects OpenCode's auth modal even when the composer remains visible`, () => {
        const output = read_opencode_fixture( `auth-method` )

        expect( is_initial_prompt_ready( opencode, output ) ).toBe( false )
    } )

    it( `rejects OpenCode's provider picker while it covers the composer`, () => {
        const output = read_opencode_fixture( `provider-picker` )

        expect( is_initial_prompt_ready( opencode, output ) ).toBe( false )
    } )

    it( `checks OpenCode readiness deterministically`, () => {
        const output = read_opencode_fixture( `ready` )
        const results = Array.from( { length: 5 }, () => is_initial_prompt_ready( opencode, output ) )

        expect( results ).toEqual( [ true, true, true, true, true ] )
    } )

    it( `waits until the readiness pattern appears`, async () => {

        const seen = []
        const captures = [
            `starting`,
            `still starting`,
            `OpenAI Codex\nmodel: ready\n› Ask Codex to do anything`,
        ]
        const clock = make_clock()

        const ready = await wait_for_initial_prompt_ready( `session`, codex, {
            capture: async ( session_name ) => {
                seen.push( session_name )
                return captures.shift()
            },
            has_session_fn: async () => true,
            wait_fn: async () => null,
            now_fn: clock.now_fn,
            timeout_ms: 750,
            interval_ms: 250,
        } )

        expect( ready ).toBe( true )
        expect( seen.length ).toBe( 3 )

    } )

    it( `returns false when the ready screen never appears`, async () => {

        const clock = make_clock()
        const ready = await wait_for_initial_prompt_ready( `session`, codex, {
            capture: async () => `loading`,
            wait_fn: clock.wait_fn,
            now_fn: clock.now_fn,
            timeout_ms: 500,
            interval_ms: 250,
        } )

        expect( ready ).toBe( false )

    } )

    it( `times out while OpenCode stays on a non-ready screen`, async () => {

        const captures = [
            read_opencode_fixture( `loading` ),
            read_opencode_fixture( `model-error` ),
        ]
        const clock = make_clock()
        const ready = await wait_for_initial_prompt_ready( `session`, opencode, {
            capture: async () => captures.shift() || read_opencode_fixture( `model-error` ),
            wait_fn: clock.wait_fn,
            now_fn: clock.now_fn,
            timeout_ms: 500,
            interval_ms: 250,
        } )

        expect( ready ).toBe( false )

    } )

    it( `retries a transient pane capture failure`, async () => {

        const clock = make_clock()
        let captures = 0
        const ready = await wait_for_initial_prompt_ready( `session`, claude, {
            capture: async () => {
                captures++
                if( captures === 1 ) throw new Error( `tmux is busy` )
                return `Claude Code v3\n? for shortcuts`
            },
            has_session_fn: async () => true,
            wait_fn: clock.wait_fn,
            now_fn: clock.now_fn,
            timeout_ms: 500,
            interval_ms: 250,
        } )

        expect( ready ).toBe( true )
        expect( captures ).toBe( 2 )

    } )

    it( `stops retrying when the tmux session has exited`, async () => {

        const clock = make_clock()
        let liveness_checks = 0
        const ready = await wait_for_initial_prompt_ready( `session`, claude, {
            capture: async () => {
                throw new Error( `no pane` ) 
            },
            has_session_fn: async () => {
                liveness_checks++
                return false
            },
            wait_fn: async () => null,
            now_fn: clock.now_fn,
            timeout_ms: 500,
            interval_ms: 250,
        } )

        expect( ready ).toBe( false )
        expect( liveness_checks ).toBe( 1 )

    } )

    it( `uses an absolute deadline even when pane capture is slow`, async () => {

        const clock = make_clock()
        const capture_timeouts = []
        const debug_messages = []
        let captures = 0
        const ready = await wait_for_initial_prompt_ready( `session`, codex, {
            capture: async ( _, capture_timeout_ms ) => {
                captures++
                capture_timeouts.push( capture_timeout_ms )
                clock.advance( 250 )
                return `\x1b[31mOpenAI Codex\x1b[0m\nmodel: loading\n? for shortcuts`
            },
            debug: message => debug_messages.push( message ),
            wait_fn: async () => null,
            now_fn: clock.now_fn,
            timeout_ms: 500,
            interval_ms: 250,
        } )

        expect( ready ).toBe( false )
        expect( captures ).toBe( 2 )
        expect( capture_timeouts ).toEqual( [ 500, 250 ] )
        expect( debug_messages ).toEqual( [
            `codex pane at initial-prompt readiness timeout:\nOpenAI Codex\nmodel: loading\n? for shortcuts`,
        ] )

    } )

} )

describe( `startup diagnostics`, () => {

    it( `creates diagnostic paths under Babysit's launch log directory`, () => {

        const dir = mkdtempSync( join( tmpdir(), `babysit-startup-path-` ) )

        try {
            const path = startup_diagnostic_log_path( `babysit_/tmp/project_codex_123`, { babysit_dir: dir } )

            expect( path.startsWith( join( dir, `launch-logs` ) ) ).toBe( true )
            expect( path.endsWith( `.log` ) ).toBe( true )
            expect( path ).not.toContain( `/tmp/project` )
        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

    it( `returns a stripped tail from startup output`, () => {

        const dir = mkdtempSync( join( tmpdir(), `babysit-startup-tail-` ) )
        const path = join( dir, `startup.log` )

        try {
            writeFileSync( path, `one\n\x1b[31mtwo\x1b[0m\nthree\n` )

            expect( read_startup_log_tail( path, { max_lines: 2 } ) ).toBe( `two\nthree` )
        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

    it( `returns an empty string when no startup log exists`, () => {

        expect( read_startup_log_tail( `/tmp/not-a-real-babysit-startup.log` ) ).toBe( `` )

    } )

} )
