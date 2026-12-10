import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import {
    assert_clone_allowed,
    checked_workspace_kind,
    holds_babysit_state,
    session_workspace_kind,
    workspace_kind,
    workspace_repos,
} from '../src/utils/workspace_kind.js'

describe( `workspace_kind`, () => {

    let root

    // A fake `.git` dir is all the helper looks for
    const make_repo = path => mkdirSync( join( root, path, `.git` ), { recursive: true } )

    beforeEach( () => {
        root = realpathSync( mkdtempSync( join( tmpdir(), `babysit-wskind-` ) ) )
    } )

    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    it( `calls a repo, and a subfolder inside one, a repo`, () => {
        make_repo( `proj` )
        mkdirSync( join( root, `proj`, `src`, `deep` ), { recursive: true } )
        expect( workspace_kind( join( root, `proj` ) ) ).toBe( `repo` )
        expect( workspace_kind( join( root, `proj`, `src`, `deep` ) ) ).toBe( `repo` )
    } )

    it( `calls a folder with repos at depth 1 and 2 a workspace`, () => {
        make_repo( `dev/a` )
        make_repo( `dev/group/b` )
        expect( workspace_kind( join( root, `dev` ) ) ).toBe( `workspace` )
        expect( workspace_repos( join( root, `dev` ) ) ).toEqual( [ join( root, `dev`, `a` ), join( root, `dev`, `group`, `b` ) ] )
    } )

    it( `calls a plain or missing folder a folder`, () => {
        mkdirSync( join( root, `plain`, `sub` ), { recursive: true } )
        expect( workspace_kind( join( root, `plain` ) ) ).toBe( `folder` )
        expect( workspace_kind( join( root, `nope` ) ) ).toBe( `folder` )
    } )

    it( `ignores repos deeper than two levels`, () => {
        make_repo( `dev/x/y/z` )
        expect( workspace_kind( join( root, `dev` ) ) ).toBe( `folder` )
    } )

    it( `does not count a symlinked child repo`, () => {
        make_repo( `elsewhere/outside` )
        mkdirSync( join( root, `dev` ) )
        symlinkSync( join( root, `elsewhere`, `outside` ), join( root, `dev`, `link` ) )
        expect( workspace_kind( join( root, `dev` ) ) ).toBe( `folder` )
    } )

    it( `reads stored kinds, treating older records as folders`, () => {
        expect( session_workspace_kind( { workspace_kind: `workspace` } ) ).toBe( `workspace` )
        expect( session_workspace_kind( { workspace_kind: `bogus` } ) ).toBe( `folder` )
        expect( session_workspace_kind( null ) ).toBe( `folder` )
    } )

    it( `never calls a folder holding Babysit's state (or inside it) a workspace`, () => {
        make_repo( `home/dev/a` )
        make_repo( `home/b` )
        const home = join( root, `home` )
        const state = join( home, `.babysit` )
        mkdirSync( join( state, `sessions` ), { recursive: true } )

        // ~ with ~/.babysit holds repos, yet is a folder; ~/dev stays a workspace
        expect( workspace_kind( home, state ) ).toBe( `folder` )
        expect( workspace_kind( join( home, `dev` ), state ) ).toBe( `workspace` )
        expect( workspace_kind( home, join( root, `elsewhere` ) ) ).toBe( `workspace` )

        expect( holds_babysit_state( home, state ) ).toBe( true )
        expect( holds_babysit_state( state, state ) ).toBe( true )
        expect( holds_babysit_state( join( state, `sessions` ), state ) ).toBe( true )
        expect( holds_babysit_state( join( home, `dev` ), state ) ).toBe( false )
        // A missing state dir compares by its normalized path; `.babysit-x` is a sibling
        expect( holds_babysit_state( home, join( home, `gone`, `..`, `.babysit` ) ) ).toBe( true )
        expect( holds_babysit_state( join( home, `.babysit-x` ), state ) ).toBe( false )
        // A symlinked state dir resolves first
        symlinkSync( state, join( root, `state-link` ) )
        expect( holds_babysit_state( home, join( root, `state-link` ) ) ).toBe( true )
    } )

    it( `re-checks a stored workspace kind for Babysit's state, nothing else`, () => {
        const home = join( root, `home` )
        const state = join( home, `.babysit` )
        mkdirSync( state, { recursive: true } )
        expect( checked_workspace_kind( { workspace_kind: `workspace` }, home, state ) ).toBe( `folder` )
        expect( checked_workspace_kind( { workspace_kind: `workspace` }, join( root, `dev` ), state ) ).toBe( `workspace` )
        expect( checked_workspace_kind( { workspace_kind: `repo` }, home, state ) ).toBe( `repo` )
        expect( checked_workspace_kind( { workspace_kind: `workspace` }, null, state ) ).toBe( `folder` )
    } )

    it( `refuses to clone only workspaces`, () => {
        expect( () => assert_clone_allowed( `workspace` ) ).toThrow( /Workspaces can't be cloned/ )
        expect( () => assert_clone_allowed( `repo` ) ).not.toThrow()
        expect( () => assert_clone_allowed( `folder` ) ).not.toThrow()
    } )

} )
