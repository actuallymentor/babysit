import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { prepare_clone_workspace } from '../src/clone.js'

// Hermetic: the user's global git config must not leak into the fixtures,
// and this override must not leak into other test files sharing the process
const HERMETIC = { GIT_CONFIG_GLOBAL: `/dev/null`, GIT_CONFIG_NOSYSTEM: `1` }
const saved = {}

beforeAll( () => {
    for( const key in HERMETIC ) {
        saved[ key ] = process.env[ key ]
        process.env[ key ] = HERMETIC[ key ]
    }
} )

afterAll( () => {
    for( const key in HERMETIC ) {
        if( saved[ key ] === undefined ) delete process.env[ key ]
        else process.env[ key ] = saved[ key ]
    }
} )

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
        writeFileSync( join( source, `.git`, `ORIG_HEAD` ), `${ head }\n` )

        expect( clone ).toThrow( /Clone aborted, nothing changed.*fast-forward refused/ )

        expect( readFileSync( join( source, `.git`, `ORIG_HEAD` ), `utf8` ) ).toBe( `${ head }\n` )
        expect( git( source, [ `status`, `--porcelain` ] ) ).toBe( `M a.txt` )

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

    const push_upstream_change = ( file = `b.txt`, text = `two\n` ) => {
        commit( upstream, file, text )
        git( upstream, [ `push`, `-q` ] )
    }

    it( `refuses colliding edits even with merge.autoStash`, () => {
        push_upstream_change( `a.txt`, `remote edit\n` )
        git( source, [ `config`, `merge.autoStash`, `true` ] )
        writeFileSync( join( source, `a.txt` ), `local edit\n` )

        expect( clone ).toThrow( /nothing changed/ )

        expect( readFileSync( join( source, `a.txt` ), `utf8` ) ).toBe( `local edit\n` )
        expect( git( source, [ `stash`, `list` ] ) ).toBe( `` )
    } )

    it( `never runs the source's hooks`, () => {
        push_upstream_change()
        const hook = join( source, `.git`, `hooks`, `post-merge` )
        writeFileSync( hook, `#!/bin/sh\ntouch hook-ran\n` )
        chmodSync( hook, 0o755 )

        clone()

        expect( existsSync( join( source, `b.txt` ) ) ).toBe( true )
        expect( existsSync( join( source, `hook-ran` ) ) ).toBe( false )
    } )

    it( `aborts during an in-progress merge`, () => {
        writeFileSync( join( source, `.git`, `MERGE_HEAD` ), `${ git( source, [ `rev-parse`, `HEAD` ] ) }\n` )
        expect( clone ).toThrow( /nothing changed.*in progress/ )
        no_clone_made()
    } )

    it( `leaves FETCH_HEAD and no scratch refs behind`, () => {
        writeFileSync( join( source, `.git`, `FETCH_HEAD` ), `sentinel\n` )
        push_upstream_change()

        clone()

        expect( readFileSync( join( source, `.git`, `FETCH_HEAD` ), `utf8` ) ).toBe( `sentinel\n` )
        expect( git( source, [ `for-each-ref`, `refs/babysit` ] ) ).toBe( `` )
    } )

    it( `keeps local commits that are ahead of the remote`, () => {
        push_upstream_change()
        git( source, [ `pull`, `-q`, `--ff-only` ] )
        commit( source, `c.txt`, `local\n` )
        const head = git( source, [ `rev-parse`, `HEAD` ] )

        clone()

        expect( git( source, [ `rev-parse`, `HEAD` ] ) ).toBe( head )
    } )

    it( `skips branches tracking a local branch`, () => {
        git( source, [ `switch`, `-q`, `-c`, `feature`, `--track`, `main` ] )
        commit( source, `c.txt`, `feature\n` )
        git( source, [ `switch`, `-q`, `main` ] )
        git( source, [ `reset`, `-q`, `--hard`, `HEAD` ] )
        commit( source, `d.txt`, `main moved\n` )
        git( source, [ `switch`, `-q`, `feature` ] )
        rmSync( remote, { recursive: true, force: true } )

        expect( existsSync( clone().clone_path ) ).toBe( true )
    } )

    it( `never pulls for fork snapshots`, () => {
        push_upstream_change()
        prepare_clone_workspace( { source, clone_id: `pull-snap`, clones_dir, snapshot: true, warn: () => {} } )
        expect( existsSync( join( source, `b.txt` ) ) ).toBe( false )
    } )

    it( `never overwrites an ignored local file`, () => {
        commit( upstream, `.gitignore`, `.env\n` )
        writeFileSync( join( upstream, `.env` ), `committed\n` )
        git( upstream, [ `add`, `-f`, `.env` ] )
        git( upstream, [ `commit`, `-q`, `-m`, `env` ] )
        git( upstream, [ `push`, `-q` ] )
        writeFileSync( join( source, `.git`, `info`, `exclude` ), `.env\n` )
        writeFileSync( join( source, `.env` ), `SECRET=1\n` )

        try {
            clone()
        } catch {
            // Refusing is fine too; only the file matters
        }

        expect( readFileSync( join( source, `.env` ), `utf8` ) ).toBe( `SECRET=1\n` )
    } )

} )
