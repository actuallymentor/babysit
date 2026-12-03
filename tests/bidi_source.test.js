import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Raw bidi controls in source reorder what a reviewer sees (Trojan Source).
// Patterns that match them must spell them escaped: `\u202e`, never the character.
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const ROOT = new URL( `..`, import.meta.url ).pathname
const SOURCE = /\.(?:m?js|jsx|cjs|ts|tsx|json|css|html|sh|py)$/

const files = dir => readdirSync( dir, { withFileTypes: true } ).flatMap( entry => {
    const path = join( dir, entry.name )
    if( entry.isDirectory() ) return entry.name === `node_modules` || entry.name.startsWith( `.` ) ? [] : files( path )
    return SOURCE.test( entry.name ) ? [ path ] : []
} )

test( `no raw bidi control characters in src/, web/src or web/server`, () => {
    const scanned = [ `src`, `web/src`, `web/server` ].flatMap( dir => files( join( ROOT, dir ) ) )
    expect( scanned.length ).toBeGreaterThan( 50 )
    const offenders = scanned.flatMap( path => readFileSync( path, `utf8` ).split( `\n` )
        .flatMap( ( line, index ) => BIDI.test( line ) ? [ `${ path.slice( ROOT.length ) }:${ index + 1 }` ] : [] ) )
    expect( offenders ).toEqual( [] )
} )
