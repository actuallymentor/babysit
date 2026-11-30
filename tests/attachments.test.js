import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'

import { claim_attachment, pin_directory, sweep_expired } from '../src/threads/attachments.js'

// The sealed web container owns `requests/uploads` and can swap entries or the
// whole directory for symlinks into the host. Nothing on the host may follow them.

const PNG = Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13 ] )
const OLD = new Date( Date.now() - 2 * 60 * 60_000 )

let dir, uploads, staging, host
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-attachments-` ) )
    uploads = join( dir, `requests`, `uploads` )
    staging = join( dir, `staging` )
    host = join( dir, `host-secrets` )
    mkdirSync( uploads, { recursive: true, mode: 0o700 } )
    mkdirSync( host )
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

const host_file = ( name, bytes = PNG ) => {
    const path = join( host, name )
    writeFileSync( path, bytes )
    utimesSync( path, OLD, OLD )
    return path
}

describe( `sweep_expired`, () => {

    it( `never deletes host files through a symlinked spool`, () => {
        const victim = host_file( `${ randomUUID() }.png` )
        rmSync( uploads, { recursive: true } )
        symlinkSync( host, uploads )
        expect( sweep_expired( [ uploads ] ) ).toBe( 0 )
        expect( existsSync( victim ) ).toBe( true )
    } )

    it( `removes only expired regular upload files`, () => {
        const expired = `${ randomUUID() }.png`
        const fresh = `${ randomUUID() }.png`
        const link = `${ randomUUID() }.gif`
        writeFileSync( join( uploads, expired ), PNG )
        writeFileSync( join( uploads, fresh ), PNG )
        writeFileSync( join( uploads, `notes.txt` ), `x` )
        utimesSync( join( uploads, expired ), OLD, OLD )
        utimesSync( join( uploads, `notes.txt` ), OLD, OLD )
        symlinkSync( host_file( `keep.png` ), join( uploads, link ) )

        expect( sweep_expired( [ uploads ] ) ).toBe( 1 )
        expect( readdirSync( uploads ).sort() ).toEqual( [ fresh, `notes.txt`, link ].sort() )
        expect( existsSync( join( host, `keep.png` ) ) ).toBe( true )
    } )

} )

describe( `claim_attachment`, () => {

    it( `refuses a symlinked spool directory`, () => {
        const id = randomUUID()
        const victim = host_file( `${ id }.png` )
        rmSync( uploads, { recursive: true } )
        symlinkSync( host, uploads )
        expect( () => pin_directory( uploads ) ).toThrow( `not a directory` )
        expect( () => claim_attachment( uploads, id, { staging } ) ).toThrow( `Attachment not found or expired` )
        expect( existsSync( victim ) ).toBe( true )
    } )

    it( `refuses a symlinked or hard-linked upload and leaves the target alone`, () => {
        const linked = randomUUID()
        symlinkSync( host_file( `a.png` ), join( uploads, `${ linked }.png` ) )
        expect( () => claim_attachment( uploads, linked, { staging } ) ).toThrow( `Attachment not found or expired` )

        const hard = randomUUID()
        linkSync( host_file( `b.png` ), join( uploads, `${ hard }.png` ) )
        expect( () => claim_attachment( uploads, hard, { staging } ) ).toThrow( `not a plain file` )

        expect( readFileSync( join( host, `a.png` ) ) ).toEqual( PNG )
        expect( readFileSync( join( host, `b.png` ) ) ).toEqual( PNG )
        expect( existsSync( join( staging, `${ hard }.png` ) ) ).toBe( false )
    } )

    it( `refuses oversized uploads before staging`, () => {
        const id = randomUUID()
        writeFileSync( join( uploads, `${ id }.png` ), Buffer.concat( [ PNG, Buffer.alloc( 5 * 1_024 * 1_024 ) ] ) )
        expect( () => claim_attachment( uploads, id, { staging } ) ).toThrow( `larger than 5 MB` )
        expect( existsSync( join( staging, `${ id }.png` ) ) ).toBe( false )
    } )

    it( `copies the bytes from the fd into staging and unlinks the spool entry`, () => {
        const id = randomUUID()
        writeFileSync( join( uploads, `${ id }.png` ), PNG, { mode: 0o600 } )
        const staged = claim_attachment( uploads, id, { staging } )
        expect( staged ).toMatchObject( { id, type: `png`, name: `${ id }.png` } )
        expect( readFileSync( staged.path ) ).toEqual( PNG )
        expect( readdirSync( uploads ) ).toEqual( [] )

        // A second claim of the same id finds nothing
        expect( () => claim_attachment( uploads, id, { staging } ) ).toThrow( `Attachment not found or expired` )
    } )

} )
