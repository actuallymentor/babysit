import { registerSW } from 'virtual:pwa-register'
import { capture_resume } from './resume.js'
import { get_state } from './store.js'

const CHECK_EVERY_MS = 5 * 60 * 1_000
const CHECK_GAP_MS = 30_000
const IDLE_MS = 2_000
const POLL_MS = 500

let update_app = async () => undefined

// ── Finding updates ─────────────────────────────────────────────────

/**
 * Ask the server for a new worker on a timer and whenever the app wakes
 * (tab shown, network back, live stream reconnected after a redeploy).
 * Throttled: wake-ups cluster, one fetch of sw.js per CHECK_GAP_MS is plenty.
 */
const watch_for_updates = registration => {

    let checked_at = 0
    const check = () => {
        if( Date.now() - checked_at < CHECK_GAP_MS ) return
        checked_at = Date.now()
        registration.update().catch( () => { /* Offline: the next wake retries */ } )
    }

    window.setInterval( check, CHECK_EVERY_MS )
    window.addEventListener( `online`, check )
    window.addEventListener( `babysit-live-open`, check )
    document.addEventListener( `visibilitychange`, () => document.visibilityState === `visible` && check() )

}

// ── Applying updates ────────────────────────────────────────────────

// What the person is doing right now, so the reload never lands mid-gesture
const activity = { at: 0, composing: false, pressing: false }

const track_activity = () => {
    const touch = () => activity.at = Date.now()
    const options = { capture: true, passive: true }
    ;[ `keydown`, `input`, `wheel`, `scroll`, `touchmove` ].forEach( type => window.addEventListener( type, touch, options ) )
    window.addEventListener( `pointerdown`, () => Object.assign( activity, { pressing: true, at: Date.now() } ), options )
    window.addEventListener( `pointerup`, () => Object.assign( activity, { pressing: false, at: Date.now() } ), options )
    window.addEventListener( `pointercancel`, () => activity.pressing = false, options )
    window.addEventListener( `compositionstart`, () => activity.composing = true, options )
    window.addEventListener( `compositionend`, () => Object.assign( activity, { composing: false, at: Date.now() } ), options )
}

/**
 * A hidden page swaps at once. A visible one waits for a quiet moment: no
 * typing, scrolling, held pointer or IME composition for IDLE_MS, and no
 * yes/no question open (its answer is a live callback a reload would drop).
 */
const can_swap = () => {
    if( document.visibilityState === `hidden` ) return true
    if( get_state().ui.confirm ) return false
    return !activity.composing && !activity.pressing && Date.now() - activity.at >= IDLE_MS
}

// A new shell is waiting: activate it when it won't interrupt anyone
const apply_when_quiet = () => {

    let timer = null
    const attempt = () => {
        if( !can_swap() ) return
        window.clearInterval( timer )
        document.removeEventListener( `visibilitychange`, attempt )
        update_app( true )
    }

    timer = window.setInterval( attempt, POLL_MS )
    document.addEventListener( `visibilitychange`, attempt )
    attempt()

}

// The new worker controls the page: save what is open, then reload into it
const reload_with_state = () => {
    capture_resume( get_state().ui )
    window.location.reload()
}

/** Registers the service worker; new versions install and reload themselves, keeping the open page. */
export const register_pwa = () => {

    track_activity()

    update_app = registerSW( {
        immediate: true,
        onNeedRefresh: apply_when_quiet,
        onNeedReload: reload_with_state,
        onRegisteredSW: ( _, registration ) => registration && watch_for_updates( registration ),
    } )

}

/** Removes every old app worker/cache and reloads from the network. */
export const force_update = async () => {

    const registrations = `serviceWorker` in navigator ? await navigator.serviceWorker.getRegistrations() : []
    await Promise.all( registrations.map( registration => registration.unregister() ) )

    const cache_names = `caches` in window ? await caches.keys() : []
    await Promise.all( cache_names.map( cache_name => caches.delete( cache_name ) ) )

    capture_resume( get_state().ui )
    window.location.reload()

}
