import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    ADMIN_ID, empty_user_form, folder_choices, forget_invite, granted_env_groups, granted_kinds, granted_mounts, granted_repos, invite_path_of,
    login_choices, merge_powers, merge_ref_of, normalize_grants, normalize_me, normalize_users, owner_label, owner_of, random_token,
    recent_activity, sessions_by_owner, take_invite, invite_token, toggle_name, user_form, user_form_error, user_request, visible_to,
} from '../src/modules/users.js'
import { all_devices, device_count, toggle_devices } from '../src/modules/launch_options.js'
import { validate_host_request } from '../server/protocol.js'

const ADMIN = normalize_me( { role: `write`, user: { id: `admin`, name: `Mentor`, admin: true, grants: null } } )
const ADA = normalize_me( { role: `write`, user: { id: `u_0123456789ab`, name: `Ada`, admin: false, grants: {
    folders: [ `/home/me/dev/app` ], devices: [ `adb`, `mac` ], ports: true, rc_names: [ `NPM_TOKEN` ],
    mounts: [ { name: `share`, writable: false }, { name: `scratch`, writable: true } ], logins: [ `default` ], session_cap: 2,
} } } )

const host_request = fields => validate_host_request( { protocol: 1, request_id: `00000000-0000-4000-8000-000000000000`, ...fields } )

describe( `multi-user identity`, () => {

    it( `a server from before multi-user is the admin with every power`, () => {
        const me = normalize_me( { role: `write` } )
        assert.equal( me.admin, true )
        assert.equal( me.grants, null )
        assert.equal( me.multi, false )
        assert.equal( me.id, ADMIN_ID )
    } )

    it( `a colleague's grants are normalised, nothing granted by default`, () => {
        assert.equal( ADA.admin, false )
        assert.equal( ADA.multi, true )
        assert.deepEqual( ADA.grants.devices, [ `adb`, `mac` ] )
        assert.equal( ADA.grants.env, false )
        assert.deepEqual( normalize_grants(), { folders: [], devices: [], ports: false, env: false, rc_names: [], mounts: [], logins: [], session_cap: 4 } )
    } )

    it( `users carry a status: disabled beats invited beats active`, () => {
        const users = normalize_users( { users: [
            { id: `u_000000000001`, name: `A`, invited: true },
            { id: `u_000000000002`, name: `B`, invited: true, disabled: true },
            { id: `u_000000000003`, name: `C` },
            { id: `admin`, name: `Not a colleague` },
        ] } )
        assert.deepEqual( users.map( user => user.status ), [ `invited`, `disabled`, `active` ] )
    } )

    it( `owners default to the admin; pills only name colleagues, only for the admin`, () => {
        assert.equal( owner_of( {} ), ADMIN_ID )
        assert.equal( owner_of( { owner: `u_0123456789ab` } ), `u_0123456789ab` )
        const users = [ { id: `u_0123456789ab`, name: `Ada` } ]
        assert.equal( owner_label( ADMIN, `u_0123456789ab`, users ), `Ada` )
        assert.equal( owner_label( ADMIN, ADMIN_ID, users ), null )
        assert.equal( owner_label( ADA, `u_0123456789ab`, users ), null )
        // Unknown colleague: the id stands in
        assert.equal( owner_label( ADMIN, `u_ffffffffffff`, users ), `u_ffffffffffff` )
    } )

    it( `All users off keeps only the admin's own; colleagues are never filtered here`, () => {
        const records = [ { owner: `admin` }, {}, { owner: `u_0123456789ab` } ]
        assert.equal( records.filter( visible_to( ADMIN, true ) ).length, 3 )
        assert.equal( records.filter( visible_to( ADMIN, false ) ).length, 2 )
        assert.equal( records.filter( visible_to( ADA, false ) ).length, 3 )
        assert.equal( records.filter( visible_to( null, false ) ).length, 3 )
    } )

} )

describe( `grants applied to launch options`, () => {

    it( `repos: only under a granted folder, never a prefix lookalike`, () => {
        const repos = [ { path: `/home/me/dev/app` }, { path: `/home/me/dev/app/web` }, { path: `/home/me/dev/apple` }, { path: `/home/me/dev/other` } ]
        assert.deepEqual( granted_repos( repos, ADA.grants ).map( repo => repo.path ), [ `/home/me/dev/app`, `/home/me/dev/app/web` ] )
        assert.equal( granted_repos( repos, null ).length, 4 )
    } )

    it( `device kinds, mounts and env names follow the grants`, () => {
        assert.deepEqual( granted_kinds( ADA.grants ), [ `adb`, `mac` ] )
        assert.deepEqual( granted_kinds( null ), [ `adb`, `ios`, `mac`, `windows` ] )
        const mounts = [ { name: `share`, readonly: false }, { name: `scratch`, readonly: false }, { name: `secret`, readonly: false } ]
        assert.deepEqual( granted_mounts( mounts, ADA.grants ), [ { name: `share`, readonly: true }, { name: `scratch`, readonly: false } ] )
        assert.equal( granted_mounts( mounts, null ), mounts )
        const groups = [ { title: `npm`, keys: [ `NPM_TOKEN`, `NPM_OTHER` ], default: true }, { title: `GitHub`, keys: [ `GH_TOKEN` ], default: true } ]
        assert.deepEqual( granted_env_groups( groups, ADA.grants ), [ { title: `npm`, keys: [ `NPM_TOKEN` ], default: true } ] )
        // GH_TOKEN named in the rc grant still needs the host env grant
        const named = { ...ADA.grants, rc_names: [ `NPM_TOKEN`, `GH_TOKEN` ] }
        assert.deepEqual( granted_env_groups( groups, named ).map( group => group.title ), [ `npm` ] )
        assert.deepEqual( granted_env_groups( groups, { ...named, env: true } ).map( group => group.title ), [ `npm`, `GitHub` ] )
    } )

    it( `the Devices chip counts and toggles only the kinds on offer`, () => {
        const kinds = granted_kinds( ADA.grants )
        const options = { adb: false, ios: false, mac: false, windows: false }
        const on = toggle_devices( options, kinds )
        assert.deepEqual( on, { adb: true, ios: false, mac: true, windows: false } )
        assert.equal( all_devices( on, kinds ), true )
        assert.equal( device_count( on, kinds ), 2 )
        // Admin defaults unchanged: all four
        assert.equal( all_devices( on ), false )
    } )

} )

describe( `merge-back`, () => {

    const fleet = { host_kinds: [ `ready`, `merge_branch` ] }
    const clone = { live: true, modifiers: [ `clone` ], owner: `u_0123456789ab` }

    it( `a colleague may flag their live clone; the admin may merge a colleague's`, () => {
        assert.deepEqual( merge_powers( ADA, fleet, clone ), { can_ready: true, can_merge: false } )
        assert.deepEqual( merge_powers( ADMIN, fleet, clone ), { can_ready: false, can_merge: true } )
        // The admin's own clone and in-place threads have nothing to merge back
        assert.equal( merge_powers( ADMIN, fleet, { ...clone, owner: `admin` } ).can_merge, false )
        assert.equal( merge_powers( ADA, fleet, { ...clone, modifiers: [] } ).can_ready, false )
        // An older host without the kinds: neither
        assert.deepEqual( merge_powers( ADMIN, {}, clone ), { can_ready: false, can_merge: false } )
    } )

    it( `reads the merged branch from the receipt`, () => {
        assert.equal( merge_ref_of( { ref: { branch: `users/ada/fix` } } ), `users/ada/fix` )
        assert.equal( merge_ref_of( { ref: `users/ada/fix` } ), `users/ada/fix` )
        assert.equal( merge_ref_of( { ref: null } ), null )
    } )

} )

describe( `invite`, () => {

    it( `makes 32 random bytes as base64url`, () => {
        const token = random_token()
        assert.match( token, /^[A-Za-z0-9_-]{43}$/ )
        assert.notEqual( token, random_token() )
    } )

    it( `reads the invite from the hash, wipes it from the address bar, keeps it for this tab until accepted`, () => {
        const calls = []
        const history = { replaceState: ( ...args ) => calls.push( args ) }
        const kept = new Map()
        const storage = { getItem: key => kept.get( key ) ?? null, setItem: ( key, value ) => kept.set( key, value ), removeItem: key => kept.delete( key ) }
        const invite = `abcdefghijklmnopqrstuvwxyz012345`

        assert.equal( take_invite( { hash: `#${ invite }`, pathname: `/invite` }, history, storage ), invite )
        assert.deepEqual( calls, [ [ null, ``, `/invite` ] ] )

        // A refresh: no hash, nothing to wipe, the tab still has it
        assert.equal( take_invite( { hash: ``, pathname: `/invite` }, history, storage ), invite )
        assert.equal( calls.length, 1 )

        // Accepted: gone
        forget_invite( storage )
        assert.equal( take_invite( { hash: ``, pathname: `/invite` }, history, storage ), null )
        // Mangled: none, and a mangled hash never replaces nothing with junk
        assert.equal( take_invite( { hash: `#short`, pathname: `/invite` }, history, storage ), null )
    } )

    it( `keeps the generated key beside the invite until accepted, so a refresh sends the same one`, () => {
        const history = { replaceState: () => {} }
        const kept = new Map()
        const storage = { getItem: key => kept.get( key ) ?? null, setItem: ( key, value ) => kept.set( key, value ), removeItem: key => kept.delete( key ) }
        const invite = `abcdefghijklmnopqrstuvwxyz012345`

        take_invite( { hash: `#${ invite }`, pathname: `/invite` }, history, storage )
        const token = invite_token( storage )
        assert.match( token, /^[A-Za-z0-9_-]{43}$/ )

        // A refresh mid-accept: same invite, same key
        take_invite( { hash: ``, pathname: `/invite` }, history, storage )
        assert.equal( invite_token( storage ), token )
        // The same link opened again keeps the key too
        take_invite( { hash: `#${ invite }`, pathname: `/invite` }, history, storage )
        assert.equal( invite_token( storage ), token )

        // A different invite gets a fresh key
        take_invite( { hash: `#${ invite.replace( `a`, `z` ) }`, pathname: `/invite` }, history, storage )
        const second = invite_token( storage )
        assert.notEqual( second, token )

        // Accepted: both gone
        forget_invite( storage )
        assert.equal( kept.size, 0 )
        assert.notEqual( invite_token( storage ), second )
    } )

    it( `finds the invite link only where the host puts it`, () => {
        assert.equal( invite_path_of( { ref: { id: `u_0123456789ab`, invite_url_path: `/invite#abc` } } ), `/invite#abc` )
        assert.equal( invite_path_of( { invite_url_path: `/invite#abc` } ), `/invite#abc` )
        assert.equal( invite_path_of( { ref: { invite_url_path: `https://evil.example/invite#abc` } } ), null )
        assert.equal( invite_path_of( null ), null )
    } )

} )

describe( `admin console`, () => {

    it( `a create form becomes one user_save with every grant explicit`, () => {
        const form = { ...empty_user_form(), name: ` Ada `, git_email: `ada@example.com`, grants: { ...empty_user_form().grants, folders: [ `/dev/app` ], devices: [ `adb` ] } }
        const request = user_request( form )
        assert.deepEqual( request, { profile: { name: `Ada`, git_name: ``, git_email: `ada@example.com`, grants: { folders: [ `/dev/app` ], devices: [ `adb` ], ports: false, env: false, rc_names: [], mounts: [], logins: [], session_cap: 4 } } } )
        assert.equal( `id` in request.profile, false )
        assert.equal( `user` in request, false )
        // Reset invite: the existing id plus the flag
        assert.equal( user_request( { ...form, id: `u_0123456789ab` }, { invite: true } ).invite, true )
    } )

    it( `the form says what's missing`, () => {
        assert.equal( user_form_error( empty_user_form() ), `Give them a name` )
        assert.equal( user_form_error( { ...empty_user_form(), name: `Ada` } ), `Pick at least one folder` )
        assert.equal( user_form_error( { ...empty_user_form(), name: `Ada`, git_email: `nope`, grants: { ...normalize_grants(), folders: [ `/a` ] } } ), `That git email looks off` )
        assert.equal( user_form_error( user_form( { id: `u_1`, name: `Ada`, git_name: ``, git_email: ``, grants: { folders: [ `/a` ] } } ) ), null )
    } )

    it( `folders: roots first, then repos by name, no workspaces or duplicates`, () => {
        const fleet = { roots: [ `/dev` ], repos: [ { path: `/dev/zeta`, name: `zeta`, kind: `repo` }, { path: `/dev/alpha`, name: `alpha`, kind: `repo` }, { path: `/dev`, name: `dev`, kind: `workspace` } ] }
        assert.deepEqual( folder_choices( fleet ).map( folder => folder.path ), [ `/dev`, `/dev/alpha`, `/dev/zeta` ] )
    } )

    it( `logins: Claude accounts and agent logins, apart`, () => {
        // Claude accounts come from Claude's usage entries only; a Codex entry never makes `default` cover Codex
        assert.deepEqual( login_choices( [ { agent: `claude`, account: `work` }, { agent: `codex`, account: `default` }, { agent: `claude`, account: `` } ] ), {
            accounts: [ `default`, `work` ],
            agents: [ `codex`, `opencode`, `antigravity` ],
        } )
        // Nothing reported yet: `default` still offered; granted names stay pickable, agents stay in their group
        assert.deepEqual( login_choices( null, [ `old`, `codex` ] ).accounts, [ `default`, `old` ] )
    } )

    it( `sessions group by owner; activity keeps receipts that name a user, newest first`, () => {
        const grouped = sessions_by_owner( [ { session_id: `a` }, { session_id: `b`, owner: `u_0123456789ab` }, { session_id: `c`, owner: `u_0123456789ab` } ] )
        assert.deepEqual( grouped.get( `admin` ).map( session => session.session_id ), [ `a` ] )
        assert.equal( grouped.get( `u_0123456789ab` ).length, 2 )
        const activity = recent_activity( [
            { request_id: `1`, user: `u_0123456789ab`, claimed_at: `2026-12-20T10:00:00Z` },
            { request_id: `2`, claimed_at: `2026-12-20T11:00:00Z` },
            { request_id: `3`, user: `u_0123456789ab`, finished_at: `2026-12-20T12:00:00Z` },
        ] )
        assert.deepEqual( activity.map( entry => entry.request_id ), [ `3`, `1` ] )
    } )

    it( `toggle_name flips one entry`, () => {
        assert.deepEqual( toggle_name( [ `a` ], `b` ), [ `a`, `b` ] )
        assert.deepEqual( toggle_name( [ `a`, `b` ], `a` ), [ `b` ] )
    } )

} )

describe( `requests match the host protocol`, () => {

    it( `ready, merge_branch, user_disable and login_add validate`, () => {
        assert.doesNotThrow( () => host_request( { kind: `ready`, babysit_id: `abc`, ready: true } ) )
        assert.doesNotThrow( () => host_request( { kind: `merge_branch`, babysit_id: `abc` } ) )
        assert.doesNotThrow( () => host_request( { kind: `user_disable`, id: `u_0123456789ab`, disabled: true } ) )
        assert.doesNotThrow( () => host_request( { kind: `login_add`, name: `work`, token: `sk-ant-oat01-x` } ) )
        assert.doesNotThrow( () => host_request( { kind: `login_add`, name: `work`, token: `sk-ant-oat01-x`, host: true } ) )
    } )

    it( `user_save carries \`profile\`, never \`user\` (the server stamps that)`, () => {
        const request = user_request( { ...empty_user_form(), name: `Ada`, grants: { ...normalize_grants(), folders: [ `/a` ] } } )
        assert.equal( `user` in request, false )
        assert.equal( request.profile.name, `Ada` )
    } )

} )
