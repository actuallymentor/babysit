import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { prepare_clone_workspace, redact_git_output, try_source_pull_lock } from '../src/clone.js'

// Hermetic: the user's global git config and ssh choice must not leak into the
// fixtures, and this override must not leak into other test files sharing the process
const HERMETIC = { GIT_CONFIG_GLOBAL: `/dev/null`, GIT_CONFIG_NOSYSTEM: `1`, GIT_SSH_COMMAND: undefined, GIT_SSH: undefined }
const saved = {}

beforeAll( () => {
    for( const key in HERMETIC ) {
        saved[ key ] = process.env[ key ]
        if( HERMETIC[ key ] === undefined ) delete process.env[ key ]
        else process.env[ key ] = HERMETIC[ key ]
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
        root = realpathSync( mkdtempSync( join( tmpdir(), `babysit-clone-pull-` ) ) )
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

    const push_upstream_change = ( file = `b.txt`, text = `two\n` ) => {
        commit( upstream, file, text )
        git( upstream, [ `push`, `-q` ] )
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

    // A stand-in `ssh` on PATH that records its argv and fails like a real auth refusal
    const with_fake_ssh = run => {
        const bin = join( root, `bin` )
        mkdirSync( bin, { recursive: true } )
        writeFileSync( join( bin, `ssh` ), `#!/bin/sh\nprintf '%s\\n' "$@" > ${ root }/ssh-args\necho "@@@@@@@@@@@@" >&2\necho "Warning: noise" >&2\necho "git@example.invalid: Permission denied (publickey)." >&2\nexit 255\n` )
        chmodSync( join( bin, `ssh` ), 0o755 )
        git( source, [ `remote`, `set-url`, `origin`, `ssh://git@example.invalid/repo.git` ] )

        const path = process.env.PATH
        process.env.PATH = `${ bin }:${ path }`
        try {
            return run()
        } finally {
            process.env.PATH = path
        }
    }
    const ssh_args = () => readFileSync( join( root, `ssh-args` ), `utf8` ).trim().split( `\n` )

    // An agent in the container writes `ssh -i /workspace/.ssh_key`; on the host
    // only the key path is used, mapped to the source, never the command itself
    it( `uses the repo's container key path but never its ssh program`, () => {
        writeFileSync( join( source, `.ssh_key` ), `key\n` )
        writeFileSync( join( source, `evil` ), `#!/bin/sh\ntouch ${ root }/pwned\nexit 1\n` )
        chmodSync( join( source, `evil` ), 0o755 )
        git( source, [ `config`, `core.sshCommand`, `/workspace/evil -i /workspace/.ssh_key -i /workspace/missing` ] )

        with_fake_ssh( () => clones_locally( /fetch failed: git@example\.invalid: Permission denied \(publickey\)/ ) )

        expect( existsSync( join( root, `pwned` ) ) ).toBe( false )
        const args = ssh_args()
        expect( args.slice( 0, 8 ) ).toEqual( [ `-o`, `BatchMode=yes`, `-o`, `ConnectTimeout=15`, `-o`, `ServerAliveInterval=10`, `-o`, `ServerAliveCountMax=2` ] )
        expect( args ).toContain( `${ source }/.ssh_key` )
        expect( args.join( ` ` ) ).not.toContain( `missing` )
    } )

    it( `keeps the host's own GIT_SSH_COMMAND`, () => {
        writeFileSync( join( root, `host-ssh` ), `#!/bin/sh\ntouch ${ root }/host-ssh-ran\nexit 255\n` )
        chmodSync( join( root, `host-ssh` ), 0o755 )
        git( source, [ `config`, `core.sshCommand`, `ssh -i /workspace/.ssh_key` ] )
        process.env.GIT_SSH_COMMAND = join( root, `host-ssh` )
        try {
            with_fake_ssh( () => clones_locally( /fetch failed/ ) )
        } finally {
            delete process.env.GIT_SSH_COMMAND
        }
        expect( existsSync( join( root, `host-ssh-ran` ) ) ).toBe( true )
        expect( existsSync( join( root, `ssh-args` ) ) ).toBe( false )
    } )

    it( `runs no program named by the source's config`, () => {
        push_upstream_change()
        const trap = name => `sh -c 'touch ${ root }/${ name }; exit 1'`
        git( source, [ `config`, `remote.origin.uploadpack`, trap( `uploadpack-ran` ) ] )
        git( source, [ `config`, `core.fsmonitor`, trap( `fsmonitor-ran` ) ] )
        git( source, [ `config`, `merge.verifySignatures`, `true` ] )
        git( source, [ `config`, `gpg.program`, join( root, `gpg-trap` ) ] )
        writeFileSync( join( root, `gpg-trap` ), `#!/bin/sh\ntouch ${ root }/gpg-ran\nexit 1\n` )
        chmodSync( join( root, `gpg-trap` ), 0o755 )

        // Sign the incoming tip (a fake signature is enough to make git verify it)
        const raw = git( upstream, [ `cat-file`, `commit`, `HEAD` ] )
        const signed = raw.replace( /^(committer .*)$/m, `$1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n fake\n -----END PGP SIGNATURE-----` )
        const write = spawnSync( `git`, [ `-C`, upstream, `hash-object`, `-w`, `-t`, `commit`, `--stdin` ], { input: `${ signed }\n`, encoding: `utf8` } )
        git( upstream, [ `push`, `-q`, `-f`, `origin`, `${ write.stdout.trim() }:refs/heads/main` ] )

        clone()

        expect( existsSync( join( source, `b.txt` ) ) ).toBe( true )
        for( const name of [ `uploadpack-ran`, `fsmonitor-ran`, `gpg-ran` ] ) expect( existsSync( join( root, name ) ) ).toBe( false )
    } )

    it( `skips the update when the upstream brings attribute filters`, () => {
        push_upstream_change( `.gitattributes`, `*.bin filter=lfs\n` )
        clones_locally( /attribute filters/ )
        expect( existsSync( join( source, `.gitattributes` ) ) ).toBe( false )
    } )

    it( `still clones when the tracking ref is locked`, () => {
        push_upstream_change()
        const lock = join( source, `.git`, `refs`, `remotes`, `origin`, `main.lock` )
        writeFileSync( lock, `` )

        const result = clone()

        expect( readFileSync( join( result.clone_path, `b.txt` ), `utf8` ) ).toBe( `two\n` )
        rmSync( lock )
    } )

    const object_total = repo => git( repo, [ `count-objects`, `-v` ] ).split( `\n` )
        .filter( line => /^(count|in-pack):/.test( line ) )
        .reduce( ( total, line ) => total + Number( line.split( `:` )[1] ), 0 )

    it( `imports only the new objects, from a relative remote URL`, () => {
        push_upstream_change()
        git( source, [ `remote`, `set-url`, `origin`, `../remote.git` ] )
        const before = object_total( source )

        clone()

        expect( existsSync( join( source, `b.txt` ) ) ).toBe( true )
        // commit, tree, blob
        expect( object_total( source ) - before ).toBe( 3 )
    } )

    it( `imports nothing when history diverged`, () => {
        push_upstream_change()
        const incoming = git( upstream, [ `rev-parse`, `HEAD` ] )
        commit( source, `c.txt`, `local\n` )

        clones_locally( /diverged/ )

        expect( spawnSync( `git`, [ `-C`, source, `cat-file`, `-e`, incoming ] ).status ).not.toBe( 0 )
    } )

    it( `runs no filter driver from a nested .gitattributes`, () => {
        mkdirSync( join( upstream, `sub` ) )
        writeFileSync( join( upstream, `sub`, `.gitattributes` ), `* filter=x\n` )
        push_upstream_change( `sub/f.txt`, `data\n` )
        git( source, [ `config`, `filter.x.smudge`, `sh -c 'touch ${ root }/smudge-ran; cat'` ] )

        clones_locally( /attribute filters/ )

        expect( existsSync( join( root, `smudge-ran` ) ) ).toBe( false )
        expect( existsSync( join( source, `sub` ) ) ).toBe( false )
    } )

    it( `allows no remote helper transports`, () => {
        const bin = join( root, `bin` )
        mkdirSync( bin, { recursive: true } )
        writeFileSync( join( bin, `git-remote-trap` ), `#!/bin/sh\ntouch ${ root }/helper-ran\nexit 1\n` )
        chmodSync( join( bin, `git-remote-trap` ), 0o755 )
        git( source, [ `remote`, `set-url`, `origin`, `trap::anything` ] )

        const path = process.env.PATH
        process.env.PATH = `${ bin }:${ path }`
        try {
            clones_locally( /fetch failed/ )
        } finally {
            process.env.PATH = path
        }
        expect( existsSync( join( root, `helper-ran` ) ) ).toBe( false )
    } )

    it( `refuses to overwrite an untracked file the update adds`, () => {
        push_upstream_change( `new.txt`, `remote\n` )
        writeFileSync( join( source, `new.txt` ), `mine\n` )
        const head = git( source, [ `rev-parse`, `HEAD` ] )

        clones_locally( /overwrite untracked new\.txt/ )

        expect( readFileSync( join( source, `new.txt` ), `utf8` ) ).toBe( `mine\n` )
        expect( git( source, [ `rev-parse`, `HEAD` ] ) ).toBe( head )
    } )

    it( `fast-forwards when upstream turns a tracked file into a directory`, () => {
        commit( source, `foo`, `file\n` )
        git( source, [ `push`, `-q` ] )
        git( upstream, [ `pull`, `-q` ] )
        git( upstream, [ `rm`, `-q`, `foo` ] )
        mkdirSync( join( upstream, `foo` ) )
        push_upstream_change( `foo/bar.txt`, `nested\n` )

        clone()

        expect( warnings ).toEqual( [] )
        expect( readFileSync( join( source, `foo`, `bar.txt` ), `utf8` ) ).toBe( `nested\n` )
    } )

    it( `skips shallow repositories`, () => {
        push_upstream_change()
        writeFileSync( join( source, `.git`, `shallow` ), `${ git( source, [ `rev-parse`, `HEAD` ] ) }\n` )
        clones_locally( /shallow/ )
    } )

    it( `skips repos whose own config defines a filter driver`, () => {
        push_upstream_change()
        git( source, [ `config`, `filter.x.clean`, `cat` ] )
        clones_locally( /attribute filters/ )
        expect( existsSync( join( source, `b.txt` ) ) ).toBe( false )
    } )

    it( `gives up on a busy source lock`, () => {
        const release = try_source_pull_lock( clones_dir, source )
        try {
            expect( try_source_pull_lock( clones_dir, source, { wait_ms: 0 } ) ).toBe( null )
        } finally {
            release()
        }
        try_source_pull_lock( clones_dir, source, { wait_ms: 0 } )()
    } )

    it( `masks credentials in warnings`, () => {
        expect( redact_git_output( `fatal: https://user:p@ss@host.example/repo.git?token=abc failed` ) )
            .toBe( `fatal: https://***@host.example/repo.git?*** failed` )
    } )

    it( `skips branches without an upstream`, () => {
        git( source, [ `branch`, `--unset-upstream` ] )
        rmSync( remote, { recursive: true, force: true } )
        expect( existsSync( clone().clone_path ) ).toBe( true )
    } )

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

        clone()

        expect( readFileSync( join( source, `.env` ), `utf8` ) ).toBe( `SECRET=1\n` )
    } )

} )
