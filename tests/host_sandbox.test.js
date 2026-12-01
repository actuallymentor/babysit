import { spawnSync } from 'child_process'
import { describe, expect, it } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import {
    claude_sandbox_overlay,
    claude_settings_refusal,
    codex_config_refusal,
    codex_deny_paths,
    create_host_tmp,
    remove_host_tmp,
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

    it( `keeps endpoints --env-exclude hid from the launch env (host_env)`, () => {
        const host_env = { ...env, SSH_AUTH_SOCK: `/tmp/ssh-X/agent.1`, DOCKER_HOST: `unix:///srv/docker.sock`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/srv/bus` }
        const filtered = { HOME: `/home/u` }
        const paths = secret_paths( { env: filtered, host_env, uid: 1000, babysit_dir } )
        expect( paths ).toEqual( expect.arrayContaining( [ `/tmp/ssh-X`, `/srv/docker.sock`, `/srv/bus` ] ) )
        expect( secret_paths( { env: filtered, uid: 1000, babysit_dir } ) ).not.toContain( `/tmp/ssh-X` )
        // The overlay threads it through to denyRead
        expect( overlay( { host: true, sandbox: true }, { env: filtered, host_env } ).sandbox.filesystem.denyRead ).toContain( `/tmp/ssh-X` )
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

describe( `codex_deny_paths`, () => {

    it( `keeps existing secrets, resolved and outermost (bwrap fails on the rest; chonki p3e2e)`, () => {
        const files = { '/home/u/.ssh': `/home/u/.ssh`, '/var/run/docker.sock': `/run/docker.sock`, '/run/docker.sock': `/run/docker.sock`, '/run/user/1000': `/run/user/1000`, '/run/user/1000/bus': `/run/user/1000/bus` }
        const real = path => {
            if( !files[ path ] ) throw new Error( `ENOENT` )
            return files[ path ]
        }
        expect( codex_deny_paths( [ `/home/u/.ssh`, `/home/u/.babysitrc`, `/var/run/docker.sock`, `/run/docker.sock`, `/run/user/1000`, `/run/user/1000/bus` ], { real } ) )
            .toEqual( [ `/home/u/.ssh`, `/run/docker.sock`, `/run/user/1000` ] )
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

    const drop_ins = { '/etc/m/managed-settings.d': [ `10-a.json`, `.hidden.json`, `notes.txt` ], '/opt/policy/managed-settings.d': [] }
    const refusal = ( files, extra = {} ) => claude_settings_refusal( { scratch: S, env: { HOME: `/home/u` }, managed: `/etc/m`, read: path => files[ path ] || null, list: dir => drop_ins[ dir ] || [], ...extra } )
    const managed = `/etc/m/managed-settings.json`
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
            [ { sandbox: { filesystem: { allowRead: [ `~/.ssh` ] } } }, `sandbox.filesystem.allowRead` ],
            [ { permissions: { allow: [ `Edit(//home/u/other-project/**)` ] } }, `permissions.allow` ],
            [ { permissions: { allow: [ `Write(~/notes/**)` ] } }, `permissions.allow` ],
            [ { permissions: { allow: [ `Edit(/src/**)` ] } }, `permissions.allow` ],
            [ { permissions: { allow: [ `MultiEdit(../up/**)` ] } }, `permissions.allow` ],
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

    it( `lets file-tool allows that stay inside the scratch through`, () => {
        const allow = [ `Edit`, `Edit(src/**)`, `Write(./notes.md)`, `Edit(/${ S }/**)`, `Bash(git:*)`, `Read(//etc/**)` ]
        expect( refusal( { [ user ]: { permissions: { allow } } } ) ).toBe( null )
    } )

    it( `managed settings outrank --settings: sandbox off or unsandboxed commands refuse`, () => {
        expect( refusal( { [ managed ]: { sandbox: { enabled: false } } } ) ).toContain( `${ managed } sets sandbox.enabled` )
        expect( refusal( { [ managed ]: { sandbox: { allowUnsandboxedCommands: true } } } ) ).toContain( `sandbox.allowUnsandboxedCommands` )
        expect( refusal( { [ managed ]: { sandbox: { filesystem: { allowRead: [ `/` ] } } } } ) ).toContain( `sandbox.filesystem.allowRead` )
        // Only managed: the user's own is overridden by --settings
        expect( refusal( { [ user ]: { sandbox: { allowUnsandboxedCommands: true } } } ) ).toBe( null )
    } )

    it( `checks every managed source: drop-ins and CLAUDE_CODE_MANAGED_SETTINGS_PATH`, () => {
        const drop_in = `/etc/m/managed-settings.d/10-a.json`
        expect( refusal( { [ drop_in ]: { sandbox: { enabled: false } } } ) ).toContain( `${ drop_in } sets sandbox.enabled` )
        expect( refusal( { [ drop_in ]: { sandbox: { excludedCommands: [ `docker` ] } } } ) ).toContain( `sandbox.excludedCommands` )
        // Dotfiles and non-JSON drop-ins are not loaded
        expect( refusal( { '/etc/m/managed-settings.d/.hidden.json': { sandbox: { enabled: false } } } ) ).toBe( null )

        const env = { HOME: `/home/u`, CLAUDE_CODE_MANAGED_SETTINGS_PATH: `/opt/policy` }
        expect( refusal( { '/opt/policy/managed-settings.json': { sandbox: { filesystem: { disabled: true } } } }, { env } ) ).toContain( `/opt/policy/managed-settings.json sets sandbox.filesystem.disabled` )
        const file_env = { HOME: `/home/u`, CLAUDE_CODE_MANAGED_SETTINGS_PATH: `/opt/one.json` }
        expect( refusal( { '/opt/one.json': { sandbox: { allowUnsandboxedCommands: true } } }, { env: file_env } ) ).toContain( `/opt/one.json` )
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

    it( `refuses active MCP servers (their tools run outside the sandbox)`, () => {
        const message = refusal( { mcp_servers: { files: { command: `fs-mcp` }, off: { command: `x`, enabled: false } } } )
        expect( message ).toContain( `MCP servers (files)` )
        expect( message ).toContain( `Remove or disable them` )
        expect( refusal( { mcp_servers: { off: { command: `x`, enabled: false } } } ) ).toBe( null )
        expect( refusal( { mcp_servers: {} } ) ).toBe( null )
    } )

    it( `refuses a config that does not parse, naming line and column only`, () => {
        const home = mkdtempSync( join( tmpdir(), `babysit-codex-config-` ) )
        try {
            writeFileSync( join( home, `config.toml` ), `model = "x"\ntoken = "sk-FAKE-SECRET-123" junk\n` )
            const message = codex_config_refusal( { env: { HOME: `/h`, CODEX_HOME: home } } )
            expect( message ).toContain( `${ home }/config.toml` )
            expect( message ).toMatch( /line 2, column \d+/ )
            expect( message ).not.toContain( `sk-FAKE-SECRET` )
            expect( message ).not.toContain( `junk` )
        } finally {
            rmSync( home, { recursive: true, force: true } )
        }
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

    it( `catches overlap through a symlinked ancestor of a not-yet-created dir`, async () => {
        const base = mkdtempSync( join( tmpdir(), `babysit-overlap-` ) )
        try {
            // XDG_STATE_HOME is a link into the project; the scratch under it doesn't exist yet
            const project = join( base, `project` )
            mkdirSync( project )
            symlinkSync( project, join( base, `state` ) )
            const linked_scratch = join( base, `state`, `babysit`, `sandboxes`, `t1` )
            const world = host()
            world.seams.roots = { run: join( base, `state`, `babysit`, `run` ), scratch: join( base, `state`, `babysit`, `sandboxes` ) }
            const result = await ready( { mode: { host: true, mudbox: true }, workspace: project, scratch: linked_scratch }, world )
            expect( result.error ).toContain( `overlap` )

            // And a babysit dir reached through a link
            const inside = host()
            inside.seams.babysit_dir = join( project, `.babysit` )
            inside.seams.roots = { run: join( base, `state`, `.babysit`, `run` ), scratch: join( base, `state`, `.babysit`, `sandboxes` ) }
            expect( ( await ready( {}, inside ) ).error ).toContain( `inside the babysit dir` )
        } finally {
            rmSync( base, { recursive: true, force: true } )
        }
    } )

    it( `refuses a state dir inside a git work tree (repo .codex/.claude config would apply)`, async () => {
        const base = mkdtempSync( join( tmpdir(), `babysit-state-repo-` ) )
        try {
            spawnSync( `git`, [ `init`, `-q`, base ] )
            const world = host()
            world.seams.roots = { run: join( base, `babysit`, `run` ), scratch: join( base, `babysit`, `sandboxes` ) }
            for( const agent of [ `claude`, `codex` ] ) {
                const result = await ready( { agent, scratch: join( base, `babysit`, `sandboxes`, `t1` ) }, world )
                expect( result.error ).toContain( `XDG state dir is inside a git repository` )
            }
            expect( world.calls ).toEqual( [] )
            // Outside any repo: fine
            expect( ( await ready( {}, host() ) ).ok ).toBe( true )
        } finally {
            rmSync( base, { recursive: true, force: true } )
        }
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

describe( `host temp root`, () => {

    it( `creates a short private /tmp/bsy-<hex>, skipping taken names`, () => {
        const names = [ `00000000`, `00000000`, `0000000a` ]
        mkdirSync( `/tmp/bsy-00000000`, { recursive: true } )
        try {
            const path = create_host_tmp( { random: () => names.shift() } )
            expect( path ).toBe( `/tmp/bsy-0000000a` )
            const status = lstatSync( path )
            expect( status.isDirectory() ).toBe( true )
            expect( status.mode & 0o777 ).toBe( 0o700 )
            // Claude's per-uid dir under it stays within its 44-byte cutoff
            expect( Buffer.byteLength( join( path, `claude-${ 4_294_967_294 }` ) ) ).toBeLessThanOrEqual( 44 )
            expect( remove_host_tmp( { host_launch: { tmp: path } } ) ).toBe( true )
            expect( existsSync( path ) ).toBe( false )
        } finally {
            rmSync( `/tmp/bsy-00000000`, { recursive: true, force: true } )
            rmSync( `/tmp/bsy-0000000a`, { recursive: true, force: true } )
        }
    } )

    it( `creates a fresh random name by default`, () => {
        const path = create_host_tmp()
        try {
            expect( path ).toMatch( /^\/tmp\/bsy-[0-9a-f]{8}$/ )
        } finally {
            remove_host_tmp( { host_launch: { tmp: path } } )
        }
        expect( existsSync( path ) ).toBe( false )
    } )

    it( `removes only the exact shape, never a link or another path`, () => {
        const target = mkdtempSync( join( tmpdir(), `babysit-tmp-target-` ) )
        const link = `/tmp/bsy-0000000b`
        rmSync( link, { recursive: true, force: true } )
        symlinkSync( target, link )
        try {
            expect( remove_host_tmp( { host_launch: { tmp: link } } ) ).toBe( false )
            expect( existsSync( target ) ).toBe( true )
            for( const tmp of [ target, `/tmp/bsy-../etc`, `/tmp/bsy-0000000g`, null, 7 ] ) {
                expect( remove_host_tmp( { host_launch: { tmp } } ) ).toBe( false )
            }
            expect( remove_host_tmp( {} ) ).toBe( false )
            expect( remove_host_tmp( null ) ).toBe( false )
        } finally {
            rmSync( link, { force: true } )
            rmSync( target, { recursive: true, force: true } )
        }
    } )

} )
