import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WEB_USER_ENV, colleague_env_exclude, colleague_git_identity, colleague_launch_refusal, colleague_profile, launch_user, resolve_launch_owner, take_web_user, writable_mount_names } from '../src/cli/launch_owner.js'
import { accounts_path_for, list_claude_accounts, resolve_claude_login, save_account } from '../src/cli/claude_accounts.js'
import { build_docker_command_args, get_agent_state_mounts, state_volume } from '../src/docker/run.js'
import { build_system_prompt, ensure_clone_safety_prompt } from '../src/modes/prompt.js'
import { clone, clone_readonly, colleague, colleague_github } from '../src/system_prompt/index.js'
import { normalize_grants, read_users, write_users } from '../src/users/store.js'
import { colleague_babysitrc } from '../src/utils/babysitrc.js'
import { parse_args } from '../src/cli/parse.js'
import { apply_options, cmd_web_user, stop_colleague_work, validate_folder } from '../src/cli/web_user.js'
import { cmd_web_op } from '../src/web_host/op.js'
import { count_running_launches, running_launches_of } from '../src/users/sessions.js'
import { claude } from '../src/agents/claude.js'
import { codex } from '../src/agents/codex.js'
import { AGENTS_DIR } from '../src/utils/paths.js'

const ADA = `u_0000000000aa`
const NO_GPU = { endpoint: `context:default`, exists: () => false, list: () => [], stat: () => {
    throw new Error( `ENOENT` )
} }
const ADA_GIT = { GIT_AUTHOR_NAME: `Ada L`, GIT_COMMITTER_NAME: `Ada L`, GIT_AUTHOR_EMAIL: `ada@example.com`, GIT_COMMITTER_EMAIL: `ada@example.com` }
const ada = ( grants = {} ) => ( { id: ADA, name: `Ada`, disabled: false, git_name: `Ada L`, git_email: `ada@example.com`, grants: normalize_grants( { folders: [ `/srv/repos/site` ], ...grants } ) } )

describe( `launch owner`, () => {

    it( `keeps the stored owner on resume, restart, recover and wake, whoever asks`, () => {
        // Every one of those entry paths hands start.js the stored record
        expect( resolve_launch_owner( { stored: { owner: ADA } } ) ).toBe( ADA )
        expect( resolve_launch_owner( { stored: { owner: ADA }, requested: `u_0000000000bb` } ) ).toBe( ADA )
        // A record from before multi-user is the admin's, even when a colleague asks
        expect( resolve_launch_owner( { stored: {}, requested: ADA } ) ).toBe( `admin` )
    } )

    it( `gives a fork its parent's owner`, () => {
        expect( resolve_launch_owner( { fork: { owner: ADA } } ) ).toBe( ADA )
        expect( resolve_launch_owner( { fork: {}, requested: ADA } ) ).toBe( `admin` )
    } )

    it( `gives a fresh launch the web op's colleague, else the admin`, () => {
        expect( resolve_launch_owner( { requested: ADA } ) ).toBe( ADA )
        expect( resolve_launch_owner( { requested: `admin` } ) ).toBe( `admin` )
        expect( resolve_launch_owner( { requested: `u_nothex` } ) ).toBe( `admin` )
        expect( resolve_launch_owner() ).toBe( `admin` )
    } )

    it( `never reads the environment: a leaked BABYSIT_WEB_USER launches as the admin`, () => {
        const before = process.env[ WEB_USER_ENV ]
        process.env[ WEB_USER_ENV ] = ADA
        try {
            expect( resolve_launch_owner() ).toBe( `admin` )
        } finally {
            if( before === undefined ) delete process.env[ WEB_USER_ENV ]
            else process.env[ WEB_USER_ENV ] = before
        }
    } )

    it( `takes the web user out of the environment once`, () => {
        const env = { [ WEB_USER_ENV ]: ADA, PATH: `/bin` }
        expect( take_web_user( env ) ).toBe( ADA )
        expect( env ).toEqual( { PATH: `/bin` } )
        expect( take_web_user( env ) ).toBe( `admin` )
        expect( take_web_user( { [ WEB_USER_ENV ]: `u_nothex` } ) ).toBe( `admin` )
    } )

    it( `a web op takes the user out of its environment and hands it to the launch`, async () => {
        const directory = realpathSync( mkdtempSync( join( tmpdir(), `babysit-web-user-` ) ) )
        const before = process.env[ WEB_USER_ENV ]
        process.env[ WEB_USER_ENV ] = ADA
        try {
            const started = []
            const op = { kind: `launch`, workspace: directory, agent: `claude`, babysit_id: `b1`, result: join( directory, `op.result.json` ) }
            const code = await cmd_web_op( [ JSON.stringify( op ) ], {
                roots: () => [ directory ],
                chdir: () => {},
                start: async cmd => {
                    // Gone before anything starts (tmux, monitor), yet the launch knows its owner
                    started.push( { web_user: cmd.web_user, env: process.env[ WEB_USER_ENV ] } )
                    return { babysit_id: `b1` }
                },
            } )
            expect( code ).toBe( 0 )
            expect( started ).toEqual( [ { web_user: ADA, env: undefined } ] )
            expect( process.env[ WEB_USER_ENV ] ).toBeUndefined()
        } finally {
            if( before === undefined ) delete process.env[ WEB_USER_ENV ]
            else process.env[ WEB_USER_ENV ] = before
            rmSync( directory, { recursive: true, force: true } )
        }
    } )

    it( `never turns a deleted colleague into the admin`, () => {
        expect( launch_user( `admin` ) ).toBeNull()
        expect( launch_user( ADA, { find: () => ada() } ).name ).toBe( `Ada` )
        expect( () => launch_user( ADA, { find: () => null } ) ).toThrow( `no longer exists` )
    } )

} )

describe( `colleague launch profile`, () => {

    it( `keeps every ungranted rc variable and the GitHub tokens out, on top of their picks`, () => {
        const groups = [ { keys: [ `NPM_TOKEN`, `AWS_KEY` ] }, { keys: [ `GH_TOKEN` ] } ]
        expect( colleague_env_exclude( [ `NPM_TOKEN` ], groups, ada( { rc_names: [ `NPM_TOKEN` ] } ) ) ).toEqual( [ `NPM_TOKEN`, `AWS_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` ] )
        // Naming GH_TOKEN in the rc grant is not enough
        expect( colleague_env_exclude( [], groups, ada( { rc_names: [ `NPM_TOKEN`, `GH_TOKEN` ] } ) ) ).toEqual( [ `AWS_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` ] )
    } )

    it( `lets the GitHub tokens through with the host env grant`, () => {
        const groups = [ { keys: [ `NPM_TOKEN`, `AWS_KEY` ] }, { keys: [ `GH_TOKEN` ] } ]
        expect( colleague_env_exclude( [], groups, ada( { rc_names: [ `NPM_TOKEN` ], env: true } ) ) ).toEqual( [ `AWS_KEY`, `GH_TOKEN` ] )
        expect( colleague_env_exclude( [], groups, ada( { rc_names: [ `NPM_TOKEN`, `GH_TOKEN` ], env: true } ) ) ).toEqual( [ `AWS_KEY` ] )
    } )

    it( `writes only mounts granted writable`, () => {
        expect( writable_mount_names( null ) ).toBeNull()
        expect( writable_mount_names( ada( { mounts: [ { name: `a`, writable: true }, { name: `b` } ] } ) ) ).toEqual( [ `a` ] )
    } )

    it( `counts running launches one way: open, not replaced, tmux alive, the replaced one left out`, async () => {
        const sessions = [
            { babysit_id: `1`, owner: ADA, expected_open: true, tmux_session: `t1` },
            { babysit_id: `2`, owner: ADA, expected_open: false, tmux_session: `t2` },
            { babysit_id: `3`, expected_open: true, tmux_session: `t3` },
            { babysit_id: `4`, owner: ADA, expected_open: true, tmux_session: `t4` },
            // Open per its record, but its tmux is gone (a crash): not running
            { babysit_id: `5`, owner: ADA, expected_open: true, tmux_session: `t5` },
            // Replaced by a restart whose new record is 4
            { babysit_id: `6`, owner: ADA, expected_open: true, tmux_session: `t4`, superseded_by: `4` },
        ]
        const seams = { sessions: () => sessions, live_tmux: async () => new Set( [ `t1`, `t2`, `t3`, `t4` ] ) }
        expect( await count_running_launches( ADA, seams ) ).toBe( 2 )
        expect( await count_running_launches( ADA, { ...seams, except: `4` } ) ).toBe( 1 )
        expect( running_launches_of( ADA, { sessions, live: new Set( [ `t1`, `t4` ] ) } ).map( session => session.babysit_id ) ).toEqual( [ `1`, `4` ] )
    } )

    it( `counts a launch still starting up (fresh record, no tmux yet), not an old dead one`, () => {
        const now = Date.parse( `2026-12-20T12:00:00Z` )
        const sessions = [
            { babysit_id: `fresh`, owner: ADA, expected_open: true, tmux_session: `t1`, started_at: `2026-12-20T11:58:00Z` },
            { babysit_id: `old`, owner: ADA, expected_open: true, tmux_session: `t2`, started_at: `2026-12-20T11:50:00Z` },
            { babysit_id: `undated`, owner: ADA, expected_open: true, tmux_session: `t3` },
        ]
        expect( running_launches_of( ADA, { sessions, live: new Set(), now } ).map( session => session.babysit_id ) ).toEqual( [ `fresh` ] )
    } )

    it( `refuses non-repo folders, ungranted switches and a full session cap`, async () => {
        const seams = ( sessions, live = [ `tx` ] ) => ( { roots: () => [ `/srv/repos` ], sessions: () => sessions, live_tmux: async () => new Set( live ) } )
        const base = { user: ada( { session_cap: 1 } ), mode: {}, workspace_real: `/srv/repos/site`, kind: `repo` }
        expect( await colleague_launch_refusal( base, seams( [] ) ) ).toBeNull()
        expect( await colleague_launch_refusal( { ...base, kind: `folder` }, seams( [] ) ) ).toContain( `Git repositories` )
        expect( await colleague_launch_refusal( { ...base, kind: `workspace` }, seams( [] ) ) ).toContain( `Git repositories` )
        expect( await colleague_launch_refusal( { ...base, mode: { ios: true } }, seams( [] ) ) ).toContain( `ios` )
        expect( await colleague_launch_refusal( { ...base, ports: [ `3000` ] }, seams( [] ) ) ).toContain( `port` )
        const live = [ { babysit_id: `x`, owner: ADA, expected_open: true, tmux_session: `tx` } ]
        expect( await colleague_launch_refusal( base, seams( live ) ) ).toContain( `limit of 1` )
        // A restart of that very launch does not count against itself
        expect( await colleague_launch_refusal( { ...base, except: `x` }, seams( live ) ) ).toBeNull()
        // Nor does a record whose tmux session died: the dispatcher would not count it either
        expect( await colleague_launch_refusal( base, seams( live, [] ) ) ).toBeNull()
    } )

    it( `commits as the colleague, falling back to their name`, () => {
        expect( colleague_profile( ada() ) ).toEqual( { id: ADA, git: ADA_GIT } )
        expect( colleague_profile( { ...ada(), git_name: `` } ).git.GIT_COMMITTER_NAME ).toBe( `Ada` )
        // No email on record: none set, the image default stays
        expect( colleague_profile( { ...ada(), git_email: `` } ).git ).toEqual( { GIT_AUTHOR_NAME: `Ada L`, GIT_COMMITTER_NAME: `Ada L` } )
    } )

    it( `lets a host git identity win only where it is granted to them`, () => {
        const env = { GIT_AUTHOR_NAME: `Host Person`, GIT_AUTHOR_EMAIL: `host@x`, GIT_COMMITTER_EMAIL: `  ` }
        // Present on the host but not granted: never reaches the colleague
        expect( colleague_git_identity( ada(), env ) ).toEqual( ADA_GIT )
        // Granted by name: the host value passes through, the rest stay theirs (blank = not passed)
        const granted = ada( { rc_names: [ `GIT_AUTHOR_NAME`, `GIT_COMMITTER_EMAIL` ] } )
        // The committer is the same person unless its own host value passes
        expect( colleague_git_identity( granted, env ) ).toEqual( { ...ADA_GIT, GIT_AUTHOR_NAME: `Host Person`, GIT_COMMITTER_NAME: `Host Person` } )
        // Unpicked for this launch (launch sheet chip, --env-exclude, # default: false): back to her record
        expect( colleague_git_identity( granted, env, { excluded: [ `GIT_AUTHOR_NAME` ] } ) ).toEqual( ADA_GIT )
    } )

} )

describe( `launch wiring (resolve_launch + prepare_container in a private home)`, () => {

    const fixture = fileURLToPath( new URL( `./fixtures/colleague_launch.mjs`, import.meta.url ) )
    let home
    beforeEach( () => {
        home = mkdtempSync( join( tmpdir(), `babysit-colleague-` ) )
    } )
    afterEach( () => rmSync( home, { recursive: true, force: true } ) )

    const run = scenario => {
        const result = spawnSync( process.execPath, [ fixture, scenario ], {
            env: { PATH: process.env.PATH, HOME: home, BABYSIT_HOME: join( home, `.babysit` ), BABYSIT_RC_LOADED: `1`, CODEX_HOME: `/nonexistent/codex` },
            encoding: `utf8`,
            timeout: 60_000,
        } )
        const line = result.stdout.trim().split( `\n` ).pop()
        try {
            return { ...JSON.parse( line ), stderr: result.stderr }
        } catch {
            throw new Error( `Fixture failed: ${ result.stderr }` )
        }
    }

    it( `launches a colleague in a clone with their owner, profile and prompt`, () => {
        const report = run( `fresh` )
        expect( report.error ).toBeUndefined()
        expect( report.record.owner ).toBe( ADA )
        expect( report.record.clone ).toBe( true )
        expect( report.record.env_exclude ).toEqual( [ `OTHER_SECRET`, `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` ] )
        // Her grant names GIT_AUTHOR_NAME, so the host's passes through; the rest is her record
        expect( report.docker.colleague ).toEqual( { id: ADA, git: { ...ADA_GIT, GIT_AUTHOR_NAME: `Host`, GIT_COMMITTER_NAME: `Host` } } )
        expect( report.docker.readonly_original ).toBe( true )
        // The rc copy only; no GitHub token or profile, though her rc grant names GH_TOKEN
        // The rc copy, then Babysit settings as their own private upload
        expect( report.docker.creds_mounts ).toEqual( [ `/home/node/.babysitrc`, `/tmp/.babysit-settings.env` ] )
        expect( report.settings ).toBe( `ARTIFICIAL_ANALYSIS_API_KEY=aa-web\n` )
        // Granted in her rc too, but a web-set key never lands in the 0644 rc copy
        expect( report.rc ).not.toContain( `ARTIFICIAL_ANALYSIS_API_KEY` )
        expect( report.rc ).not.toContain( `gh-host` )
        // Built from scratch: granted values only, git identity resolved like Docker's, no host shell line
        expect( report.docker.include_babysit_rc ).toBe( false )
        expect( report.rc ).toBe( [
            `# Built by Babysit: only the variables granted to you`,
            `export NPM_TOKEN='n'\\''pm $HOME'`,
            `export GIT_AUTHOR_NAME='Host'`,
            `export GIT_COMMITTER_NAME='Host'`,
            `export GIT_AUTHOR_EMAIL='ada@example.com'`,
            `export GIT_COMMITTER_EMAIL='ada@example.com'`,
            ``,
        ].join( `\n` ) )
        expect( report.prompt ).toContain( clone_readonly )
        expect( report.prompt ).toContain( colleague )
        expect( report.prompt ).not.toContain( clone )
        // No host agent preferences (here: the host's Codex config.toml)
        expect( report.codex_config ).not.toContain( `host-marker` )
    }, 60_000 )

    it( `hands the host's GitHub login to a colleague holding the host env grant`, () => {
        const report = run( `host_env` )
        expect( report.error ).toBeUndefined()
        expect( report.record.env_exclude ).toEqual( [ `OTHER_SECRET` ] )
        expect( report.docker.creds_mounts ).toContain( `GH_TOKEN` )
        expect( report.rc ).toContain( `export GH_TOKEN='gh-host'` )
        expect( report.prompt ).toContain( colleague_github )
        expect( report.prompt ).not.toContain( colleague )
    }, 60_000 )

    it( `drops a granted host git value the launch excluded`, () => {
        const excluded = run( `git_excluded` )
        expect( excluded.error ).toBeUndefined()
        // The record keeps the pick, so a resume or restart keeps it too
        expect( excluded.record.env_exclude ).toContain( `GIT_AUTHOR_NAME` )
        expect( excluded.docker.colleague ).toEqual( { id: ADA, git: ADA_GIT } )
        // The rc copy agrees with Docker's flags
        expect( excluded.rc ).toContain( `export GIT_AUTHOR_NAME='Ada L'` )
    }, 60_000 )

    it( `takes no host git value into an isolated launch`, () => {
        const isolated = run( `isolated` )
        expect( isolated.error ).toBeUndefined()
        expect( isolated.docker.colleague ).toEqual( { id: ADA, git: ADA_GIT } )
    }, 60_000 )

    it( `refuses an ungranted switch before any Docker call or record`, () => {
        const report = run( `ungranted` )
        expect( report.error ).toContain( `Session launch aborted` )
        expect( report.stderr ).toContain( `No grant for adb devices` )
        expect( report.docker_calls ).toEqual( [] )
    }, 60_000 )

    it( `refuses a restart whose stored switch lost its grant, instead of dropping it`, () => {
        const report = run( `revoked_restart` )
        expect( report.stderr ).toContain( `No grant for adb devices` )
        expect( report.docker_calls ).toEqual( [] )
    }, 60_000 )

    it( `lets the admin resume a disabled colleague's thread, keeping her profile and ready mark`, () => {
        const report = run( `ready_resume` )
        expect( report.error ).toBeUndefined()
        expect( report.record.owner ).toBe( ADA )
        expect( report.record.ready_to_merge ).toBe( true )
        // Her grant names GIT_AUTHOR_NAME, so the host's passes through; the rest is her record
        expect( report.docker.colleague ).toEqual( { id: ADA, git: { ...ADA_GIT, GIT_AUTHOR_NAME: `Host`, GIT_COMMITTER_NAME: `Host` } } )
    }, 60_000 )

    it( `refuses a disabled colleague's own resume`, () => {
        const report = run( `disabled_resume` )
        expect( report.stderr ).toContain( `This account is disabled` )
        expect( report.docker_calls ).toEqual( [] )
    }, 60_000 )

    it( `leaves the admin's launch as it was`, () => {
        const report = run( `admin` )
        expect( report.error ).toBeUndefined()
        expect( report.record.owner ).toBeUndefined()
        expect( report.record.clone ).toBe( false )
        expect( report.docker.colleague ).toBeNull()
        // The admin's rc is the host file itself, as before
        expect( report.rc ).toBeNull()
        expect( report.docker.include_babysit_rc ).toBe( true )
        expect( report.prompt ).not.toContain( colleague )
        expect( report.codex_config ).toContain( `host-marker` )
    }, 60_000 )

} )

describe( `colleague rc`, () => {

    it( `round-trips any value through bash and keeps git identity last`, () => {
        const nasty = `a'b "c" $(touch /tmp/x) \`d\` \\ e\nline two`
        const text = colleague_babysitrc( {
            names: [ `TOKEN`, `GIT_COMMITTER_EMAIL`, `MISSING`, `bad-name` ],
            env: { TOKEN: nasty, GIT_COMMITTER_EMAIL: `host@x`, [ `bad-name` ]: `x` },
            identity: ADA_GIT,
        } )
        const out = spawnSync( `bash`, [ `-c`, `set -a; source /dev/stdin; printf '%s\\0' "$TOKEN" "$GIT_COMMITTER_EMAIL"` ], { input: text, encoding: `utf8`, env: { PATH: process.env.PATH } } ).stdout.split( `\0` )
        expect( out.slice( 0, 2 ) ).toEqual( [ nasty, `ada@example.com` ] )
        expect( text ).not.toContain( `MISSING` )
        expect( text ).not.toContain( `bad-name` )
        expect( text ).not.toContain( `host@x` )
    } )

    it( `keeps git identity picks in the record`, () => {
        const groups = [ { keys: [ `GIT_AUTHOR_NAME`, `AWS_KEY` ] } ]
        expect( colleague_env_exclude( [ `GIT_COMMITTER_EMAIL` ], groups, ada() ) ).toEqual( [ `GIT_COMMITTER_EMAIL`, `GIT_AUTHOR_NAME`, `AWS_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` ] )
    } )

} )

describe( `colleague docker argv`, () => {

    const seccomp = fileURLToPath( new URL( `../src/docker/chrome-seccomp.json`, import.meta.url ) )
    const argv = ( agent, overrides = {} ) => build_docker_command_args( {
        agent, workspace: `/tmp/ws`, original_workspace: `/tmp/orig`, mode: { clone: true, env_exclude: [ `GH_TOKEN` ] },
        agent_args: [], creds_mounts: [], config: { isolate_dependencies: false }, modifiers: [],
        container_name: `c`, exit_sentinel: `s`, chrome_seccomp_profile_path: seccomp,
        gpu_probe: NO_GPU,
        ...overrides,
    } )
    const profile = { colleague: colleague_profile( ada() ), readonly_original: true }

    it( `mounts /original and ~/.agents read-only for a colleague`, () => {
        const args = argv( claude, profile )
        expect( args ).toContain( `/tmp/orig:/original:ro` )
        expect( args ).not.toContain( `/tmp/orig:/original` )
        if( args.some( arg => arg.endsWith( `:/home/node/.agents` ) || arg.endsWith( `:/home/node/.agents:ro` ) ) ) {
            expect( args ).toContain( `${ AGENTS_DIR }:/home/node/.agents:ro` )
        }
        // The admin keeps both writable
        expect( argv( claude ) ).toContain( `/tmp/orig:/original` )
    } )

    it( `commits as the colleague, never the host`, () => {
        const saved = process.env.GIT_AUTHOR_NAME
        process.env.GIT_AUTHOR_NAME = `Host Person`
        try {
            const args = argv( claude, profile )
            expect( args ).toContain( `GIT_AUTHOR_NAME=Ada L` )
            expect( args ).toContain( `GIT_COMMITTER_EMAIL=ada@example.com` )
            expect( args.join( ` ` ) ).not.toContain( `Host Person` )
            expect( argv( claude ) ).toContain( `GIT_AUTHOR_NAME=Host Person` )
        } finally {
            if( saved === undefined ) delete process.env.GIT_AUTHOR_NAME
            else process.env.GIT_AUTHOR_NAME = saved
        }
    } )

    it( `passes the rc exclusion list and no GitHub token`, () => {
        const args = argv( codex, { ...profile, mode: { clone: true, env_exclude: [ `AWS_KEY`, `GH_TOKEN` ] } } )
        expect( args ).toContain( `BABYSIT_RC_EXCLUDE=AWS_KEY,GH_TOKEN` )
        expect( args.join( ` ` ) ).not.toMatch( /GH_TOKEN=|GH_ENTERPRISE_TOKEN=/ )
        // Her own git identity is never unset after the rc, even when the record excludes the host's
        const picked = argv( codex, { ...profile, mode: { clone: true, env_exclude: [ `AWS_KEY`, `GIT_AUTHOR_NAME` ] } } )
        expect( picked ).toContain( `BABYSIT_RC_EXCLUDE=AWS_KEY` )
        expect( picked ).toContain( `GIT_AUTHOR_NAME=Ada L` )
        // The admin's exclusion list is passed as is
        expect( argv( codex, { mode: { clone: true, env_exclude: [ `AWS_KEY`, `GIT_AUTHOR_NAME` ] } } ) ).toContain( `BABYSIT_RC_EXCLUDE=AWS_KEY,GIT_AUTHOR_NAME` )
    } )

    it( `names every agent's state volumes by owner; the admin keeps today's names`, () => {
        expect( get_agent_state_mounts( claude, `/tmp/ws` ).map( mount => mount.source ) ).toEqual( [ `babysit-claude-projects`, `babysit-claude-plans`, `babysit-claude-todos` ] )
        expect( get_agent_state_mounts( claude, `/tmp/ws`, {}, `admin` ).map( mount => mount.source ) ).toEqual( [ `babysit-claude-projects`, `babysit-claude-plans`, `babysit-claude-todos` ] )
        expect( get_agent_state_mounts( claude, `/tmp/ws`, {}, ADA ).map( mount => mount.source ) ).toEqual( [ `babysit-claude-projects-${ ADA }`, `babysit-claude-plans-${ ADA }`, `babysit-claude-todos-${ ADA }` ] )
        const admin_codex = state_volume( codex, undefined, { label: `sessions` }, `/tmp/ws` )
        expect( state_volume( codex, ADA, { label: `sessions` }, `/tmp/ws` ) ).toBe( `${ admin_codex }-${ ADA }` )
        expect( argv( claude, profile ) ).toContain( `babysit-claude-projects-${ ADA }:/home/node/.claude/projects` )
        expect( argv( claude ) ).toContain( `babysit-claude-projects:/home/node/.claude/projects` )
    } )

} )

describe( `colleague prompt`, () => {

    it( `drops "modify /original" and names their limits`, () => {
        const prompt = build_system_prompt( { clone: true, colleague: true } )
        expect( prompt ).toContain( clone_readonly )
        expect( prompt ).not.toContain( `Modify /original` )
        expect( prompt ).toContain( `~/.agents is read-only.` )
        expect( prompt ).toContain( `Babysit gives you no GitHub credentials. You can push only if the repo's own local .env files hold a GitHub token. Otherwise commit to your branch and mark it ready to merge.` )
        // Mudbox and sandbox colleagues still get the limits line
        expect( build_system_prompt( { mudbox: true, colleague: true } ) ).toContain( colleague )
        expect( build_system_prompt( { clone: true } ) ).toContain( clone )
        expect( build_system_prompt( { clone: true } ) ).not.toContain( colleague )
        // With the host env grant: the host's GitHub login, own branch only
        expect( build_system_prompt( { clone: true, colleague: true, colleague_github: true } ) ).toContain( colleague_github )
        expect( build_system_prompt( { clone: true, colleague: true, colleague_github: true } ) ).not.toContain( colleague )
    } )

    it( `appends the limits to a custom prompt`, () => {
        const prompt = ensure_clone_safety_prompt( `Do the thing.`, { clone: true, colleague: true } )
        expect( prompt ).toContain( clone_readonly )
        expect( prompt ).toContain( colleague )
    } )

} )

describe( `colleague Claude accounts`, () => {

    let dir
    beforeEach( () => {
        dir = mkdtempSync( join( tmpdir(), `babysit-colleague-accounts-` ) )
    } )
    afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

    it( `lists their own registry plus only the admin accounts they were granted`, async () => {
        const path = join( dir, `admin.json` )
        const user_path = join( dir, `ada.json` )
        save_account( `work`, `sk-ant-oat01-work`, { path } )
        save_account( `home`, `sk-ant-oat01-home`, { path } )
        save_account( `mine`, `sk-ant-oat01-mine`, { path: user_path } )
        const options = { path, user_path, rc_path: join( dir, `rc` ), host_env: { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-rc` }, env: {} }

        const names = grants => list_claude_accounts( { ...options, owner: ADA, find: () => ada( grants ) } ).map( account => account.name )
        expect( names( { logins: [] } ) ).toEqual( [ `mine` ] )
        expect( names( { logins: [ `default`, `work` ] } ) ).toEqual( [ `mine`, `default`, `work` ] )
        // Disabled: still hers, so the admin can restart her threads; a deleted colleague has none
        expect( list_claude_accounts( { ...options, owner: ADA, find: () => ( { ...ada(), disabled: true } ) } ).map( account => account.name ) ).toEqual( [ `mine` ] )
        expect( list_claude_accounts( { ...options, owner: ADA, find: () => null } ) ).toEqual( [] )
        // The admin sees everything, as before
        expect( list_claude_accounts( { ...options, env: options.host_env } ).map( account => account.name ) ).toEqual( [ `default`, `work`, `home` ] )

        // A launch may not ask for an account outside the grant
        const list = ( { owner } ) => list_claude_accounts( { ...options, owner, find: () => ada( { logins: [ `work` ] } ) } )
        await expect( resolve_claude_login( { requested: `home`, owner: ADA, env: {} }, { list, route: () => null } ) ).rejects.toThrow( `Unknown Claude account` )
        const picked = await resolve_claude_login( { requested: `work`, owner: ADA, env: {} }, { list, route: () => null } )
        expect( picked.account.name ).toBe( `work` )
    } )

    it( `keeps a colleague's registry under their own folder`, () => {
        expect( accounts_path_for( `admin` ) ).toMatch( /claude-accounts\.json$/ )
        expect( accounts_path_for( ADA ) ).toContain( join( `users`, ADA, `claude-accounts.json` ) )
    } )

} )

describe( `babysit web user`, () => {

    let dir, store, roots, repo
    beforeEach( () => {
        dir = realpathSync( mkdtempSync( join( tmpdir(), `babysit-web-user-` ) ) )
        store = { path: join( dir, `users.json` ), lock_dir: join( dir, `locks` ) }
        roots = join( dir, `dev` )
        repo = join( roots, `site` )
        mkdirSync( repo, { recursive: true } )
        mkdirSync( join( dir, `.agents` ) )
    } )
    afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

    const choices = () => ( { roots: [ roots ], guarded: [ join( dir, `.babysit` ), join( dir, `.agents` ) ], mounts: [ `share` ], logins: [ `default`, `work`, `codex` ], rc_names: [ `NPM_TOKEN` ], home: dir } )
    const run = async ( argv, seams = {} ) => {
        const lines = []
        const code = await cmd_web_user( parse_args( [ `web`, `user`, ...argv ] ), {
            print: line => lines.push( line ), store, choices, nested: false, initialized: () => true, origin: () => `https://babysit.example`, interactive: false, now: () => Date.parse( `2026-12-20T00:00:00Z` ),
            stop_work: async () => ( { running: 0, frozen: 0 } ), ...seams,
        } )
        return { code, lines, out: lines.join( `\n` ) }
    }

    it( `parses its own options and refuses unknown ones`, () => {
        const cmd = parse_args( [ `web`, `user`, `add`, `--name`, `Ada`, `--session-cap=2`, `--yes` ] )
        expect( cmd ).toMatchObject( { verb: `web`, web_verb: `user`, user_action: `add`, options: { name: `Ada`, session_cap: `2` }, flags: { yes: true } } )
        expect( parse_args( [ `web`, `user` ] ).user_action ).toBe( `list` )
        expect( () => parse_args( [ `web`, `user`, `add`, `--admin` ] ) ).toThrow( `Unknown web user option` )
        expect( () => parse_args( [ `web`, `user`, `edit` ] ) ).toThrow( `needs an ID or NAME` )
        expect( () => parse_args( [ `web`, `user`, `invite`, `Ada`, `--name`, `x` ] ) ).toThrow( `takes no options` )
        expect( parse_args( [ `web`, `user`, `add`, `--help` ] ).flags.help ).toBe( true )
    } )

    it( `adds a colleague from flags, prints a one-time invite, and stores only hashes`, async () => {
        const { code, out } = await run( [ `add`, `--name`, `Ada`, `--git-email`, `ada@example.com`, `--folders`, `${ repo }`, `--devices`, `adb`, `--ports`, `yes`, `--rc-names`, `NPM_TOKEN`, `--mounts`, `share:rw`, `--logins`, `default,codex`, `--session-cap`, `2`, `--yes` ] )
        expect( code ).toBe( 0 )
        const [ user ] = read_users( store )
        expect( user ).toMatchObject( { name: `Ada`, git_email: `ada@example.com`, token_sha256: null } )
        expect( user.grants ).toEqual( { folders: [ repo ], devices: [ `adb` ], ports: true, env: false, rc_names: [ `NPM_TOKEN` ], mounts: [ { name: `share`, writable: true } ], logins: [ `default`, `codex` ], session_cap: 2 } )
        const [ , invite ] = out.match( /https:\/\/babysit\.example\/invite#(\S+)/ )
        expect( user.invite_sha256 ).toMatch( /^[a-f0-9]{64}$/ )
        expect( JSON.stringify( read_users( store ) ) ).not.toContain( invite )
        expect( out ).toContain( `Session cap:  2` )
    } )

    it( `edits, re-invites, disables and lists`, async () => {
        await run( [ `add`, `--name`, `Ada`, `--yes` ] )
        expect( ( await run( [ `edit`, `ada`, `--folders`, repo, `--yes` ] ) ).code ).toBe( 0 )
        expect( read_users( store )[0].grants.folders ).toEqual( [ repo ] )
        expect( read_users( store )[0].name ).toBe( `Ada` )

        // A re-invite also revokes the sign-in key she holds
        write_users( list => list.map( user => ( { ...user, token_sha256: `f`.repeat( 64 ) } ) ), store )
        const before = read_users( store )[0].invite_sha256
        expect( ( await run( [ `invite`, `Ada` ] ) ).out ).toContain( `/invite#` )
        expect( read_users( store )[0].invite_sha256 ).not.toBe( before )
        expect( read_users( store )[0].token_sha256 ).toBeNull()

        await run( [ `disable`, `Ada` ] )
        expect( read_users( store )[0].disabled ).toBe( true )
        await expect( run( [ `invite`, `Ada` ] ) ).rejects.toThrow( `disabled` )
        expect( ( await run( [ `list` ] ) ).out ).toContain( `disabled` )
        await run( [ `enable`, `Ada` ] )
        expect( ( await run( [ `list` ] ) ).out ).toContain( `invited` )
    } )

    it( `disable stops their running work like the web console: queues, wakes, freezes`, async () => {
        await run( [ `add`, `--name`, `Ada`, `--yes` ] )
        const [ { id } ] = read_users( store )
        const asked = []
        const frozen = []
        const stop_work = target => stop_colleague_work( target, {
            effects: async who => asked.push( who ) && [ { babysit_id: `ada-1` }, { babysit_id: `ada-starting` } ],
            // The second has no container yet: freeze fails, the disable still goes through
            freeze: async ( { session_ids: [ babysit_id ] } ) => {
                if( babysit_id === `ada-starting` ) throw new Error( `no container` )
                frozen.push( babysit_id )
                return 0
            },
        } )
        const { code, out } = await run( [ `disable`, `Ada` ], { stop_work } )
        expect( code ).toBe( 0 )
        expect( asked ).toEqual( [ id ] )
        expect( frozen ).toEqual( [ `ada-1` ] )
        expect( out ).toContain( `queues paused` )
        expect( out ).toContain( `Froze 1 of 2 running sessions` )
        expect( read_users( store )[0].disabled ).toBe( true )
    } )

    it( `validates folders, options and names`, async () => {
        const known = choices()
        expect( validate_folder( repo, known ) ).toBe( repo )
        expect( () => validate_folder( join( dir, `missing` ), known ) ).toThrow( `does not exist` )
        expect( () => validate_folder( `dev/site`, known ) ).toThrow( `absolute` )
        expect( validate_folder( `~/dev/site`, known ) ).toBe( repo )

        // Whether it may be granted is the web console's own check (grant_problem)
        const empty = { name: ``, git_name: ``, git_email: ``, grants: normalize_grants() }
        expect( () => apply_options( { name: `A`, folders: dir }, empty, known ) ).toThrow( `outside the web roots` )
        // Overlaps with Babysit's own paths or ~/.agents are refused either way round
        expect( () => apply_options( { name: `A`, folders: repo }, empty, { ...known, guarded: [ join( repo, `.agents` ) ] } ) ).toThrow( `overlaps` )
        expect( () => apply_options( { name: `A`, folders: repo }, empty, { ...known, guarded: [ roots ] } ) ).toThrow( `overlaps` )
        expect( () => apply_options( { name: `A`, logins: `claude` }, empty, known ) ).toThrow( `not a login` )

        expect( () => apply_options( {}, empty, known ) ).toThrow( `needs a name` )
        expect( () => apply_options( { name: `A`, devices: `usb` }, empty, known ) ).toThrow( `Unknown device` )
        expect( () => apply_options( { name: `A`, ports: `maybe` }, empty, known ) ).toThrow( `yes or no` )
        expect( () => apply_options( { name: `A`, mounts: `other` }, empty, known ) ).toThrow( `Unknown mount` )
        expect( () => apply_options( { name: `A`, logins: `home` }, empty, known ) ).toThrow( `Unknown login` )
        expect( () => apply_options( { name: `A`, session_cap: `-1` }, empty, known ) ).toThrow( `whole number` )
        expect( () => apply_options( { name: `A`, rc_names: `NOT-A-NAME` }, empty, known ) ).toThrow( `variable name` )
        expect( () => apply_options( { name: `A`, git_email: `nope` }, empty, known ) ).toThrow( `email` )

        await run( [ `add`, `--name`, `Ada`, `--yes` ] )
        await expect( run( [ `add`, `--name`, `ada`, `--yes` ] ) ).rejects.toThrow( `already named` )
    } )

    it( `asks every option on one form, then confirms`, async () => {
        const seen = []
        const form = async ( { fields } ) => {
            seen.push( ...fields.map( field => field.key ) )
            return { name: `Ada`, git_name: ``, git_email: ``, folders: repo, devices: ``, ports: `no`, env: `no`, rc_names: ``, mounts: ``, logins: `work`, session_cap: `4` }
        }
        const refused = await run( [ `add` ], { interactive: true, form, confirm: async () => false } )
        expect( refused.code ).toBe( 1 )
        expect( read_users( store ) ).toEqual( [] )
        expect( seen ).toEqual( [ `name`, `git_name`, `git_email`, `folders`, `devices`, `ports`, `env`, `rc_names`, `mounts`, `logins`, `session_cap` ] )

        const saved = await run( [ `add` ], { interactive: true, form, confirm: async () => true } )
        expect( saved.code ).toBe( 0 )
        expect( read_users( store )[0].grants.logins ).toEqual( [ `work` ] )
    } )

    it( `refuses to change users inside a session or before babysit web init`, async () => {
        await expect( run( [ `add`, `--name`, `Ada`, `--yes` ], { nested: true } ) ).rejects.toThrow( `host only` )
        await expect( run( [ `add`, `--name`, `Ada`, `--yes` ], { initialized: () => false } ) ).rejects.toThrow( `babysit web init` )
        expect( ( await run( [ `list` ], { nested: true } ) ).code ).toBe( 0 )
    } )

} )
