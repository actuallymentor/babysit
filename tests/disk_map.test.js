import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { randomBytes } from 'crypto'
import { spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { createServer } from 'http'

import { build_disk, find_disks, measure_disks, measure_docker, mounted_disks, walk_sizes } from '../src/disk_map.js'
import { image_total_bytes } from '../src/docker/disk_usage.js'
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
        const measure = extra => measure_disks( { places: [ { kind: `home`, path: dir } ], mounts: [], find_docker: () => join( dir, `docker` ), clone_labels: failing, old_artifacts: failing, walk: async () => {}, ...extra } )

        const huge = 1e15
        const [ disk ] = await measure( { docker_parts: async () => [ { name: `Images`, bytes: huge, can_bytes: 5 } ] } )
        expect( disk.groups.find( ( { id } ) => id === `docker` ) ).toMatchObject( { bytes: huge, can_bytes: 5, kids: [ { name: `Images` } ] } )

        const [ without ] = await measure( { docker_parts: failing } )
        expect( without.groups.map( ( { id } ) => id ) ).toEqual( [ `rest` ] )
        expect( without.groups[ 0 ].note ).toMatch( /Docker did not answer/ )

        const [ silent ] = await measure( { find_docker: failing } )
        expect( silent.groups[ 0 ].note ).toMatch( /Docker did not answer/ )

        // Docker on a mount of its own is still Docker
        const [ mounted ] = await measure( { mounts: [ join( dir, `docker` ) ], docker_parts: async () => [ { name: `Images`, bytes: huge } ] } )
        expect( mounted.groups.map( ( { id } ) => id ) ).toContain( `docker` )
    } )

    it( `keeps two project roots apart by name, small folders included`, () => {
        const at = path => join( dir, path )
        mkdirSync( at( `one/app` ), { recursive: true } )
        mkdirSync( at( `two` ) )
        const [ disk ] = disk_of( [ { kind: `projects`, path: at( `one` ) }, { kind: `projects`, path: at( `two` ) } ] )
        const { groups } = build_disk( { disk, sizes: new Map( [ [ at( `one/app` ), 4 * MB ], [ at( `one` ), 5 * MB ], [ at( `two` ), 3 * MB ], [ dir, 8 * MB ] ] ) } )
        const { kids, bytes } = groups.find( ( { id } ) => id === `projects` )
        expect( kids.map( kid => [ kid.name, kid.bytes / MB ] ) ).toEqual( [ [ `one`, 5 ], [ `two`, 3 ] ] )
        expect( kids[ 0 ].kids.map( ( { name } ) => name ) ).toEqual( [ `app`, `Smaller folders and files` ] )
        expect( bytes ).toBe( 8 * MB )
    } )

    it( `does not take a place off the system it is mounted in: the walk never went there`, () => {
        const home = join( dir, `home` )
        mkdirSync( home )
        const [ disk ] = find_disks( [ { kind: `home`, path: home }, { kind: `system`, path: dir } ], { filesystem: () => ( { dev: 1, total_bytes: 100 * MB, free_bytes: 60 * MB } ), find_mount: path => path } )
        const { groups } = build_disk( { disk, sizes: new Map( [ [ home, 20 * MB ], [ dir, 5 * MB ] ] ) } )
        expect( Object.fromEntries( groups.map( ( { id, bytes } ) => [ id, bytes / MB ] ) ) ).toEqual( { home: 20, rest: 15, system: 5 } )
    } )

    it( `finds other disks, not boot partitions, snaps or files`, () => {
        mkdirSync( join( dir, `big data` ) )
        mkdirSync( join( dir, `boot` ) )
        const mounts = [ `/dev/sdb1 ${ dir }/big\\040data ext4 rw 0 0`, `/dev/sda1 ${ dir }/boot vfat rw 0 0`, `/dev/loop3 ${ dir } squashfs ro 0 0`, `tmpfs ${ dir } tmpfs rw 0 0`, `` ].join( `\n` )
        expect( mounted_disks( { read: () => mounts, filesystem: path => ( { total_bytes: path.endsWith( `boot` ) ? 1e9 : 1e12 } ) } ) ).toEqual( [ join( dir, `big data` ) ] )
    } )

    it( `treats mounts of one disk as one`, () => {
        put( `a/x`, 1 )
        put( `b/x`, 1 )
        const free = { [ join( dir, `a` ) ]: 60 * MB, [ join( dir, `b` ) ]: 60 * MB + 4_096 }
        const disks = find_disks( [ { kind: `home`, path: join( dir, `a` ) }, { kind: `projects`, path: join( dir, `b` ) } ], { filesystem: path => ( { dev: path, total_bytes: 100 * MB, free_bytes: free[ path ] } ), find_mount: path => path } )
        expect( disks.map( ( { mounts } ) => mounts.length ) ).toEqual( [ 2 ] )

        // One device, however far its free space moved in between; a folder mounted again is no place of its own
        const again = find_disks( [ { kind: `home`, path: join( dir, `a` ) }, { kind: `system`, path: join( dir, `b` ) } ], { filesystem: path => ( { dev: 1, total_bytes: 9e9, free_bytes: path.endsWith( `a` ) ? 1e9 : 5e9 } ), find_mount: () => dir } )
        expect( again ).toHaveLength( 1 )
        expect( [ ...again[ 0 ].places ] ).toEqual( [ [ join( dir, `a` ), `home` ], [ dir, `system` ] ] )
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

        // Failing the first time keeps what it had found
        await measure( [ { disks: [ 7 ], done: false }, { error: `no du` } ] )
        expect( read() ).toMatchObject( { measuring: false, disks: [ 7 ], measured_at: null, error: `no du` } )
        seen.length = 0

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

        // What it started stops with it
        const mark = `20.${ process.pid }`
        await create_disk_map( { bridge_dir, argv: [ `sh`, `-c`, `sleep ${ mark }; true` ], max_ms: 100 } ).start()
        await new Promise( resolve => setTimeout( resolve, 50 ) )
        expect( spawnSync( `pgrep`, [ `-f`, `^sleep ${ mark }` ] ).status ).toBe( 1 )
        expect( read() ).toMatchObject( { measuring: false, disks: [ 19 ] } )
        expect( read().error ).toMatch( /took longer/ )

    }, 5_000 )

    it( `outlives output it cannot read and a disk too full to write the map`, async () => {
        const { bridge_dir, read } = bridge()
        await create_disk_map( { bridge_dir, argv: [ `sh`, `-c`, `echo '{"disks":['; sleep 5` ] } ).start()
        expect( read() ).toMatchObject( { measuring: false } )
        expect( read().error ).toBeTruthy()
        await create_disk_map( { bridge_dir, argv: [ `sh`, `-c`, `echo '{"disks":[],"done":false}'` ], publish: () => {
            throw new Error( `ENOSPC` )
        } } ).start()
    }, 5_000 )

} )

describe( `Docker's part of the disk map`, () => {

    it( `counts images once and only promises what they alone hold`, async () => {
        const plan = async () => ( { image_bytes: 900, image_unique_bytes: 100, build_cache_bytes: 30, build_cache_total_bytes: 50 } )
        expect( await measure_docker( { image_bytes: async () => 400, plan } ) ).toEqual( [ { name: `Images`, bytes: 400, can_bytes: 100 }, { name: `Build cache`, bytes: 50, can_bytes: 30 } ] )
        // Neither known: Docker kept silent, which is not the same as empty
        expect( await measure_docker( { image_bytes: async () => null, plan: async () => {
            throw new Error( `no docker` )
        }, measure_cache: async () => {
            throw new Error( `no docker` )
        } } ) ).toBeNull()
        // A wrong prune: setting leaves the cache on the map, without a promise about it
        expect( await measure_docker( { image_bytes: async () => 400, plan: async () => {
            throw new Error( `takes only build_cache_hours` )
        }, measure_cache: async () => ( { total_bytes: 50 } ) } ) ).toEqual( [ { name: `Images`, bytes: 400 }, { name: `Build cache`, bytes: 50 } ] )
    } )

    it( `asks the daemon for its images only, never for its containers`, async () => {
        const asked = []
        const socket_path = join( dir, `docker.sock` )
        let status = 200
        const server = createServer( ( request, response ) => {
            asked.push( request.url )
            response.writeHead( status ).end( JSON.stringify( { LayersSize: 107 } ) )
        } )
        await new Promise( done => server.listen( socket_path, done ) )
        try {
            expect( await image_total_bytes( { socket_path } ) ).toBe( 107 )
            // A daemon that does not know this version
            status = 400
            expect( await image_total_bytes( { socket_path } ) ).toBeNull()
            expect( new Set( asked ) ).toEqual( new Set( [ `/v1.44/system/df?type=image` ] ) )
        } finally {
            server.close()
        }
    } )

} )
