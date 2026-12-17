import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { prepare_clone_workspace } from '../src/clone.js'

const git = ( cwd, args ) => {
    const result = spawnSync( `git`, [ `-C`, cwd, `-c`, `user.name=t`, `-c`, `user.email=t@example.invalid`, ...args ], { encoding: `utf8` } )
    if( result.status !== 0 ) throw new Error( result.stderr )
    return result.stdout.trim()
}

const commit = ( repo, file, text ) => {
    writeFileSync( join( repo, file ), text )
    git( repo, [ `add`, file ] )
    git( repo, [ `commit`, `-q`, `-m`, file ] )
}

describe( `clone creation pulls the source branch`, () => {

    let root, remote, source, upstream, clones_dir, id = 0

    // remote (bare) <- upstream pushes new work; source is the user's checkout
    beforeEach( () => {
        root = mkdtempSync( join( tmpdir(), `babysit-clone-pull-` ) )
        remote = join( root, `remote.git` )
        source = join( root, `source` )
        upstream = join( root, `upstream` )
        clones_dir = join( root, `clones` )

        git( root, [ `init`, `-q`, `--bare`, `-b`, `main`, remote ] )
        mkdirSync( source )
        git( source, [ `init`, `-q`, `-b`, `main` ] )
        commit( source, `a.txt`, `one\n` )
        git( source, [ `remote`, `add`, `origin`, remote ] )
        git( source, [ `push`, `-q`, `-u`, `origin`, `main` ] )
        git( root, [ `clone`, `-q`, remote, upstream ] )
    } )

    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    const clone = () => prepare_clone_workspace( { source, clone_id: `pull-${ ++id }`, clones_dir, warn: () => {} } )
    const no_clone_made = () => expect( readdirSync( clones_dir ).filter( name => !name.startsWith( `.` ) ) ).toEqual( [] )

    it( `fast-forwards the base branch before branching`, () => {
        commit( upstream, `b.txt`, `two\n` )
        git( upstream, [ `push`, `-q` ] )

        const result = clone()

        expect( readFileSync( join( source, `b.txt` ), `utf8` ) ).toBe( `two\n` )
        expect( readFileSync( join( result.clone_path, `b.txt` ), `utf8` ) ).toBe( `two\n` )
        expect( git( source, [ `rev-parse`, `origin/main` ] ) ).toBe( git( source, [ `rev-parse`, `main` ] ) )
    } )

    it( `keeps uncommitted edits that do not collide`, () => {
        commit( upstream, `b.txt`, `two\n` )
        git( upstream, [ `push`, `-q` ] )
        writeFileSync( join( source, `a.txt` ), `local edit\n` )

        clone()

        expect( readFileSync( join( source, `a.txt` ), `utf8` ) ).toBe( `local edit\n` )
        expect( existsSync( join( source, `b.txt` ) ) ).toBe( true )
    } )

    it( `aborts with nothing changed when history diverged`, () => {
        commit( upstream, `b.txt`, `two\n` )
        git( upstream, [ `push`, `-q` ] )
        commit( source, `c.txt`, `local\n` )
        const before = { head: git( source, [ `rev-parse`, `HEAD` ] ), tracking: git( source, [ `rev-parse`, `origin/main` ] ) }

        expect( clone ).toThrow( /Clone aborted, nothing changed.*diverged/ )

        expect( git( source, [ `rev-parse`, `HEAD` ] ) ).toBe( before.head )
        expect( git( source, [ `rev-parse`, `origin/main` ] ) ).toBe( before.tracking )
        no_clone_made()
    } )

    it( `aborts with nothing changed when local edits collide`, () => {
        commit( upstream, `a.txt`, `remote edit\n` )
        git( upstream, [ `push`, `-q` ] )
        writeFileSync( join( source, `a.txt` ), `local edit\n` )
        const head = git( source, [ `rev-parse`, `HEAD` ] )

        expect( clone ).toThrow( /Clone aborted, nothing changed.*fast-forward refused/ )

        expect( git( source, [ `rev-parse`, `HEAD` ] ) ).toBe( head )
        expect( readFileSync( join( source, `a.txt` ), `utf8` ) ).toBe( `local edit\n` )
        no_clone_made()
    } )

    it( `aborts when the remote is unreachable`, () => {
        rmSync( remote, { recursive: true, force: true } )
        expect( clone ).toThrow( /Clone aborted, nothing changed.*fetch failed/ )
        no_clone_made()
    } )

    it( `skips branches without an upstream`, () => {
        git( source, [ `branch`, `--unset-upstream` ] )
        rmSync( remote, { recursive: true, force: true } )
        expect( existsSync( clone().clone_path ) ).toBe( true )
    } )

} )
