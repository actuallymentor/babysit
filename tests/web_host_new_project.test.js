import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { create_project } from '../src/web_host/new_project.js'

const directories = []
const make_root = () => {
    const directory = realpathSync( mkdtempSync( join( tmpdir(), `babysit-new-project-` ) ) )
    directories.push( directory )
    return directory
}

afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

describe( `create_project`, () => {

    it( `makes a git repo under a root, refuses unknown roots, bad names and taken names`, () => {
        const root = make_root()
        const path = create_project( { root, name: `app` }, { roots: [ root ] } )
        expect( path ).toBe( join( root, `app` ) )
        expect( existsSync( join( path, `.git` ) ) ).toBe( true )

        expect( () => create_project( { root, name: `app` }, { roots: [ root ] } ) ).toThrow( `app already exists in ${ root }` )
        expect( () => create_project( { root: `/etc`, name: `x` }, { roots: [ root ] } ) ).toThrow( /not a launch root/ )
        expect( () => create_project( { root, name: `../x` }, { roots: [ root ] } ) ).toThrow( /Project names/ )
    } )

    it( `refuses a link left at the name, and a root that is itself a repo or was swapped for a link`, () => {
        const root = make_root()
        const outside = make_root()
        symlinkSync( join( outside, `missing` ), join( root, `dangling` ) )
        expect( () => create_project( { root, name: `dangling` }, { roots: [ root ] } ) ).toThrow( /already exists/ )
        expect( existsSync( join( outside, `missing` ) ) ).toBe( false )

        mkdirSync( join( root, `.git` ) )
        expect( () => create_project( { root, name: `nested` }, { roots: [ root ] } ) ).toThrow( /inside the git repository/ )
        // Deeper inside a repo's work tree too
        mkdirSync( join( root, `sub` ) )
        expect( () => create_project( { root: join( root, `sub` ), name: `nested` }, { roots: [ join( root, `sub` ) ] } ) ).toThrow( `inside the git repository ${ root }` )

        const swapped = join( make_root(), `root` )
        symlinkSync( outside, swapped )
        expect( () => create_project( { root: swapped, name: `x` }, { roots: [ swapped ] } ) ).toThrow( /changed or is gone/ )
        expect( existsSync( join( outside, `x` ) ) ).toBe( false )
    } )

    it( `removes the folder again when git init fails`, () => {
        const root = make_root()
        const git_init = () => {
            throw new Error( `no git` )
        }
        expect( () => create_project( { root, name: `app` }, { roots: [ root ], git_init } ) ).toThrow( /git init failed/ )
        expect( existsSync( join( root, `app` ) ) ).toBe( false )
    } )

    it( `lets the same launch group join the project it made`, () => {
        const root = make_root()
        const path = create_project( { root, name: `app`, group: `g1` }, { roots: [ root ] } )
        expect( create_project( { root, name: `app`, group: `g1` }, { roots: [ root ] } ) ).toBe( path )
        expect( () => create_project( { root, name: `app`, group: `g2` }, { roots: [ root ] } ) ).toThrow( /already exists/ )
        expect( () => create_project( { root, name: `app` }, { roots: [ root ] } ) ).toThrow( /already exists/ )
    } )

    it( `never follows a link or reads a FIFO planted as the group marker`, () => {
        const root = make_root()
        const path = join( root, `app` )
        mkdirSync( join( path, `.git` ), { recursive: true } )
        const outside = join( make_root(), `group` )
        writeFileSync( outside, `g1\n` )
        symlinkSync( outside, join( path, `.git`, `babysit-new-project` ) )
        expect( () => create_project( { root, name: `app`, group: `g1` }, { roots: [ root ] } ) ).toThrow( /already exists/ )
        rmSync( join( path, `.git`, `babysit-new-project` ) )
        execFileSync( `mkfifo`, [ join( path, `.git`, `babysit-new-project` ) ] )
        expect( () => create_project( { root, name: `app`, group: `g1` }, { roots: [ root ] } ) ).toThrow( /already exists/ )
    } )

} )
