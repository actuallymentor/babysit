import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scope_host_document } from '../server/scope.js'
import { match_skills, skills_for } from '../src/modules/skills.js'

const row = ( name, agents ) => ( { name, description: `${ name }!`, agents } )
const fleet = {
    skills: {
        shared: true,
        user: [ row( `test`, [ `claude`, `codex`, `opencode`, `antigravity` ] ), row( `council`, [ `claude`, `codex` ] ) ],
        repos: { app: [ row( `release`, [ `claude` ] ), row( `test`, [ `claude` ] ) ], other: [ row( `hidden`, [ `claude` ] ) ] },
    },
}
const calls = thread => skills_for( fleet, thread ).map( ( { call } ) => call )

test( `skills_for: user and repo skills per agent, in that agent's own syntax`, () => {
    assert.deepEqual( calls( { agent: `claude`, repo_key: `app` } ), [ `/council`, `/release`, `/test` ] )
    assert.deepEqual( calls( { agent: `codex`, repo_key: `app` } ), [ `$council`, `$test` ] )
    assert.deepEqual( calls( { agent: `opencode` } ), [ `@test` ] )
    assert.deepEqual( calls( { agent: `antigravity` } ), [ `/test` ] )
} )

test( `skills_for: no user skills without host files; nothing from an older host`, () => {
    assert.deepEqual( calls( { agent: `claude`, repo_key: `app`, isolated: true } ), [ `/release`, `/test` ] )
    assert.deepEqual( calls( { agent: `claude`, repo_key: `app`, sandbox: true } ), [ `/council`, `/test` ] )
    assert.deepEqual( skills_for( {}, { agent: `claude` } ), [] )
    assert.deepEqual( skills_for( null, { agent: `claude` } ), [] )
} )

test( `match_skills: only one leading /word, names starting with it first`, () => {
    const skills = skills_for( fleet, { agent: `claude`, repo_key: `app` } )
    const names = text => match_skills( skills, text ).map( ( { name } ) => name )
    assert.deepEqual( names( `/` ), [ `council`, `release`, `test` ] )
    assert.deepEqual( names( `/E` ), [ `release`, `test` ] )
    assert.deepEqual( names( `/compact` ), [] )
    for( const text of [ ``, `test`, ` /test`, `/test it`, `/test\n`, `see /test` ] ) assert.deepEqual( names( text ), [], text )
} )

test( `a colleague gets the home skills, and only granted repos' skills`, () => {
    const document = { ...fleet, repos: [ { key: `app`, path: `/dev/app` }, { key: `other`, path: `/dev/other` } ] }
    const seen = scope_host_document( `fleet`, document, { user: `u1`, grants: { folders: [ `/dev/app` ] } } )
    // What a 2.81 host still lists per repository: never another folder's
    assert.equal( JSON.stringify( scope_host_document( `fleet`, { ...document, pictures: { other: { id: `x` } } }, { user: `u1`, grants: { folders: [ `/dev/app` ] } } ) ).includes( `pictures` ), false )
    assert.deepEqual( Object.keys( seen.skills.repos ), [ `app` ] )
    assert.equal( seen.skills.user.length, 2 )

    // The admin's own ~/.claude/skills are not mounted for colleagues
    const own = scope_host_document( `fleet`, { ...document, skills: { ...fleet.skills, shared: false } }, { user: `u1`, grants: { folders: [ `/dev/app` ] } } )
    assert.deepEqual( own.skills.user, [] )
} )
