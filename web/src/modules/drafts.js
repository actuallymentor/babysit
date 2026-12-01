/** Per-thread browser-only memory: composer drafts and when you last looked (never synced). */

const key = thread_id => `babysit-draft:${ thread_id }`
const seen_key = thread_id => `babysit-seen:${ thread_id }`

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

/** When this browser last showed the thread (ms), or null for never. */
export const read_seen = thread_id => {
    try {
        return Number( localStorage.getItem( seen_key( thread_id ) ) ) || null
    } catch {
        return null
    }
}

export const write_seen = thread_id => {
    try {
        localStorage.setItem( seen_key( thread_id ), String( Date.now() ) )
    } catch { /* Private mode: every visit counts as coming back */ }
}
