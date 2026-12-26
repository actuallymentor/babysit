import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Clock, Hourglass, ListPlus, Maximize2, MessageCircleQuestion, Minimize2, Pencil, Repeat, Send, Sun, X, Zap } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { AttachButton, DropArea, FileTiles } from './Attachments.jsx'
import { Popover } from './Popover.jsx'
import { HeldClip, MicButton, Recorder, use_can_speak } from './VoiceMessage.jsx'
import { SLASH_MENU_ID, SlashMenu, slash_option_id } from './SlashMenu.jsx'
import { MAX_TEXT_BYTES, UNSAFE_TEXT, can, host_op, message_op, new_request_id, queue_op } from '../../modules/data.js'
import { forget_send, patch_prefs, refresh_detail, refuse_send, remember_send, select_prefs, set_ui, submit, toast, use_store } from '../../modules/store.js'
import { read_draft, write_draft } from '../../modules/drafts.js'
import { AGENT_NAMES, local_input_time, prompt_hint, shortcut_hint } from '../../modules/format.js'
import { fresh_history, history_draft, history_step, message_history, with_older } from '../../modules/history.js'
import { match_skills } from '../../modules/skills.js'
import { leave_place, send_clip, stop_recording, use_voice, with_mark } from '../../modules/voice.js'
import { use_draft } from '../../hooks/use_draft.js'
import { MAX_FILES, files_bytes, use_attachments, use_drop, wire_files } from '../../hooks/use_attachments.js'
import { use_coarse, use_desktop } from '../../hooks/use_media.js'
import { taken, unsnooze } from '../../modules/actions.js'

const UTF8 = new TextEncoder()
const NO_SKILLS = []

// What a session from before 2.81 takes per message
const OLD_MAX_FILES = 4

const byte_length = text => text.length * 4 <= MAX_TEXT_BYTES ? text.length : UTF8.encode( text ).length


const Bar = styled.div`
    align-items: center;
    container: composer-bar / inline-size;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;

    /* While recording, its own row has the buttons */
    &[hidden] { display: none !important; }

    > small { color: var(--muted); flex: 1; font-size: 0.75rem; min-width: 0; }
    > small:empty { display: none; }
    /* A second row of buttons beats Send off screen */
    > div:last-child { display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: flex-end; margin-left: auto; min-width: 0; }

    /* Narrow: the status line takes its own row above the actions */
    @container composer-bar (max-width: 26rem) { > small { flex-basis: 100%; order: -1; } }
`

const Form = styled.form`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 -4px 18px rgb(0 0 0 / 6%);
    display: grid;
    gap: 0.5rem;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.5rem;
    /* The / menu hangs from it */
    position: relative;
    transition: border-color 160ms ease, box-shadow 160ms ease;

    &:focus-within { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); }
    textarea {
        background: transparent;
        border: 0;
        color: var(--text);
        font: inherit;
        line-height: 1.5;
        max-height: 40vh;
        min-height: 2.75rem;
        outline: none;
        padding: 0.375rem 0.5rem;
        resize: none;
        width: 100%;
    }
    /* The form draws the one focus halo; the global one would box the textarea inside it */
    textarea:focus-visible { box-shadow: none; }

    /*
     * Phones set a mode: "rest" is one row, "open" (typing) has the tools under
     * the text, "full" is a writing screen. Only styles differ: the textarea
     * stays the same element, or the keyboard would close on every change.
     */
    &[data-mode] {
        gap: 0.25rem;
        padding: 0.375rem 0.5rem;

        textarea { max-height: calc(var(--screen, 100dvh) * 0.4); }
        /* A long note being answered scrolls, it never pushes the text or Send off */
        [data-answering] { flex-shrink: 0; max-height: calc(var(--screen, 100dvh) * 0.25); overflow-y: auto; }
    }

    /* Short on room (keyboard up): files, the time picker and the text scroll inside, the tools never move off */
    &[data-mode='open'] {
        display: flex;
        flex-direction: column;

        > * { flex-shrink: 0; }
        /* The text gives way first; then the tiles, from the bottom: their × is at the top */
        > textarea { flex-shrink: 1000; }
        > [data-files] { flex-shrink: 1; min-height: 1.75rem; overflow-y: hidden; }
        > fieldset { flex-shrink: 1; min-height: 2.75rem; overflow-y: auto; }

        /* Large text wraps the tools: the queue count shares the icons' row, Send stays on the right */
        ${ Bar } { column-gap: min(0.5rem, 1.75vw); justify-content: flex-end; }
        ${ Bar } > div:last-child { display: contents; }
        ${ Bar } > div:last-child > :first-child { margin-left: auto; }
    }

    /* Everything on one line: prompts · message · queue · send */
    &[data-mode='rest'] {
        align-items: center;
        border-radius: 999px;
        display: flex;
        gap: 0.5rem;
        padding: 0.375rem;

        textarea { flex: 1; height: 2.25rem; min-height: 0; overflow: hidden; padding: 0.375rem 0; white-space: pre; }
        ${ Bar }, ${ Bar } > div:last-child { display: contents; }
        /* Prompts keep 0, so they lead; moved by CSS only, or opening the box would drop their focus */
        > textarea { order: 1; }
        &:not(:has([aria-label='Saved prompts'])) > textarea { padding-left: 0.625rem; }
        ${ Bar } > button { order: 2; }
        ${ Bar } [data-send] { order: 3; }
        [data-send] button { height: 2.25rem; width: 2.25rem; }
    }

    &[data-mode='full'] {
        border: 0;
        border-radius: 0;
        box-shadow: none;
        display: flex;
        flex-direction: column;
        height: var(--screen, 100dvh);
        left: 0;
        padding: max(0.5rem, env(safe-area-inset-top)) 0.5rem max(0.5rem, var(--below, env(safe-area-inset-bottom)));
        position: fixed;
        right: 0;
        top: var(--pan, 0px);
        /* Within the dock, which is over the header */
        z-index: 30;

        textarea { border-top: 1px solid var(--line); flex: 1; max-height: none; min-height: 4rem; padding-top: 0.75rem; }
        overflow-y: auto;
        /* The / menu has no room above a full-height box: it sits on the tools instead */
        > #slash-menu { bottom: auto; flex-shrink: 0; max-height: 45%; order: 1; position: static; }
        > ${ Bar } { order: 2; }
    }
`

// The writing screen's title row
const Top = styled.div`
    align-items: center;
    display: flex;
    justify-content: space-between;
    padding-left: 0.5rem;

    b { font-weight: 600; }
`

// Leaving the box waits this long: a tap's own click lands before the row moves (ms)
const SETTLE_MS = 300

// Send with its queue options on an attached ▾: one pill, two segments
const Split = styled.div`
    display: inline-flex;
    flex-shrink: 0;

    > button { border-radius: 999px 0 0 999px; padding-right: 0.75rem; }
    > button:only-child { border-radius: 999px; padding-right: 0.875rem; }
    > div > button { border-left-color: color-mix(in srgb, var(--on-primary) 35%, var(--primary)); border-radius: 0 999px 999px 0; width: 2rem; }
    > div > button:not(:disabled) { background: var(--primary); border-color: var(--primary) var(--primary) var(--primary) color-mix(in srgb, var(--on-primary) 35%, var(--primary)); color: var(--on-primary); }
    > div > button:not(:disabled):hover { background: color-mix(in srgb, black 12%, var(--primary)); }
    > div > button:disabled { border-left-color: transparent; }
`

// Saved prompt quicksend: an outline pill, the ▾ picks which prompt it holds
const Quick = styled.div`
    display: inline-flex;
    min-width: 0;

    /* The name gives way first when the row is tight (phones) */
    > button { border-radius: 999px 0 0 999px; flex-shrink: 1; max-width: 16rem; min-width: 0; padding-right: 0.625rem; }
    > button > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > div > button { border-left: 0; border-radius: 0 999px 999px 0; width: 2rem; }
`

const Answering = styled.div`
    align-items: flex-start;
    background: var(--soft);
    border-radius: 0.5rem;
    display: flex;
    font-size: 0.875rem;
    gap: 0.5rem;
    padding: 0.5rem 0.25rem 0.5rem 0.75rem;

    > svg { color: var(--primary); flex-shrink: 0; height: 1rem; margin-top: 0.15rem; width: 1rem; }
    > span { flex: 1; min-width: 0; }
    strong { display: block; font-size: 0.75rem; }
`

const QueueMenu = styled.fieldset`
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    display: grid;
    gap: 0.5rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0;
    /* A fieldset defaults to its content's width */
    min-width: 0;
    padding: 0.75rem;

    legend { font-size: 0.8125rem; font-weight: 600; padding: 0 0.25rem; }
    label { align-items: center; display: flex; gap: 0.5rem; min-height: 2rem; }
    input[type='checkbox'] { accent-color: var(--primary); }
    input[type='datetime-local'] { border: 1px solid var(--border); border-radius: 0.5rem; min-height: 2.25rem; min-width: 0; padding: 0 0.5rem; }
    > div { display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: flex-end; }
`

/**
 * Message composer. Send is the one big action; its ▾ holds the queue
 * triggers (on idle, at a time, repeat on idle). Enter sends on desktop and
 * inserts a newline on touch devices; ⌘/Ctrl+Shift+Enter queues for idle. A closed thread
 * can only queue, so Queue takes Send's place. Drafts persist per thread in
 * this browser. In answer mode it responds to an ask: delivered on idle by default.
 * ↑/↓ walk the thread's sent messages like a shell (see modules/history.js).
 * Typing / first lists the thread's skills; a pick fills in the call, never sends.
 * On phones it rests as one row, opens when tapped and can fill the screen; there
 * ⚡ is an icon, so a saved prompt lands in the box instead of on the pill.
 * The ⚡ pill quicksends the saved prompt it shows; its ▾ puts another on the pill or edits them.
 * Every prompt in that list also has its own send button: one tap, and the draft stays as it is.
 * @param {Object} props
 * @param {Object|null} props.session - Live session, null for a closed thread
 * @param {string} props.thread_id - Thread (draft key, dormant queue target)
 * @param {Object|null} props.answer - Ask being answered
 * @param {Function} props.clear_answer - Leave answer mode
 * @param {Object} [props.textarea_ref] - Lets the page focus the composer
 * @param {Object} [props.chip] - Queue chip for the action row
 * @param {string} [props.title] - The thread's display name, for the placeholder
 * @param {boolean} [props.wakes=false] - Archived thread on a dispatcher that wakes: sending wakes it with the message
 * @param {Function} [props.on_recall] - ↑ reached the oldest sent message there is
 * @param {Object[]} [props.history] - Sent messages `{ text, at }`, any order, for ↑/↓ recall
 * @param {Function} [props.on_typing] - Phones: told `open` or `full` while the box is used for typing, null when it rests
 * @param {Object[]} [props.skills] - What the thread's agent can run (modules/skills.js)
 */
export const Composer = memo( function Composer( { session, thread_id, answer, clear_answer, textarea_ref, chip = null, title, wakes = false, history = [], skills = NO_SKILLS, on_typing, on_recall } ) {

    const coarse = use_coarse()
    const phone = !use_desktop()
    const form_ref = useRef( null )
    // Phones: tapped for typing, and the writing screen (kept across an update reload)
    const [ typing, set_typing ] = useState( false )
    const [ full, set_full ] = use_draft( `writing:${ thread_id }`, false )
    const own_ref = useRef( null )
    const editor = textarea_ref || own_ref
    const [ text, set_text ] = useState( () => read_draft( thread_id ) )
    // Attached files and an open Queue-at menu are kept across an update reload (use_draft)
    const kept_files = use_draft( `attachments:${ thread_id }`, [] )
    const [ queueing, set_queueing ] = use_draft( `queue-at:${ thread_id }`, false )
    const [ at, set_at ] = use_draft( `queue-at-time:${ thread_id }`, local_input_time( Date.now() + 30 * 60_000 ) )
    const [ interrupt, set_interrupt ] = use_draft( `queue-at-interrupt:${ thread_id }`, false )
    const [ sending, set_sending ] = useState( false )
    // One request id per pending send, reused if the person retries the same text
    const request_ref = useRef( null )
    // ↑/↓ browsing state, and where to put the caret after a recall
    const browse_ref = useRef( fresh_history() )
    // Sent from this composer: recallable at once, until the server echoes them back
    const [ own_sends, set_own_sends ] = useState( [] )
    const recallable = useMemo( () => message_history( [ ...history, ...own_sends ] ), [ history, own_sends ] )
    const caret_ref = useRef( null )
    // Stamped when the send started, so a slow response never outranks later messages
    const remember_own = ( sent, at ) => set_own_sends( current => [ ...current, { text: sent, at } ] )
    const prompts = use_store( state => select_prefs( state ).prompts )
    const last_prompt = use_store( state => select_prefs( state ).last_prompt )
    const has_prompts_feature = use_store( state => Boolean( state.snapshot?.fleet?.host_features?.includes( `prompts` ) ) )

    // While browsing, the stored draft is the stashed one, never a recalled message
    useEffect( () => write_draft( thread_id, history_draft( browse_ref.current, text ) ), [ thread_id, text ] )

    // Recalled text puts the caret at its end, like a shell
    useLayoutEffect( () => {
        const element = editor.current
        if( caret_ref.current === null || !element ) return
        element.setSelectionRange( caret_ref.current, caret_ref.current )
        caret_ref.current = null
    }, [ text ] )

    // The / menu opens by typing only: a recalled or restored "/council" leaves ↑/↓ to the history
    const [ slash_open, set_slash_open ] = useState( false )
    const [ slash_active, set_slash_active ] = useState( 0 )
    const [ slash_moved, set_slash_moved ] = useState( false )
    const slash_skills = useMemo( () => slash_open && !answer ? match_skills( skills, text ) : NO_SKILLS, [ slash_open, answer, skills, text ] )
    const slash_shown = slash_skills.length > 0
    // A list that got shorter under the highlight (live update) falls back to its last row
    const slash_at = Math.min( slash_active, slash_skills.length - 1 )

    const highlight_skill = index => {
        set_slash_active( index )
        set_slash_moved( true )
    }

    const pick_skill = skill => {
        const call = `${ skill.call } `
        set_slash_open( false )
        request_ref.current = null
        caret_ref.current = call.length
        set_text( call )
        editor.current?.focus()
    }

    // The host names the files under the text: they share its room
    const bytes = byte_length( text ) + files_bytes( kept_files[ 0 ] )
    const unsafe = UNSAFE_TEXT.test( text )
    // A recording running here, or one stopped and waiting in the box
    const { recording, held } = use_voice( thread_id )
    const can_speak = use_can_speak()
    useEffect( () => () => leave_place( thread_id ), [ thread_id ] )

    // A running thread's Send goes to its monitor; everything else (queued, spoken, an answer, a
    // wake) goes through the host, which hands the files to monitors that know how
    const live = Boolean( session?.live )
    const host_takes = use_store( state => Boolean( state.snapshot?.fleet?.host_features?.includes( `message_files` ) ) ) && ( !live || can( session, `many_files` ) )
    const direct = live && !answer
    const can_attach = direct ? can( session, `attachments` ) : host_takes
    const files = use_attachments( { state: kept_files, sending, max: !live || can( session, `many_files` ) ? MAX_FILES : OLD_MAX_FILES, any: !live || can( session, `files` ) } )
    const { items: attachments, uploading } = files
    const { dragging, box: drop_box, paste } = use_drop( { enabled: can_attach && !sending, add: files.add } )
    const valid = ( text.trim().length > 0 || Boolean( held ) ) && bytes <= MAX_TEXT_BYTES && !unsafe && !uploading && !sending
    const running = live && session.activity !== `idle`
    const can_queue = !live || can( session, `queue` )
    const problem = unsafe ? `Unsupported control characters` : bytes > MAX_TEXT_BYTES * 0.9 ? `${ bytes.toLocaleString() } / 16,384 bytes` : ``

    // Phones: one row at rest; anything that needs attention keeps the box open
    const busy_box = Boolean( answer ) || Boolean( recording || held ) || attachments.length > 0 || queueing || Boolean( problem )
    const mode = !phone ? undefined : full ? `full` : typing || busy_box ? `open` : `rest`

    // Grow with the text up to the CSS cap; at rest and full screen the CSS sizes it.
    // Before paint, so opening the box never flashes the wrong height
    useLayoutEffect( () => {
        const element = editor.current
        if( !element ) return
        element.style.height = ``
        if( mode === `rest` ) element.scrollTop = 0
        if( mode === `rest` || mode === `full` ) return
        element.style.height = `auto`
        element.style.height = `${ element.scrollHeight }px`
    }, [ text, mode ] )
    // A picked prompt lands at the end: in a long draft, show that end
    const filled_ref = useRef( false )
    useLayoutEffect( () => {
        if( filled_ref.current && editor.current ) editor.current.scrollTop = editor.current.scrollHeight
        filled_ref.current = false
    }, [ text ] )

    // Back to one row once focus is really gone: not into one of the box's own
    // buttons or menus. iOS buttons take no focus, so the wait also lets their click land
    const settle_ref = useRef( null )
    const pressed_ref = useRef( false )
    const settle = () => {
        clearTimeout( settle_ref.current )
        settle_ref.current = setTimeout( () => {
            // Mid-press the row must not move, or the tap lands on something else
            if( pressed_ref.current ) return settle()
            const focused = document.activeElement
            const inside = form_ref.current?.contains( focused ) || form_ref.current?.querySelector( `[aria-haspopup][aria-expanded='true']` )
            if( !inside ) set_typing( false )
        }, SETTLE_MS )
    }
    useEffect( () => {
        if( !phone || !typing ) return
        const released = () => pressed_ref.current = false
        const outside = event => {
            pressed_ref.current = true
            if( form_ref.current?.contains( event.target ) || event.target.closest?.( `[role="menu"]` ) ) return
            // Touch leaves focus on a tapped button (⚡ after a pick), which would hold the box open
            const focused = document.activeElement
            if( form_ref.current?.contains( focused ) && !focused.matches( `input, textarea` ) ) focused.blur()
            settle()
        }
        document.addEventListener( `pointerdown`, outside )
        document.addEventListener( `pointerup`, released )
        document.addEventListener( `pointercancel`, released )
        return () => {
            released()
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `pointerup`, released )
            document.removeEventListener( `pointercancel`, released )
        }
    }, [ phone, typing ] )
    useEffect( () => () => clearTimeout( settle_ref.current ), [] )
    useEffect( () => on_typing?.( !phone ? null : full ? `full` : typing ? `open` : null ), [ phone, typing, full ] )

    // The keyboard stays up through the switch: the caret goes straight back
    const resize_box = next => {
        set_full( next )
        editor.current?.focus()
    }

    // To the open box, also when an update reload brought the full screen back untapped
    const leave_full = () => {
        set_typing( true )
        set_full( false )
    }

    // Clear only what was sent: anything typed or attached while the request
    // was in flight stays in the composer
    const reset = ( sent_text, sent_attachments, sent_at, previews ) => {
        // Only when the box still holds what was sent: browsing restarts, and a
        // draft stashed by ↑ comes back instead of being lost with the recall
        if( editor.current?.value === sent_text ) {
            const draft = history_draft( browse_ref.current, `` )
            browse_ref.current = fresh_history()
            set_text( draft )
            // Not while the next message is already being written there
            set_full( false )
            // Sent from a menu, focus is gone without a blur
            if( phone ) settle()
            // Now, not in the effect a render later: an update reload in between would bring the sent text back
            write_draft( thread_id, draft )
        }
        files.sent( sent_attachments, previews )
        set_queueing( false )
        request_ref.current = null
        if( sent_text.trim() ) remember_own( sent_text, sent_at )
    }

    // `engage`: a message for now (or on idle) means you're back on the thread; one queued for later doesn't
    const attempt = async ( operation, label, engage = true, previews = false ) => {
        const sent = [ text, attachments, Date.now() ]
        set_sending( true )
        set_slash_open( false )
        try {
            // The host stores the files; until it has, they stay here
            const { files: carried, request_id: sent_id } = operation.body
            const { signed_out } = await submit( operation, { label, queue: !carried } )
            if( carried && !signed_out && !await taken( sent_id ) ) throw new Error( `the host has not answered yet. Sending it again is safe` )
            reset( ...sent, previews )
            if( engage ) unsnooze( thread_id )
            clear_answer?.()
            return true
        } catch ( error ) {
            // A definite no: what is sent next is another request
            if( error.refused ) request_ref.current = null
            toast( `${ label }: ${ error.message }`, { error: true } )
            return false
        } finally {
            set_sending( false )
        }
    }

    // Text only: the message is in the stream and the box is empty from the tap on. Refused, it comes back.
    // Never `sending`: the next message can follow at once, the store keeps them in order
    const send_at_once = async operation => {
        const sent_id = request_ref.current
        set_slash_open( false )
        reset( text, [], Date.now() )
        try {
            await submit( operation, { label: `Send`, keep: true } )
            unsnooze( thread_id )
            // Not a question picked while this was on its way
            if( answer ) clear_answer?.()
        } catch ( error ) {
            // Left the thread: its session may be gone too, so the toast has the words
            toast( `Send: ${ error.message }${ editor.current ? `` : `: "${ text }"` }`, { error: true } )
            // This thread was left meanwhile: the message waits in it, with Resend
            if( !editor.current ) return refuse_send( operation, error.message )
            forget_send( sent_id )
            // Ahead of what was typed since
            const typed = editor.current.value
            const back = [ text, typed ].filter( Boolean ).join( `\n\n` )
            set_text( back )
            if( !typed ) request_ref.current = sent_id
        }
    }

    // Everything but a plain Send: an older session would get the words without the files
    const files_go = () => {
        if( !attachments.length || host_takes ) return true
        toast( live ? `Restart this session to send files this way, or remove them.` : `Update Babysit to send files this way, or remove them.`, { error: true } )
        return false
    }
    const along = () => attachments.length ? { files: wire_files( attachments ) } : {}

    // The same request may go twice after no answer, and counts once: other files make it another one
    const files_key = attachments.map( ( { key } ) => key ).join()
    useEffect( () => {
        request_ref.current = null
    }, [ files_key ] )
    const request_id = () => request_ref.current ||= new_request_id()

    /**
     * Send the recording with whatever is typed, through the host: it transcribes, then
     * runs this very request. Stops a running recording first.
     * @param {string} kind - Host request that carries it
     * @param {Function} fields - ( text ) => its fields
     * @param {boolean} [engage] - As in attempt
     */
    const send_voice = async ( kind, fields, engage = true ) => {
        if( !files_go() || unsafe || bytes > MAX_TEXT_BYTES || sending ) return
        if( uploading ) return toast( `Files are still uploading` )
        set_sending( true )
        const sent_at = Date.now()
        try {
            const clip = recording ? await stop_recording() : held
            if( !clip ) return
            await send_clip( clip, [ host_op( kind, fields( with_mark( text, clip ) ) ).body ], along().files )
            reset( text, attachments, sent_at )
            if( engage ) unsnooze( thread_id )
            clear_answer?.()
        } catch ( error ) {
            toast( `Voice message: ${ error.message }`, { error: true } )
        } finally {
            set_sending( false )
        }
    }

    const speaking = Boolean( recording || held )
    const spoken_item = fields => spoken => ( { thread_id, op: `add`, item: { id: new_request_id(), text: spoken, ...fields } } )

    const send_spoken = () => {
        if( answer ) return send_voice( `ask`, spoken => ( { ask_id: answer.id, op: `respond`, text: spoken, deliver: `now` } ) )
        // Into the turn it is in, like a typed Send; an older monitor interrupts instead
        if( live ) return send_voice( `queue`, spoken_item( { trigger: `at`, at: new Date().toISOString(), busy: can( session, `queue_now` ) ? `now` : `interrupt` } ) )
        if( wakes ) return send_voice( `wake`, spoken => ( { thread_id, text: spoken } ) )
        return send_voice( `queue`, spoken_item( { trigger: `idle` } ), false )
    }

    const send_now = () => {
        if( speaking ) return send_spoken()
        if( !valid ) return
        if( answer ) return files_go() && attempt( host_op( `ask`, { ask_id: answer.id, op: `respond`, text, deliver: `now`, ...along(), request_id: request_id() } ), `Answer` )
        if( !live ) return toast( `This thread is closed. Resume it to send, or queue the message.`, { error: true } )
        // A stored file picked before this thread moved to an older session
        if( !files.any && attachments.some( attachment => !attachment.id ) ) return toast( `Restart this session to attach files.`, { error: true } )
        // Older monitors take bare upload ids
        const operation = message_op( session, text, files.any ? wire_files( attachments ) : attachments.map( ( { id } ) => id ) )
        operation.body.request_id = request_id()
        remember_send( operation.body.request_id, text, session.session_id, attachments.length, attachments.filter( ( { preview } ) => preview ).map( ( { name, preview } ) => ( { name, src: preview } ) ) )
        // Pull the server's delivery status for the bubble right away
        const { request_id: sent_id } = operation.body
        const send = attachments.length ? attempt( operation, `Send`, true, true ).then( sent => sent || forget_send( sent_id ) ) : send_at_once( operation )
        return send.then( () => refresh_detail( session.session_id ) )
    }

    // Archived: the message rides the wake as its first queue item
    const wake_and_send = () => speaking ? send_spoken() : valid && files_go() && attempt( host_op( `wake`, { thread_id, text, ...along(), request_id: request_id() } ), `Wake and send` )

    const answer_on_idle = () => speaking
        ? send_voice( `ask`, spoken => ( { ask_id: answer.id, op: `respond`, text: spoken, deliver: `idle` } ) )
        : valid && files_go() && attempt( host_op( `ask`, { ask_id: answer.id, op: `respond`, text, deliver: `idle`, ...along(), request_id: request_id() } ), `Answer` )

    const add_to_queue = when => {
        const timing = { trigger: when, ...when === `at` && { at: new Date( at ).toISOString(), busy: interrupt ? `interrupt` : `wait` } }
        if( speaking ) return send_voice( `queue`, spoken_item( timing ), when !== `at` )
        if( !valid || !files_go() ) return
        const item = { id: new_request_id(), text, ...timing }
        const body = { op: `add`, item, ...along(), request_id: request_id() }
        attempt( live && !attachments.length ? queue_op( session, body ) : host_op( `queue`, { thread_id, ...body } ), `Queue`, when !== `at` )
    }

    const recall = event => {
        const { selectionStart: start, selectionEnd: end } = event.target
        // None here yet: maybe further back
        if( event.key === `ArrowUp` && !text && !recallable.length ) on_recall?.()
        const step = history_step( with_older( browse_ref.current, recallable ), recallable, { key: event.key, text, start, end } )
        if( !step ) return
        // The oldest one that is here: fetch older ones for the next ↑
        if( step.state.index === 0 ) on_recall?.()
        event.preventDefault()
        browse_ref.current = step.state
        // Same text means no re-render: place the caret now instead of on the next one
        if( step.text === text ) event.target.setSelectionRange( text.length, text.length )
        else caret_ref.current = step.text.length
        request_ref.current = null
        set_slash_open( false )
        set_text( step.text )
    }

    /** Keys the open / menu takes; false hands the key on. */
    const slash_keys = event => {
        if( !slash_shown || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ) return false
        const skill = slash_skills[ slash_at ]
        if( event.key === `ArrowDown` || event.key === `ArrowUp` ) highlight_skill( ( slash_at + ( event.key === `ArrowDown` ? 1 : -1 ) + slash_skills.length ) % slash_skills.length )
        else if( event.key === `Escape` ) set_slash_open( false )
        // Typed out in full already: Enter sends it
        else if( event.key === `Enter` && !coarse && skill.call === text ) return false
        // "/review" is the agent's own command, "code-review" only contains it: Enter sends what was typed
        else if( event.key === `Enter` && !slash_moved && !skill.name.toLowerCase().startsWith( text.slice( 1 ).toLowerCase() ) ) return false
        else if( event.key === `Enter` || event.key === `Tab` ) pick_skill( skill )
        else return false
        event.preventDefault()
        event.stopPropagation()
        return true
    }

    const keydown = event => {
        if( slash_keys( event ) ) return
        // Plain ↑/↓ walk the history; modifiers keep their selection meaning
        const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing
        if( plain && [ `ArrowUp`, `ArrowDown` ].includes( event.key ) ) return recall( event )
        // Shift+Enter is a newline; ⌘/Ctrl+Shift+Enter queues for idle
        // React's synthetic event has no isComposing: read the native one
        if( event.key !== `Enter` || event.nativeEvent.isComposing ) return
        if( event.shiftKey && !event.metaKey && !event.ctrlKey ) return
        if( coarse && !event.metaKey && !event.ctrlKey ) return
        event.preventDefault()
        // Enter still held down after picking a skill must not send it
        if( event.repeat ) return
        if( answer ) return answer_on_idle()
        if( event.shiftKey ) return can_queue && add_to_queue( `idle` )
        if( !live && wakes ) return wake_and_send()
        if( !live ) return can_queue && add_to_queue( `idle` )
        send_now()
    }

    // Saved prompts: send the body as-is like Send would (archived wakes, closed queues
    // for idle). The composer's own text is left alone.
    // A pick from the ▾ is held until it is sent or the thread is left: the shared default
    // can move under it (another device, a late sync), and the pill must send what was picked
    const [ picked, set_picked ] = use_draft( `picked-prompt:${ thread_id }`, null )
    const current_prompt = [ picked, last_prompt ].map( id => prompts.find( prompt => prompt.id === id ) ).find( Boolean ) || prompts[0]
    // Older dispatchers reject the prompts prefs keys: hide the feature there
    const can_quick = !answer && has_prompts_feature && ( live || wakes || can_queue )
    // One prompt in flight at a time (its id): a double tap must not send it twice
    const [ quick_busy, set_quick_busy ] = useState( null )
    const quick_ref = useRef( false )

    const quick_send = async prompt => {
        if( quick_ref.current ) return
        quick_ref.current = true
        set_quick_busy( prompt.id )
        // Only a live thread shows the message from the tap on: elsewhere say it is on its way
        if( !live ) toast( `Sending “${ prompt.name }”…` )
        const sent_at = Date.now()
        const body = prompt.body.trim()
        const operation = live ? message_op( session, body, [] )
            : wakes ? host_op( `wake`, { thread_id, text: body } )
                : host_op( `queue`, { thread_id, op: `add`, item: { id: new_request_id(), text: body, trigger: `idle` } } )
        if( live ) remember_send( operation.body.request_id, body, session.session_id )
        try {
            // Not live: the host's answer says it arrived
            await submit( operation, { label: prompt.name, follow: !live } )
            remember_own( body, sent_at )
            unsnooze( thread_id )
            if( live ) refresh_detail( session.session_id )
            // The full-screen box covers the conversation
            if( live && mode === `full` ) toast( `Sent “${ prompt.name }”` )
            return true
        } catch ( error ) {
            if( live ) forget_send( operation.body.request_id )
            toast( `${ prompt.name }: ${ error.message }`, { error: true } )
        } finally {
            quick_ref.current = false
            set_quick_busy( null )
        }
    }

    // The pill: what it sends becomes the default everywhere, and a held pick is let go
    const send_pill = async prompt => {
        // Always written: another device may have moved the default since this one last heard
        patch_prefs( { last_prompt: prompt.id } )
        if( await quick_send( prompt ) ) set_picked( current => current === prompt.id ? null : current )
    }

    // A pick only loads the pill, here and as the default elsewhere; pressing the pill sends
    const pick_prompt = prompt => {
        set_picked( prompt.id )
        patch_prefs( { last_prompt: prompt.id } )
    }

    // Was the keyboard up when ⚡ was tapped? The menu takes the focus after that
    const keyboard_ref = useRef( false )
    // Phones have no pill to load: the prompt lands in the box, below what is typed
    const fill_prompt = prompt => {
        patch_prefs( { last_prompt: prompt.id } )
        request_ref.current = null
        // Added to the draft itself, not to an old message ↑ is showing over it, unless that was rewritten
        const untouched = browse_ref.current.shown === text
        const draft = untouched ? history_draft( browse_ref.current, text ) : text
        if( untouched ) browse_ref.current = fresh_history()
        set_slash_open( false )
        // Open, so all of it shows before Send; the keyboard only when it was up already
        clearTimeout( settle_ref.current )
        if( keyboard_ref.current ) editor.current?.focus()
        set_typing( true )
        filled_ref.current = true
        const next = draft.trim() ? `${ draft }\n\n${ prompt.body.trim() }` : prompt.body.trim()
        set_text( next )
        // The effect skips a text that didn't change (↑ showing this very prompt)
        write_draft( thread_id, history_draft( browse_ref.current, next ) )
    }

    // What sending means here: for the one round button of a resting row, and beside each saved prompt
    const [ send_label, SendIcon ] = live ? [ `Send`, Send ] : wakes ? [ `Wake and send`, Sun ] : can_queue ? [ `Queue`, ListPlus ] : []

    // From the list: the pill keeps its prompt. Mid-draft on a phone the keyboard stays up too
    const send_from_list = prompt => {
        if( phone && keyboard_ref.current ) editor.current?.focus()
        quick_send( prompt )
    }

    // The pill's prompt carries a ✓; the body's first line shows only when the name doesn't say it.
    // A row loads its prompt to look at first; the button at its end sends it right away
    const prompt_options = [
        ...prompts.map( prompt => ( {
            id: `prompt-${ prompt.id }`,
            label: prompt.name,
            hint: prompt_hint( prompt ),
            icon: !phone && prompt === current_prompt ? Check : Zap,
            run: () => phone ? fill_prompt( prompt ) : pick_prompt( prompt ),
            side: { label: `${ send_label } “${ prompt.name }”`, icon: SendIcon, disabled: Boolean( quick_busy ), run: () => send_from_list( prompt ) },
        } ) ),
        { id: `prompts-edit`, label: `Edit prompts…`, icon: Pencil, run: () => set_ui( { prompts: true } ), group: `end` },
    ]

    // The ▾ beside Send: idle and repeat queue at once; a time needs the picker
    const queue_options = [
        { id: `queue-idle`, label: `Queue for idle`, hint: `After anything queued before · ${ shortcut_hint( `Shift Enter` ) }`, icon: Hourglass, run: () => add_to_queue( `idle` ) },
        { id: `queue-at`, label: `Queue at a time…`, icon: Clock, run: () => set_queueing( true ) },
        { id: `queue-repeat`, label: `Repeat on every idle`, hint: `Loop until removed`, icon: Repeat, run: () => add_to_queue( `repeat` ) },
    ]

    const agent_name = AGENT_NAMES[ session?.agent ] || `The agent`
    const placeholder = answer ? `Your answer…`
        : live && phone ? running && mode !== `rest` ? `Goes into ${ session.agent in AGENT_NAMES ? agent_name : `the agent` }'s current turn…` : `Message…`
            : live ? `Message ${ title || session.name }…`
                : wakes ? phone ? `Message to wake it…` : `Message wakes the thread and sends when it's ready…`
                    : phone ? `Queue a message…` : `Queue a message for when it resumes…`

    return <Form aria-label="Composer" data-mode={ mode } onBlur={ phone ? settle : undefined } onFocus={ event => {
        if( !phone || event.target !== editor.current ) return
        clearTimeout( settle_ref.current )
        set_typing( true )
    } } onKeyDown={ event => {
        // From any of the full screen's controls; kept from the app's own Escape, which would blur the box
        if( event.key !== `Escape` || mode !== `full` || event.nativeEvent.isComposing ) return
        event.preventDefault()
        event.stopPropagation()
        resize_box( false )
    } } onSubmit={ event => {
        event.preventDefault()
        if( answer ) answer_on_idle()
        else if( live ) send_now()
        else if( wakes ) wake_and_send()
        else add_to_queue( `idle` )
    } } ref={ form_ref } { ...drop_box }
    >

        <DropArea count={ dragging } />

        { mode === `full` && <Top>
            <b>{ answer ? `Your answer` : `Message` }</b>
            <Button $bare $icon aria-label="Shrink message box" onClick={ () => resize_box( false ) } onMouseDown={ event => event.preventDefault() } type="button"><Minimize2 aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </Top> }

        { answer && <Answering data-answering>
            <MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } />
            <span><strong>Answering its note</strong>{ answer.text }</span>
            <Button $bare $icon aria-label="Stop answering" onClick={ clear_answer } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </Answering> }

        <FileTiles disabled={ sending } files={ files } />

        { held && !recording && <HeldClip clip={ held } disabled={ sending } /> }

        { slash_shown && <SlashMenu active={ slash_at } highlight={ highlight_skill } pick={ pick_skill } skills={ slash_skills } /> }

        <textarea
            aria-activedescendant={ slash_shown ? slash_option_id( slash_at ) : undefined }
            aria-autocomplete={ slash_shown ? `list` : undefined }
            aria-controls={ slash_shown ? SLASH_MENU_ID : undefined }
            aria-describedby="composer-help"
            aria-invalid={ unsafe || bytes > MAX_TEXT_BYTES }
            aria-label={ answer ? `Answer` : `Message` }
            onChange={ event => {
                // New text is a new operation: a retry only reuses the id for the same text
                request_ref.current = null
                set_slash_open( event.target.value.startsWith( `/` ) )
                set_slash_active( 0 )
                set_slash_moved( false )
                set_text( event.target.value )
            } }
            onBlur={ () => set_slash_open( false ) }
            onKeyDown={ keydown }
            onPaste={ paste }
            placeholder={ placeholder }
            ref={ editor }
            rows={ 1 }
            value={ text }
        />

        { queueing && <QueueMenu>
            <legend>Queue it for a time</legend>
            <input aria-label="Send at" onChange={ event => set_at( event.target.value ) } type="datetime-local" value={ at } />
            <label><input checked={ interrupt } onChange={ event => set_interrupt( event.target.checked ) } type="checkbox" />Interrupt if it is busy (default: wait for idle)</label>
            <div>
                <Button $quiet onClick={ () => set_queueing( false ) } type="button">Cancel</Button>
                <Button disabled={ !valid } onClick={ () => add_to_queue( `at` ) } type="button"><ListPlus aria-hidden="true" strokeWidth={ 1.5 } />Add to queue</Button>
            </div>
        </QueueMenu> }

        { recording && <Recorder label={ answer ? `Send now` : live ? `Send` : wakes ? `Wake and send` : `Queue` } recording={ recording } send={ send_spoken } /> }

        { /* The queue opens above the box: leave the full screen that would cover it */ }
        <Bar hidden={ Boolean( recording ) } onClick={ event => mode === `full` && event.target.closest( `[aria-controls='queue-panel']` ) && leave_full() }>
            { chip }
            { /* Phones: the placeholder says it, screen readers still get the whole line */ }
            <small className={ phone && !problem ? `visually-hidden` : undefined } id="composer-help" role="status">
                { problem || ( running && !answer ? `${ agent_name } is working. Your message goes into this turn.` : `` ) }
            </small>
            <div>
                { mode === `open` && <Button $bare $icon aria-label="Write on the full screen" onClick={ () => resize_box( true ) } onMouseDown={ event => event.preventDefault() } type="button"><Maximize2 aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                { can_quick && phone && <Popover button={ { onPointerDown: () => keyboard_ref.current = document.activeElement === editor.current, onKeyDown: () => keyboard_ref.current = false } } items={ prompt_options } label="Saved prompts"><Zap aria-hidden="true" strokeWidth={ 1.5 } /></Popover> }
                { can_quick && !phone && ( current_prompt
                    ? <Quick>
                        <Button $quiet disabled={ Boolean( quick_busy ) } onClick={ () => send_pill( current_prompt ) } title={ `${ send_label } “${ current_prompt.name }”` } type="button"><Zap aria-hidden="true" strokeWidth={ 1.5 } /><span>{ quick_busy === current_prompt.id ? `Sending…` : current_prompt.name }</span></Button>
                        { /* Stays enabled mid-send: it holds the focus, and the list's send buttons are off meanwhile */ }
                        <Popover button={ { $bare: false, $quiet: true } } items={ prompt_options } label="Saved prompts"><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Popover>
                    </Quick>
                    : <Button $quiet onClick={ () => set_ui( { prompts: true } ) } title="Saved prompts" type="button"><Zap aria-hidden="true" strokeWidth={ 1.5 } />Prompts</Button> ) }
                { /* The input stays while the picker is open: iOS rests the box meanwhile, and a pick needs it */ }
                { can_attach && <AttachButton disabled={ sending } files={ files } shown={ mode !== `rest` } /> }
                { can_speak && mode !== `rest` && <MicButton disabled={ sending } place={ thread_id } /> }
                { mode === `rest` && can_speak && !valid ? <span data-send><MicButton place={ thread_id } primary /></span> : mode === `rest` ? send_label && <span data-send><Button $icon aria-label={ send_label } disabled={ !valid } type="submit"><SendIcon aria-hidden="true" strokeWidth={ 1.5 } /></Button></span> : answer
                    ? <>
                        <Button $quiet disabled={ !valid } onClick={ send_now } type="button"><Send aria-hidden="true" strokeWidth={ 1.5 } />Send now</Button>
                        <Button disabled={ !valid } type="submit"><Hourglass aria-hidden="true" strokeWidth={ 1.5 } />Answer on idle</Button>
                    </>
                    : live
                        ? <Split>
                            <Button disabled={ !valid } type="submit"><Send aria-hidden="true" strokeWidth={ 1.5 } />{ sending ? `Sending…` : `Send` }</Button>
                            { can_queue
                                ? <Popover button={ { $bare: false, disabled: !valid } } items={ queue_options } label="Queue options"><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Popover>
                                // Older monitor: say why queueing is missing instead of hiding it
                                : <Button aria-label="Queue options: restart session to enable queue" disabled title="Restart session to enable queue" type="button"><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                        </Split>
                        : wakes
                            ? <Button disabled={ !valid } type="submit"><Sun aria-hidden="true" strokeWidth={ 1.5 } />Wake and send</Button>
                            : can_queue && <Split>
                                <Button disabled={ !valid } type="submit"><ListPlus aria-hidden="true" strokeWidth={ 1.5 } />Queue</Button>
                                <Popover button={ { $bare: false, disabled: !valid } } items={ queue_options.slice( 1 ) } label="Queue options"><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Popover>
                            </Split> }
            </div>
        </Bar>

    </Form>

} )
