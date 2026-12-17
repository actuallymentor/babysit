import { createInterface } from 'readline/promises'

import { create_sharing, date_text, secret_looking, ShareRefused } from '../artifacts/share.js'
import { read_artifact_index } from '../artifacts/store.js'
import { public_origin } from '../control/artifact.js'
import { format_bytes } from '../disk.js'
import { load_session } from '../sessions/store.js'
import { ARTIFACTS_DIR } from '../utils/paths.js'
import { web_bridge_initialized } from '../web_bridge/bridge.js'
import { WEB_BRIDGE_DIR } from '../web_bridge/paths.js'
import { create_publisher } from '../web_host/publisher.js'

export { SHARE_USAGE, parse_share_args } from './share_args.js'

/*
 * babysit share                              artifacts, newest first, with public links
 * babysit share <n|id> [--for 7d] [--yes]    make one public (frozen copy of today's version)
 * babysit share revoke <n|id>                take its public link down
 *
 * Host only, and for the person only: refused inside a managed session, so
 * an agent cannot publish its own work. Same rules as Babysit Web's
 * Make public (src/artifacts/share.js).
 */

const LIST_LIMIT = 20

// Agent-written text reaches the terminal: no escapes, one line
const plain = text => String( text ?? `` ).replace( /[\u0000-\u001f\u007f-\u009f]/g, ` ` ).slice( 0, 200 )

const short = id => id.slice( 0, 8 )

const thread_label = artifact => {
    try {
        return load_session( artifact.babysit_id )?.name || artifact.babysit_id || `unknown thread`
    } catch {
        return artifact.babysit_id || `unknown thread`
    }
}

/**
 * The artifact a selector names: a list number, or a (unique, ≥4 char)
 * prefix of an artifact id or a public link id.
 * @returns {{ artifact: Object|null, link: Object|null }}
 */
export const resolve_share_target = ( selector, { artifacts, public: links } ) => {

    if( /^\d{1,3}$/.test( selector ) ) {
        const artifact = artifacts[ Number( selector ) - 1 ]
        if( !artifact ) throw new ShareRefused( `No artifact #${ selector }; run babysit share to list them` )
        return { artifact, link: links.find( link => link.artifact_id === artifact.id ) || null }
    }

    const needle = selector.toLowerCase()
    if( !/^[0-9a-f]{4,32}$/.test( needle ) ) throw new ShareRefused( `Not a list number or artifact id: ${ plain( selector ) }` )

    const by_artifact = artifacts.filter( artifact => artifact.id.startsWith( needle ) )
    const by_link = links.filter( link => link.public_id.startsWith( needle ) )
    if( by_artifact.length + by_link.length > 1 ) throw new ShareRefused( `${ selector } matches more than one id; type more of it` )

    if( by_artifact[0] ) return { artifact: by_artifact[0], link: links.find( link => link.artifact_id === by_artifact[0].id ) || null }
    if( by_link[0] ) return { artifact: artifacts.find( artifact => artifact.id === by_link[0].artifact_id ) || null, link: by_link[0] }
    throw new ShareRefused( `No artifact or public link starts with ${ selector }` )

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
    sharing = create_sharing( { artifacts_root, bridge_dir } ),
    republish = () => create_publisher( { bridge_dir, artifacts_root } ).publish_artifacts(),
    input = process.stdin,
    output = process.stdout,
    now = Date.now,
} = {} ) => {

    const say = line => output.write( `${ line }\n` )

    // The one boundary that matters: agents never make their own work public
    if( env.BABYSIT_CONTROL_ID ) {
        say( `babysit share is for you, not your agents. Run it in a host shell outside a session, or use Babysit Web → Artifacts → Make public.` )
        return 1
    }
    if( !web_bridge_initialized( bridge_dir ) ) {
        say( `Public links are served by Babysit Web. Set it up first: babysit web init` )
        return 1
    }

    const origin = public_origin( env, bridge_dir ) || ``
    const url = link => `${ origin }/p/${ link.public_id }/`
    const index = read_artifact_index( { root: artifacts_root } )
    const live = index.public.filter( link => Date.parse( link.expires_at ) > now() )
    const listed = { artifacts: index.artifacts, public: live }

    const refresh = async () => {
        try {
            await republish()
        } catch {
            // The web dispatcher republishes within seconds anyway
        }
    }

    try {

        if( cmd.action === `list` ) {
            if( !index.artifacts.length && !live.length ) {
                say( `No artifacts yet. Agents publish them with babysit artifact.` )
                return 0
            }
            index.artifacts.slice( 0, LIST_LIMIT ).forEach( ( artifact, position ) => {
                const link = live.find( item => item.artifact_id === artifact.id )
                const state = !link ? `` : link.version === artifact.version ? `  ● public until ${ date_text( link.expires_at ) }` : `  ● public (older copy) until ${ date_text( link.expires_at ) }`
                say( `${ String( position + 1 ).padStart( 3 ) }. ${ plain( artifact.title ) }  ${ short( artifact.id ) } · ${ plain( thread_label( artifact ) ) } · ${ format_bytes( artifact.bytes ) }${ state }` )
                if( link ) say( `       ${ url( link ) }` )
            } )
            if( index.artifacts.length > LIST_LIMIT ) say( `     …and ${ index.artifacts.length - LIST_LIMIT } older (select them by id)` )
            const orphans = live.filter( link => !index.artifacts.some( artifact => artifact.id === link.artifact_id ) )
            orphans.forEach( link => say( `   ● ${ plain( link.title ) } (artifact replaced)  ${ short( link.public_id ) } · until ${ date_text( link.expires_at ) }\n       ${ url( link ) }` ) )
            if( !origin && live.length ) say( `\nLinks are relative: set BABYSIT_WEB_PUBLIC_ORIGIN, or keep Babysit Web running so it announces its address.` )
            return 0
        }

        const { artifact, link } = resolve_share_target( cmd.selector, listed )

        if( cmd.action === `revoke` ) {
            if( !link ) throw new ShareRefused( `"${ plain( artifact.title ) }" has no public link` )
            sharing.revoke( link.public_id )
            await refresh()
            say( `Revoked the public link for "${ plain( link.title ) }". It stops working now.` )
            return 0
        }

        if( !artifact ) throw new ShareRefused( `That public link's artifact was replaced; share the new one instead` )

        // Already public and current: re-sharing would only change the URL
        if( link && link.version === artifact.version ) {
            say( `"${ plain( artifact.title ) }" is public until ${ date_text( link.expires_at ) }:` )
            say( `  ${ url( link ) }` )
            say( `Take it down with: babysit share revoke ${ short( artifact.id ) }` )
            return 0
        }

        // Review first: exactly what goes public, and for how long
        const secrets = secret_looking( artifact.files )
        say( `${ link ? `Update the public copy of` : `Make public` }: "${ plain( artifact.title ) }"` )
        say( `  Made by ${ plain( artifact.agent ) } in ${ plain( thread_label( artifact ) ) }` )
        artifact.files.slice( 0, 15 ).forEach( file => say( `    ${ plain( file.path ) }  ${ format_bytes( file.size ) }` ) )
        if( artifact.files.length > 15 ) say( `    …and ${ artifact.files.length - 15 } more` )
        say( `  ${ artifact.files.length } ${ artifact.files.length === 1 ? `file` : `files` } · ${ format_bytes( artifact.bytes ) } · link lasts ${ cmd.expiry }` )
        if( secrets.length ) say( `  ⚠ These names look like secrets: ${ secrets.map( plain ).join( `, ` ) }` )
        say( `  Anyone with the link can view and download this. An AI agent made it; review it first.` )
        if( link ) say( `  The public copy is older than this version. Updating gives it a new link; the old one stops working.` )

        if( !cmd.yes ) {
            if( !input.isTTY ) throw new ShareRefused( `Not a terminal: add --yes to confirm` )
            const prompt = createInterface( { input, output } )
            const answer = await prompt.question( `Make public? [y/N] ` )
            prompt.close()
            if( !/^y(es)?$/i.test( answer.trim() ) ) {
                say( `Nothing shared.` )
                return 1
            }
        }

        const { link: made } = await sharing.publicize( { artifact_id: artifact.id, version: artifact.version, expiry: cmd.expiry } )
        await refresh()
        say( `Public until ${ date_text( made.expires_at ) }:` )
        say( `  ${ url( made ) }` )
        if( !origin ) say( `(relative link: set BABYSIT_WEB_PUBLIC_ORIGIN for a full URL)` )
        return 0

    } catch ( error ) {
        if( !( error instanceof ShareRefused ) ) throw error
        say( error.message )
        return 1
    }

}
