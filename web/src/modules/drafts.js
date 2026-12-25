/** Per-thread browser-only memory: composer drafts (never synced). */

const key = thread_id => `babysit-draft:${ thread_id }`

export const read_draft = thread_id => {
    try {
        return localStorage.getItem( key( thread_id ) ) || ``
    } catch {
        return ``
    }
}

/** Signed out: what was being written is nobody else's to read. */
export const clear_drafts_of_threads = () => {
    try {
        Object.keys( localStorage ).filter( name => name.startsWith( key( `` ) ) ).forEach( name => localStorage.removeItem( name ) )
    } catch { /* Private mode: nothing was stored */ }
}

export const write_draft = ( thread_id, text ) => {
    try {
        if( text ) localStorage.setItem( key( thread_id ), text )
        else localStorage.removeItem( key( thread_id ) )
    } catch { /* Private mode: the draft lives as long as the page */ }
}
