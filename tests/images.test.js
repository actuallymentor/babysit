import { afterEach, beforeEach, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Readable } from 'stream'

import { prune_files, store_file } from '../src/threads/files.js'
import { publish_image, sync_images } from '../src/threads/images.js'

const PNG = Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13 ] )
const ADA = `u_aaaaaaaaaaaa`
const DAY = 24 * 60 * 60_000
const limits = { max_mb: 1, keep_days: 30, store_gb: 1 }

let dir, root, images
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-images-` ) )
    root = join( dir, `files` )
    images = join( dir, `state`, `images` )
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

const store = ( bytes, options ) => store_file( Readable.from( [ bytes ] ), `shot.png`, { limits, root, ...options } )
const sync = () => sync_images( { root, bridge_dir: dir } )

it( `offers each person their own images, and nothing that is no image`, async () => {
    const { sha256 } = await store( PNG, { user: ADA } )
    // Its name says image, its bytes don't
    await store( Buffer.from( `<svg onload=alert(1)>` ) )
    sync()
    expect( readdirSync( images ) ).toEqual( [ ADA ] )
    expect( readdirSync( join( images, ADA ) ) ).toEqual( [ sha256.slice( 0, 12 ) ] )
    expect( readFileSync( join( images, ADA, sha256.slice( 0, 12 ) ) ) ).toEqual( PNG )

    // The same image from someone else: theirs too
    await store( PNG )
    sync()
    expect( readdirSync( images ).sort() ).toEqual( [ `admin`, ADA ] )
} )

it( `takes no extra disk, and goes with the stored file`, async () => {
    const file = await store( PNG, { now: Date.now() - 31 * DAY } )
    publish_image( file, undefined, { bridge_dir: dir } )
    publish_image( file, undefined, { bridge_dir: dir } )
    const target = join( images, `admin`, file.sha256.slice( 0, 12 ) )
    expect( statSync( target ).ino ).toBe( statSync( file.path ).ino )

    prune_files( limits, { root } )
    sync()
    expect( existsSync( target ) ).toBe( false )
} )

it( `the same image from two people is one file on disk, and stays past the recent list's 500`, async () => {
    const { sha256, path } = await store( PNG, { user: ADA, now: Date.now() - DAY } )
    sync()
    await store( PNG )
    // Newer files push it off Ada's recent list, not out of the store
    const index = JSON.parse( readFileSync( join( root, `index.json` ), `utf8` ) )
    for( let number = 0; number < 501; number++ ) index.files[ number.toString( 16 ).padStart( 64, `0` ) ] = { size: 1, used_at: new Date().toISOString(), people: { [ ADA ]: { name: `x`, used_at: new Date().toISOString() } } }
    writeFileSync( join( root, `index.json` ), JSON.stringify( index ) )
    // Something else in the folder is no reason to stop
    writeFileSync( join( images, `.DS_Store` ), `` )
    sync()
    for( const owner of [ `admin`, ADA ] ) expect( statSync( join( images, owner, sha256.slice( 0, 12 ) ) ).ino ).toBe( statSync( path ).ino )
} )

it( `one image that can't be offered holds back no other`, async () => {
    // The admin's folder can't be made, and theirs comes first
    mkdirSync( images, { recursive: true } )
    writeFileSync( join( images, `admin` ), `not a folder` )
    await store( PNG )
    const fine = await store( Buffer.concat( [ PNG, PNG ] ), { user: ADA } )
    expect( sync ).not.toThrow()
    expect( readdirSync( join( images, ADA ) ) ).toContain( fine.sha256.slice( 0, 12 ) )
} )

it( `an empty store is no error`, () => {
    expect( sync ).not.toThrow()
    expect( existsSync( root ) ).toBe( false )
} )
