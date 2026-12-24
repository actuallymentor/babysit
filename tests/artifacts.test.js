import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawn, spawnSync } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { Readable } from 'stream'
import { join } from 'path'

import { add_ask, claim_deliveries, read_asks, repo_key_for, respond_ask } from '../src/asks/store.js'

// Answer an ask so it is pending delivery
const mutate_asks_delivery = ( repo_key, ask_id, stores ) => respond_ask( repo_key, ask_id, `pointer`, { deliver: `idle`, ...stores } )
import { closed_artifacts, prune_closed_artifacts } from '../src/artifacts/prune.js'
import { classify, manifest_version, mutate_artifact_index, read_answers, read_artifact_index, stage_tree } from '../src/artifacts/store.js'
import { create_tar_extractor } from '../src/artifacts/tar_reader.js'
import { copy_tree, create_tree_writer } from '../src/artifacts/tree.js'
import { create_artifact_answers_handler, create_artifact_handler, host_source, public_origin } from '../src/control/artifact.js'
import { create_control_bridge } from '../src/control/bridge.js'
import { run_artifact } from '../src/docker/assets/effort/command.mjs'
import { control_store } from '../src/docker/assets/effort/control-store.mjs'
import { read_journal, update_thread_meta } from '../src/threads/journal.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { web_bridge_paths } from '../src/web_bridge/paths.js'
import { create_dispatcher } from '../src/web_host/dispatcher.js'
import { create_publisher } from '../src/web_host/publisher.js'
import { build_artifacts } from '../src/web_host/publisher.js'
import { make_lock, opens_lock } from '../src/web_bridge/link_lock.js'
import { make_password } from '../src/artifacts/link_password.js'
import { secret_looking } from '../src/artifacts/share.js'
import { cmd_share, parse_share_args, resolve_share_target } from '../src/cli/share.js'

let dir
beforeEach( () => {
    // Real path: copy_tree refuses paths that aren't (macOS tmpdir is a symlink)
    dir = realpathSync( mkdtempSync( join( tmpdir(), `babysit-artifacts-` ) ) )
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

// ── Helpers ─────────────────────────────────────────────────────────

// A tar of `name` under `parent`, as the container's GNU tar would make it
const tar_of = ( parent, name, flags = [] ) => {
    const result = spawnSync( `tar`, [ ...flags, `-C`, parent, `-cf`, `-`, `--`, name ] )
    if( result.status !== 0 ) throw new Error( result.stderr.toString() )
    return result.stdout
}

// One hand-made ustar header (+ data), for archives tar refuses to make
const header = ( name, { type = `0`, data = Buffer.alloc( 0 ) } = {} ) => {
    const block = Buffer.alloc( 512 )
    block.write( name.slice( 0, 100 ), 0 )
    block.write( `0000644\0`, 100 )
    block.write( `${ data.length.toString( 8 ).padStart( 11, `0` ) }\0`, 124 )
    block.write( `00000000000\0`, 136 )
    block.write( type, 156 )
    block.write( `ustar\0`, 257 )
    block.write( `00`, 263 )
    block.fill( 0x20, 148, 156 )
    let sum = 0
    for( const byte of block ) sum += byte
    block.write( `${ sum.toString( 8 ).padStart( 6, `0` ) }\0 `, 148 )
    const padded = Buffer.alloc( Math.ceil( data.length / 512 ) * 512 )
    data.copy( padded )
    return Buffer.concat( [ block, padded ] )
}
const pax = values => Buffer.from( Object.entries( values ).map( ( [ key, value ] ) => {
    const body = ` ${ key }=${ value }\n`
    let length = body.length + 1
    while( String( length ).length + body.length !== length ) length++
    return `${ length }${ body }`
} ).join( `` ) )
const archive = ( ...parts ) => Buffer.concat( [ ...parts, Buffer.alloc( 1_024 ) ] )

const extract = ( buffer, root_name, limits, { chunk = 700 } = {} ) => {
    const staging = join( dir, `out-${ randomUUID() }` )
    mkdirSync( staging )
    const writer = create_tree_writer( staging, limits )
    const extractor = create_tar_extractor( { root_name, writer } )
    // Odd chunk sizes cross header and data boundaries
    for( let offset = 0; offset < buffer.length; offset += chunk ) extractor.write( buffer.subarray( offset, offset + chunk ) )
    return { root_type: extractor.end(), ...writer.result(), staging }
}

const site = parent => {
    mkdirSync( join( parent, `site`, `assets` ), { recursive: true } )
    writeFileSync( join( parent, `site`, `index.html` ), `<h1>Hi</h1>` )
    writeFileSync( join( parent, `site`, `assets`, `app.js` ), `console.log( 1 )` )
    return join( parent, `site` )
}

// ── Tar reader ──────────────────────────────────────────────────────

describe( `tar reader`, () => {

    it( `refuses a directory entry that carries data (would dodge the byte cap)`, () => {
        const sized = header( `site/`, { type: `5`, data: Buffer.alloc( 2_048, 1 ) } )
        expect( () => extract( archive( sized ), `site` ) ).toThrow( /Unexpected archive layout/ )
    } )

    it( `classifies only .html as a page (.htm is served as a download)`, () => {
        expect( classify( `file`, [ { path: `a.htm` } ] ).kind ).toBe( `file` )
        expect( classify( `file`, [ { path: `a.HTML` } ] ).kind ).toBe( `page` )
    } )

    it( `unpacks a tree, strips the top-level dir and hashes every file`, () => {
        site( dir )
        const result = extract( tar_of( dir, `site` ), `site` )
        expect( result.root_type ).toBe( `dir` )
        expect( result.files.map( file => [ file.path, file.size ] ) ).toEqual( [ [ `assets/app.js`, 16 ], [ `index.html`, 11 ] ] )
        expect( readFileSync( join( result.staging, `index.html` ), `utf8` ) ).toBe( `<h1>Hi</h1>` )
        expect( statSync( join( result.staging, `index.html` ) ).mode & 0o777 ).toBe( 0o600 )
        expect( statSync( join( result.staging, `assets` ) ).mode & 0o777 ).toBe( 0o700 )
        expect( classify( result.root_type, result.files ) ).toEqual( { kind: `site`, entry: `index.html` } )
    } )

    it( `keeps a single file under its own name`, () => {
        writeFileSync( join( dir, `report.html` ), `<p>report</p>` )
        const result = extract( tar_of( dir, `report.html` ), `report.html` )
        expect( result.root_type ).toBe( `file` )
        expect( result.files.map( file => file.path ) ).toEqual( [ `report.html` ] )
        expect( classify( result.root_type, result.files ) ).toEqual( { kind: `page`, entry: `report.html` } )
    } )

    it( `refuses symlinks and hard links, naming the entry`, () => {
        site( dir )
        symlinkSync( `/etc/passwd`, join( dir, `site`, `passwd` ) )
        expect( () => extract( tar_of( dir, `site` ), `site` ) ).toThrow( /passwd is a symlink/ )

        rmSync( join( dir, `site`, `passwd` ) )
        linkSync( join( dir, `site`, `index.html` ), join( dir, `site`, `copy.html` ) )
        expect( () => extract( tar_of( dir, `site` ), `site` ) ).toThrow( /is a hard link/ )
        // What the container runs: hard links become plain files
        expect( extract( tar_of( dir, `site`, [ `--hard-dereference` ] ), `site` ).files ).toHaveLength( 3 )
    } )

    it( `refuses .., absolute, foreign and reserved names`, () => {
        expect( () => extract( archive( header( `site/../evil` ) ), `site` ) ).toThrow( /Unsafe path/ )
        expect( () => extract( archive( header( `/etc/passwd` ) ), `site` ) ).toThrow( /absolute/ )
        expect( () => extract( archive( header( `other/file` ) ), `site` ) ).toThrow( /Unexpected archive entry/ )
        expect( () => extract( archive( header( `site/~key/x` ) ), `site` ) ).toThrow( /may not start with "~"/ )
        expect( () => extract( archive( header( `site/a`, { type: `6` } ) ), `site` ) ).toThrow( /a fifo/ )
        // A PAX path override is checked like any other name
        expect( () => extract( archive( header( `PaxHeaders/x`, { type: `x`, data: pax( { path: `site/../../x` } ) } ), header( `site/fine` ) ), `site` ) ).toThrow( /Unsafe path/ )
    } )

    it( `reads PAX and GNU long names`, () => {
        const long = `${ `d`.repeat( 120 ) }/${ `f`.repeat( 120 ) }.txt`
        mkdirSync( join( dir, `site`, `d`.repeat( 120 ) ), { recursive: true } )
        writeFileSync( join( dir, `site`, long ), `x` )
        expect( extract( tar_of( dir, `site`, [ `--format=posix` ] ), `site` ).files.map( file => file.path ) ).toEqual( [ long ] )
        expect( extract( tar_of( dir, `site`, [ `--format=gnu` ] ), `site` ).files.map( file => file.path ) ).toEqual( [ long ] )
        // Hand-made PAX record too
        const made = extract( archive( header( `PaxHeaders/x`, { type: `x`, data: pax( { path: `site/${ long }` } ) } ), header( `site/short`, { data: Buffer.from( `abc` ) } ) ), `site` )
        expect( made.files ).toMatchObject( [ { path: long, size: 3 } ] )
    } )

    it( `enforces byte and file caps while streaming`, () => {
        mkdirSync( join( dir, `big` ) )
        writeFileSync( join( dir, `big`, `a.bin` ), Buffer.alloc( 4_096 ) )
        writeFileSync( join( dir, `big`, `b.bin` ), Buffer.alloc( 10 ) )
        expect( () => extract( tar_of( dir, `big` ), `big`, { max_bytes: 4_000 } ) ).toThrow( /Larger than/ )
        expect( () => extract( tar_of( dir, `big` ), `big`, { max_files: 1 } ) ).toThrow( /More than 1 files/ )
        expect( () => extract( tar_of( dir, `big` ).subarray( 0, 2_048 ), `big` ) ).toThrow( /Truncated/ )
    } )

} )

// ── Host copy ───────────────────────────────────────────────────────

describe( `host copy`, () => {

    it( `publishes only inside the session's directories and never through links`, () => {
        const workspace = join( dir, `repo` )
        mkdirSync( workspace )
        site( workspace )
        writeFileSync( join( dir, `secret.txt` ), `secret` )
        const session = { runtime: `host`, original_pwd: workspace }

        expect( host_source( session, join( workspace, `site` ) ) ).toBe( join( workspace, `site` ) )
        expect( () => host_source( session, join( dir, `secret.txt` ) ) ).toThrow( /inside this session's workspace/ )
        symlinkSync( join( dir, `secret.txt` ), join( workspace, `link.txt` ) )
        expect( () => host_source( session, join( workspace, `link.txt` ) ) ).toThrow( /symlink/ )

        // A link deeper inside the tree fails the whole copy
        symlinkSync( join( dir, `secret.txt` ), join( workspace, `site`, `assets`, `secret.txt` ) )
        const staging = join( dir, `stage` )
        mkdirSync( staging )
        expect( () => copy_tree( join( workspace, `site` ), create_tree_writer( staging ) ) ).toThrow( /assets\/secret.txt is a symlink/ )
    } )

    it( `scopes restricted host launches to their scratch dir`, () => {
        const workspace = join( dir, `repo` )
        const scratch = join( dir, `scratch` )
        mkdirSync( workspace )
        mkdirSync( scratch )
        writeFileSync( join( workspace, `notes.txt` ), `ws` )
        writeFileSync( join( scratch, `out.csv` ), `a,b` )
        const session = { runtime: `host`, original_pwd: workspace, run_workspace: scratch }
        expect( host_source( session, join( scratch, `out.csv` ) ) ).toBe( join( scratch, `out.csv` ) )
        expect( () => host_source( session, join( workspace, `notes.txt` ) ) ).toThrow( /sandboxed session can only publish from its working directory/ )
    } )

    it( `refuses a file whose real path left the tree (parent swapped for a link)`, () => {
        // Simulate the race outcome: the walk built a path whose realpath no
        // longer matches it, so the opened file is not the one inside the tree
        const outside = join( dir, `outside` )
        mkdirSync( join( outside ) )
        writeFileSync( join( outside, `secret.txt` ), `secret` )
        const tree = join( dir, `tree` )
        mkdirSync( join( tree, `sub` ), { recursive: true } )
        writeFileSync( join( tree, `sub`, `secret.txt` ), `decoy` )
        const staging = join( dir, `stage-swap` )
        mkdirSync( staging )
        const writer = create_tree_writer( staging )
        // Swap `sub` for a link once the writer creates the matching directory
        const original_directory = writer.directory
        writer.directory = path => {
            original_directory( path )
            if( path === `sub` ) {
                rmSync( join( tree, `sub` ), { recursive: true } )
                symlinkSync( outside, join( tree, `sub` ) )
            }
        }
        expect( () => copy_tree( tree, writer ) ).toThrow( /sub changed while it was being published/ )
        expect( existsSync( join( staging, `sub`, `secret.txt` ) ) ).toBe( false )
    } )

} )

// ── Control queue ───────────────────────────────────────────────────

describe( `control validation`, () => {

    it( `accepts artifact payloads only on artifact operations`, () => {
        const launch_id = randomUUID()
        const env = { BABYSIT_CONTROL_ID: launch_id, BABYSIT_CONTROL_TEST_ROOT: dir }
        const enqueue = fields => control_store( { action: `enqueue`, launch_id, id: randomUUID(), ...fields }, env )

        expect( enqueue( { operation: `artifact`, path: `/workspace/a.html`, value: `plain` } ).path ).toBe( `/workspace/a.html` )
        expect( enqueue( { operation: `artifact`, path: `/workspace/a.html`, value: `ask`, text: `Pick a plan` } ).text ).toBe( `Pick a plan` )
        expect( enqueue( { operation: `artifact_answers`, value: `a`.repeat( 32 ) } ).operation ).toBe( `artifact_answers` )
        expect( enqueue( { operation: `artifact_answers` } ).operation ).toBe( `artifact_answers` )

        expect( () => enqueue( { operation: `artifact`, value: `plain` } ) ).toThrow( /path/ )
        expect( () => enqueue( { operation: `artifact`, path: `relative.html`, value: `plain` } ) ).toThrow( /absolute/ )
        expect( () => enqueue( { operation: `artifact`, path: `/x\n.html`, value: `plain` } ) ).toThrow( /absolute/ )
        expect( () => enqueue( { operation: `artifact`, path: `/${ `x`.repeat( 4_096 ) }`, value: `plain` } ) ).toThrow( /absolute/ )
        expect( () => enqueue( { operation: `artifact`, path: `/a.html`, value: `loud` } ) ).toThrow( /mode/ )
        expect( () => enqueue( { operation: `artifact`, path: `/a.html`, value: `plain`, text: `two\nlines` } ) ).toThrow( /title/ )
        expect( () => enqueue( { operation: `artifact`, path: `/a.html`, value: `plain`, text: `x`.repeat( 201 ) } ) ).toThrow( /title/ )
        expect( () => enqueue( { operation: `ask`, text: `hi`, path: `/a.html` } ) ).toThrow( /path/ )
        expect( () => enqueue( { operation: `stuck`, text: `title` } ) ).toThrow( /text/ )
        expect( () => enqueue( { operation: `artifact_answers`, value: `../x` } ) ).toThrow( /id/ )
    } )

    it( `the bridge refuses a tampered artifact record`, async () => {
        const session = { control_id: randomUUID(), pane_id: `%7`, container_id: `a`.repeat( 64 ), agent: `claude` }
        const results = []
        let next = { id: `r1`, operation: `stuck`, path: `/etc/passwd`, remaining_ms: 60_000 }
        const bridge = create_control_bridge( session, {
            runner: async ( command, args ) => {
                const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
                if( input.action === `result` ) results.push( input )
                const output = input.action === `take` ? next : input
                next = null
                return Buffer.from( JSON.stringify( output ) ).toString( `base64` )
            },
            handlers: { stuck: () => `stuck`, artifact: () => `published` },
        } )
        bridge.tick()
        while( bridge.busy ) await Bun.sleep( 1 )
        await bridge.close()
        expect( results ).toMatchObject( [ { status: `failed`, message: `Invalid control request` } ] )
    } )

} )

// ── Round trip ──────────────────────────────────────────────────────

const make_world = () => {
    const bridge_dir = join( dir, `bridge` )
    initialize_web_bridge( { directory: bridge_dir } )
    const stores = { artifacts: { root: join( dir, `artifacts` ) }, asks: { root: join( dir, `asks` ) }, threads: { root: join( dir, `threads` ) } }
    const container_root = join( dir, `container` )
    mkdirSync( container_root )
    // The container's `docker exec … tar -C <dir> -cf - -- <name>`, run on this host under container_root
    const spawn_fn = ( command, args, options ) => {
        const tar_args = args.slice( args.indexOf( `tar` ) + 1 )
        const directory = tar_args.indexOf( `-C` ) + 1
        tar_args[ directory ] = join( container_root, tar_args[ directory ] )
        return spawn( `tar`, tar_args, options )
    }
    return { bridge_dir, stores, container_root, spawn_fn, paths: web_bridge_paths( bridge_dir ) }
}

const run_through_bridge = async ( session, env, handlers, run ) => {
    const previous = process.env.BABYSIT_CONTROL_ID
    process.env.BABYSIT_CONTROL_ID = env.BABYSIT_CONTROL_ID
    const bridge = create_control_bridge( session, {
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ).toString( `utf8` ) )
            return Buffer.from( JSON.stringify( control_store( input, env ) ) ).toString( `base64` )
        },
        handlers,
    } )
    try {
        // The command's request seam enqueues, lets the bridge run it, then reads the outcome
        return await run( async ( operation, payload ) => {
            const id = randomUUID()
            const { wait_ms, ...fields } = payload
            expect( wait_ms ).toBeGreaterThan( 2_000 )
            control_store( { action: `enqueue`, launch_id: env.BABYSIT_CONTROL_ID, id, operation, ...fields }, env )
            bridge.tick()
            for( let wait = 0; wait < 500 && bridge.busy; wait++ ) await Bun.sleep( 10 )
            const record = control_store( { action: `status`, launch_id: env.BABYSIT_CONTROL_ID, id }, env )
            if( record.status === `failed` ) throw new Error( record.message )
            return record.message
        } )
    } finally {
        await bridge.close()
        if( previous === undefined ) delete process.env.BABYSIT_CONTROL_ID
        else process.env.BABYSIT_CONTROL_ID = previous
    }
}

describe( `babysit artifact round trip`, () => {

    it( `publishes from a container, replaces on republish, and answers through the ask pipeline`, async () => {

        const world = make_world()
        const launch_id = randomUUID()
        const env = { BABYSIT_CONTROL_ID: launch_id, BABYSIT_CONTROL_TEST_ROOT: dir }
        const session = { babysit_id: `b1`, thread_id: `t1`, agent: `claude`, original_pwd: `/code/app`, control_id: launch_id, pane_id: `%1`, container_id: `abcdef123456`, modifiers: [] }
        site( join( world.container_root ) )
        let touched = 0
        const handlers = {
            artifact: create_artifact_handler( session, { thread_id: `t1`, bridge_dir: world.bridge_dir, stores: world.stores, spawn_fn: world.spawn_fn, on_publish: () => touched++, env: {} } ),
            artifact_answers: create_artifact_answers_handler( session, { thread_id: `t1`, stores: world.stores } ),
        }
        const cli = args => run_through_bridge( session, env, handlers, request => run_artifact( args, { request, cwd: `/`, exists: () => true } ) )

        const message = await cli( [ `site`, `--title`, `Pick a plan`, `--ask` ] )
        expect( message ).toMatch( /^Published "Pick a plan" \(2 files, 27 B\)\. Open it in Babysit Web → this thread → Artifacts\./ )
        const [ artifact ] = read_artifact_index( world.stores.artifacts ).artifacts
        expect( message ).toContain( `Link: /?artifact=${ artifact.id }` )
        expect( message ).toContain( `babysit artifact answers ${ artifact.id }` )
        expect( artifact ).toMatchObject( { thread_id: `t1`, title: `Pick a plan`, kind: `site`, entry: `index.html`, source: `/site`, bytes: 27, files: [ { path: `assets/app.js`, size: 16 }, { path: `index.html`, size: 11 } ] } )
        expect( artifact.version ).toMatch( /^[0-9a-f]{64}$/ )
        expect( readFileSync( join( world.paths.artifacts, artifact.id, `index.html` ), `utf8` ) ).toBe( `<h1>Hi</h1>` )
        expect( touched ).toBe( 1 )
        expect( read_journal( `t1`, world.stores.threads ) ).toMatchObject( [ { kind: `artifact`, text: `Pick a plan`, source_id: `artifact:${ artifact.id }`, meta: { artifact_id: artifact.id, kind: `site`, entry: `index.html`, bytes: 27 } } ] )
        const asks = read_asks( repo_key_for( `/code/app` ), world.stores.asks ).asks
        expect( asks ).toMatchObject( [ { id: artifact.ask_id, text: `Answer the page: Pick a plan`, artifact_id: artifact.id, status: `open` } ] )

        // Nothing submitted yet
        expect( JSON.parse( await cli( [ `answers` ] ) ) ).toEqual( { id: artifact.id, title: `Pick a plan`, status: `waiting`, payload: null, submitted_at: null } )

        // Republish of the same path: new id, the old files and ask go
        writeFileSync( join( world.container_root, `site`, `index.html` ), `<h1>v2</h1>` )
        await cli( [ `site`, `--ask` ] )
        const index = read_artifact_index( world.stores.artifacts ).artifacts
        expect( index ).toHaveLength( 1 )
        expect( index[0].id ).not.toBe( artifact.id )
        expect( index[0].title ).toBe( `site` )
        expect( existsSync( join( world.paths.artifacts, artifact.id ) ) ).toBe( false )
        expect( read_asks( repo_key_for( `/code/app` ), world.stores.asks ).asks.find( ask => ask.id === artifact.ask_id ).status ).toBe( `dismissed` )
        expect( readdirSync( world.paths.artifacts ) ).toEqual( [ index[0].id ] )

        // Refusals reach the agent
        symlinkSync( `/etc/passwd`, join( world.container_root, `site`, `passwd` ) )
        await expect( cli( [ `site` ] ) ).rejects.toThrow( /passwd is a symlink/ )
        expect( readdirSync( world.paths.artifacts ) ).toEqual( [ index[0].id ] )
        writeFileSync( join( world.container_root, `data.csv` ), `a,b` )
        await expect( cli( [ `data.csv`, `--ask` ] ) ).rejects.toThrow( /--ask needs a page/ )
        await expect( cli( [ `answers`, `f`.repeat( 32 ) ] ) ).rejects.toThrow( /No artifact/ )

    } )

} )

describe( `publish guards`, () => {

    const host_world = () => {
        const world = make_world()
        const workspace = join( dir, `ws` )
        mkdirSync( workspace )
        site( workspace )
        const session = { babysit_id: `b1`, agent: `claude`, runtime: `host`, original_pwd: workspace, control_id: randomUUID() }
        const publish = create_artifact_handler( session, { thread_id: `t1`, bridge_dir: world.bridge_dir, stores: world.stores, env: {} } )
        return { world, workspace, publish }
    }

    it( `refuses past the host quota and leaves no tree or ask behind`, async () => {
        const { world, workspace, publish } = host_world()
        // Fill the index to the artifact cap with other threads' entries
        mutate_artifact_index( document => {
            document.artifacts = Array.from( { length: 300 }, ( _, index ) => artifact_entry( index.toString( 16 ).padStart( 32, `0` ), `t-other` ) )
        }, world.stores.artifacts )
        await expect( publish( { path: join( workspace, `site` ), value: `ask` } ) ).rejects.toThrow( /storage is full/ )
        expect( readdirSync( world.paths.artifacts ).filter( name => !name.startsWith( `.` ) ) ).toEqual( [] )
        expect( read_asks( repo_key_for( workspace ), world.stores.asks ).asks.every( ask => ask.status === `dismissed` ) ).toBe( true )
    } )

    it( `refuses when the published index would outgrow its budget`, async () => {
        const { world, workspace, publish } = host_world()
        // Few artifacts, but long file lists: the serialized size is what the companion caps
        const long = Array.from( { length: 1_000 }, ( _, index ) => ( { path: `${ `x`.repeat( 1_000 ) }/${ index }`, size: 0 } ) )
        mutate_artifact_index( document => {
            document.artifacts = Array.from( { length: 9 }, ( _, index ) => artifact_entry( index.toString( 16 ).padStart( 32, `0` ), `t-other`, { files: long } ) )
        }, world.stores.artifacts )
        await expect( publish( { path: join( workspace, `site` ), value: `plain` } ) ).rejects.toThrow( /storage is full/ )
    } )

    it( `keeps a page's answers on its own thread`, async () => {
        const { world, workspace, publish } = host_world()
        await publish( { path: join( workspace, `site` ), value: `ask` } )
        const { asks } = read_asks( repo_key_for( workspace ), world.stores.asks )
        mutate_asks_delivery( repo_key_for( workspace ), asks[0].id, world.stores.asks )
        // t1 is not live; another live thread in the repo must not take it
        expect( claim_deliveries( repo_key_for( workspace ), `t2`, { live_threads: new Set( [ `t2` ] ), ...world.stores.asks } ) ).toEqual( [] )
        expect( claim_deliveries( repo_key_for( workspace ), `t1`, { live_threads: new Set( [ `t1`, `t2` ] ), ...world.stores.asks } ) ).toHaveLength( 1 )
    } )

} )

// ── Publisher ───────────────────────────────────────────────────────

const artifact_entry = ( id, thread_id, extra = {} ) => ( {
    id, thread_id, babysit_id: thread_id, agent: `claude`, title: `T ${ id.slice( 0, 4 ) }`, kind: `page`, entry: `a.html`,
    files: [ { path: `a.html`, size: 3 } ], bytes: 3, version: `0`.repeat( 64 ), created_at: `2026-11-30T10:00:00.000Z`,
    ask_id: null, repo_key: null, source: `/x/a.html`, ...extra,
} )

describe( `publisher artifacts`, () => {

    it( `serves live and archived threads only, and prunes expired public links`, async () => {
        const world = make_world()
        const threads_root = world.stores.threads.root
        const [ a, b, c, d ] = [ `a`, `b`, `c`, `d` ].map( letter => letter.repeat( 32 ) )
        const [ live_link, old_link ] = [ `1`, `2` ].map( digit => digit.repeat( 32 ) )
        mutate_artifact_index( document => {
            document.artifacts = [
                artifact_entry( a, `live` ), artifact_entry( b, `archived` ), artifact_entry( c, `closed` ),
                artifact_entry( d, `gone`, { ask_id: `ask-1`, created_at: `2026-11-30T11:00:00.000Z` } ),
            ]
            document.public = [
                { public_id: live_link, artifact_id: c, thread_id: `closed`, title: `T`, kind: `page`, entry: `a.html`, files: [], bytes: 0, version: `0`.repeat( 64 ), created_at: `x`, expires_at: `2026-12-01T00:00:00.000Z` },
                { public_id: old_link, artifact_id: a, thread_id: `live`, title: `T`, kind: `page`, entry: `a.html`, files: [], bytes: 0, version: `0`.repeat( 64 ), created_at: `x`, expires_at: `2026-11-30T11:00:00.000Z` },
            ]
        }, world.stores.artifacts )
        mkdirSync( join( world.paths.public, old_link ), { recursive: true } )
        update_thread_meta( `archived`, { archived: { at: `2026-11-30T09:00:00.000Z` } }, { root: threads_root } )

        const files = {}
        const publisher = create_publisher( {
            bridge_dir: world.bridge_dir, threads_root, asks_root: world.stores.asks.root, artifacts_root: world.stores.artifacts.root, files_root: join( dir, `files` ),
            prefs_path: join( dir, `prefs.json` ),
            now: () => Date.parse( `2026-11-30T12:00:00.000Z` ),
            sessions: () => [
                { babysit_id: `live`, tmux_session: `s-live` },
                { babysit_id: `archived`, tmux_session: `s-archived` },
                { babysit_id: `closed`, tmux_session: `s-closed` },
            ],
            live_tmux: async () => new Set( [ `s-live` ] ),
            archive_root: () => null,
            publish: ( name, body ) => files[ name ] = body,
            publish_thread_fn: () => {},
        } )
        await publisher.publish_all()

        const doc = files.artifacts
        expect( doc.artifacts.map( item => [ item.id, item.serving ] ) ).toEqual( [ [ d, false ], [ a, true ], [ b, true ], [ c, false ] ] )
        expect( doc.artifacts[0] ).toMatchObject( { ask_id: `ask-1`, answers: `waiting`, public_id: null } )
        expect( doc.artifacts[0] ).not.toHaveProperty( `source` )
        expect( doc.artifacts.find( item => item.id === c ).public_id ).toBe( live_link )
        expect( doc.public.map( link => link.public_id ) ).toEqual( [ live_link ] )
        // Expired: gone from the index and from disk
        expect( read_artifact_index( world.stores.artifacts ).public.map( link => link.public_id ) ).toEqual( [ live_link ] )
        expect( existsSync( join( world.paths.public, old_link ) ) ).toBe( false )
    } )

} )

// ── Dispatcher ──────────────────────────────────────────────────────

describe( `dispatcher artifacts`, () => {

    const publish = async ( world, source_dir, extra = {} ) => {
        const id = randomUUID().replaceAll( `-`, `` )
        const tree = await stage_tree( world.paths.artifacts, id, writer => copy_tree( source_dir, writer ) )
        const { kind, entry } = classify( tree.root_type, tree.files )
        const entry_doc = artifact_entry( id, `t1`, { kind, entry, files: tree.files.map( ( { path, size } ) => ( { path, size } ) ), bytes: tree.bytes, version: tree.version, ...extra } )
        mutate_artifact_index( document => {
            document.artifacts.unshift( entry_doc )
        }, world.stores.artifacts )
        return entry_doc
    }

    const dispatcher_for = ( world, overrides = {} ) => {
        let published = 0
        const dispatcher = create_dispatcher( {
            bridge_dir: world.bridge_dir, host_root: join( dir, `web-host` ),
            threads_root: world.stores.threads.root, asks_root: world.stores.asks.root, artifacts_root: world.stores.artifacts.root,
            now: () => Date.parse( `2026-11-30T12:00:00.000Z` ),
            sessions: () => [], roots: () => [], lock: () => () => {}, initialized: () => true,
            publish_artifacts: async () => published++, ...overrides,
        } )
        return { dispatcher, published: () => published }
    }

    it( `submits answers, delivers the fixed pointer, and resubmits`, async () => {
        const world = make_world()
        site( dir )
        const ask = add_ask( { repo: `/code/app`, thread_id: `t1`, babysit_id: `b1`, agent: `claude`, text: `Answer the page: T` }, world.stores.asks )
        const artifact = await publish( world, join( dir, `site` ), { ask_id: ask.id, repo_key: repo_key_for( `/code/app` ) } )
        const { dispatcher, published } = dispatcher_for( world )

        const outcome = await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `submit`, payload: { plan: `B` } } )
        expect( outcome ).toEqual( { message: `Answers sent`, ref: { artifact_id: artifact.id } } )
        expect( published() ).toBe( 1 )
        expect( read_answers( artifact.id, world.stores.artifacts ) ).toMatchObject( { status: `submitted`, payload: { plan: `B` } } )
        const answered = read_asks( repo_key_for( `/code/app` ), world.stores.asks ).asks[0]
        expect( answered ).toMatchObject( { status: `resolved`, response: `Decisions answered. Run: babysit artifact answers ${ artifact.id }`, delivery: { state: `pending`, deliver: `idle` } } )

        // Delivered, then resubmitted: overwritten and delivered again
        const delivered = read_asks( repo_key_for( `/code/app` ), world.stores.asks )
        delivered.asks[0].delivery.state = `delivered`
        writeFileSync( join( world.stores.asks.root, `${ repo_key_for( `/code/app` ) }.json` ), JSON.stringify( delivered ) )
        await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `submit`, payload: { plan: `C` } } )
        expect( read_answers( artifact.id, world.stores.artifacts ).payload ).toEqual( { plan: `C` } )
        expect( read_asks( repo_key_for( `/code/app` ), world.stores.asks ).asks[0].delivery.state ).toBe( `pending` )

        const plain = await publish( world, join( dir, `site` ) )
        await expect( dispatcher.handle( { kind: `artifact`, artifact_id: plain.id, op: `submit`, payload: {} } ) ).rejects.toThrow( /does not collect answers/ )
    } )

    it( `publicizes a frozen copy of the reviewed version, then revokes and deletes`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        const { dispatcher } = dispatcher_for( world )

        await expect( dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: `f`.repeat( 64 ), expiry: `7d` } ) )
            .rejects.toThrow( `The artifact changed since you reviewed it. Reopen it and try again.` )

        const first = await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `24h` } )
        const { public_id } = first.ref
        expect( readFileSync( join( world.paths.public, public_id, `index.html` ), `utf8` ) ).toBe( `<h1>Hi</h1>` )
        expect( read_artifact_index( world.stores.artifacts ).public ).toMatchObject( [ { public_id, artifact_id: artifact.id, version: artifact.version, expires_at: `2026-12-01T12:00:00.000Z` } ] )
        expect( read_journal( `t1`, world.stores.threads ).at( -1 ) ).toMatchObject( { kind: `event`, text: `Made "${ artifact.title }" public until 2026-12-01 12:00 UTC`, meta: { type: `share` } } )

        // The agent changes its private files: the public copy stays frozen
        writeFileSync( join( world.paths.artifacts, artifact.id, `index.html` ), `<h1>swapped</h1>` )
        expect( readFileSync( join( world.paths.public, public_id, `index.html` ), `utf8` ) ).toBe( `<h1>Hi</h1>` )
        // …and a new publicize of the tampered tree no longer matches the reviewed version
        await expect( dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `7d` } ) ).rejects.toThrow( /changed since you reviewed/ )
        writeFileSync( join( world.paths.artifacts, artifact.id, `index.html` ), `<h1>Hi</h1>` )

        // Making the same version public again keeps the live link (a stable URL, no dead one)
        const second = await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `30d` } )
        expect( second.ref.public_id ).toBe( public_id )
        expect( read_artifact_index( world.stores.artifacts ).public.map( link => link.public_id ) ).toEqual( [ public_id ] )
        expect( readdirSync( world.paths.public ) ).toEqual( [ public_id ] )

        await dispatcher.handle( { kind: `public_link`, public_id: second.ref.public_id, op: `revoke` } )
        expect( read_artifact_index( world.stores.artifacts ).public ).toEqual( [] )
        expect( existsSync( join( world.paths.public, second.ref.public_id ) ) ).toBe( false )
        expect( read_journal( `t1`, world.stores.threads ).at( -1 ).text ).toBe( `Revoked public link for "${ artifact.title }"` )

        // Deleting the artifact withdraws its public link too
        const third = await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `24h` } )
        await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `delete` } )
        expect( read_artifact_index( world.stores.artifacts ) ).toMatchObject( { artifacts: [], public: [] } )
        expect( existsSync( join( world.paths.artifacts, artifact.id ) ) ).toBe( false )
        expect( existsSync( join( world.paths.public, third.ref.public_id ) ) ).toBe( false )
        await expect( dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `delete` } ) ).rejects.toThrow( /no longer exists/ )
    } )

    // ── babysit share ───────────────────────────────────────────────

    const share_world = world => {
        const lines = []
        const now = () => Date.parse( `2026-11-30T12:00:00.000Z` )
        const run = ( argv, { env = {}, tty = false, answer = `` } = {} ) => {
            lines.length = 0
            const output = { write: text => lines.push( text ) }
            const input = Object.assign( Readable.from( [ `${ answer }\n` ] ), { isTTY: tty } )
            return cmd_share( parse_share_args( [ `share`, ...argv ] ), {
                env: { BABYSIT_WEB_PUBLIC_ORIGIN: `https://babysit.example`, ...env },
                bridge_dir: world.bridge_dir, artifacts_root: world.stores.artifacts.root, threads_root: world.stores.threads.root,
                now, input, output, load: () => null, in_force_ms: 600,
            } )
        }
        return { run, text: () => lines.join( `` ) }
    }

    it( `babysit share lists, makes public after y/N, shows the live link, and revokes`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        const cli = share_world( world )

        expect( await cli.run( [] ) ).toBe( 0 )
        expect( cli.text() ).toContain( `  1. ${ artifact.title }  ${ artifact.id.slice( 0, 8 ) }` )

        // Declined: nothing shared
        expect( await cli.run( [ `1` ], { tty: true, answer: `n` } ) ).toBe( 1 )
        expect( cli.text() ).toContain( `Anyone with the link can view and download this` )
        expect( cli.text() ).toContain( `Look first: https://babysit.example/a/${ artifact.id }/` )
        expect( read_artifact_index( world.stores.artifacts ).public ).toEqual( [] )

        expect( await cli.run( [ `1`, `--for`, `24h` ], { tty: true, answer: `y` } ) ).toBe( 0 )
        const [ link ] = read_artifact_index( world.stores.artifacts ).public
        expect( link ).toMatchObject( { artifact_id: artifact.id, version: artifact.version, expires_at: `2026-12-01T12:00:00.000Z` } )
        expect( cli.text() ).toContain( `https://babysit.example/p/${ link.public_id }/` )
        expect( readFileSync( join( world.paths.public, link.public_id, `index.html` ), `utf8` ) ).toBe( `<h1>Hi</h1>` )
        expect( read_journal( `t1`, world.stores.threads ).at( -1 ) ).toMatchObject( { text: `Made "${ artifact.title }" public until 2026-12-01 12:00 UTC (from the terminal)`, meta: { type: `share`, via: `cli` } } )

        // The list's audit section shows every live link
        expect( await cli.run( [] ) ).toBe( 0 )
        expect( cli.text() ).toContain( `Public links (1):` )

        // Already public and current: same link, no new copy; an explicit --for is not silently ignored
        expect( await cli.run( [ artifact.id.slice( 0, 6 ) ] ) ).toBe( 0 )
        expect( await cli.run( [ artifact.id.slice( 0, 6 ), `--for`, `30d` ] ) ).toBe( 1 )
        expect( cli.text() ).toContain( `revoke it and share again` )
        expect( read_artifact_index( world.stores.artifacts ).public.map( item => item.public_id ) ).toEqual( [ link.public_id ] )

        // Revoke asks too; by public id prefix
        expect( await cli.run( [ `revoke`, link.public_id.slice( 0, 8 ) ], { tty: true, answer: `` } ) ).toBe( 1 )
        expect( read_artifact_index( world.stores.artifacts ).public ).toHaveLength( 1 )
        expect( await cli.run( [ `revoke`, link.public_id.slice( 0, 8 ) ], { tty: true, answer: `y` } ) ).toBe( 0 )
        expect( read_artifact_index( world.stores.artifacts ).public ).toEqual( [] )
        expect( existsSync( join( world.paths.public, link.public_id ) ) ).toBe( false )
        expect( await cli.run( [ `revoke`, `1` ] ) ).toBe( 1 )
        expect( cli.text() ).toContain( `has no public link` )
    } )

    it( `babysit share refuses agents, non-terminals, and unknown ids`, async () => {
        const world = make_world()
        site( dir )
        await publish( world, join( dir, `site` ) )
        const cli = share_world( world )

        // Inside a managed session (Docker or host markers): never, even with --yes
        for( const name of [ `BABYSIT_CONTROL_ID`, `BABYSIT_HOST_SESSION`, `BABYSIT_SUPERVISED_SESSION`, `BABYSIT_CONTROL_AGENT` ] ) {
            expect( await cli.run( [ `1` ], { env: { [ name ]: `x` }, tty: true, answer: `y` } ) ).toBe( 1 )
            expect( cli.text() ).toContain( `not agents` )
        }
        expect( await cli.run( [ `1` ] ) ).toBe( 1 )
        expect( cli.text() ).toContain( `needs a terminal` )
        expect( await cli.run( [ `9` ] ) ).toBe( 1 )
        expect( await cli.run( [ `0` ] ) ).toBe( 1 )
        expect( await cli.run( [ `25` ] ) ).toBe( 1 )
        expect( await cli.run( [ `zz` ] ) ).toBe( 1 )
        expect( read_artifact_index( world.stores.artifacts ).public ).toEqual( [] )
    } )

    it( `publicize refuses an artifact whose files vanished, without leaking a host path`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        rmSync( join( world.paths.artifacts, artifact.id ), { recursive: true } )
        const { dispatcher } = dispatcher_for( world )
        await expect( dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `7d` } ) ).rejects.toThrow( /^That artifact no longer exists$/ )
    } )

    it( `two shares of one version keep one link (no caller gets a dead URL)`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        const { dispatcher } = dispatcher_for( world )
        const request = { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `7d` }
        const [ first, second ] = await Promise.all( [ dispatcher.handle( request ), dispatcher.handle( request ) ] )
        expect( first.ref.public_id ).toBe( second.ref.public_id )
        expect( read_artifact_index( world.stores.artifacts ).public ).toHaveLength( 1 )
        expect( readdirSync( world.paths.public ) ).toEqual( [ first.ref.public_id ] )
    } )

    // ── Links behind a password (.notes/PUBLIC_PASSWORDS.md) ────────

    const stored_index = world => JSON.parse( readFileSync( join( world.stores.artifacts.root, `index.json` ), `utf8` ) )
    const publish_for = world => create_publisher( {
        bridge_dir: world.bridge_dir, threads_root: world.stores.threads.root, asks_root: world.stores.asks.root, artifacts_root: world.stores.artifacts.root,
        prefs_path: join( dir, `prefs.json` ), now: () => Date.parse( `2026-11-30T12:00:00.000Z` ), sessions: () => [], live_tmux: async () => new Set(), archive_root: () => null,
    } )
    const host_doc = ( world, name ) => JSON.parse( readFileSync( join( world.paths.host, `${ name }.json` ), `utf8` ) )

    it( `a locked link stays out of every list an older dispatcher or companion reads`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        const { dispatcher } = dispatcher_for( world )
        const lock = await make_lock( `correct horse battery` )
        const { ref: { public_id } } = await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `7d`, lock } )

        expect( stored_index( world ).public ).toEqual( [] )
        expect( stored_index( world ).locked ).toMatchObject( [ { public_id, lock } ] )
        expect( read_artifact_index( world.stores.artifacts ).public ).toMatchObject( [ { public_id, lock } ] )
        expect( read_journal( `t1`, world.stores.threads ).at( -1 ).text ).toContain( `public behind a password until` )

        await publish_for( world ).publish_artifacts()
        expect( JSON.stringify( host_doc( world, `artifacts` ) ) ).not.toContain( public_id )
        expect( JSON.stringify( host_doc( world, `artifacts` ) ) ).not.toContain( `scrypt1` )
        expect( host_doc( world, `locked_links` ).links ).toMatchObject( [ { public_id, lock, owner: `admin`, title: artifact.title } ] )

        await dispatcher.handle( { kind: `public_link`, public_id, op: `revoke` } )
        await publish_for( world ).publish_artifacts()
        expect( stored_index( world ).locked ).toEqual( [] )
        expect( host_doc( world, `locked_links` ).links ).toEqual( [] )
        expect( existsSync( join( world.paths.public, public_id ) ) ).toBe( false )
    } )

    it( `a broken lock in the index drops the link; it never turns into an open one`, async () => {
        const world = make_world()
        const id = `a`.repeat( 32 )
        const link = { public_id: id, artifact_id: `b`.repeat( 32 ), expires_at: `2099-01-01T00:00:00.000Z` }
        mkdirSync( world.stores.artifacts.root, { recursive: true } )
        const path = join( world.stores.artifacts.root, `index.json` )
        for( const stored of [ { public: [], locked: [ link ] }, { public: [ { ...link, lock: `` } ] }, { public: [], locked: [ { ...link, lock: `scrypt1:x` } ] }, { public: [ link ], locked: [ { ...link, lock: `scrypt1:x` } ] } ] ) {
            writeFileSync( path, JSON.stringify( { artifacts: [], ...stored } ) )
            expect( read_artifact_index( world.stores.artifacts ).public ).toEqual( [] )
            expect( mutate_artifact_index( () => {}, world.stores.artifacts ).public ).toEqual( [] )
            expect( stored_index( world ).public ).toEqual( [] )
        }
        // In both lists: locked
        const lock = await make_lock( `correct horse battery` )
        writeFileSync( path, JSON.stringify( { artifacts: [], public: [ link ], locked: [ { ...link, lock } ] } ) )
        expect( build_artifacts( read_artifact_index( world.stores.artifacts ), () => `live` ) ).toMatchObject( { public: [], locked: [ { public_id: id, lock } ] } )
    } )

    it( `protect: same link, new lock; the open list lets go first; a failed publish fails the request`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        const { dispatcher } = dispatcher_for( world )
        const { ref: { public_id } } = await dispatcher.handle( { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `7d` } )

        const written = []
        const publisher = create_publisher( {
            bridge_dir: world.bridge_dir, threads_root: world.stores.threads.root, asks_root: world.stores.asks.root, artifacts_root: world.stores.artifacts.root,
            prefs_path: join( dir, `prefs.json` ), now: () => Date.parse( `2026-11-30T12:00:00.000Z` ), sessions: () => [], live_tmux: async () => new Set(), archive_root: () => null,
            publish: ( name, body ) => written.push( [ name, ( body.links || body.public ).map( link => link.public_id ) ] ),
        } )
        await publisher.publish_artifacts()
        const lock = await make_lock( `correct horse battery` )
        // Nothing published it: saved, but not reported as done
        await expect( dispatcher.handle( { kind: `public_link`, public_id, op: `protect`, lock } ) ).rejects.toThrow( /not in force/ )
        await publisher.publish_artifacts()
        expect( written ).toEqual( [ [ `artifacts`, [ public_id ] ], [ `locked_links`, [] ], [ `artifacts`, [] ], [ `locked_links`, [ public_id ] ] ] )
        expect( read_journal( `t1`, world.stores.threads ).at( -1 ).text ).toBe( `Set a password on the public link for "${ artifact.title }"` )

        const failing = dispatcher_for( world, { publish_artifacts: async () => {
            throw new Error( `disk full` )
        } } ).dispatcher
        await expect( failing.handle( { kind: `public_link`, public_id, op: `protect`, lock } ) ).rejects.toThrow( /not in force/ )
        const real = dispatcher_for( world, { publish_artifacts: () => publish_for( world ).publish_artifacts() } ).dispatcher
        expect( await real.handle( { kind: `public_link`, public_id, op: `protect`, lock } ) ).toMatchObject( { message: `Password set` } )
        await expect( dispatcher.handle( { kind: `public_link`, public_id: `9`.repeat( 32 ), op: `protect`, lock } ) ).rejects.toThrow( /no longer exists/ )
    } )

    it( `two shares of one version with passwords: the loser hears it, an update keeps the password`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        const { dispatcher } = dispatcher_for( world )
        const request = { kind: `artifact`, artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry: `7d` }
        const [ one, two ] = await Promise.all( [ make_lock( `correct horse battery` ), make_lock( `another password` ) ] )
        const settled = await Promise.allSettled( [ dispatcher.handle( { ...request, lock: one } ), dispatcher.handle( { ...request, lock: two } ) ] )
        expect( settled.map( ( { status } ) => status ).sort() ).toEqual( [ `fulfilled`, `rejected` ] )
        await expect( dispatcher.handle( request ) ).rejects.toThrow( /just shared this version/ )
        const [ link ] = read_artifact_index( world.stores.artifacts ).public
        expect( readdirSync( world.paths.public ) ).toEqual( [ link.public_id ] )

        // An older copy behind a password, replaced without saying anything about one
        mutate_artifact_index( document => {
            document.public[0].version = `0`.repeat( 64 )
        }, world.stores.artifacts )
        const { ref } = await dispatcher.handle( { ...request, keep_lock: true } )
        expect( ref.public_id ).not.toBe( link.public_id )
        expect( read_artifact_index( world.stores.artifacts ).public ).toMatchObject( [ { public_id: ref.public_id, lock: link.lock } ] )

        // That link ended while the update waited: refused, never open
        for( const gone of [ document => {
            document.public[0].version = `0`.repeat( 64 )
            document.public[0].expires_at = `2026-11-30T11:00:00.000Z`
        }, document => {
            document.public = []
        } ] ) {
            mutate_artifact_index( gone, world.stores.artifacts )
            await expect( dispatcher.handle( { ...request, keep_lock: true } ) ).rejects.toThrow( /with that password is gone/ )
            expect( read_artifact_index( world.stores.artifacts ).public.some( item => !item.lock ) ).toBe( false )
        }
    } )

    it( `babysit share --password prints it once; share password replaces it and waits until it is in force`, async () => {
        const world = make_world()
        site( dir )
        const artifact = await publish( world, join( dir, `site` ) )
        const cli = share_world( world )
        const shown = () => cli.text().match( /Password: (\S+)/ )[ 1 ]
        const stored = () => read_artifact_index( world.stores.artifacts ).public[0]

        expect( await cli.run( [ `1`, `--password` ], { tty: true, answer: `y` } ) ).toBe( 0 )
        expect( cli.text() ).toContain( `Anyone with the link and its password can view` )
        const first = shown()
        expect( await opens_lock( first, stored().lock ) ).toBe( true )
        expect( readFileSync( join( world.stores.artifacts.root, `index.json` ), `utf8` ) ).not.toContain( first )
        expect( JSON.stringify( read_journal( `t1`, world.stores.threads ) ) ).not.toContain( first )

        expect( await cli.run( [] ) ).toBe( 0 )
        // Nothing has published yet
        expect( cli.text() ).toContain( `password (not in force yet) · until` )
        expect( cli.text() ).not.toContain( first )
        expect( await cli.run( [ `1`, `--password` ] ) ).toBe( 1 )
        expect( cli.text() ).toContain( `babysit share password ${ artifact.id.slice( 0, 8 ) }` )

        // An older copy: the update says it keeps the password, and does
        const { lock } = stored()
        mutate_artifact_index( document => {
            document.public[0].version = `0`.repeat( 64 )
        }, world.stores.artifacts )
        expect( await cli.run( [ `1` ], { tty: true, answer: `y` } ) ).toBe( 0 )
        expect( cli.text() ).toContain( `Anyone with the link and its current password` )
        expect( stored().lock ).toBe( lock )

        // Declined, then no dispatcher around: said out loud, exit 1
        expect( await cli.run( [ `password`, `1` ], { tty: true, answer: `n` } ) ).toBe( 1 )
        expect( await opens_lock( first, stored().lock ) ).toBe( true )
        expect( await cli.run( [ `password`, `1` ], { tty: true, answer: `y` } ) ).toBe( 1 )
        expect( cli.text() ).toContain( `NOT in force yet` )

        const pass = setInterval( () => publish_for( world ).publish_artifacts(), 50 )
        try {
            expect( await cli.run( [ `password`, stored().public_id.slice( 0, 8 ) ], { tty: true, answer: `y` } ) ).toBe( 0 )
        } finally {
            clearInterval( pass )
        }
        expect( cli.text() ).toContain( `In force now` )
        expect( await opens_lock( shown(), stored().lock ) ).toBe( true )
        expect( await opens_lock( first, stored().lock ) ).toBe( false )
    } )

    it( `the companion and the browser carry the same password code as the host`, () => {
        const read = path => readFileSync( new URL( `../${ path }`, import.meta.url ), `utf8` )
        expect( read( `web/server/link_lock.js` ) ).toBe( read( `src/web_bridge/link_lock.js` ) )
        expect( read( `web/src/modules/link_password.js` ) ).toBe( read( `src/artifacts/link_password.js` ) )
        const [ , min, max ] = read( `src/artifacts/link_password.js` ).match( /min: (\d+), max: (\d+)/ )
        expect( read( `src/web_bridge/link_lock.js` ) ).toContain( `{ min: ${ min }, max: ${ max } }` )
        const made = Array.from( { length: 500 }, make_password )
        expect( new Set( made ).size ).toBe( 500 )
        for( const password of made ) expect( password ).toMatch( /^([a-z]+-){3}[1-9]\d$/ )
    } )

    it( `share grammar, selectors, and secret-looking names`, () => {
        expect( parse_share_args( [ `share` ] ) ).toMatchObject( { action: `list`, expiry: `7d`, explicit_expiry: false } )
        expect( parse_share_args( [ `share`, `revoke`, `3` ] ) ).toMatchObject( { action: `revoke`, selector: `3` } )
        expect( parse_share_args( [ `share`, `ab12`, `--for=30d` ] ) ).toMatchObject( { action: `publicize`, selector: `ab12`, expiry: `30d`, explicit_expiry: true } )
        expect( () => parse_share_args( [ `share`, `ab12`, `--yes` ] ) ).toThrow( /no --yes/ )
        expect( () => parse_share_args( [ `share`, `1`, `--for`, `1y` ] ) ).toThrow( /--for takes/ )
        expect( () => parse_share_args( [ `share`, `1`, `--for`, `7d`, `--for`, `24h` ] ) ).toThrow( /twice/ )
        expect( () => parse_share_args( [ `share`, `revoke` ] ) ).toThrow( /Usage/ )
        expect( parse_share_args( [ `share`, `1`, `--password` ] ) ).toMatchObject( { action: `publicize`, password: true } )
        expect( parse_share_args( [ `share`, `password`, `1` ] ) ).toMatchObject( { action: `password`, selector: `1` } )
        expect( () => parse_share_args( [ `share`, `password` ] ) ).toThrow( /Usage/ )
        expect( () => parse_share_args( [ `share`, `1`, `--password=hunter2` ] ) ).toThrow( /takes no value/ )
        expect( () => parse_share_args( [ `share`, `--password` ] ) ).toThrow( /takes no options/ )
        expect( () => parse_share_args( [ `share`, `--for`, `7d` ] ) ).toThrow( /takes no options/ )
        expect( () => parse_share_args( [ `share`, `revoke`, `1`, `--for`, `7d` ] ) ).toThrow( /no --for/ )
        expect( secret_looking( [ `.env.local`, `.envrc`, `keys/id_ed25519`, `keys/id_ed25519.pub`, `site/index.html`, `server.pem`, `aws/credentials`, `.credentials.json`, `codex/auth.json`, `home/.ssh/config` ].map( path => ( { path } ) ) ) )
            .toEqual( [ `.env.local`, `.envrc`, `keys/id_ed25519`, `server.pem`, `aws/credentials`, `.credentials.json`, `codex/auth.json`, `home/.ssh/config` ] )
        expect( () => resolve_share_target( `abcd`, { artifacts: [ { id: `abcd1` }, { id: `abcd2` } ], public: [] } ) ).toThrow( /more than one/ )
        // An artifact and its own link matching one prefix are one target
        const artifact = { id: `abcd1` }
        expect( resolve_share_target( `abcd`, { artifacts: [ artifact ], public: [ { public_id: `abcd9`, artifact_id: `abcd1` } ] } ) ).toMatchObject( { artifact } )
        // Revoke matches only shared things: an unshared artifact with the same prefix is not ambiguous
        const shared = { id: `dead2` }
        const link = { public_id: `beef1`, artifact_id: `dead2` }
        expect( resolve_share_target( `dead`, { artifacts: [ { id: `dead1` }, shared ], public: [ link ] }, { links_only: true } ) ).toEqual( { artifact: shared, link } )
    } )

} )

// ── Prune ───────────────────────────────────────────────────────────

describe( `prune closed-thread artifacts`, () => {

    it( `offers old artifacts of closed threads and revalidates before deleting`, async () => {
        const world = make_world()
        const ids = [ `a`, `b`, `c` ].map( letter => letter.repeat( 32 ) )
        mutate_artifact_index( document => {
            document.artifacts = [ artifact_entry( ids[0], `closed` ), artifact_entry( ids[1], `live` ), artifact_entry( ids[2], `closed`, { created_at: `2026-11-29T00:00:00.000Z` } ) ]
        }, world.stores.artifacts )
        ids.forEach( id => mkdirSync( join( world.paths.artifacts, id ), { recursive: true } ) )
        let live = new Set( [ `s-live` ] )
        const seams = {
            root: world.stores.artifacts.root, asks_root: world.stores.asks.root, threads_root: world.stores.threads.root, bridge_dir: world.bridge_dir,
            sessions: () => [ { babysit_id: `closed`, tmux_session: `s-closed` }, { babysit_id: `live`, tmux_session: `s-live` } ],
            live_tmux: async () => live,
        }

        const now = Date.parse( `2027-01-15T00:00:00.000Z` )
        expect( ( await closed_artifacts( { mode: `days`, days: 30 }, { now, ...seams } ) ).map( item => item.id ) ).toEqual( [ ids[0], ids[2] ] )
        expect( ( await closed_artifacts( { mode: `days`, days: 50 }, { now, ...seams } ) ).map( item => item.id ) ).toEqual( [] )

        // Resumed between listing and deletion: kept
        live = new Set( [ `s-live`, `s-closed` ] )
        expect( await prune_closed_artifacts( [ ids[0] ], seams ) ).toBe( 0 )
        live = new Set( [ `s-live` ] )
        expect( await prune_closed_artifacts( [ ids[0], ids[2] ], seams ) ).toBe( 2 )
        expect( read_artifact_index( world.stores.artifacts ).artifacts.map( item => item.id ) ).toEqual( [ ids[1] ] )
        expect( readdirSync( world.paths.artifacts ) ).toEqual( [ ids[1] ] )
    } )

} )

describe( `manifest version`, () => {
    it( `is order-independent and changes with any byte`, () => {
        const files = [ { path: `b`, size: 1, sha256: `x` }, { path: `a`, size: 2, sha256: `y` } ]
        expect( manifest_version( files ) ).toBe( manifest_version( [ ...files ].reverse() ) )
        expect( manifest_version( files ) ).not.toBe( manifest_version( [ files[0], { ...files[1], sha256: `z` } ] ) )
    } )
} )

describe( `artifact link origin`, () => {

    // The companion writes requests/origin.json; the host turns /a/<id>/ into a full URL
    const announce = ( bridge_dir, body ) => {
        mkdirSync( join( bridge_dir, `requests` ), { recursive: true } )
        writeFileSync( join( bridge_dir, `requests`, `origin.json` ), body )
    }

    it( `uses the companion's announced origin`, () => {
        announce( dir, JSON.stringify( { origin: `https://babysit.example.com` } ) )
        expect( public_origin( {}, dir ) ).toBe( `https://babysit.example.com` )
    } )

    it( `normalizes a valid host override and fails closed on a malformed one`, () => {
        announce( dir, JSON.stringify( { origin: `https://companion.example.com` } ) )
        expect( public_origin( { BABYSIT_WEB_PUBLIC_ORIGIN: ` https://Babysit.Example.com:443/ ` }, dir ) ).toBe( `https://babysit.example.com` )
        // Never falls back to the less trusted note when an override is set
        for( const bad of [ `https://babysit.example.com/app`, `https://babysit.example.com?`, `https://babysit.example.com#`, `https://u:p@babysit.example.com`, `ftp://babysit.example.com`, `not a url` ] ) {
            expect( public_origin( { BABYSIT_WEB_PUBLIC_ORIGIN: bad }, dir ) ).toBe( null )
        }
    } )

    it( `prefers the host env over the announcement`, () => {
        announce( dir, JSON.stringify( { origin: `https://companion.example.com` } ) )
        expect( public_origin( { BABYSIT_WEB_PUBLIC_ORIGIN: `https://host.example.com/` }, dir ) ).toBe( `https://host.example.com` )
    } )

    it( `puts the full link in the publish message`, async () => {
        const world = make_world()
        announce( world.bridge_dir, JSON.stringify( { origin: `https://babysit.example.com` } ) )
        const session = { babysit_id: `b1`, thread_id: `t1`, agent: `claude`, original_pwd: `/code/app`, container_id: `abcdef123456`, modifiers: [] }
        site( join( world.container_root ) )
        const publish = create_artifact_handler( session, { thread_id: `t1`, bridge_dir: world.bridge_dir, stores: world.stores, spawn_fn: world.spawn_fn, env: {} } )
        const message = await publish( { path: `/site`, text: `Birds` } )
        const [ artifact ] = read_artifact_index( world.stores.artifacts ).artifacts
        expect( message ).toContain( `Link: https://babysit.example.com/a/${ artifact.id }/` )
    } )

    it( `never blocks or over-reads on a FIFO, device link or oversized note`, () => {
        const path = join( dir, `requests`, `origin.json` )
        mkdirSync( join( dir, `requests` ), { recursive: true } )
        spawnSync( `mkfifo`, [ path ] )
        expect( public_origin( {}, dir ) ).toBe( null )
        rmSync( path )
        symlinkSync( `/dev/zero`, path )
        expect( public_origin( {}, dir ) ).toBe( null )
        rmSync( path )
        announce( dir, JSON.stringify( { origin: `https://babysit.example.com`, pad: `x`.repeat( 2_000 ) } ) )
        expect( public_origin( {}, dir ) ).toBe( null )
    } )

    it( `ignores a missing, malformed, non-http or linked announcement`, () => {
        expect( public_origin( {}, dir ) ).toBe( null )
        announce( dir, `not json` )
        expect( public_origin( {}, dir ) ).toBe( null )
        announce( dir, JSON.stringify( { origin: `javascript:alert(1)` } ) )
        expect( public_origin( {}, dir ) ).toBe( null )
        // Only a bare http(s) origin: no path, credentials, trailing slash or ws:
        for( const origin of [ `https://babysit.example.com/a/`, `https://user:pw@babysit.example.com`, `https://babysit.example.com/`, `wss://babysit.example.com` ] ) {
            announce( dir, JSON.stringify( { origin } ) )
            expect( public_origin( {}, dir ) ).toBe( null )
        }
        rmSync( join( dir, `requests`, `origin.json` ) )
        writeFileSync( join( dir, `elsewhere.json` ), JSON.stringify( { origin: `https://evil.example.com` } ) )
        symlinkSync( join( dir, `elsewhere.json` ), join( dir, `requests`, `origin.json` ) )
        expect( public_origin( {}, dir ) ).toBe( null )
    } )

} )
