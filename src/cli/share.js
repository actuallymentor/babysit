import { createInterface } from 'readline/promises'

import { make_password } from '../artifacts/link_password.js'
import { create_sharing, date_text, secret_looking, ShareRefused } from '../artifacts/share.js'
import { read_artifact_index } from '../artifacts/store.js'
import { public_origin } from '../control/artifact.js'
import { format_bytes } from '../disk.js'
import { load_session } from '../sessions/store.js'
import { read_thread_meta } from '../threads/journal.js'
import { ARTIFACTS_DIR, THREADS_DIR } from '../utils/paths.js'
import { web_bridge_initialized } from '../web_bridge/bridge.js'
import { make_lock } from '../web_bridge/link_lock.js'
import { WEB_BRIDGE_DIR } from '../web_bridge/paths.js'

export { SHARE_USAGE, parse_share_args } from './share_args.js'

/*
 * babysit share                              artifacts, newest first, then every live public link
 * babysit share <n|id> [--for 7d] [--password]  make one public (frozen copy of today's version)
 * babysit share password <n|id>              put its live public link behind a new password
 * babysit share revoke <n|id>                take its public link down
 *
 * Host only, for the person: refused inside a managed session, and every
 * change needs a y/N typed on a terminal (no --yes). Same rules
 * as Babysit Web's Make public (src/artifacts/share.js).
 *
 * Writes only the host index + snapshot dir. The web dispatcher republishes
 * the companion's artifacts doc on its next pass (≤3 s); one publisher, so
 * this process never overwrites a newer doc with a stale one.
 */

const LIST_LIMIT = 20
const REVIEW_FILES = 30

// Any of these means "an agent's shell": Docker and host sessions set different ones
const SESSION_MARKERS = [ `BABYSIT_CONTROL_ID`, `BABYSIT_HOST_SESSION`, `BABYSIT_SUPERVISED_SESSION`, `BABYSIT_CONTROL_AGENT` ]

// Agent-written text reaches the terminal: no escapes, no bidi or invisible tricks, one line
const plain = ( text, max = 200 ) => String( text ?? `` ).replace( /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ` ` ).slice( 0, max )

const short = id => id.slice( 0, 8 )

const newest_first = artifacts => [ ...artifacts ].sort( ( a, b ) => String( b.created_at ).localeCompare( String( a.created_at ) ) )

/**
 * The artifact a selector names: a list number (1–20, as `babysit share`
 * prints), or a unique ≥4 char prefix of an artifact id or public link id.
 * `links_only` (revoke): prefixes match only artifacts that have a link.
 * @returns {{ artifact: Object|null, link: Object|null }}
 */
export const resolve_share_target = ( selector, { artifacts, public: links }, { links_only = false } = {} ) => {

    const link_of = artifact => links.find( link => link.artifact_id === artifact.id ) || null

    if( /^[1-9]\d?$/.test( selector ) ) {
        const artifact = Number( selector ) <= LIST_LIMIT ? artifacts[ Number( selector ) - 1 ] : null
        if( !artifact ) throw new ShareRefused( `No artifact #${ selector } in the list; run babysit share, or use an id` )
        return { artifact, link: link_of( artifact ) }
    }

    const needle = selector.toLowerCase()
    if( !/^[0-9a-f]{4,32}$/.test( needle ) ) throw new ShareRefused( `Not a list number or id: ${ plain( selector ) }` )

    // One target per match: an artifact and its own link are the same thing
    const targets = new Map()
    artifacts.filter( artifact => artifact.id.startsWith( needle ) && ( !links_only || link_of( artifact ) ) ).forEach( artifact => targets.set( artifact.id, { artifact, link: link_of( artifact ) } ) )
    links.filter( link => link.public_id.startsWith( needle ) ).forEach( link => {
        const artifact = artifacts.find( item => item.id === link.artifact_id ) || null
        targets.set( artifact?.id || link.public_id, { artifact, link } )
    } )

    if( targets.size > 1 ) throw new ShareRefused( `${ plain( selector ) } matches more than one id; type more of it` )
    if( !targets.size ) throw new ShareRefused( `No ${ links_only ? `public link` : `artifact or public link` } starts with ${ plain( selector ) }` )
    return [ ...targets.values() ][0]

}

// y/N typed by a person on a terminal (no flag skips it); EOF or Ctrl-C mean no
const confirm = async ( question, { input, output } ) => {
    if( !input.isTTY ) throw new ShareRefused( `babysit share needs a terminal: every change asks y/N` )
    const prompt = createInterface( { input, output } )
    try {
        const closed = new Promise( resolve => prompt.once( `close`, () => resolve( `` ) ) )
        return /^y(es)?$/i.test( ( await Promise.race( [ prompt.question( question ), closed ] ) ).trim() )
    } catch {
        return false
    } finally {
        prompt.close()
    }
}

/**
 * Run `babysit share`.
 * @param {Object} cmd - From parse_share_args
 * @param {Object} [deps] - Seams for tests
 * @returns {Promise<number>} Exit code
 */
export const cmd_share = async ( cmd, {
    env = process.env,
    bridge_dir = WEB_BRIDGE_DIR,
    artifacts_root = ARTIFACTS_DIR,
    threads_root = THREADS_DIR,
    now = Date.now,
    sharing = create_sharing( { artifacts_root, bridge_dir, threads_root, now } ),
    load = load_session,
    input = process.stdin,
    output = process.stdout,
    in_force_ms = 10_000,
} = {} ) => {

    const say = line => output.write( `${ line }\n` )

    // Agents never make their own work public. Container and restricted host
    // agents cannot reach the host store at all; this refusal covers the rest
    // of the honest cases (see `babysit share --help` for the limits)
    if( SESSION_MARKERS.some( name => env[ name ] ) ) {
        say( `babysit share is for your person, not agents. They share from Babysit Web (Artifacts → Make public) or a host terminal outside any session.` )
        return 1
    }
    if( !web_bridge_initialized( bridge_dir ) ) {
        say( `Public links are served by Babysit Web. Set it up first: babysit web init` )
        return 1
    }

    const origin = public_origin( env, bridge_dir ) || ``
    // Shown here and nowhere else: only its hash is stored
    const say_password = password => say( `  Password: ${ password }\n  Shown once. Forgot it? babysit share password sets a new one.` )

    // The dispatcher ships changes to the web; until it has, the link opens as before
    const wait_in_force = async ( { public_id }, lock ) => {
        const deadline = Date.now() + in_force_ms
        while( !sharing.in_force( public_id, lock ) ) {
            if( Date.now() >= deadline ) return false
            await new Promise( resolve => setTimeout( resolve, 250 ) )
        }
        return true
    }

    const url = link => `${ origin }/p/${ link.public_id }/`
    const index = read_artifact_index( { root: artifacts_root } )
    const artifacts = newest_first( index.artifacts )
    const live = index.public.filter( link => Date.parse( link.expires_at ) > now() )

    const thread_label = artifact => {
        try {
            return read_thread_meta( artifact.thread_id, { root: threads_root } ).name || load( artifact.babysit_id )?.name || artifact.babysit_id || `unknown thread`
        } catch {
            return artifact.babysit_id || `unknown thread`
        }
    }

    try {

        if( cmd.action === `list` ) {

            if( !artifacts.length && !live.length ) {
                say( `No artifacts yet. Agents publish them with babysit artifact.` )
                return 0
            }

            artifacts.slice( 0, LIST_LIMIT ).forEach( ( artifact, position ) => {
                const shared = live.some( link => link.artifact_id === artifact.id ) ? `  ● public` : ``
                say( `${ String( position + 1 ).padStart( 3 ) }. ${ plain( artifact.title ) }  ${ short( artifact.id ) } · ${ plain( thread_label( artifact ) ) } · ${ format_bytes( artifact.bytes ) }${ shared }` )
            } )
            if( artifacts.length > LIST_LIMIT ) say( `     …and ${ artifacts.length - LIST_LIMIT } older (select them by id)` )

            // Every live link, whatever its artifact's place in the list: the audit view
            if( live.length ) {
                say( `\nPublic links (${ live.length }):` )
                live.forEach( link => {
                    const gone = artifacts.some( artifact => artifact.id === link.artifact_id ) ? `` : ` (artifact since replaced or deleted)`
                    say( `  ● ${ plain( link.title ) }${ gone }  ${ short( link.public_id ) } · ${ link.lock ? `password${ sharing.in_force( link.public_id, link.lock ) ? `` : ` (not in force yet)` } · ` : `` }until ${ date_text( link.expires_at ) }` )
                    say( `    ${ url( link ) }` )
                } )
                if( !origin ) say( `\nLinks are relative: set BABYSIT_WEB_PUBLIC_ORIGIN, or keep Babysit Web running so it announces its address.` )
            }
            return 0

        }

        const { artifact, link } = resolve_share_target( cmd.selector, { artifacts, public: live }, { links_only: cmd.action !== `publicize` } )

        if( cmd.action === `revoke` ) {
            if( !link ) throw new ShareRefused( `"${ plain( artifact.title ) }" has no public link` )
            say( `Revoke the public link for "${ plain( link.title ) }"  ${ short( link.public_id ) }` )
            say( `  ${ url( link ) }` )
            if( !await confirm( `Revoke? [y/N] `, { input, output } ) ) {
                say( `Nothing revoked.` )
                return 1
            }
            sharing.revoke( link.public_id, { via: `cli` } )
            say( `Revoked. The shared files are gone now; the link page 404s within seconds.` )
            return 0
        }

        if( cmd.action === `password` ) {
            if( !link ) throw new ShareRefused( `"${ plain( artifact.title ) }" has no public link; share it with --password` )
            say( `Set a new password on the public link for "${ plain( link.title ) }"  ${ short( link.public_id ) }` )
            say( `  ${ url( link ) }` )
            say( `  Everyone who has opened it needs the new password, except people logged in to Babysit Web.` )
            if( !await confirm( `Set a new password? [y/N] `, { input, output } ) ) {
                say( `Nothing changed.` )
                return 1
            }
            const password = make_password()
            const lock = await make_lock( password )
            sharing.protect( { public_id: link.public_id, lock, via: `cli` } )
            say_password( password )
            if( await wait_in_force( link, lock ) ) {
                say( `In force now.` )
                return 0
            }
            say( `⚠ NOT in force yet: the link may still open as before. Babysit Web's dispatcher has not picked it up; is it running? (babysit web)` )
            return 1
        }

        if( !artifact ) throw new ShareRefused( `That public link's artifact was replaced or deleted; share the current one instead` )

        // Already public and current: re-sharing would only change the URL
        if( link && link.version === artifact.version ) {
            say( `"${ plain( artifact.title ) }" is already public until ${ date_text( link.expires_at ) }:` )
            say( `  ${ url( link ) }` )
            if( cmd.password ) {
                say( `To put it behind a ${ link.lock ? `new ` : `` }password: babysit share password ${ short( artifact.id ) }` )
                return 1
            }
            if( cmd.explicit_expiry ) {
                say( `To change how long it lasts, revoke it and share again (that gives a new link): babysit share revoke ${ short( artifact.id ) }` )
                return 1
            }
            return 0
        }

        // Review first: exactly what goes public, and for how long
        const secrets = secret_looking( artifact.files )
        say( `Make public: "${ plain( artifact.title ) }"  ${ short( artifact.id ) } · published ${ date_text( artifact.created_at ) }` )
        say( `  Made by ${ plain( artifact.agent || `an agent` ) } in ${ plain( thread_label( artifact ) ) }` )
        if( origin ) say( `  Look first: ${ origin }/a/${ artifact.id }/` )
        artifact.files.slice( 0, REVIEW_FILES ).forEach( file => say( `    ${ plain( file.path, 1_024 ) }  ${ format_bytes( file.size ) }` ) )
        if( artifact.files.length > REVIEW_FILES ) say( `    …and ${ artifact.files.length - REVIEW_FILES } more (open the link above to see them all)` )
        say( `  ${ artifact.files.length } ${ artifact.files.length === 1 ? `file` : `files` } · ${ format_bytes( artifact.bytes ) } · link lasts ${ cmd.expiry }` )
        // Full paths, every one, last before the question so they never scroll away
        if( secrets.length ) say( `  ⚠ These names look like secrets:\n${ secrets.map( path => `      ${ plain( path, 1_024 ) }` ).join( `\n` ) }` )
        const access = cmd.password ? `Anyone with the link and its password` : link?.lock ? `Anyone with the link and its current password` : `Anyone with the link`
        say( `  ${ access } can view and download this. An AI agent made it; review it first.` )

        if( !await confirm( `Make public? [y/N] `, { input, output } ) ) {
            say( `Nothing shared.` )
            return 1
        }

        const password = cmd.password ? make_password() : null
        const lock = password ? await make_lock( password ) : undefined
        const { link: made } = await sharing.publicize( { artifact_id: artifact.id, version: artifact.version, expiry: cmd.expiry, lock, keep_lock: !lock && Boolean( link?.lock ), via: `cli` } )
        say( `Public until ${ date_text( made.expires_at ) }; live once the Babysit Web dispatcher's next pass runs (seconds):` )
        say( `  ${ url( made ) }` )
        if( password ) say_password( password )
        if( !origin ) say( `(relative link: set BABYSIT_WEB_PUBLIC_ORIGIN for a full URL)` )
        return 0

    } catch ( error ) {
        if( !( error instanceof ShareRefused ) ) throw error
        say( error.message )
        return 1
    }

}
