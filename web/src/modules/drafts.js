/** Per-thread composer drafts, kept in this browser only (never synced). */

const key = thread_id => `babysit-draft:${ thread_id }`

export const read_draft = thread_id => {
    try {
        return localStorage.getItem( key( thread_id ) ) || ``
    } catch {
        return ``
    }
}

export const write_draft = ( thread_id, text ) => {
    try {
        if( text ) localStorage.setItem( key( thread_id ), text )
        else localStorage.removeItem( key( thread_id ) )
    } catch { /* Private mode: the draft lives as long as the page */ }
}
