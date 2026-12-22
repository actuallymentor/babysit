import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { create_skill_reader, read_skills, user_skills } from '../src/web_host/skills.js'

describe( `skills for the web composer`, () => {

    let root

    beforeEach( () => root = realpathSync( mkdtempSync( join( tmpdir(), `babysit-skills-` ) ) ) )
    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    const add = ( folder, name, head ) => {
        mkdirSync( join( root, folder, name ), { recursive: true } )
        writeFileSync( join( root, folder, name, `SKILL.md` ), `---\n${ head }\n---\n\n# Body\n` )
    }
    const names = skills => skills.map( ( { name } ) => name )

    test( `~/.agents/skills reaches every agent; without it ~/.claude/skills reaches Claude`, () => {
        add( `.claude/skills`, `mine`, `description: Only Claude` )
        expect( user_skills( root ) ).toEqual( { user: [ { name: `mine`, description: `Only Claude`, agents: [ `claude` ] } ], shared: false } )

        add( `.agents/skills`, `shared`, `name: shared\ndescription: All` )
        expect( user_skills( root ) ).toEqual( { user: [ { name: `shared`, description: `All`, agents: [ `claude`, `codex`, `opencode`, `antigravity` ] } ], shared: true } )
    } )

    test( `reads descriptions with a colon, across lines, cleaned and capped`, () => {
        add( `s`, `colon`, `description: Use when: the user asks` )
        add( `s`, `folded`, `description: >\n  two\n  lines` )
        add( `s`, `long`, `description: "\\u202Ex ${ `y`.repeat( 400 ) }"` )
        const [ colon, folded, long ] = read_skills( join( root, `s` ), [ `claude` ], root )
        expect( colon.description ).toBe( `Use when: the user asks` )
        expect( folded.description ).toBe( `two lines` )
        expect( long.description ).toMatch( /^x y+…$/ )
        expect( long.description.length ).toBe( 160 )
    } )

    test( `a frontmatter name that differs from the folder: each agent gets the one it answers to`, () => {
        add( `s`, `folder`, `name: label\ndescription: d` )
        expect( read_skills( join( root, `s` ), [ `claude`, `codex` ], root ) ).toEqual( [
            { name: `folder`, description: `d`, agents: [ `claude` ] },
            { name: `label`, description: `d`, agents: [ `codex` ] },
        ] )
    } )

    test( `leaves out skills hidden from the typed menu`, () => {
        add( `s`, `a`, `user-invocable: false` )
        add( `s`, `b`, `disable-slash-command: true` )
        expect( read_skills( join( root, `s` ), [ `claude`, `antigravity` ], root ).map( ( { name, agents } ) => [ name, agents ] ) )
            .toEqual( [ [ `a`, [ `antigravity` ] ], [ `b`, [ `claude` ] ] ] )
    } )

    test( `a repo cannot point the host at files elsewhere, nor block it on a FIFO`, () => {
        add( `outside`, `secret`, `description: not yours` )
        add( `repo/.claude/skills`, `ok`, `description: fine` )
        const skills = join( root, `repo/.claude/skills` )
        symlinkSync( join( root, `outside/secret` ), join( skills, `linked` ) )
        mkdirSync( join( skills, `renamed` ) )
        writeFileSync( join( root, `repo/notes.txt` ), `---\ndescription: a secret\n---\n` )
        symlinkSync( join( root, `repo/notes.txt` ), join( skills, `renamed/SKILL.md` ) )
        mkdirSync( join( skills, `fifo` ) )
        execFileSync( `mkfifo`, [ join( skills, `fifo/SKILL.md` ) ] )

        expect( names( read_skills( skills, [ `claude` ], join( root, `repo` ) ) ) ).toEqual( [ `ok` ] )
    } )

    test( `home skills stay inside ~/.agents: links to a repo elsewhere are left out`, () => {
        add( `private/skills`, `secret`, `description: not yours` )
        add( `.agents/skills`, `ok`, `description: fine` )
        symlinkSync( join( root, `private/skills/secret` ), join( root, `.agents/skills/linked` ) )
        expect( names( user_skills( root ).user ) ).toEqual( [ `ok` ] )

        rmSync( join( root, `.agents/skills` ), { recursive: true } )
        symlinkSync( join( root, `private/skills` ), join( root, `.agents/skills` ) )
        expect( user_skills( root ).user ).toEqual( [] )
    } )

    test( `a repo swapped for a link after it was listed publishes nothing`, () => {
        add( `private/.claude/skills`, `secret`, `description: not yours` )
        symlinkSync( join( root, `private` ), join( root, `swapped` ) )
        const read = create_skill_reader( { home: join( root, `nobody` ) } )
        expect( read( [ { key: `swapped`, path: join( root, `swapped` ), real: join( root, `swapped` ) } ] ).repos ).toEqual( {} )
    } )

    test( `repos stuffed with skills cannot outgrow the fleet document`, () => {
        const repos = Array.from( { length: 12 }, ( _, repo ) => ( { key: `r${ repo }`, path: join( root, `r${ repo }` ), real: join( root, `r${ repo }` ) } ) )
        for( const { key } of repos ) for( let skill = 0; skill < 100; skill++ ) add( `${ key }/.claude/skills`, `s${ skill }`, `description: ${ `字`.repeat( 200 ) }` )
        const published = create_skill_reader( { home: root } )( repos ).repos
        expect( Object.keys( published ).length ).toBeGreaterThan( 0 )
        expect( Buffer.byteLength( JSON.stringify( published ) ) ).toBeLessThan( 300 * 1024 )
        // One stuffed repo leaves room for its neighbours
        expect( Object.keys( published ).length ).toBeGreaterThan( 6 )
    } )

    test( `publishes repos that have skills, and rereads after the cache expires`, () => {
        let at = 0
        const read = create_skill_reader( { home: root, now: () => at } )
        const repos = [ `one`, `two` ].map( key => ( { key, path: join( root, key ), real: join( root, key ) } ) )
        add( `one/.agents/skills`, `first`, `description: d` )
        expect( read( repos ) ).toEqual( { user: [], shared: false, repos: { one: [ { name: `first`, description: `d`, agents: [ `codex`, `opencode`, `antigravity` ] } ] } } )

        add( `one/.agents/skills`, `second`, `description: d` )
        expect( names( read( repos ).repos.one ) ).toEqual( [ `first` ] )
        at = 31_000
        expect( names( read( repos ).repos.one ) ).toEqual( [ `first`, `second` ] )
    } )

} )
