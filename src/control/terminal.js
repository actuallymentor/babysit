import { get_agent } from '../agents/index.js'
import { pending, unsupported } from './terminal_kit.js'
import { without_ghost_text } from '../tmux/ghost_text.js'
import { screen_view } from '../agents/screen_view.js'

const DEFAULT_TIMEOUT_MS = 8_000

// An existing panel or a person's draft belongs to them. Never close it or
// type into it. The host retries CONTROL_PENDING after the screen is clear.
const ensure_safe = ( agent, rules, screen, busy ) => {
    if( busy && !rules.control_while_busy ) throw pending( `Wait for ${ agent } to finish the active turn.` )
    const dialog = /(?:^|\n)\s*(?:Do you trust[^\n]*\?|Select login method|Set Effort|Switch Model|Select model(?:\s+esc)?|Select variant(?:\s+esc)?|Search:|Change effort level\?|Switch model\?)\s*(?:\n|$)/im.test( screen )
    if( dialog ) {
        throw pending( `An agent dialog is already open.` )
    }

    const draft = rules.composer_draft?.( screen )
    if( draft ) throw pending( draft )
}

/**
 * Drive one Babysit-owned native TUI control through its exact tmux pane.
 * The host serializes calls and retries CONTROL_PENDING until a safe screen.
 * A failed control never presses Escape on an unowned dialog.
 * `timing` overrides an adapter's redraw waits (tests); production omits it.
 */
export const terminal_control = async ( {
    agent, operation, value, target, capture: capture_raw, capture_styled, send_text, send_keys,
    dismiss, busy = false, timeout_ms = DEFAULT_TIMEOUT_MS, timing,
} ) => {
    if( ![ `model`, `effort` ].includes( operation ) ) throw new Error( `Unknown terminal control '${ operation }'.` )
    if( value !== undefined && !/^[\x20-\x7E]{1,160}$/.test( value ) ) throw new Error( `Control value contains unsupported characters.` )
    if( typeof capture_raw !== `function` || typeof send_text !== `function` || typeof send_keys !== `function` ) throw new Error( `Terminal control needs capture, send_text and send_keys callbacks.` )
    // Each adapter's `screen` owns its dialogs, composer and native controller
    const rules = get_agent( agent )?.screen || {}

    // The pane as the agent's rules read it (OpenCode cuts its wide-pane
    // sidebar), applied here, at capture, for every check and controller below
    const look = screen => screen_view( agent, screen )
    const capture = async () => look( await capture_raw() )
    const capture_safe = async () => capture_styled ? look( without_ghost_text( await capture_styled() ) ) : capture()
    const owned_dialog = current => Boolean( rules.owned_dialog?.( look( current ) ) )

    const screen = await capture()
    ensure_safe( agent, rules, capture_styled ? await capture_safe() : screen, busy )
    let opened = false
    let escaped = false
    const tracked_send_text = async text => {
        await send_text( text )
        opened = true
        escaped = false
    }
    const tracked_send_keys = async ( ...keys ) => {
        await send_keys( ...keys )
        if( keys.includes( `Escape` ) ) escaped = true
    }
    // A controller that leaves and reopens a picker reacquires the composer first
    const reacquire = async () => ensure_safe( agent, rules, await capture_safe(), false )
    const context = { operation, value, target, capture, send_text: tracked_send_text, send_keys: tracked_send_keys, timeout_ms, screen_before: screen, reacquire, timing }
    try {
        if( !rules.control ) throw unsupported( `${ agent } does not have a native terminal controller.` )
        return await rules.control( context )
    } catch ( error ) {
        // CONTROL_PENDING means the composer/dialog now belongs to someone
        // else. Do not dismiss it while cleaning up our earlier operation.
        if( opened && !escaped && error.code !== `CONTROL_PENDING` ) {
            try {
                if( dismiss ) await dismiss( owned_dialog )
                else if( owned_dialog( await capture() ) ) await send_keys( `Escape` )
            } catch { /* Preserve the control error if the pane has closed. */ }
        }
        throw error
    }
}
