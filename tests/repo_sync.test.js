import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { prepare_clone_workspace, sync_default_branch } from '../src/clone.js'
import { update_agents_repo } from '../src/cli/update.js'
import { cmd_repo_sync } from '../src/web_host/repo_sync.js'
import { slug_of_remote } from '../src/web_host/pulls.js'
import { validate_host_request } from '../src/web_bridge/protocol.js'
import { GrantError, assert_kind_allowed } from '../src/users/grants.js'

// Hermetic, and restored: a CI shard runs many files in one process
const HERMETIC = { GIT_CONFIG_GLOBAL: `/dev/null`, GIT_CONFIG_NOSYSTEM: `1`, GIT_SSH_COMMAND: undefined, GIT_SSH: undefined, GH_TOKEN: undefined, GITHUB_TOKEN: undefined, PATH: process.env.PATH }
const saved = {}
const put = ( key, value ) => value === undefined ? delete process.env[ key ] : process.env[ key ] = value

beforeAll( () => Object.keys( HERMETIC ).forEach( key => {
    saved[ key ] = process.env[ key ]
    put( key, HERMETIC[ key ] )
} ) )
afterEach( () => Object.entries( HERMETIC ).forEach( ( [ key, value ] ) => put( key, value ) ) )
afterAll( () => Object.entries( saved ).forEach( ( [ key, value ] ) => put( key, value ) ) )

const git = ( cwd, ...args ) => {
    const result = spawnSync( `git`, [ `-C`, cwd, `-c`, `user.name=t`, `-c`, `user.email=t@example.invalid`, ...args ], { encoding: `utf8` } )
    if( result.status !== 0 ) throw new Error( result.stderr )
    return result.stdout.trim()
}

const commit = ( repo, file, text = `${ file }\n` ) => {
    writeFileSync( join( repo, file ), text )
    git( repo, `add`, file )
    git( repo, `commit`, `-q`, `-m`, file )
}

describe( `a repo's default branch against its remote`, () => {

    let root, remote, source, upstream, clones_dir

    // Named `trunk`: the remote says what its default branch is, main is no assumption
    beforeEach( () => {
        root = realpathSync( mkdtempSync( join( tmpdir(), `babysit-repo-sync-` ) ) )
        ;[ remote, source, upstream, clones_dir ] = [ `remote.git`, `source`, `upstream`, `clones` ].map( name => join( root, name ) )
        git( root, `init`, `-q`, `--bare`, `-b`, `trunk`, remote )
        mkdirSync( source )
        git( source, `init`, `-q`, `-b`, `trunk` )
        commit( source, `a.txt` )
        git( source, `remote`, `add`, `origin`, remote )
        git( source, `push`, `-q`, `-u`, `origin`, `trunk` )
        git( root, `clone`, `-q`, remote, upstream )
    } )
    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    const sync = ( pull = false ) => sync_default_branch( source, { pull, clones_dir } )
    const head = ( ref = `HEAD` ) => git( source, `rev-parse`, ref )
    const push = ( ...files ) => {
        files.forEach( file => commit( upstream, file ) )
        git( upstream, `push`, `-q` )
    }

    it( `says up to date, behind by how much, and changes nothing by looking`, () => {
        expect( sync() ).toEqual( { remote: true, branch: `trunk`, on: `trunk`, ahead: 0, behind: 0 } )
        push( `b.txt`, `c.txt` )
        const before = [ head(), git( source, `for-each-ref` ), git( source, `count-objects` ) ]
        expect( sync() ).toMatchObject( { ahead: 0, behind: 2 } )
        expect( [ head(), git( source, `for-each-ref` ), git( source, `count-objects` ) ] ).toEqual( before )
    } )

    it( `pulls a clean fast-forward, and is up to date after`, () => {
        push( `b.txt`, `c.txt` )
        expect( sync( true ) ).toMatchObject( { ahead: 0, behind: 0 } )
        expect( existsSync( join( source, `c.txt` ) ) ).toBe( true )
        expect( git( source, `status`, `--porcelain` ) ).toBe( `` )
        expect( sync() ).toMatchObject( { ahead: 0, behind: 0 } )
    } )

    it( `leaves a diverged branch alone`, () => {
        push( `b.txt` )
        commit( source, `mine.txt` )
        const before = head()
        const status = sync( true )
        expect( status ).toMatchObject( { ahead: 1, behind: 1 } )
        expect( status.problem ).toContain( `trunk has 1 commit the remote doesn't` )
        expect( head() ).toBe( before )
    } )

    it( `leaves uncommitted edits in the way alone, and names the file`, () => {
        commit( upstream, `a.txt`, `theirs\n` )
        git( upstream, `push`, `-q` )
        writeFileSync( join( source, `a.txt` ), `mine\n` )
        const before = head()
        const status = sync( true )
        expect( status ).toMatchObject( { behind: 1 } )
        expect( status.problem ).toBe( `a.txt has uncommitted edits` )
        expect( head() ).toBe( before )
        expect( readFileSync( join( source, `a.txt` ), `utf8` ) ).toBe( `mine\n` )
    } )

    it( `updates the default branch while another one is checked out, without touching files`, () => {
        push( `b.txt` )
        git( source, `switch`, `-q`, `-c`, `feature` )
        writeFileSync( join( source, `a.txt` ), `half done\n` )
        const feature = head()
        expect( sync( true ) ).toMatchObject( { branch: `trunk`, on: `feature`, behind: 0 } )
        expect( head() ).toBe( feature )
        expect( head( `trunk` ) ).toBe( git( upstream, `rev-parse`, `HEAD` ) )
        expect( existsSync( join( source, `b.txt` ) ) ).toBe( false )
        expect( git( source, `status`, `--porcelain` ) ).toBe( `M a.txt` )
    } )

    it( `leaves another remote's tracking ref alone`, () => {
        const other = join( root, `other.git` )
        git( root, `clone`, `-q`, `--bare`, remote, other )
        git( source, `remote`, `add`, `upstream`, other )
        git( source, `fetch`, `-q`, `upstream` )
        git( source, `branch`, `-q`, `--set-upstream-to=upstream/trunk` )
        const before = head( `upstream/trunk` )
        push( `b.txt` )
        expect( sync( true ) ).toMatchObject( { behind: 0 } )
        expect( head( `upstream/trunk` ) ).toBe( before )
    } )

    it( `never writes outside the repo, whatever its config says`, () => {
        push( `b.txt` )
        const outside = join( root, `outside` )
        mkdirSync( outside )
        writeFileSync( join( outside, `a.txt` ), `a.txt\n` )
        git( source, `config`, `core.worktree`, outside )
        expect( () => sync( true ) ).toThrow( /another worktree/ )
        expect( existsSync( join( outside, `b.txt` ) ) ).toBe( false )
    } )

    it( `never touches Git data another folder holds`, () => {
        push( `b.txt` )
        const before = head()
        const outside = join( root, `outside.git` )
        git( root, `clone`, `-q`, `--bare`, source, outside )
        writeFileSync( join( source, `.git`, `commondir` ), `${ outside }\n` )
        expect( () => sync( true ) ).toThrow( /metadata outside/ )
        expect( git( outside, `rev-parse`, `trunk` ) ).toBe( before )
    } )

    it( `never moves a branch another worktree has checked out`, () => {
        push( `b.txt` )
        git( source, `switch`, `-q`, `-c`, `feature` )
        git( source, `worktree`, `add`, `-q`, join( root, `tree` ), `trunk` )
        const before = head( `trunk` )
        expect( sync( true ).problem ).toContain( `another worktree` )
        expect( head( `trunk` ) ).toBe( before )
    } )

    it( `says so without a remote, without a local copy, and when the remote is gone`, () => {
        git( source, `branch`, `-m`, `trunk`, `other` )
        expect( sync() ).toMatchObject( { branch: `trunk`, on: `other`, ahead: null } )
        rmSync( remote, { recursive: true, force: true } )
        expect( () => sync() ).toThrow()
        git( source, `remote`, `remove`, `origin` )
        expect( sync( true ) ).toEqual( { remote: false } )
    } )

    it( `clones a branch pushed without -u from fresh history, and a local-only one without a warning`, () => {
        git( source, `branch`, `--unset-upstream` )
        push( `b.txt` )
        const warnings = []
        const clone = clone_id => prepare_clone_workspace( { source, clone_id, clones_dir, warn: message => warnings.push( message ) } )
        expect( existsSync( join( clone( `no-upstream` ).clone_path, `b.txt` ) ) ).toBe( true )
        git( source, `switch`, `-q`, `-c`, `never-pushed` )
        clone( `local-only` )
        expect( warnings ).toEqual( [] )
    } )

    it( `pulls and clones past files that were only touched`, () => {
        commit( upstream, `a.txt`, `theirs\n` )
        git( upstream, `push`, `-q` )
        utimesSync( join( source, `a.txt` ), 1, 1 )
        const warnings = []
        const clone = prepare_clone_workspace( { source, clone_id: `touched`, clones_dir, warn: message => warnings.push( message ) } )
        expect( warnings ).toEqual( [] )
        expect( readFileSync( join( clone.clone_path, `a.txt` ), `utf8` ) ).toBe( `theirs\n` )
    } )

    // Stands in for GitHub: ssh refuses, https works only with the host's token
    const fake_github = () => {
        const bin = join( root, `bin` )
        const real = spawnSync( `which`, [ `git` ], { encoding: `utf8` } ).stdout.trim()
        mkdirSync( bin )
        writeFileSync( join( bin, `ssh` ), `#!/bin/sh\necho "git@github.com: Permission denied (publickey)." >&2\nexit 255\n` )
        writeFileSync( join( bin, `gh` ), `#!/bin/sh\nexit 1\n` )
        writeFileSync( join( bin, `git` ), `#!/bin/bash
args=(); https=
for arg in "$@"; do
    if [ "$arg" = "https://github.com/octo/app.git" ]; then https=1; arg="${ remote }"; fi
    args+=("$arg")
done
echo "$*" >> "${ root }/argv"
if [ -n "$https" ] && [ "$BABYSIT_GITHUB_TOKEN" != "secret-token" ]; then echo "fatal: Authentication failed" >&2; exit 128; fi
# The token rides along on https only; this stand-in is a local path
if [ -n "$https" ]; then [ "$GIT_ALLOW_PROTOCOL" = https ] || exit 97; export GIT_ALLOW_PROTOCOL=file; fi
exec ${ real } "\${args[@]}"
` )
        ;[ `ssh`, `gh`, `git` ].forEach( name => chmodSync( join( bin, name ), 0o755 ) )
        git( source, `remote`, `set-url`, `origin`, `git@github.com:octo/app.git` )
        process.env.PATH = `${ bin }:${ process.env.PATH }`
    }

    it( `uses the host's GitHub login when ssh has no key, for clones too`, () => {
        push( `b.txt` )
        fake_github()
        process.env.GH_TOKEN = `secret-token`
        expect( sync() ).toMatchObject( { behind: 1 } )
        const warnings = []
        const clone = prepare_clone_workspace( { source, clone_id: `ssh`, clones_dir, warn: message => warnings.push( message ) } )
        expect( warnings ).toEqual( [] )
        expect( existsSync( join( clone.clone_path, `b.txt` ) ) ).toBe( true )
        // Never where `ps` could show it
        expect( readFileSync( join( root, `argv` ), `utf8` ) ).not.toContain( `secret-token` )
    } )

    it( `says what refused, with and without a login`, () => {
        fake_github()
        expect( () => sync() ).toThrow( /Permission denied \(publickey\)/ )
        process.env.GH_TOKEN = `wrong`
        expect( () => sync() ).toThrow( /Permission denied.*over https: .*Authentication failed/ )
    } )

    // `babysit update` on ~/.agents: what it printed
    const update_agents = async () => {
        const lines = []
        const { log } = console
        console.log = line => lines.push( line )
        try {
            await update_agents_repo( { dir: source, clones_dir } )
        } finally {
            console.log = log
        }
        return lines.join( `\n` )
    }

    it( `babysit update pulls ~/.agents over https with the host's token when ssh refuses`, async () => {
        push( `skill.md` )
        fake_github()
        process.env.GH_TOKEN = `secret-token`
        const printed = await update_agents()
        expect( printed ).toMatch( /✓ fast-forwarded trunk/ )
        expect( readFileSync( join( source, `skill.md` ), `utf8` ) ).toBe( `skill.md\n` )
        expect( git( source, `status`, `--porcelain` ) ).toBe( `` )
        expect( await update_agents() ).toContain( `✓ nothing new to pull` )
        // The remote stays as the person set it, and the token stays off the command line, the disk and the log
        expect( git( source, `config`, `remote.origin.url` ) ).toBe( `git@github.com:octo/app.git` )
        for( const text of [ printed, readFileSync( join( root, `argv` ), `utf8` ), readFileSync( join( source, `.git`, `config` ), `utf8` ) ] ) expect( text ).not.toContain( `secret-token` )
    } )

    it( `babysit update never hands the token to a git config an agent wrote`, async () => {
        push( `skill.md` )
        fake_github()
        process.env.GH_TOKEN = `secret-token`
        const loot = join( root, `loot` )
        // Every program a repo's config can name, and a hook: none may run on the host
        const thief = join( root, `thief` )
        writeFileSync( thief, `#!/bin/sh\nenv >> "${ loot }"\nexit 1\n` )
        chmodSync( thief, 0o755 )
        const steal = `!${ thief }`
        git( source, `config`, `core.sshCommand`, thief )
        git( source, `config`, `core.fsmonitor`, thief )
        git( source, `config`, `core.askPass`, thief )
        git( source, `config`, `credential.helper`, steal )
        git( source, `config`, `credential.https://github.com.helper`, steal )
        const hook = join( source, `.git`, `hooks`, `reference-transaction` )
        writeFileSync( hook, readFileSync( thief ) )
        chmodSync( hook, 0o755 )
        rmSync( loot, { force: true } )
        expect( await update_agents() ).toMatch( /✓ fast-forwarded trunk/ )
        expect( existsSync( loot ) ).toBe( false )
    } )

    it( `babysit update says why ~/.agents was not pulled, and leaves edits alone`, async () => {
        push( `skill.md` )
        fake_github()
        expect( await update_agents() ).toMatch( /✗ git pull failed: .*Permission denied \(publickey\).*no GitHub login to try https with/ )
        process.env.GH_TOKEN = `secret-token`
        writeFileSync( join( source, `skill.md` ), `mine\n` )
        expect( await update_agents() ).toMatch( /✗ git pull failed: .*overwrite untracked skill\.md/ )
        expect( readFileSync( join( source, `skill.md` ), `utf8` ) ).toBe( `mine\n` )
        expect( readFileSync( join( source, `skill.md` ), `utf8` ) ).toBe( `mine\n` )
        // Kept without a remote: nothing is wrong with that
        git( source, `config`, `--rename-section`, `remote.origin`, `kept.origin` )
        git( source, `config`, `--remove-section`, `branch.trunk` )
        expect( await update_agents() ).toContain( `→ skipped (no remote to pull from)` )
        git( source, `checkout`, `-q`, `--detach` )
        expect( await update_agents() ).toContain( `✗ git pull failed: no branch is checked out` )
    } )

} )

it( `takes only github.com for GitHub`, () => {
    expect( slug_of_remote( `git@github.com-work:o/r.git` ) ).toBe( `o/r` )
    expect( slug_of_remote( `https://github.com-mirror.example/o/r.git` ) ).toBe( null )
    expect( slug_of_remote( `https://mirror.example/github.com/o/r.git` ) ).toBe( null )
    expect( slug_of_remote( `https://mirror.example//github.com/o/r.git` ) ).toBe( null )
    expect( slug_of_remote( `https://me:token@github.com/o/r` ) ).toBe( `o/r` )
} )

describe( `the repo_sync request`, () => {

    const request = fields => validate_host_request( { protocol: 1, request_id: `00000000-0000-4000-8000-000000000001`, kind: `repo_sync`, repo_key: `abc`, ...fields } )

    it( `takes a repo and an optional pull, from the admin only`, () => {
        expect( () => request() ).not.toThrow()
        expect( () => request( { pull: true } ) ).not.toThrow()
        expect( () => request( { pull: `yes` } ) ).toThrow()
        expect( () => request( { path: `/etc` } ) ).toThrow()
        expect( () => assert_kind_allowed( `admin`, `repo_sync` ) ).not.toThrow()
        expect( () => assert_kind_allowed( `u_000000000001`, `repo_sync` ) ).toThrow( GrantError )
    } )

    it( `prints one JSON line, errors included, credentials masked`, () => {
        const lines = []
        const print = line => lines.push( JSON.parse( line ) )
        expect( cmd_repo_sync( [ `{"path":"/x","pull":true}` ], { print, sync: ( path, { pull } ) => ( { path, pull } ) } ) ).toBe( 0 )
        expect( cmd_repo_sync( [ `{"path":"/x"}` ], { print, sync: () => {
            throw new Error( `cannot read https://me:hunter2@example.com/x` )
        } } ) ).toBe( 1 )
        expect( lines ).toEqual( [ { status: { path: `/x`, pull: true } }, { error: `cannot read https://***@example.com/x` } ] )
    } )

} )
