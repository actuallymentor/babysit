/** A made-up bridge state folder, about as big as a well-used one: 14 sessions, 200 closed threads, one 500-entry thread. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const WORDS = `the agent reads a file then changes one line and runs every test before it writes what happened to the release notes because deploys wait for green builds server client branch review cache token stream prompt queue thread session retry timeout layout button color margin phone desktop install update merge commit push deploy`.split( ` ` )

/** Same words every run, so two versions are measured on the same bytes. */
const make_words = seed => {
    let at = seed
    return count => Array.from( { length: count }, () => {
        at = ( at * 1_103_515_245 + 12_345 ) % 2_147_483_648
        return WORDS[ at % WORDS.length ]
    } ).join( ` ` )
}

const id_of = ( day, number ) => `202612${ String( day ).padStart( 2, `0` ) }-120000-${ number.toString( 16 ).padStart( 12, `0` ) }`

/** @param {string} directory - Where to write it */
export const make_state = directory => {

    const words = make_words( 7 )
    const start = Date.parse( `2026-12-20T12:00:00Z` )
    const iso = minutes => new Date( start + minutes * 60_000 ).toISOString()
    for( const folder of [ `threads`, `host` ] ) mkdirSync( join( directory, folder ), { recursive: true } )
    const save = ( path, body ) => writeFileSync( join( directory, path ), JSON.stringify( { protocol: 1, ...body } ) )

    const thread = ( thread_id, entries ) => save( `threads/${ thread_id }.json`, {
        thread_id, launches: [ thread_id ], name: words( 4 ), summary: words( 30 ), plan: [], truncated: false,
        tools: Array.from( { length: 50 }, ( _, index ) => ( { name: `Bash`, target: words( 12 ), at: iso( index ) } ) ),
        entries: Array.from( { length: entries }, ( _, index ) => ( { id: `${ thread_id }-${ index }`, at: iso( index ), kind: [ `user`, `reply`, `tldr` ][ index % 3 ], text: words( [ 40, 220, 30 ][ index % 3 ] ), turn_id: `turn-${ Math.floor( index / 3 ) }` } ) ),
    } )

    for( let number = 0; number < 14; number++ ) {
        const session_id = id_of( 20, number )
        save( `${ session_id }.json`, {
            session_id, babysit_id: session_id, thread_id: session_id, epoch: `epoch-${ number }`, revision: 1,
            agent: [ `claude`, `codex` ][ number % 2 ], name: words( 4 ), title: words( 6 ), activity: number % 3 ? `idle` : `running`, attachment: `detached`,
            actions: [ `read`, `restart` ], capabilities: [ `text`, `action`, `queue` ], directory: `~/dev/project-${ number % 5 }`, repo_key: `repo-${ number % 5 }`, workspace: `repo-${ number % 5 }`,
            summary: words( 60 ), where: { now: words( 20 ), needs: ``, next: words( 15 ), at: iso( number ) }, preview: words( 25 ), last_message: words( 400 ), raw_screen: words( 500 ),
            modifiers: [ `yolo` ], started_at: iso( 0 ), last_activity_at: iso( number ), updated_at: iso( number ), results: [], unread: number % 4 === 0,
        } )
        thread( session_id, number ? 60 : 500 )
    }

    const closed = Array.from( { length: 200 }, ( _, number ) => id_of( 10, number + 100 ) )
    closed.slice( 0, 40 ).forEach( thread_id => thread( thread_id, 40 ) )
    save( `host/fleet.json`, {
        version: `0.0.0`, host_kinds: [ `launch`, `close`, `archive`, `wake`, `prefs` ], host_features: [ `prompts`, `launch_options` ], roots: [], presets: [], recover: [],
        repos: Array.from( { length: 60 }, ( _, number ) => ( { key: `repo-${ number }`, path: `/home/me/dev/project-${ number }`, name: `project-${ number }`, kind: `repo` } ) ),
        history: closed.map( ( thread_id, number ) => ( { thread_id, babysit_id: thread_id, name: words( 4 ), agent: `claude`, directory: `~/dev/project-${ number % 60 }`, repo_key: `repo-${ number % 60 }`, summary: words( 50 ), closed_at: iso( number ) } ) ),
    } )
    save( `host/asks.json`, { asks: Array.from( { length: 60 }, ( _, number ) => ( { id: `ask-${ number }`, text: words( 50 ), status: number > 2 ? `resolved` : `open`, thread_id: closed[ number ], created_at: iso( number ) } ) ) } )
    save( `host/prefs.json`, { rev: 1, pins: [], labels: {}, view: {} } )
    save( `host/results.json`, { results: Array.from( { length: 30 }, ( _, number ) => ( { request_id: `request-${ number }`, state: `done`, message: words( 12 ), at: iso( number ) } ) ) } )
    save( `host/artifacts.json`, { artifacts: [], public: [] } )

}
