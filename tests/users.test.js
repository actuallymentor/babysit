import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ADMIN_ID, accept_invite, find_user, is_admin, new_invite, new_user_id, normalize_grants, owner_of, read_users, write_users } from '../src/users/store.js'
import { KIND_POLICY, assert_kind_allowed, launch_refusal, owns } from '../src/users/grants.js'
import { HOST_KINDS, MONITOR_KINDS } from '../src/web_bridge/protocol.js'
import { hash_web_token } from '../src/web_bridge/init.js'

const colleague = ( grants = {} ) => ( { id: `u_000000000001`, name: `Ada`, disabled: false, grants: normalize_grants( { folders: [ `/srv/repos/site` ], ...grants } ) } )

describe( `users store`, () => {

    let dir, path, lock_dir
    beforeEach( () => {
        dir = mkdtempSync( join( tmpdir(), `babysit-users-` ) )
        path = join( dir, `users.json` )
        lock_dir = join( dir, `locks` )
    } )
    afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

    it( `reads a missing file as no colleagues`, () => {
        expect( read_users( { path } ) ).toEqual( [] )
    } )

    it( `writes 0600 and normalises grants to safe defaults`, () => {
        write_users( () => [ { id: `u_aaaaaaaaaaaa`, name: `Ada`, grants: { ports: `yes`, devices: [ `adb` ] } } ], { path, lock_dir } )
        const [ user ] = read_users( { path } )
        expect( user.grants ).toEqual( { folders: [], devices: [ `adb` ], ports: false, env: false, rc_names: [], mounts: [], logins: [], session_cap: 4 } )
        expect( statSync( path ).mode & 0o777 ).toBe( 0o600 )
        expect( find_user( `u_aaaaaaaaaaaa`, { path } ).name ).toBe( `Ada` )
        expect( find_user( ADMIN_ID, { path } ) ).toBeNull()
    } )

    it( `accepts an invite once, storing only the token hash`, () => {
        const { invite, invite_sha256, invite_expires_at } = new_invite()
        write_users( () => [ { id: `u_aaaaaaaaaaaa`, name: `Ada`, invite_sha256, invite_expires_at } ], { path, lock_dir } )
        const token_sha256 = hash_web_token( `secret-token` )

        const user = accept_invite( hash_web_token( invite ), token_sha256, { path, lock_dir } )
        expect( user.token_sha256 ).toBe( token_sha256 )
        expect( read_users( { path } )[0].invite_sha256 ).toBeNull()
        expect( () => accept_invite( hash_web_token( invite ), token_sha256, { path, lock_dir } ) ).toThrow( `already used` )
    } )

    it( `refuses an expired invite`, () => {
        const { invite, invite_sha256 } = new_invite()
        write_users( () => [ { id: `u_aaaaaaaaaaaa`, invite_sha256, invite_expires_at: new Date( 0 ).toISOString() } ], { path, lock_dir } )
        expect( () => accept_invite( hash_web_token( invite ), hash_web_token( `t` ), { path, lock_dir } ) ).toThrow( `expired` )
    } )

    it( `treats a missing owner as the admin, never as a matching colleague`, () => {
        expect( is_admin( undefined ) ).toBe( true )
        expect( owner_of( {} ) ).toBe( ADMIN_ID )
        expect( owns( `u_000000000001`, {} ) ).toBe( false )
        expect( owns( `u_000000000001`, { owner: `u_000000000001` } ) ).toBe( true )
        expect( owns( undefined, { owner: `u_000000000001` } ) ).toBe( true )
        expect( new_user_id() ).toMatch( /^u_[a-f0-9]{12}$/ )
    } )

} )

describe( `kind policy`, () => {

    it( `has a rule for every host and monitor kind`, () => {
        for( const kind of [ ...HOST_KINDS, ...MONITOR_KINDS ] ) expect( KIND_POLICY[ kind ] ).toBeDefined()
    } )

    it( `refuses admin kinds and other people's threads for colleagues`, () => {
        expect( () => assert_kind_allowed( `u_000000000001`, `account` ) ).toThrow( `admin` )
        expect( () => assert_kind_allowed( `u_000000000001`, `close`, { owner: `u_000000000002` } ) ).toThrow( `someone else` )
        expect( () => assert_kind_allowed( `u_000000000001`, `close`, {} ) ).toThrow( `someone else` )
        expect( () => assert_kind_allowed( `u_000000000001`, `close`, { owner: `u_000000000001` } ) ).not.toThrow()
        expect( () => assert_kind_allowed( undefined, `account` ) ).not.toThrow()
        expect( () => assert_kind_allowed( `u_000000000001`, `nonsense` ) ).toThrow( `Unknown` )
    } )

} )

describe( `launch refusal`, () => {

    const base = { workspace_real: `/srv/repos/site`, roots: [ `/srv/repos` ] }

    it( `never refuses the admin`, () => {
        expect( launch_refusal( null, { ...base, mode: { host: true, docker: true } } ) ).toBeNull()
    } )

    it( `keeps powerful switches admin only`, () => {
        expect( launch_refusal( colleague(), { ...base, mode: { host: true } } ) ).toContain( `host` )
        expect( launch_refusal( colleague(), { ...base, mode: { docker: true } } ) ).toContain( `Docker` )
        expect( launch_refusal( colleague(), { ...base, mode: { read_transcripts: true } } ) ).toContain( `transcript` )
    } )

    it( `checks devices, ports, env and mounts against grants`, () => {
        expect( launch_refusal( colleague(), { ...base, mode: { adb: true } } ) ).toContain( `adb` )
        expect( launch_refusal( colleague( { devices: [ `adb` ] } ), { ...base, mode: { adb: true } } ) ).toBeNull()
        expect( launch_refusal( colleague(), { ...base, ports: [ `3000` ] } ) ).toContain( `port` )
        expect( launch_refusal( colleague(), { ...base, env_passthrough: true } ) ).toContain( `environment` )
        expect( launch_refusal( colleague(), { ...base, mounts: [ { name: `share`, readonly: true } ] } ) ).toContain( `share` )
        expect( launch_refusal( colleague( { mounts: [ { name: `share` } ] } ), { ...base, mounts: [ { name: `share`, readonly: false } ] } ) ).toContain( `read-only` )
        expect( launch_refusal( colleague( { mounts: [ { name: `share` } ] } ), { ...base, mounts: [ { name: `share`, readonly: true } ] } ) ).toBeNull()
    } )

    it( `needs a granted folder inside the web roots`, () => {
        expect( launch_refusal( colleague(), { ...base, workspace_real: `/srv/repos/other` } ) ).toContain( `folder` )
        expect( launch_refusal( colleague(), { ...base, workspace_real: `/srv/repos/site-2` } ) ).toContain( `folder` )
        expect( launch_refusal( colleague(), { ...base, roots: [ `/elsewhere` ] } ) ).toContain( `web roots` )
        expect( launch_refusal( colleague(), { ...base, workspace_real: `/srv/repos/site/pkg` } ) ).toBeNull()
    } )

    it( `enforces the session cap and disabled accounts`, () => {
        expect( launch_refusal( colleague( { session_cap: 2 } ), { ...base, live_sessions: 2 } ) ).toContain( `limit of 2` )
        expect( launch_refusal( { ...colleague(), disabled: true }, base ) ).toContain( `disabled` )
        // The admin acting on a disabled colleague's thread: only her profile applies
        expect( launch_refusal( { ...colleague(), disabled: true }, { ...base, actor: `admin` } ) ).toBeNull()
        expect( launch_refusal( { ...colleague(), disabled: true }, { ...base, actor: `admin`, mode: { adb: true } } ) ).toContain( `adb` )
    } )

} )
