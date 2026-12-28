import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { randomBytes } from 'crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

import { build_disk, find_disks, measure_disks, walk_sizes } from '../src/disk_map.js'
import { GrantError, assert_kind_allowed } from '../src/users/grants.js'
import { validate_host_request } from '../src/web_bridge/protocol.js'
import { create_disk_map } from '../src/web_host/disk_map.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'

const MB = 1_024 * 1_024

let dir
beforeEach( () => dir = realpathSync( mkdtempSync( join( tmpdir(), `babysit-disk-map-` ) ) ) )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

// Random bytes: a filesystem that compresses would make zeros vanish
const put = ( path, megabytes ) => {
    mkdirSync( dirname( join( dir, path ) ), { recursive: true } )
    writeFileSync( join( dir, path ), randomBytes( megabytes * MB ) )
}

const near = ( bytes, megabytes ) => expect( Math.abs( bytes / MB - megabytes ) ).toBeLessThan( 0.3 )

describe( `measuring a real folder tree`, () => {

    // A disk of its own as far as the code can tell: 40 MB used
    const disk_of = places => find_disks( places, { filesystem: () => ( { dev: 1, total_bytes: 100 * MB, free_bytes: 60 * MB } ), find_mount: () => dir } )

    it( `counts every place once, names what is large and adds up the rest`, async () => {

        put( `home/.babysit/clones/one/app.bin`, 4 )
        put( `home/.babysit/clones/two/deep/er/app.bin`, 3 )
        put( `home/.babysit/transcripts/log`, 2 )
        put( `home/code/app/file`, 5 )
        put( `home/Downloads/film`, 6 )
        put( `usr/lib/thing`, 1 )

        const [ disk ] = disk_of( [
            { kind: `clones`, path: join( dir, `home/.babysit/clones` ) },
            { kind: `babysit`, path: join( dir, `home/.babysit` ) },
            { kind: `home`, path: join( dir, `home` ) },
            { kind: `projects`, path: join( dir, `home/code` ) },
            { kind: `projects`, path: join( dir, `missing` ) },
        ] )
        const sizes = new Map()
        await walk_sizes( disk.mounts, ( path, bytes ) => sizes.set( path, bytes ) )

        const labels = new Map( [ [ join( dir, `home/.babysit/clones/one` ), { name: `Fix login`, note: `app · unused 40d`, can_go: true } ] ] )
        const { groups, used_bytes } = build_disk( { disk, sizes, labels, artifact_bytes: 123 } )
        const group = id => groups.find( entry => entry.id === id )

        near( group( `clones` ).bytes, 7 )
        near( group( `clones` ).can_bytes, 4 )
        near( group( `babysit` ).bytes, 2 )
        near( group( `projects` ).bytes, 5 )
        near( group( `home` ).bytes, 6 )
        near( group( `system` ).bytes, 1 )
        near( group( `rest` ).bytes, 40 - 21 )
        expect( group( `babysit` ).can_bytes ).toBe( 123 )
        expect( groups.reduce( ( sum, { bytes } ) => sum + bytes, 0 ) ).toBe( used_bytes )

        // Largest first, thread names for copies, and as deep as it goes
        expect( group( `clones` ).kids.map( kid => [ kid.name, kid.note, Boolean( kid.can_bytes ) ] ) ).toEqual( [ [ `Fix login`, `app · unused 40d`, true ], [ `two`, undefined, false ] ] )
        expect( group( `clones` ).kids[ 1 ].kids[ 0 ].kids[ 0 ].name ).toBe( `er` )
        expect( group( `home` ).kids.map( ( { name } ) => name ) ).toEqual( [ `Downloads` ] )

    } )

    it( `shows what is known before a folder is done`, () => {
        const [ disk ] = disk_of( [ { kind: `home`, path: dir } ] )
        const { groups } = build_disk( { disk, sizes: new Map( [ [ join( dir, `a` ), 10 * MB ] ] ), done: false } )
        expect( groups.map( ( { name, bytes } ) => [ name, bytes / MB ] ) ).toEqual( [ [ `Not measured yet`, 30 ], [ `Home folder`, 10 ] ] )
    } )

    it( `takes Docker's own numbers, and a silent Docker or prune costs only their part`, async () => {
        put( `docker/closed`, 1 )
        const failing = async () => {
            throw new Error( `no daemon` )
        }
        const measure = extra => measure_disks( { places: [ { kind: `home`, path: dir } ], find_docker: () => join( dir, `docker` ), clone_labels: failing, old_artifacts: failing, walk: async () => {}, ...extra } )

        const huge = 1e15
        const [ disk ] = await measure( { docker_parts: async () => [ { name: `Images`, bytes: huge, can_bytes: 5 } ] } )
        expect( disk.groups.find( ( { id } ) => id === `docker` ) ).toMatchObject( { bytes: huge, can_bytes: 5, kids: [ { name: `Images` } ] } )

        const [ without ] = await measure( { docker_parts: failing } )
        expect( without.groups.map( ( { id } ) => id ) ).toEqual( [ `rest` ] )
    } )

    it( `treats mounts of one disk as one`, () => {
        put( `a/x`, 1 )
        put( `b/x`, 1 )
        const free = { [ join( dir, `a` ) ]: 60 * MB, [ join( dir, `b` ) ]: 60 * MB + 4_096 }
        const disks = find_disks( [ { kind: `home`, path: join( dir, `a` ) }, { kind: `projects`, path: join( dir, `b` ) } ], { filesystem: path => ( { dev: path, total_bytes: 100 * MB, free_bytes: free[ path ] } ), find_mount: path => path } )
        expect( disks.map( ( { mounts } ) => mounts.length ) ).toEqual( [ 2 ] )
    } )

} )

describe( `the measure_disk request`, () => {

    const bridge = () => {
        const bridge_dir = join( dir, `bridge` )
        initialize_web_bridge( { directory: bridge_dir } )
        return { bridge_dir, read: () => JSON.parse( readFileSync( join( bridge_dir, `state/host/disk_map.json` ), `utf8` ) ) }
    }
    const says = ( ...lines ) => async ( _argv, on_line ) => lines.forEach( line => on_line( JSON.stringify( line ) ) )

    it( `is the admin's, and takes nothing`, () => {
        const request = fields => validate_host_request( { protocol: 1, request_id: `00000000-0000-4000-8000-000000000001`, kind: `measure_disk`, ...fields } )
        expect( () => request() ).not.toThrow()
        expect( () => request( { path: `/etc` } ) ).toThrow()
        expect( () => assert_kind_allowed( `u_000000000001`, `measure_disk` ) ).toThrow( GrantError )
    } )

    it( `publishes a first map piece by piece, keeps the last one while measuring again or failing`, async () => {

        const { bridge_dir, read } = bridge()
        const seen = []
        const run = lines => async ( argv, on_line ) => {
            seen.push( read() )
            await says( ...lines )( argv, line => {
                on_line( line )
                seen.push( read() )
            } )
        }
        const measure = lines => create_disk_map( { bridge_dir, argv: [], run: run( lines ) } ).start()

        await measure( [ { disks: [ 1 ], done: false }, { disks: [ 1, 2 ], done: true } ] )
        expect( seen.slice( 0, 2 ).map( ( { measuring, disks, measured_at } ) => [ measuring, disks, measured_at ] ) ).toEqual( [ [ true, [], null ], [ true, [ 1 ], null ] ] )
        expect( read() ).toMatchObject( { measuring: false, disks: [ 1, 2 ], error: null } )
        const { measured_at } = read()
        expect( measured_at ).toBeTruthy()

        seen.length = 0
        await measure( [ { disks: [ 9 ], done: false }, { error: `no du` } ] )
        expect( seen[ 1 ] ).toMatchObject( { measuring: true, disks: [ 1, 2 ] } )
        expect( read() ).toMatchObject( { measuring: false, disks: [ 1, 2 ], measured_at, error: `no du` } )

    } )

    it( `runs one at a time, really niced, and gives up in time`, async () => {

        const { bridge_dir, read } = bridge()
        const map = create_disk_map( { bridge_dir, argv: [ `sh`, `-c`, `echo "{\\"disks\\":[$(nice)],\\"done\\":true}"` ] } )
        const first = map.start()
        expect( map.start() ).toBe( first )
        await first
        expect( read().disks ).toEqual( [ 19 ] )

        await create_disk_map( { bridge_dir, argv: [ `sleep`, `20` ], max_ms: 100 } ).start()
        expect( read() ).toMatchObject( { measuring: false, disks: [ 19 ] } )
        expect( read().error ).toBeTruthy()

    }, 5_000 )

} )
