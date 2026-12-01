import { describe, expect, it } from 'bun:test'

import {
    claude_sandbox_overlay,
    claude_settings_refusal,
    codex_config_refusal,
    restricted_mode,
    restricted_passthrough_refusal,
    restricted_readiness,
    secret_paths,
} from '../src/runtime/host/sandbox.js'

const env = {
    HOME: `/home/u`,
    PATH: `/usr/bin`,
    DOCKER_HOST: `unix:///home/u/.docker/run/docker.sock`,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/1000/bus,guid=x;unix:abstract=/tmp/dbus-y`,
    SSH_AUTH_SOCK: `/tmp/ssh-abc/agent.1`,
    TMUX_TMPDIR: `/var/tmux`,
}
const babysit_dir = `/home/u/.babysit`
const W = `/home/u/project`
const S = `/home/u/.local/state/babysit/sandboxes/t1`
const CTL = `/tmp/.babysit-control-x`
const overlay = ( mode, extra = {} ) => claude_sandbox_overlay( { mode, workspace: W, scratch: S, control_dir: CTL, env, uid: 1000, babysit_dir, ...extra } )

describe( `restricted_mode`, () => {

    it( `is set only for host launches, mudbox first`, () => {
        expect( restricted_mode( { host: true, sandbox: true } ) ).toBe( `sandbox` )
        expect( restricted_mode( { host: true, mudbox: true } ) ).toBe( `mudbox` )
        expect( restricted_mode( { host: true } ) ).toBe( null )
        expect( restricted_mode( { sandbox: true } ) ).toBe( null )
        expect( restricted_mode( null ) ).toBe( null )
    } )

} )

describe( `secret_paths`, () => {

    it( `lists credentials, babysit state and every reachable endpoint, resolved from the launch env`, () => {
        expect( secret_paths( { env, uid: 1000, babysit_dir } ) ).toEqual( [
            babysit_dir,
            `/home/u/.babysitrc`,
            `/home/u/.ssh`,
            `/home/u/.docker`,
            `/home/u/.claude/.credentials.json`,
            `/home/u/.codex/auth.json`,
            `/home/u/.local/share/opencode/auth.json`,
            `/var/tmux/tmux-1000`,
            `/run/user/1000`,
            `/var/run/docker.sock`,
            `/run/docker.sock`,
            `/home/u/.docker/run/docker.sock`,
            `/run/user/1000/bus`,
            `/tmp/ssh-abc`,
        ] )
    } )

    it( `follows CLAUDE_CONFIG_DIR, CODEX_HOME, XDG_DATA_HOME; skips tcp endpoints`, () => {
        const paths = secret_paths( { env: { HOME: `/h`, CLAUDE_CONFIG_DIR: `/c`, CODEX_HOME: `/x`, XDG_DATA_HOME: `/d`, DOCKER_HOST: `tcp://1.2.3.4:2375` }, uid: 7, babysit_dir: `/b` } )
        expect( paths ).toContain( `/c/.credentials.json` )
        expect( paths ).toContain( `/x/auth.json` )
        expect( paths ).toContain( `/d/opencode/auth.json` )
        expect( paths ).toContain( `/tmp/tmux-7` )
        expect( paths.some( path => path.includes( `1.2.3.4` ) ) ).toBe( false )
    } )

} )

describe( `claude_sandbox_overlay`, () => {

    it( `sandbox: enabled, fail closed, no unsandboxed commands, own control dir writable`, () => {
        const { sandbox, permissions } = overlay( { host: true, sandbox: true } )
        expect( sandbox ).toMatchObject( { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: true } )
        expect( sandbox.filesystem.allowWrite ).toEqual( [ CTL ] )
        expect( sandbox.filesystem.denyWrite ).toEqual( [] )
        expect( permissions.blockWritesOutsideWorkingDirectories ).toBe( true )
        expect( permissions.deny.some( rule => rule.includes( W ) ) ).toBe( false )
    } )

    it( `one secret list feeds denyRead and Read() denies`, () => {
        const { sandbox, permissions } = overlay( { host: true, sandbox: true } )
        const secrets = secret_paths( { env, uid: 1000, babysit_dir } )
        expect( sandbox.filesystem.denyRead ).toEqual( secrets )
        for( const path of secrets ) {
            expect( permissions.deny ).toContain( `Read(/${ path })` )
            expect( permissions.deny ).toContain( `Read(/${ path }/**)` )
        }
        // `//abs`: a single slash would be settings-relative
        expect( permissions.deny ).toContain( `Read(//home/u/.babysit/**)` )
    } )

    it( `turns MCP off and protects the scratch's own settings`, () => {
        const { permissions } = overlay( { host: true, sandbox: true } )
        expect( permissions.deny ).toContain( `mcp__*` )
        expect( permissions.deny ).toContain( `Edit(/${ S }/.claude/**)` )
        expect( permissions.deny ).toContain( `Edit(/${ S }/.mcp.json)` )
    } )

    it( `mudbox: the project is write-denied for both the sandbox and the file tools`, () => {
        const { sandbox, permissions } = overlay( { host: true, mudbox: true } )
        expect( sandbox.filesystem.denyWrite ).toEqual( [ W ] )
        expect( permissions.deny ).toContain( `Edit(/${ W }/**)` )
    } )

    it( `opens unix sockets only when the probe found no filter`, () => {
        expect( overlay( { host: true, sandbox: true } ).sandbox.network ).toEqual( {} )
        expect( overlay( { host: true, sandbox: true }, { unix_sockets: `filtered` } ).sandbox.network ).toEqual( {} )
        expect( overlay( { host: true, sandbox: true }, { unix_sockets: `open` } ).sandbox.network ).toEqual( { allowAllUnixSockets: true } )
    } )

} )

describe( `claude_settings_refusal`, () => {

    const refusal = ( files, extra = {} ) => claude_settings_refusal( { scratch: S, env: { HOME: `/home/u` }, managed: `/etc/m.json`, read: path => files[ path ] || null, ...extra } )
    const user = `/home/u/.claude/settings.json`

    it( `passes clean settings`, () => {
        expect( refusal( {} ) ).toBe( null )
        expect( refusal( { [ user ]: { sandbox: { enabled: false }, permissions: { allow: [ `Bash` ] } } } ) ).toBe( null )
    } )

    it( `names the file and key that would widen the sandbox`, () => {
        const cases = [
            [ { sandbox: { excludedCommands: [ `docker` ] } }, `sandbox.excludedCommands` ],
            [ { sandbox: { filesystem: { disabled: true } } }, `sandbox.filesystem.disabled` ],
            [ { sandbox: { filesystem: { allowWrite: [ `/` ] } } }, `sandbox.filesystem.allowWrite` ],
            [ { permissions: { additionalDirectories: [ `/x` ] } }, `permissions.additionalDirectories` ],
        ]
        for( const [ settings, key ] of cases ) {
            const message = refusal( { [ user ]: settings } )
            expect( message ).toContain( user )
            expect( message ).toContain( key )
        }
    } )

    it( `reads the scratch's project settings and CLAUDE_CONFIG_DIR`, () => {
        expect( refusal( { [ `${ S }/.claude/settings.local.json` ]: { sandbox: { excludedCommands: [ `x` ] } } } ) ).toContain( `settings.local.json` )
        expect( refusal( { '/c/settings.json': { sandbox: { excludedCommands: [ `x` ] } } }, { env: { HOME: `/home/u`, CLAUDE_CONFIG_DIR: `/c` } } ) ).toContain( `/c/settings.json` )
    } )

    it( `managed settings outrank --settings: sandbox off or unsandboxed commands refuse`, () => {
        expect( refusal( { '/etc/m.json': { sandbox: { enabled: false } } } ) ).toContain( `/etc/m.json sets sandbox.enabled` )
        expect( refusal( { '/etc/m.json': { sandbox: { allowUnsandboxedCommands: true } } } ) ).toContain( `sandbox.allowUnsandboxedCommands` )
        // Only managed: the user's own is overridden by --settings
        expect( refusal( { [ user ]: { sandbox: { allowUnsandboxedCommands: true } } } ) ).toBe( null )
    } )

} )

describe( `codex_config_refusal`, () => {

    const refusal = config => codex_config_refusal( { env: { HOME: `/home/u` }, read: () => config } )

    it( `passes no config, a plain one and a user default_permissions (the launch's -c replaces it)`, () => {
        expect( refusal( null ) ).toBe( null )
        expect( refusal( { model: `x`, default_permissions: `mine`, permissions: { mine: { extends: `:read-only` } } } ) ).toBe( null )
    } )

    it( `refuses a colliding babysit profile and sandbox_mode (it silently wins over a profile)`, () => {
        expect( refusal( { permissions: { babysit: {} } } ) ).toContain( `[permissions.babysit]` )
        expect( refusal( { sandbox_mode: `danger-full-access` } ) ).toContain( `/home/u/.codex/config.toml sets sandbox_mode` )
        expect( refusal( { profile: `p`, profiles: { p: { sandbox_mode: `workspace-write` } } } ) ).toContain( `profiles.p.sandbox_mode` )
        expect( refusal( { profiles: { p: { sandbox_mode: `workspace-write` } } } ) ).toBe( null )
    } )

    it( `refuses a config that does not parse`, () => {
        const message = codex_config_refusal( { env: { HOME: `/h` }, read: () => {
            throw new Error( `bad toml` )
        } } )
        expect( message ).toContain( `does not parse (bad toml)` )
    } )

} )

describe( `restricted_passthrough_refusal`, () => {

    const refusal = ( agent, passthrough ) => restricted_passthrough_refusal( { agent, passthrough } )

    it( `Claude: model and effort only, split or = forms`, () => {
        expect( refusal( `claude`, [] ) ).toBe( null )
        expect( refusal( `claude`, [ `--model`, `sonnet`, `--effort=high`, `--model=opus`, `--effort`, `low` ] ) ).toBe( null )
        for( const arg of [ `--add-dir`, `--settings`, `--dangerously-skip-permissions`, `--mcp-config`, `-m`, `prompt` ] ) {
            expect( refusal( `claude`, [ arg, `x` ] ) ).toContain( JSON.stringify( arg ) )
        }
        expect( refusal( `claude`, [ `--model` ] ) ).toContain( `"--model"` )
    } )

    it( `Codex: -m/--model and -c model or reasoning effort only`, () => {
        expect( refusal( `codex`, [ `-m`, `gpt-x`, `-mgpt-y`, `--model=z`, `-c`, `model_reasoning_effort="high"`, `--config`, `model="x"` ] ) ).toBe( null )
        expect( refusal( `codex`, [ `-c`, `sandbox_mode="danger-full-access"` ] ) ).toContain( `sandbox_mode` )
        expect( refusal( `codex`, [ `-c`, `permissions.babysit.filesystem={}` ] ) ).toContain( `permissions.babysit` )
        for( const arg of [ `-s`, `--yolo`, `--add-dir`, `-p`, `-C`, `--dangerously-bypass-approvals-and-sandbox` ] ) {
            expect( refusal( `codex`, [ arg, `x` ] ) ).toContain( JSON.stringify( arg ) )
        }
    } )

    it( `refuses any passthrough for other agents`, () => {
        expect( refusal( `opencode`, [ `-m`, `x` ] ) ).toContain( `"-m"` )
    } )

} )

describe( `restricted_readiness`, () => {

    const roots = { run: `/state/babysit/run`, scratch: `/state/babysit/sandboxes` }
    const scratch = `/state/babysit/sandboxes/t1`
    const claude_mode = { host: true, sandbox: true }

    // A host: which binaries exist, which probes pass
    const host = ( { missing = [], base = 0, nested = 0, codex = 0, settings = {}, codex_config = null } = {} ) => {
        const calls = []
        return {
            calls,
            seams: {
                roots,
                babysit_dir: `/home/u/.babysit`,
                which: name => missing.includes( name ) ? null : `/usr/bin/${ name }`,
                read_settings: path => settings[ path ] || null,
                read_codex: () => codex_config,
                temp: () => `/tmp/probe-dir`,
                run: ( command, args ) => {
                    calls.push( [ command, ...args ].join( ` ` ) )
                    if( command.endsWith( `codex` ) ) return { status: codex, stderr: codex ? `bwrap: No permissions to create a new namespace` : `` }
                    if( args.includes( `unshare` ) ) return { status: nested, stderr: `unshare: write failed /proc/self/uid_map` }
                    return { status: base, stderr: base ? `bwrap: setting up uid map: Permission denied` : `` }
                },
            },
        }
    }
    const ready = ( options, world ) => restricted_readiness( { agent: `claude`, mode: claude_mode, workspace: `/home/u/project`, scratch, launch_env: { HOME: `/home/u` }, ...options }, world.seams )

    it( `Claude: all probes pass → unix sockets filtered`, async () => {
        const world = host()
        expect( await ready( {}, world ) ).toEqual( { ok: true, unix_sockets: `filtered` } )
        expect( world.calls ).toEqual( [
            `/usr/bin/bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-net -- true`,
            `/usr/bin/bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-net -- unshare -Ur true`,
        ] )
    } )

    it( `Claude: nested user namespace blocked → unix sockets open (fallback)`, async () => {
        expect( await ready( {}, host( { nested: 1 } ) ) ).toEqual( { ok: true, unix_sockets: `open` } )
    } )

    it( `Claude: bwrap or socat missing → install hint, nothing probed`, async () => {
        for( const missing of [ [ `bwrap` ], [ `socat` ], [ `bwrap`, `socat` ] ] ) {
            const world = host( { missing } )
            const result = await ready( {}, world )
            expect( result.ok ).toBe( false )
            expect( result.error ).toContain( `sudo apt-get install -y bubblewrap socat` )
            expect( world.calls ).toEqual( [] )
        }
        expect( ( await ready( {}, host( { missing: [ `socat` ] } ) ) ).error ).toContain( `missing: socat` )
    } )

    it( `Claude: base sandbox fails → AppArmor hint, never the sysctl`, async () => {
        const result = await ready( {}, host( { base: 1 } ) )
        expect( result.ok ).toBe( false )
        expect( result.error ).toContain( `bwrap-userns-restrict` )
        expect( result.error ).toContain( `setting up uid map` )
        expect( result.error ).not.toMatch( /sysctl|apparmor_restrict_unprivileged_userns|kernel\.unprivileged/ )
    } )

    it( `Claude: a settings refusal stops before any probe`, async () => {
        const world = host( { settings: { '/home/u/.claude/settings.json': { sandbox: { excludedCommands: [ `git` ] } } } } )
        const result = await ready( {}, world )
        expect( result ).toMatchObject( { ok: false } )
        expect( result.error ).toContain( `sandbox.excludedCommands` )
        expect( world.calls ).toEqual( [] )
    } )

    it( `refuses overlapping mudbox paths and a state root inside the babysit dir`, async () => {
        const mudbox = { host: true, mudbox: true }
        expect( ( await ready( { mode: mudbox, workspace: `/state/babysit/sandboxes` }, host() ) ).error ).toContain( `overlap` )
        expect( ( await ready( { mode: mudbox, workspace: `${ scratch }/sub` }, host() ) ).error ).toContain( `overlap` )
        // A sandbox has no project attached
        expect( ( await ready( { workspace: `/state/babysit/sandboxes` }, host() ) ).ok ).toBe( true )
        const inside = host()
        inside.seams.roots = { run: `/home/u/.babysit/state/run`, scratch: `/home/u/.babysit/state/sandboxes` }
        expect( ( await ready( {}, inside ) ).error ).toContain( `inside the babysit dir` )
    } )

    it( `refuses OpenCode and non-restricted modes`, async () => {
        expect( ( await ready( { agent: `opencode` }, host() ) ).ok ).toBe( false )
        expect( ( await ready( { mode: { host: true } }, host() ) ).ok ).toBe( false )
    } )

    describe( `codex`, () => {

        const codex_ready = world => ready( { agent: `codex` }, world )

        it( `probes codex's own sandbox with the built-in :workspace profile`, async () => {
            const world = host()
            expect( await codex_ready( world ) ).toEqual( { ok: true } )
            expect( world.calls ).toEqual( [ `/usr/bin/codex sandbox -P :workspace -C /tmp/probe-dir -- true` ] )
        } )

        it( `a failed probe refuses with the AppArmor hint`, async () => {
            const result = await codex_ready( host( { codex: 1 } ) )
            expect( result.ok ).toBe( false )
            expect( result.error ).toContain( `No permissions to create a new namespace` )
            expect( result.error ).toContain( `bwrap-userns-restrict` )
        } )

        it( `a config refusal stops before the probe; bwrap/socat are not required`, async () => {
            const world = host( { codex_config: { sandbox_mode: `danger-full-access` }, missing: [ `bwrap`, `socat` ] } )
            expect( ( await codex_ready( world ) ).error ).toContain( `sandbox_mode` )
            expect( world.calls ).toEqual( [] )
            expect( ( await codex_ready( host( { missing: [ `bwrap`, `socat` ] } ) ) ).ok ).toBe( true )
        } )

    } )

} )
