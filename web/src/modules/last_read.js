/**
 * Per-thread browser-only memory: the newest timeline entry you have seen
 * (epoch ms). Drives the "New since you left" marker. Never synced, like
 * drafts: each device keeps its own reading position.
 */

const key = thread_id => `babysit-read:${ thread_id }`

export const read_last_read = thread_id => {
    try {
        const value = Number( localStorage.getItem( key( thread_id ) ) )
        return Number.isFinite( value ) && value > 0 ? value : null
    } catch {
        return null
    }
}

// Only ever forward: another tab, or a visit that read less, never rewinds it
export const write_last_read = ( thread_id, at ) => {
    try {
        if( thread_id && at && at > ( read_last_read( thread_id ) || 0 ) ) localStorage.setItem( key( thread_id ), String( at ) )
    } catch { /* Private mode: every visit is a first visit */ }
}
