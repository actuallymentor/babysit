import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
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

    let warnings = []
    beforeEach( () => warnings = [] )

    const clone = () => prepare_clone_workspace( { source, clone_id: `pull-${ ++id }`, clones_dir, warn: message => warnings.push( message ) } )

    // A refused update never blocks the clone: it warns and branches from local history
    const clones_locally = pattern => {
        const result = clone()
        expect( existsSync( result.clone_path ) ).toBe( true )
        expect( warnings.join( `\n` ) ).toMatch( pattern )
        return result
    }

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

    it( `clones from local history when history diverged`, () => {
        commit( upstream, `b.txt`, `two\n` )
        git( upstream, [ `push`, `-q` ] )
        commit( source, `c.txt`, `local\n` )
        const before = { head: git( source, [ `rev-parse`, `HEAD` ] ), tracking: git( source, [ `rev-parse`, `origin/main` ] ) }

        const result = clones_locally( /Could not update main from origin.*diverged.*cloning from local history/ )

        expect( git( source, [ `rev-parse`, `HEAD` ] ) ).toBe( before.head )
        expect( git( source, [ `rev-parse`, `origin/main` ] ) ).toBe( before.tracking )
        expect( existsSync( join( result.clone_path, `c.txt` ) ) ).toBe( true )
    } )

    it( `leaves colliding local edits alone`, () => {
        commit( upstream, `a.txt`, `remote edit\n` )
        git( upstream, [ `push`, `-q` ] )
        writeFileSync( join( source, `a.txt` ), `local edit\n` )
        const head = git( source, [ `rev-parse`, `HEAD` ] )
        writeFileSync( join( source, `.git`, `ORIG_HEAD` ), `${ head }\n` )

        clones_locally( /fast-forward refused/ )

        expect( readFileSync( join( source, `.git`, `ORIG_HEAD` ), `utf8` ) ).toBe( `${ head }\n` )
        expect( git( source, [ `status`, `--porcelain` ] ) ).toBe( `M a.txt` )

        expect( git( source, [ `rev-parse`, `HEAD` ] ) ).toBe( head )
        expect( readFileSync( join( source, `a.txt` ), `utf8` ) ).toBe( `local edit\n` )
    } )

    it( `clones anyway when the remote is unreachable`, () => {
        rmSync( remote, { recursive: true, force: true } )
        clones_locally( /fetch failed/ )
    } )

    // core.sshCommand written by an agent in the container (ssh -i /workspace/.ssh_key)
    // must reach the same files through the host path of the source
    it( `maps container /workspace paths in core.sshCommand to the source`, () => {
        const log = join( root, `ssh-args` )
        writeFileSync( join( source, `fake-ssh` ), `#!/bin/sh\necho "$@" > ${ log }\necho "Warning: noise" >&2\necho "denied (publickey)" >&2\nexit 255\n` )
        chmodSync( join( source, `fake-ssh` ), 0o755 )
        git( source, [ `remote`, `set-url`, `origin`, `ssh://git@example.invalid/repo.git` ] )
        git( source, [ `config`, `core.sshCommand`, `/workspace/fake-ssh -i /workspace/.ssh_key` ] )

        clones_locally( /fetch failed: .*denied \(publickey\)/ )

        expect( readFileSync( log, `utf8` ) ).toContain( `-i ${ source }/.ssh_key` )
    } )

    it( `runs ssh non-interactively, after the user's own options`, () => {
        const log = join( root, `ssh-args` )
        const bin = join( root, `bin` )
        mkdirSync( bin )
        writeFileSync( join( bin, `ssh` ), `#!/bin/sh\necho "$@" > ${ log }\nexit 255\n` )
        chmodSync( join( bin, `ssh` ), 0o755 )
        git( source, [ `remote`, `set-url`, `origin`, `ssh://git@example.invalid/repo.git` ] )
        git( source, [ `config`, `core.sshCommand`, `ssh -i /workspace/.ssh_key` ] )

        const path = process.env.PATH
        process.env.PATH = `${ bin }:${ path }`
        try {
            clones_locally( /fetch failed/ )
        } finally {
            process.env.PATH = path
        }

        expect( readFileSync( log, `utf8` ) ).toMatch( new RegExp( `^-i ${ source }/\\.ssh_key -o BatchMode=yes -o ConnectTimeout=15 ` ) )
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

        clones_locally( /fast-forward refused/ )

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

    it( `skips the update during an in-progress merge`, () => {
        push_upstream_change()
        writeFileSync( join( source, `.git`, `MERGE_HEAD` ), `${ git( source, [ `rev-parse`, `HEAD` ] ) }\n` )
        clones_locally( /in progress/ )
        expect( existsSync( join( source, `b.txt` ) ) ).toBe( false )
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
