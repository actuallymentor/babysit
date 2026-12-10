import { registerSW } from 'virtual:pwa-register'
import { capture_resume } from './resume.js'
import { get_state } from './store.js'

const CHECK_EVERY_MS = 5 * 60 * 1_000
const CHECK_GAP_MS = 30_000
const QUIET_MS = 2_000
const IDLE_MS = 10 * 60 * 1_000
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

// ── When to swap ────────────────────────────────────────────────────

// What the person is doing; programmatic scrolling (timeline pinning) is not them
const activity = { at: Date.now(), composing: false, pressing: false }

const track_activity = () => {
    const touch = () => activity.at = Date.now()
    const options = { capture: true, passive: true }
    ;[ `keydown`, `input`, `wheel`, `touchmove` ].forEach( type => window.addEventListener( type, touch, options ) )
    window.addEventListener( `pointerdown`, () => Object.assign( activity, { pressing: true, at: Date.now() } ), options )
    window.addEventListener( `pointerup`, () => Object.assign( activity, { pressing: false, at: Date.now() } ), options )
    window.addEventListener( `pointercancel`, () => activity.pressing = false, options )
    window.addEventListener( `compositionstart`, () => activity.composing = true, options )
    window.addEventListener( `compositionend`, () => Object.assign( activity, { composing: false, at: Date.now() } ), options )
}

/**
 * One rule for every tab, whichever one started the update:
 * - never with a yes/no question open (its answer is a live callback) or
 *   unsent attachments on screen (`data-unsaved`), nor mid-IME or mid-press
 * - a hidden page goes at once
 * - a visible one goes at a natural break: it moved to another page and has
 *   been still for QUIET_MS; or nothing happened for IDLE_MS. Reading never
 *   counts as a break, so the page never reloads under someone's eyes.
 */
const can_swap = since_path => {
    if( get_state().ui.confirm || document.querySelector( `[data-unsaved]` ) ) return false
    if( document.visibilityState === `hidden` ) return true
    if( activity.composing || activity.pressing ) return false
    const still = Date.now() - activity.at
    return still >= IDLE_MS || window.location.pathname !== since_path && still >= QUIET_MS
}

// ── Applying updates ────────────────────────────────────────────────

/*
 * Two steps, one poller:
 * - `activate`: a new worker is waiting; at a break, tell it to take over
 * - `reload`: a new worker controls this page (this tab's activation or any
 *   other tab's); at a break, save what is open and reload into it
 * The old bundle keeps running fine until then: it is a single file, no lazy chunks.
 */
let wanted = null
let since_path = null
let poller = 0

const attempt = () => {

    if( !wanted || !can_swap( since_path ) ) return

    if( wanted === `activate` ) {
        // Activation fires controllerchange, which asks for the reload
        wanted = `waiting`
        update_app( true )
        return
    }

    if( wanted === `reload` ) {
        wanted = `done`
        window.clearInterval( poller )
        capture_resume( get_state().ui )
        window.location.reload()
    }

}

const want = step => {
    if( wanted === `done` ) return
    wanted = step
    since_path ??= window.location.pathname
    poller ||= window.setInterval( attempt, POLL_MS )
    attempt()
}

/** Registers the service worker; new versions install and reload themselves at a quiet moment, keeping the open page. */
export const register_pwa = () => {

    track_activity()
    document.addEventListener( `visibilitychange`, attempt )

    // Every tab hears the takeover, also ones that never saw the worker waiting.
    // A first install has no previous controller: nothing to reload from.
    if( `serviceWorker` in navigator && navigator.serviceWorker.controller ) {
        navigator.serviceWorker.addEventListener( `controllerchange`, () => want( `reload` ) )
    }

    update_app = registerSW( {
        immediate: true,
        onNeedRefresh: () => wanted !== `reload` && want( `activate` ),
        // Reloads go through our quiet gate, not the plugin's instant one
        onNeedReload: () => undefined,
        onRegisteredSW: ( _, registration ) => registration && watch_for_updates( registration ),
    } )

}

/** Removes every old app worker/cache and reloads from the network, keeping what is open. */
export const force_update = async () => {

    const registrations = `serviceWorker` in navigator ? await navigator.serviceWorker.getRegistrations() : []
    await Promise.all( registrations.map( registration => registration.unregister() ) )

    const cache_names = `caches` in window ? await caches.keys() : []
    await Promise.all( cache_names.map( cache_name => caches.delete( cache_name ) ) )

    wanted = `done`
    capture_resume( get_state().ui )
    window.location.reload()

}
