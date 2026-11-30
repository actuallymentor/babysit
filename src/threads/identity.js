import { load_session } from '../sessions/store.js'

const MAX_CHAIN = 64

/**
 * The stable thread a launch belongs to. New records carry `thread_id`;
 * records from before 2.13 walk their `resumed_from` chain to its root.
 * @param {Object} session - Stored session record
 * @param {Function} [load=load_session] - Record reader seam
 * @returns {string} Thread id (the first babysit_id of the chain)
 */
export const thread_id_of = ( session, load = load_session ) => {

    let current = session
    const seen = new Set()

    while( current && seen.size < MAX_CHAIN ) {
        if( current.thread_id ) return current.thread_id
        if( !current.resumed_from || seen.has( current.resumed_from ) ) return current.babysit_id

        seen.add( current.babysit_id )
        const parent = load( current.resumed_from )
        if( !parent ) return current.babysit_id
        current = parent
    }

    return current?.babysit_id || session.babysit_id

}
