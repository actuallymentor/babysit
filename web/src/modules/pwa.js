import { registerSW } from 'virtual:pwa-register'
import { writes_in_flight } from './api.js'
import { capture_resume } from './resume.js'
import { get_state } from './store.js'

const CHECK_EVERY_MS = 5 * 60 * 1_000
const CHECK_GAP_MS = 30_000
const NAV_WINDOW_MS = 1_500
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

// The last keystroke, the last touch of any kind, the last move to another page,
// and whether an IME composition or a press is under way right now
const activity = { typed_at: 0, at: Date.now(), nav_at: 0, composing: false, pressing: false }

const track_activity = () => {
    const options = { capture: true, passive: true }
    const touched = event => {
        if( !event.isTrusted ) return
        activity.at = Date.now()
        if( event.type === `keydown` || event.type === `input` ) activity.typed_at = activity.at
    }
    for( const type of [ `keydown`, `input`, `pointerdown`, `wheel`, `touchstart` ] ) window.addEventListener( type, touched, options )
    window.addEventListener( `pointerdown`, () => activity.pressing = true, options )
    window.addEventListener( `pointerup`, () => activity.pressing = false, options )
    window.addEventListener( `pointercancel`, () => activity.pressing = false, options )
    window.addEventListener( `compositionstart`, () => activity.composing = true, options )
    window.addEventListener( `compositionend`, () => activity.composing = false, options )
}

/**
 * One rule for every tab. Drafts and open dialogs live in state that survives
 * the reload (use_draft, resume.js), so the gate only waits out what can't:
 * - a yes/no question (its answer is a live callback), an editor marked
 *   `data-unsaved` (attachments mid-upload, a rename that saves on blur, the
 *   New thread / Restart / Snooze sheets whose picks live only in the sheet…),
 *   a write on the wire, a launch or host result still awaited
 * Then: a hidden page goes at once; a visible one never mid-IME or mid-press,
 * and goes as it moves to another
 * page (NAV_WINDOW_MS, unless typing started), so the reload reads as part of
 * that page load, or once nobody touched it for IDLE_MS (a window left open).
 * A page someone is reading or typing in never reloads under them.
 */
const can_swap = () => {
    const { ui, launches, follows } = get_state()
    if( ui.confirm || document.querySelector( `[data-unsaved]` ) || writes_in_flight() ) return false
    if( launches.length || Object.keys( follows ).length ) return false
    if( document.visibilityState === `hidden` ) return true
    if( activity.composing || activity.pressing ) return false
    // Focus inside an artifact page: its sandboxed events never reach us, so it's not idle
    if( document.activeElement?.tagName === `IFRAME` ) return false
    if( Date.now() - activity.at > IDLE_MS ) return true
    return Date.now() - activity.nav_at < NAV_WINDOW_MS && activity.typed_at <= activity.nav_at
}

// ── Applying updates ────────────────────────────────────────────────

/*
 * A waiting worker takes over at once: the open page keeps running its
 * already-loaded bundle (its lazy parts too: later.jsx fetches them all right after
 * the first screen, and reloads if one is gone after all), so nothing breaks under it. Only the reload into the new version waits
 * for a break. Every tab hears the takeover through controllerchange, also
 * tabs that never saw the worker waiting.
 */
let reload_wanted = false
let reloading = false
let poller = 0

const attempt = () => {
    if( !reload_wanted || reloading || !can_swap() ) return
    // Storage refused the snapshot: keep the page rather than lose what is open
    if( !capture_resume( get_state().ui ) ) return
    reloading = true
    window.clearInterval( poller )
    window.location.reload()
}

/** Reload into the newest version at the next natural break. */
export const want_reload = () => {
    reload_wanted = true
    poller ||= window.setInterval( attempt, POLL_MS )
    attempt()
}

/** The app moved to another page (called from the router): the moment to slip an update in. */
export const navigated = () => {
    activity.nav_at = Date.now()
    attempt()
}

/**
 * Registers the service worker; new versions take over and reload at a natural break, keeping the open page.
 * @param {Object} [options]
 * @param {Promise} [options.first_visit] - A browser without a worker gets one only after this: it downloads the whole app
 */
export const register_pwa = async ( { first_visit = null } = {} ) => {

    track_activity()
    document.addEventListener( `visibilitychange`, attempt )

    // Every takeover means a new version, except the first claim of a page
    // that loaded with no worker at all (first visit, after force_update): that
    // worker serves the very build this page runs. A hard reload also boots
    // uncontrolled, but its registration is already active: its next takeover is real.
    if( `serviceWorker` in navigator ) {
        // Set before any await: the first claim can land before getRegistration answers
        let baseline = !navigator.serviceWorker.controller
        if( baseline ) navigator.serviceWorker.getRegistration()
            .then( registration => {
                if( registration?.active ) baseline = false
            } )
            .catch( () => undefined )
        navigator.serviceWorker.addEventListener( `controllerchange`, () => {
            if( baseline ) baseline = false
            else want_reload()
        } )
    }

    if( `serviceWorker` in navigator && !navigator.serviceWorker.controller ) await first_visit

    update_app = registerSW( {
        immediate: true,
        onNeedRefresh: () => update_app( true ),
        // Reloads go through our break gate, not the plugin's instant one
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

    reloading = true
    capture_resume( get_state().ui )
    window.location.reload()

}
