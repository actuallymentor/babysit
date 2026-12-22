/*
 * Drives resolve_launch + prepare_container for a colleague in a private
 * HOME/BABYSIT_HOME (tests/multi_user_launch.test.js spawns it). Docker seams
 * record instead of running; one JSON report goes to stdout. Every scenario
 * has the AA key set in Babysit Web (and granted in the rc too).
 *
 *   argv[2]: scenario — `fresh`, `ungranted`, `revoked_restart`, `admin`,
 *            `ready_resume` (admin resumes a disabled Ada's ready thread), `disabled_resume` (Ada herself),
 *            `host_env` (Ada holds the host env grant: the host's GitHub login reaches her),
 *            `git_excluded` (Ada unpicks her granted GIT_AUTHOR_NAME), `isolated` (--ignore-host-agents-md)
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.HOME
const scenario = process.argv[2]
const repo = join( home, `dev`, `site` )
const COLLEAGUE = `u_0000000000aa`

mkdirSync( repo, { recursive: true } )
execFileSync( `git`, [ `init`, `-q`, `-b`, `main` ], { cwd: repo } )
writeFileSync( join( repo, `README.md` ), `hi\n` )
execFileSync( `git`, [ `-c`, `user.name=t`, `-c`, `user.email=t@x`, `add`, `.` ], { cwd: repo } )
execFileSync( `git`, [ `-c`, `user.name=t`, `-c`, `user.email=t@x`, `commit`, `-qm`, `init` ], { cwd: repo } )
writeFileSync( join( home, `.babysitrc.yaml` ), `web:\n  roots:\n    - ${ join( home, `dev` ) }\n` )
// Shell lines a line filter could let through (none may reach a colleague), and an rc git identity (granted below, so it does)
writeFileSync( join( home, `.babysitrc` ), [
    `# Secrets`, `export NPM_TOKEN=n`, `export GH_TOKEN=gh-host`, `export OTHER_SECRET=o`, `export GIT_AUTHOR_NAME=Host`, `export ARTIFICIAL_ANALYSIS_API_KEY=aa-rc`,
    `echo host-only-line`, `alias ll='ls -l'`, `[ -n "$X" ] && export LEAK=1`, ``,
].join( `\n` ) )
// The rc as the host already evaluated it (the test spawns with BABYSIT_RC_LOADED=1), with
// the AA key the admin set in Babysit Web applied over it at boot
Object.assign( process.env, { NPM_TOKEN: `n'pm $HOME`, GH_TOKEN: `gh-host`, OTHER_SECRET: `o`, GIT_AUTHOR_NAME: `Host`, ARTIFICIAL_ANALYSIS_API_KEY: `aa-web` } )
// The host's own Codex preferences: only the admin's sessions may see them
mkdirSync( join( home, `.codex` ), { recursive: true } )
writeFileSync( join( home, `.codex`, `config.toml` ), `model = "host-marker"\n` )
process.env.CODEX_HOME = join( home, `.codex` )

mkdirSync( join( home, `.babysit` ), { recursive: true } )
writeFileSync( join( home, `.babysit`, `settings.json` ), JSON.stringify( { protocol: 1, values: { ARTIFICIAL_ANALYSIS_API_KEY: `aa-web` } } ) )

const { users_path, write_users } = await import( '../../src/users/store.js' )
const { dirname } = await import( 'node:path' )
mkdirSync( dirname( users_path() ), { recursive: true, mode: 0o700 } )
const { save_session, load_session } = await import( '../../src/sessions/store.js' )
const { LAUNCH_SEAMS, resolve_launch, prepare_container } = await import( '../../src/cli/start.js' )
const { get_agent } = await import( '../../src/agents/index.js' )
const { build_docker_launch_plan } = await import( '../../src/docker/launch.js' )
const { readFileSync } = await import( 'node:fs' )

write_users( () => [ {
    id: COLLEAGUE, name: `Ada`, disabled: scenario.endsWith( `_resume` ), git_name: `Ada L`, git_email: `ada@example.com`,
    // GH_TOKEN named in the rc grant still needs the host env grant
    grants: { folders: [ repo ], rc_names: [ `NPM_TOKEN`, `GIT_AUTHOR_NAME`, `GH_TOKEN`, `ARTIFICIAL_ANALYSIS_API_KEY` ], env: scenario === `host_env`, logins: [], session_cap: 2 },
} ] )

const docker_calls = []
const docker = name => ( ...args ) => {
    docker_calls.push( name )
    if( name === `docker_daemon` ) return { available: true, id: null }
    if( name === `docker_identity` ) return { docker_id: null }
    if( name === `prepare_docker_launch` ) return { container_id: `cid`, deferred: true, options: args[0] }
    return null
}
const seams = {
    ...LAUNCH_SEAMS,
    dependencies: () => true,
    docker_socket: docker( `docker_socket` ),
    docker_daemon: docker( `docker_daemon` ),
    watchtower: async () => docker_calls.push( `watchtower` ),
    image_facts: docker( `image_facts` ),
    docker_identity: async () => docker( `docker_identity` )(),
    prepare_docker_launch: async options => docker( `prepare_docker_launch` )( options ),
    container_image: async () => null,
    record_progress: () => {},
    update_session: () => {},
    write_loop_deadline: () => true,
}

const base_flags = { yolo: true, ports: [], env_exclude: null, mounts: null }
const report = { docker_calls }

process.chdir( repo )

try {

    // The web op hands the launch its user explicitly (cmd.web_user); the admin's has none
    let cmd = { verb: `start`, agent: `codex`, flags: { ...base_flags }, passthrough: [], batch: true, ...scenario !== `admin` && { web_user: COLLEAGUE } }
    if( scenario === `ungranted` ) cmd.flags.adb = true
    if( scenario === `git_excluded` ) cmd.flags.env_exclude = [ `GIT_AUTHOR_NAME` ]
    if( scenario === `isolated` ) cmd.flags.ignore_host_agents_md = true
    if( scenario === `revoked_restart` ) {
        // A record from when Ada still held adb: the restart replays the stored switch
        const stored = {
            babysit_id: `20261220-120000-aaaaaaaaaaaa`, agent: `codex`, owner: COLLEAGUE, pwd: repo, original_pwd: repo,
            workspace: repo, modifiers: [ `adb` ], expected_open: true, tmux_session: `babysit-test-none`, workspace_kind: `repo`,
        }
        save_session( stored )
        // An admin-run restart (no web user) must still keep Ada as the owner
        delete cmd.web_user
        cmd = { ...cmd, verb: `resume`, stored_session: stored, metadata_resolved: true, container_reconciled: true, flags: { ...base_flags, adb: true } }
    }

    if( scenario.endsWith( `_resume` ) ) {
        // Ada's thread, marked ready to merge, resumed after the admin disabled her
        const stored = {
            babysit_id: `20261220-120000-bbbbbbbbbbbb`, agent: `codex`, owner: COLLEAGUE, pwd: repo, original_pwd: repo,
            workspace: repo, modifiers: [ `mudbox` ], expected_open: false, tmux_session: `babysit-test-none`, workspace_kind: `repo`, ready_to_merge: true,
        }
        save_session( stored )
        // The admin's CLI resume names no web user; Ada's own web op does
        if( scenario === `ready_resume` ) delete cmd.web_user
        cmd = { ...cmd, verb: `resume`, stored_session: stored, metadata_resolved: true, container_reconciled: true, flags: { ...base_flags, mudbox: true } }
    }

    const launch = await resolve_launch( cmd, seams )
    report.record = load_session( launch.babysit_id )
    report.mode = { clone: launch.mode.clone, colleague: launch.mode.colleague, env_exclude: launch.mode.env_exclude }

    launch.credentials = { mounts: [], sync: null }
    launch.agent = get_agent( `codex` )
    await prepare_container( launch, seams )
    const { options } = launch.prepared_launch
    report.docker = {
        colleague: options.colleague || null,
        readonly_original: options.readonly_original || false,
        creds_mounts: options.creds_mounts.map( mount => mount.key || mount.target || mount.type ),
        include_babysit_rc: options.include_babysit_rc,
    }
    const rc = options.creds_mounts.find( mount => mount.target === `/home/node/.babysitrc` )
    report.rc = rc ? readFileSync( rc.source, `utf8` ) : null
    const settings = options.creds_mounts.find( mount => mount.target === `/tmp/.babysit-settings.env` )
    report.settings = settings ? readFileSync( settings.source, `utf8` ) : null
    report.prompt = launch.initial_prompt

    // The generated Codex home: host config.toml merged for the admin only
    const plan = build_docker_launch_plan( { ...options, agent: launch.agent } )
    const codex_home = plan.extra_mounts.find( mount => ( mount.container || mount.target ) === `/home/node/.codex` )
    report.codex_config = readFileSync( join( codex_home.host || codex_home.source, `config.toml` ), `utf8` )
    launch.transaction.release_clone_lock?.()

} catch ( error ) {
    report.error = error.message
}

console.log( JSON.stringify( report ) )
