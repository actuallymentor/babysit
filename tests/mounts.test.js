import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

import { MAX_MOUNTS, MOUNT_NAME, add_mount, agent_writable_roots, grant_id, mount_problem, remote_daemon, normalise_mount_names, protected_paths, code_root, read_mounts, remove_mount, requested_mounts, resolve_mounts, source_problem, target_problem } from '../src/mounts/store.js'
import { MAX_MOUNTS as PROTOCOL_MAX_MOUNTS, MOUNT_NAME as PROTOCOL_MOUNT_NAME } from '../src/web_bridge/protocol.js'
import { cmd_mounts } from '../src/cli/mounts.js'
import { parse_args } from '../src/cli/parse.js'
import { host_conflicts } from '../src/modes/host.js'
import { build_docker_command_args } from '../src/docker/run.js'
import { codex } from '../src/agents/codex.js'
import { launch_argv } from '../src/web_host/op.js'
import { PROTOCOL, validate_host_request } from '../src/web_bridge/protocol.js'
import { message_refusal, privilege_of } from '../src/threads/privilege.js'

let root, home, babysit_dir, config, share, store

beforeEach( () => {
    root = mkdtempSync( join( tmpdir(), `babysit-mounts-` ) )
    home = join( root, `home` )
    babysit_dir = join( home, `.babysit` )
    config = join( home, `.babysitrc.yaml` )
    share = join( root, `share` )
    mkdirSync( babysit_dir, { recursive: true } )
    mkdirSync( share )
    store = { path: config, home, babysit_dir, cwd: root, writable_roots: () => [], sockets: [] }
} )

afterEach( () => rmSync( root, { recursive: true, force: true } ) )

describe( `named host mounts: definitions`, () => {

    it( `adds, lists and removes, keeping other keys and comments`, () => {
        writeFileSync( config, `# mine\nweb:\n  roots: [ ~/dev ]\n` )
        expect( add_mount( { name: `nas`, source: share, readonly: true }, store ) ).toMatchObject( { name: `nas`, source: share, target: `/mnt/nas`, readonly: true } )
        writeFileSync( join( root, `other` ), `` )
        mkdirSync( join( root, `media` ) )
        expect( add_mount( { name: `media`, source: join( root, `media` ), target: `/srv/media` }, store ).target ).toBe( `/srv/media` )

        const text = readFileSync( config, `utf8` )
        expect( text ).toContain( `# mine` )
        expect( text ).toContain( `roots` )
        expect( read_mounts( store ).mounts.map( mount => mount.name ) ).toEqual( [ `nas`, `media` ] )

        expect( remove_mount( `nas`, store ) ).toBe( true )
        expect( remove_mount( `nas`, store ) ).toBe( false )
        expect( read_mounts( store ).mounts.map( mount => mount.name ) ).toEqual( [ `media` ] )
    } )

    it( `refuses sources holding Babysit state, the config or the docker socket`, () => {
        expect( () => add_mount( { name: `home`, source: home }, store ) ).toThrow( /control files/ )
        expect( () => add_mount( { name: `state`, source: babysit_dir }, store ) ).toThrow( /inside/ )
        expect( source_problem( `/` ) ).toMatch( /cannot be \// )
        expect( source_problem( `/var/run` ) ).toMatch( /Docker socket/ )
        // Rootless Docker's socket, and the host-sourced ~/.babysitrc, are guarded too
        if( process.getuid ) expect( source_problem( `/run/user/${ process.getuid() }`, { home } ) ).toMatch( /Docker socket/ )
        mkdirSync( join( root, `dots` ) )
        symlinkSync( join( root, `dots`, `babysitrc` ), join( home, `.babysitrc` ) )
        expect( source_problem( join( root, `dots` ), { home, babysit_dir, config_path: config } ) ).toMatch( /control files/ )
        expect( source_problem( `/mnt/a"b` ) ).toMatch( /quotes/ )
        expect( source_problem( `relative/path` ) ).toMatch( /absolute/ )
        expect( source_problem( `/mnt/a,b` ) ).toMatch( /commas/ )
    } )

    it( `checks a symlinked source where it lands`, () => {
        const link = join( root, `sneaky` )
        symlinkSync( home, link )
        expect( () => add_mount( { name: `sneaky`, source: link }, store ) ).toThrow( /control files/ )
    } )

    it( `keeps targets out of system and Babysit paths and apart from each other`, () => {
        expect( target_problem( `/mnt/nas` ) ).toBe( null )
        expect( target_problem( `/data` ) ).toBe( null )
        for( const bad of [ `/`, `/workspace`, `/workspace/x`, `/home/node/x`, `/etc`, `/usr/local`, `/transcripts` ] ) expect( target_problem( bad ) ).toBeTruthy()
        expect( target_problem( `/mnt/../etc` ) ).toMatch( /plain path/ )
        expect( target_problem( `mnt/x` ) ).toMatch( /absolute/ )

        add_mount( { name: `nas`, source: share }, store )
        mkdirSync( join( share, `sub` ) )
        expect( () => add_mount( { name: `sub`, source: join( share, `sub` ), target: `/mnt/nas/sub` }, store ) ).toThrow( /target .* overlaps/ )
        // Nested sources: a writable outer mount could swap the inner one for a symlink
        expect( () => add_mount( { name: `sub`, source: join( share, `sub` ), target: `/mnt/sub` }, store ) ).toThrow( /source .* overlaps/ )
    } )

    it( `refuses files the parser doubts and the seventeenth mount`, () => {
        writeFileSync( config, `mounts:\n  nas: { source: ${ share }, readonly: true }\n  nas: ${ share }\n` )
        expect( read_mounts( store ) ).toMatchObject( { mounts: [] } )
        expect( read_mounts( store ).problems[0] ).toMatch( /unique|duplicate/i )
        expect( () => add_mount( { name: `x`, source: share }, store ) ).toThrow( /unique|duplicate/i )

        writeFileSync( config, `` )
        for( let index = 0; index < 16; index++ ) {
            mkdirSync( join( root, `m${ index }` ) )
            add_mount( { name: `m${ index }`, source: join( root, `m${ index }` ) }, store )
        }
        expect( () => add_mount( { name: `last`, source: share }, store ) ).toThrow( /at most 16/ )
    } )

    it( `skips broken hand-written entries with a problem line`, () => {
        writeFileSync( config, `mounts:\n  ok: ${ share }\n  Bad: ${ share }\n  sys: { source: ${ share }, target: /etc/x }\n  odd: { source: ${ share }, colour: red }\n  twin: { source: ${ root }/x, target: /mnt/ok }\n` )
        const { mounts, problems } = read_mounts( store )
        expect( mounts ).toEqual( [ { name: `ok`, source: share, target: `/mnt/ok`, readonly: false, mountpoint: null } ] )
        expect( problems ).toHaveLength( 4 )
    } )

} )

describe( `named host mounts: protected paths`, () => {

    // 2.61.0 compiled binaries resolved their code root to / and refused every source
    it( `a compiled binary has no code root; a source checkout has its repo root`, () => {
        expect( code_root( `file:///$bunfs/root/babysit-linux-x64` ) ).toBeNull()
        expect( code_root( `file:///$bunfs/root/src/mounts/store.js` ) ).toBeNull()
        expect( code_root( `file:///opt/babysit/src/mounts/store.js` ) ).toBe( `/opt/babysit` )
        expect( code_root( `file:///$bunfs-dev/babysit/src/mounts/store.js` ) ).toBe( `/$bunfs-dev/babysit` )
        expect( code_root( `file:///src/store.js` ) ).toBeNull()
    } )

    it( `protects the source checkout, and the binary itself rather than its folder`, () => {
        const paths = protected_paths()
        expect( paths ).toContain( process.execPath )
        expect( paths ).not.toContain( dirname( process.execPath ) )
        expect( paths ).toContain( fileURLToPath( new URL( `../`, import.meta.url ) ).replace( /\/$/, `` ) )
    } )

    // What a compiled binary sees: no code root, the binary somewhere on disk
    it( `a compiled binary in / or in a shared folder never refuses its siblings`, () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-bin-` ) )
        try {
            mkdirSync( join( root, `bin` ) )
            mkdirSync( join( root, `share` ) )
            mkdirSync( join( root, `real` ) )
            writeFileSync( join( root, `real`, `babysit` ), `` )
            symlinkSync( join( root, `real`, `babysit` ), join( root, `bin`, `babysit` ) )

            const compiled = { code: null, exec_path: join( root, `bin`, `babysit` ) }
            const paths = protected_paths( compiled )
            expect( paths ).not.toContain( `/` )
            expect( protected_paths( { code: null, exec_path: `/babysit` } ) ).not.toContain( `/` )

            // Siblings are fine; folders holding the binary, as run or as linked, are not
            expect( source_problem( join( root, `share` ), compiled ) ).toBeNull()
            expect( source_problem( join( root, `bin` ), compiled ) ).toMatch( /control files/ )
            expect( source_problem( join( root, `real` ), compiled ) ).toMatch( /control files/ )
            expect( source_problem( root, compiled ) ).toMatch( /control files/ )
        } finally {
            rmSync( root, { recursive: true, force: true } )
        }
    } )

    it( `accepts an ordinary folder outside the protected ones`, () => {
        const folder = mkdtempSync( join( tmpdir(), `babysit-plain-` ) )
        try {
            expect( source_problem( folder ) ).toBeNull()
            expect( source_problem( `/` ) ).toMatch( /cannot be \// )
        } finally {
            rmSync( folder, { recursive: true, force: true } )
        }
    } )

} )

describe( `named host mounts: launches`, () => {

    const read = () => read_mounts( store )
    const protect = () => ( { home, babysit_dir, config_path: config, sockets: [] } )
    const isolated = { writable_roots: () => [] }

    it( `parses --mounts; empty means none and absent means inherit`, () => {
        expect( parse_args( [ `claude`, `--mounts`, `nas,media` ] ).flags.mounts ).toEqual( [ `nas`, `media` ] )
        expect( parse_args( [ `claude`, `--mounts=` ] ).flags.mounts ).toEqual( [] )
        expect( parse_args( [ `claude` ] ).flags.mounts ).toBe( null )
        expect( () => normalise_mount_names( `../etc` ) ).toThrow( /mount names/ )
    } )

    it( `inherits from the resumed or forked session unless the flag says otherwise`, () => {
        const defined = names => () => ( { mounts: names.map( name => ( { name } ) ), problems: [] } )
        const all = defined( [ `a`, `b`, `c`, `nas` ] )
        expect( requested_mounts( { mounts: [ `a` ] }, { stored: { mounts: [ `b` ] }, read: all } ) ).toEqual( { names: [ `a` ], explicit: true } )
        expect( requested_mounts( { mounts: null }, { stored: { mounts: [ `b` ] }, read: all } ) ).toEqual( { names: [ `b` ], explicit: false } )
        expect( requested_mounts( {}, { fork: { mounts_wanted: [ `c`, `c` ] }, read: all } ) ).toEqual( { names: [ `c` ], explicit: false } )
        expect( requested_mounts( {}, { read: all } ) ).toEqual( { names: [], explicit: false } )
        // What the session asked for, not only what it got: a share down at one start returns at the next
        expect( requested_mounts( {}, { stored: { mounts: [], mounts_wanted: [ `nas` ] }, read: all } ) ).toEqual( { names: [ `nas` ], explicit: false } )
        // A removed mount is forgotten; a config with problems forgets nothing
        expect( requested_mounts( {}, { stored: { mounts_wanted: [ `nas`, `gone` ] }, read: all } ).names ).toEqual( [ `nas` ] )
        expect( requested_mounts( {}, { stored: { mounts_wanted: [ `gone` ] }, read: () => ( { mounts: [], problems: [ `bad yaml` ] } ) } ).names ).toEqual( [ `gone` ] )
    } )

    it( `refuses an unknown or missing pick, drops an inherited one with a warning`, () => {
        add_mount( { name: `nas`, source: share }, store )
        expect( resolve_mounts( [ `nas` ], { read, protect: protect(), ...isolated } ) ).toEqual( [ { name: `nas`, source: share, target: `/mnt/nas`, readonly: false, grant: grant_id( share ) } ] )
        expect( () => resolve_mounts( [ `nope` ], { read, protect: protect(), ...isolated } ) ).toThrow( /Mount nope: no such mount/ )

        rmSync( share, { recursive: true } )
        expect( () => resolve_mounts( [ `nas` ], { read, protect: protect(), ...isolated } ) ).toThrow( /does not exist/ )
        const warnings = []
        expect( resolve_mounts( [ `nas` ], { read, protect: protect(), ...isolated, explicit: false, warn: line => warnings.push( line ) } ) ).toEqual( [] )
        expect( warnings[0] ).toMatch( /starting without it/ )
    } )

    it( `refuses a source re-pointed since add, an unmounted share, nested launches and exposed workspaces`, () => {
        add_mount( { name: `nas`, source: share }, store )
        const options = { read, protect: protect(), ...isolated }

        // Swap the folder for a symlink to somewhere else
        mkdirSync( join( root, `secret` ) )
        rmSync( share, { recursive: true } )
        symlinkSync( join( root, `secret` ), share )
        expect( () => resolve_mounts( [ `nas` ], options ) ).toThrow( /now points to/ )

        // A recorded mountpoint that is no longer a mount: the local folder underneath is never bound
        rmSync( share )
        mkdirSync( share )
        writeFileSync( config, `mounts:\n  nas: { source: ${ share }, mountpoint: ${ share } }\n` )
        expect( () => resolve_mounts( [ `nas` ], options ) ).toThrow( /not mounted/ )

        writeFileSync( config, `mounts:\n  nas: ${ share }\n` )
        expect( () => resolve_mounts( [ `nas` ], { ...options, nested: true } ) ).toThrow( /host launches only/ )
        expect( () => resolve_mounts( [ `nas` ], { ...options, workspaces: [ home ] } ) ).toThrow( /holds Babysit's config/ )
        expect( resolve_mounts( [ `nas` ], { ...options, workspaces: [ root + `/elsewhere` ] } ) ).toHaveLength( 1 )

        // A source inside a folder sessions can write could be swapped before Docker binds it
        expect( () => resolve_mounts( [ `nas` ], { ...options, writable_roots: () => [ root ] } ) ).toThrow( /which sessions can write/ )
        expect( resolve_mounts( [ `nas` ], { ...options, writable_roots: () => [ share ] } ) ).toHaveLength( 1 )
        expect( () => add_mount( { name: `nas`, source: share }, { ...store, writable_roots: () => [ root ] } ) ).toThrow( /which sessions can write/ )

        // A hand-written trailing slash is the same folder
        writeFileSync( config, `mounts:\n  nas: ${ share }/\n` )
        expect( resolve_mounts( [ `nas` ], options )[0].source ).toBe( share )
    } )

    it( `refuses what a launch would: blank sources, the launch's own workspace, Babysit state, remote daemons`, () => {
        expect( () => add_mount( { name: `x`, source: `  ` }, store ) ).toThrow( /Give the host folder/ )

        add_mount( { name: `nas`, source: share }, store )
        const options = { read, protect: protect(), ...isolated }
        // The launch's own workspace counts as writable before its record exists
        mkdirSync( join( root, `proj`, `data` ), { recursive: true } )
        add_mount( { name: `data`, source: join( root, `proj`, `data` ) }, store )
        expect( () => resolve_mounts( [ `data` ], { ...options, workspaces: [ join( root, `proj` ) ] } ) ).toThrow( /which sessions can write/ )
        // A workspace inside Babysit's state (not a clone) gets none
        mkdirSync( join( babysit_dir, `sessions` ), { recursive: true } )
        expect( () => resolve_mounts( [ `nas` ], { ...options, workspaces: [ join( babysit_dir, `sessions` ) ] } ) ).toThrow( /config or state/ )

        const answer = host => () => ( { status: 0, stdout: `${ host }\n` } )
        expect( remote_daemon( { env: { DOCKER_HOST: `SSH://box` } } ) ).toMatch( /SSH:\/\/box/ )
        expect( remote_daemon( { env: { DOCKER_HOST: `unix:///var/run/docker.sock` } } ) ).toBe( null )
        expect( remote_daemon( { env: {}, spawn_sync: answer( `ssh://prod` ) } ) ).toMatch( /context points to ssh:\/\/prod/ )
        expect( remote_daemon( { env: {}, spawn_sync: answer( `unix:///run/user/1/docker.sock` ) } ) ).toBe( null )
        expect( mount_problem( { source: share }, { remote: `x` } ) ).toMatch( /local Docker daemon/ )
    } )

    it( `counts sessions' writable workspaces and writable named mounts, not sandboxes`, () => {
        const sessions = () => [
            { original_pwd: join( root, `ws` ), modifiers: [] },
            { original_pwd: join( root, `sandboxed` ), modifiers: [ `sandbox` ] },
            { original_pwd: join( root, `other` ), modifiers: [ `mudbox` ], mount_grants: [ { id: `a`, readonly: false, source: join( root, `old` ) }, { id: `b`, readonly: true, source: join( root, `ro` ) } ] },
        ]
        const roots = agent_writable_roots( { sessions } )
        expect( roots ).toContain( join( root, `ws` ) )
        expect( roots ).toContain( join( root, `old` ) )
        expect( roots ).not.toContain( join( root, `sandboxed` ) )
        expect( roots ).not.toContain( join( root, `other` ) )
        expect( roots ).not.toContain( join( root, `ro` ) )
    } )

    it( `grants change with the folder behind a path`, () => {
        const before = grant_id( share )
        // Another folder now answers at the same path (a different share mounted there)
        mkdirSync( join( root, `other` ) )
        renameSync( share, join( root, `old` ) )
        renameSync( join( root, `other` ), share )
        expect( grant_id( share ) ).not.toBe( before )
    } )

    it( `binds with --mount so a vanished source fails instead of being created`, () => {
        const args = build_docker_command_args( {
            agent: codex, workspace: `/tmp/empty`, mode: { yolo: true }, agent_args: [], creds_mounts: [],
            config: { isolate_dependencies: false }, extra_env: {}, modifiers: [ `yolo` ],
            chrome_seccomp_profile_path: fileURLToPath( new URL( `../src/docker/chrome-seccomp.json`, import.meta.url ) ),
            gpu_probe: { endpoint: `context:default`, exists: () => false, list: () => [], stat: () => {
                throw new Error( `ENOENT` ) 
            } },
            host_mounts: [ { name: `nas`, source: `/srv/nas`, target: `/mnt/nas`, readonly: true }, { name: `rw`, source: `/srv/rw`, target: `/data`, readonly: false } ],
        } )
        expect( args.join( ` ` ) ).toContain( `--mount type=bind,source=/srv/nas,target=/mnt/nas,readonly` )
        expect( args.join( ` ` ) ).toContain( `--mount type=bind,source=/srv/rw,target=/data ` )
    } )

    it( `host-runtime launches refuse them`, () => {
        expect( host_conflicts( { mounts: [ `nas` ] } ) ).toEqual( [ `--mounts` ] )
        expect( host_conflicts( { mounts: [] } ) ).toEqual( [] )
    } )

} )

describe( `named host mounts: web and threads`, () => {

    const launch = mounts => ( { protocol: PROTOCOL, request_id: `3b241101-e2bb-4255-8caf-4136c566a962`, kind: `launch`, repo_key: `r`, agent: `claude`, mounts } )

    it( `web launches pick names only, which reach the CLI`, () => {
        expect( () => validate_host_request( launch( [ `nas` ] ) ) ).not.toThrow()
        expect( () => validate_host_request( launch( [ `/etc` ] ) ) ).toThrow( /mounts/ )
        expect( () => validate_host_request( launch( [ `nas`, `nas` ] ) ) ).toThrow( /mounts/ )
        expect( () => validate_host_request( launch( `nas` ) ) ).toThrow( /mounts/ )
        expect( launch_argv( { agent: `claude`, mounts: [ `nas`, `media` ] } ) ).toContain( `--mounts=nas,media` )
        expect( launch_argv( { agent: `claude`, mounts: [] } ) ).toContain( `--mounts=` )
        expect( launch_argv( { agent: `claude` } ).some( arg => arg.startsWith( `--mounts` ) ) ).toBe( false )
    } )

    it( `a thread may only message one whose folders it also binds, as writable`, () => {
        const target = { modifiers: [], mounts: [ `nas` ], mount_grants: [ { id: `aaaa`, readonly: false } ] }
        expect( message_refusal( privilege_of( { modifiers: [] } ), target ) ).toBe( `mounts` )
        expect( message_refusal( privilege_of( { modifiers: [], mount_grants: [ { id: `aaaa`, readonly: false }, { id: `bbbb`, readonly: true } ] } ), target ) ).toBe( null )
        // Same name, another folder (redefined since) or only read access: refused
        expect( message_refusal( privilege_of( { modifiers: [], mounts: [ `nas` ], mount_grants: [ { id: `cccc`, readonly: false } ] } ), target ) ).toBe( `mounts` )
        expect( message_refusal( privilege_of( { modifiers: [], mount_grants: [ { id: `aaaa`, readonly: true } ] } ), target ) ).toBe( `mounts` )
        expect( message_refusal( privilege_of( { modifiers: [ `host` ], runtime: `host` } ), target ) ).toBe( null )
        // Pre-mount stamps carry no list: they hold none; an unclear target level reads as writable
        expect( message_refusal( { host: false }, target ) ).toBe( `mounts` )
        expect( message_refusal( privilege_of( { modifiers: [], mount_grants: [ { id: `aaaa`, readonly: true } ] } ), { modifiers: [], mount_grants: [ { id: `aaaa` } ] } ) ).toBe( `mounts` )
        // A target waiting on a share that was down holds a grant nobody matches
        expect( message_refusal( privilege_of( { modifiers: [] } ), { modifiers: [], mounts: [], mounts_wanted: [ `nas` ], mount_grants: [] } ) ).toBe( `mounts` )
        // Names without matching grants on the target fail closed
        expect( message_refusal( privilege_of( { modifiers: [], mount_grants: [ { id: `aaaa`, readonly: false } ] } ), { modifiers: [], mounts: [ `nas`, `x` ], mount_grants: [ { id: `aaaa`, readonly: false } ] } ) ).toBe( `mounts` )
    } )

    it( `the protocol and store agree on names`, () => {
        expect( PROTOCOL_MOUNT_NAME.source ).toBe( MOUNT_NAME.source )
        expect( PROTOCOL_MAX_MOUNTS ).toBe( MAX_MOUNTS )
        expect( () => parse_args( [ `mounts`, `add`, `x`, `/tmp`, `--readonly` ] ) ).toThrow( /Unknown mounts argument/ )
    } )

    it( `the CLI never edits definitions from inside a session`, () => {
        const print = () => {}
        expect( () => cmd_mounts( { mount_verb: `add`, mount_name: `x`, mount_source: share, flags: {} }, { print, nested: true, store } ) ).toThrow( /host only/ )
        expect( () => cmd_mounts( { mount_verb: `remove`, mount_name: `x`, flags: {} }, { print, nested: true, store } ) ).toThrow( /host only/ )
        expect( cmd_mounts( { mount_verb: `add`, mount_name: `nas`, mount_source: share, flags: { read_only: true } }, { print, nested: false, store } ) ).toBe( 0 )
        expect( read_mounts( store ).mounts[0].readonly ).toBe( true )
    } )

} )
