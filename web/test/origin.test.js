import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// The real server process announces its origin in requests/origin.json for
// `babysit artifact`: only once it serves, never a stale one, gone on shutdown.

const SERVER = fileURLToPath( new URL( `../server/index.js`, import.meta.url ) )

// A bridge with an access file and a pre-existing (stale) origin note
const make_bridge = () => {
    const root = fs.mkdtempSync( join( tmpdir(), `babysit-origin-proc-` ) )
    for( const dir of [ `requests`, `state` ] ) fs.mkdirSync( join( root, dir ) )
    fs.writeFileSync( join( root, `access.json` ), JSON.stringify( { protocol: 1, role: `write`, token_sha256: createHash( `sha256` ).update( `t` ).digest( `hex` ) } ) )
    fs.writeFileSync( join( root, `requests`, `origin.json` ), JSON.stringify( { origin: `https://stale.example.com` } ) )
    return root
}

const free_port = () => new Promise( resolve => {
    const probe = createServer().listen( 0, `127.0.0.1`, () => {
        const { port } = probe.address()
        probe.close( () => resolve( port ) )
    } )
} )

const start = ( root, port, origin ) => spawn( process.execPath, [ SERVER ], {
    env: {
        ...process.env,
        PORT: String( port ),
        BABYSIT_WEB_ACCESS_FILE: join( root, `access.json` ),
        BABYSIT_WEB_REQUEST_DIR: join( root, `requests` ),
        BABYSIT_WEB_STATE_DIR: join( root, `state` ),
        BABYSIT_WEB_PUBLIC_ORIGIN: origin || ``,
    },
    stdio: `ignore`,
} )

const exited = child => child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise( resolve => child.once( `exit`, resolve ) )

// Poll with a deadline, never a fixed sleep
const until = async ( check, ms = 5_000 ) => {
    const deadline = Date.now() + ms
    while( Date.now() < deadline ) {
        if( check() ) return true
        await new Promise( resolve => setTimeout( resolve, 25 ) )
    }
    return check()
}

const note = root => {
    try {
        return JSON.parse( fs.readFileSync( join( root, `requests`, `origin.json` ), `utf8` ) ).origin
    } catch {
        return null
    }
}

test( `replaces a stale note once listening and removes it on SIGTERM`, async () => {
    const root = make_bridge()
    const child = start( root, await free_port(), `https://babysit.example.com` )
    try {
        assert.ok( await until( () => note( root ) === `https://babysit.example.com` ), `note announced` )
        child.kill( `SIGTERM` )
        await exited( child )
        assert.equal( note( root ), null )
    } finally {
        child.kill( `SIGKILL` )
        fs.rmSync( root, { recursive: true, force: true } )
    }
} )

test( `no configured origin clears a stale note`, async () => {
    const root = make_bridge()
    const child = start( root, await free_port(), null )
    try {
        assert.ok( await until( () => note( root ) === null ), `stale note removed` )
    } finally {
        child.kill( `SIGKILL` )
        await exited( child )
        fs.rmSync( root, { recursive: true, force: true } )
    }
} )

test( `a failed bind never announces and leaves no stale note`, async () => {
    const root = make_bridge()
    const blocker = createServer()
    await new Promise( resolve => blocker.listen( 0, `0.0.0.0`, resolve ) )
    const child = start( root, blocker.address().port, `https://babysit.example.com` )
    try {
        await exited( child )
        assert.notEqual( child.exitCode, 0 )
        assert.equal( note( root ), null )
    } finally {
        child.kill( `SIGKILL` )
        blocker.close()
        fs.rmSync( root, { recursive: true, force: true } )
    }
} )

test( `a bad config still clears a stale note before exiting`, async () => {
    const root = make_bridge()
    const child = start( root, await free_port(), `not an origin` )
    try {
        await exited( child )
        assert.notEqual( child.exitCode, 0 )
        assert.equal( note( root ), null )
    } finally {
        fs.rmSync( root, { recursive: true, force: true } )
    }
} )

test( `a companion without an origin leaves another's note alone on shutdown`, async () => {
    const root = make_bridge()
    const child = start( root, await free_port(), null )
    try {
        assert.ok( await until( () => note( root ) === null ), `stale note cleared at start` )
        // Give it time to finish listening, then another companion announces
        await new Promise( resolve => setTimeout( resolve, 300 ) )
        fs.writeFileSync( join( root, `requests`, `origin.json` ), JSON.stringify( { origin: `https://public.example.com` } ) )
        child.kill( `SIGTERM` )
        await exited( child )
        assert.equal( note( root ), `https://public.example.com` )
    } finally {
        child.kill( `SIGKILL` )
        fs.rmSync( root, { recursive: true, force: true } )
    }
} )
