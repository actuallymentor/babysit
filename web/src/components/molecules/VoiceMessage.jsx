import { useEffect, useRef, useState } from 'react'
import { CircleAlert, Mic, Pause, Play, RotateCw, Send, Square, Trash2, X } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { confirm } from '../../modules/actions.js'
import { disk_size } from '../../modules/format.js'
import { forget_voice_launch, host, toast, use_store } from '../../modules/store.js'
import { read_files } from '../../modules/images.js'
import { MAX_SECONDS, can_record, clip_url, clock_of, read_spoken, remove_clip, retry_clip, start_recording, stop_recording, use_voice } from '../../modules/voice.js'

const breathe = keyframes`
    50% { opacity: 0.35; }
`

// One line: button, bar, time
const Line = styled.span`
    align-items: center;
    display: inline-flex;
    gap: 0.5rem;
    max-width: 100%;
    min-width: 0;

    input { accent-color: var(--primary); flex: 1; height: 1.5rem; margin: 0; min-width: 0; width: 9rem; }
    time { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    small { color: var(--muted); font-size: 0.75rem; }
`

const RecordingBar = styled.div`
    align-items: center;
    display: flex;
    gap: 0.5rem;
    min-height: 2.5rem;
    width: 100%;

    > i { animation: ${ breathe } 1600ms ease-in-out infinite; background: var(--danger, #c0392b); border-radius: 999px; flex-shrink: 0; height: 0.625rem; width: 0.625rem; }
    > time { font-variant-numeric: tabular-nums; }
    > canvas { flex: 1; height: 1.75rem; min-width: 0; }
    @media (prefers-reduced-motion: reduce) { > i { animation: none; } }
`

const Pending = styled.li`
    display: grid;
    gap: 0.25rem;
    justify-items: end;
    padding-left: 15%;

    > div {
        background: color-mix(in srgb, var(--accent) 16%, var(--surface));
        border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--line));
        border-radius: 0.875rem 0.25rem 0.875rem 0.875rem;
        max-width: 100%;
        overflow-wrap: anywhere;
        padding: 0.5rem 0.875rem;
        white-space: pre-wrap;
    }
    > div p { margin: 0 0 0.25rem; }
    > small { align-items: center; color: var(--muted); display: flex; flex-wrap: wrap; font-size: 0.75rem; gap: 0.5rem; justify-content: flex-end; }
    > small[data-problem] { color: var(--warning); }
    > small svg { height: 0.8125rem; width: 0.8125rem; }
`

/**
 * Play a recording.
 * @param {Object} props
 * @param {string} [props.src] - Address; or
 * @param {Object} [props.clip] - A clip still in this browser
 * @param {number|string} props.length - Seconds, or `m:ss`
 */
export function Player( { src, clip, length } ) {

    const audio = useRef( null )
    const [ playing, set_playing ] = useState( false )
    const [ at, set_at ] = useState( 0 )
    const [ gone, set_gone ] = useState( false )
    const [ local, set_local ] = useState( null )
    useEffect( () => () => local && URL.revokeObjectURL( local ), [ local ] )

    // Recordings made in Chrome don't know their own length
    const total = typeof length === `number` ? length : length.split( `:` ).reduce( ( sum, part ) => sum * 60 + Number( part ), 0 )

    const toggle = async () => {
        const element = audio.current
        if( playing ) return element.pause()
        try {
            if( clip && !local ) {
                const url = await clip_url( clip )
                set_local( url )
                element.src = url
            }
            // After a dropped connection it only plays when loaded again
            if( element.error ) element.load()
            await element.play()
        } catch ( error ) {
            // Paused or replaced before it began: nothing went wrong
            if( error.name === `AbortError` ) return
            // Only the server knows whether it is gone; offline it is just out of reach
            const missing = src && await fetch( src, { method: `HEAD` } ).then( ( { status } ) => status === 404, () => false )
            if( clip || missing ) set_gone( true )
            else toast( `Can't play it right now`, { error: true } )
        }
    }

    if( gone ) return <Line><Mic aria-hidden="true" strokeWidth={ 1.5 } /><small>{ clip ? `This browser can't play it` : `Recording deleted` }</small></Line>

    return <Line>
        <Button $icon $quiet aria-label={ playing ? `Pause` : `Play voice message` } onClick={ toggle } type="button">{ playing ? <Pause aria-hidden="true" strokeWidth={ 1.5 } /> : <Play aria-hidden="true" strokeWidth={ 1.5 } /> }</Button>
        <input aria-label="Position" max={ total } min={ 0 } onChange={ event => {
            audio.current.currentTime = Number( event.target.value )
            set_at( Number( event.target.value ) )
        } } step="any" type="range" value={ Math.min( at, total ) }
        />
        <time>{ clock_of( playing || at ? at : total ) }</time>
        <audio
            onEnded={ () => {
                set_playing( false )
                set_at( 0 )
            } }
            onPause={ () => set_playing( false ) }
            onPlay={ () => set_playing( true ) }
            onTimeUpdate={ event => set_at( event.target.currentTime ) }
            preload="none"
            ref={ audio }
            src={ local || src }
        />
    </Line>

}

const delete_recording = async id => {
    const sure = await confirm( { title: `Delete this recording?`, body: `The text it was turned into stays in the conversation. An agent that already got the recording keeps its copy.`, action: `Delete`, danger: true } )
    if( sure ) host( `voice_clip`, { id, op: `delete` }, `Delete recording` ).catch( error => toast( error.message, { error: true } ) )
}

/** The player of a sent voice message, with Delete. */
export function SentRecording( { spoken } ) {
    // A person's voice: read-only logins get the text only
    const writes = use_store( state => state.role === `write` )
    if( !writes ) return <Line><Mic aria-hidden="true" strokeWidth={ 1.5 } /><time>{ spoken.length }</time></Line>
    return <Line>
        <Player length={ spoken.length } src={ `/api/voice/${ spoken.id }` } />
        <Button $bare $icon aria-label="Delete recording" onClick={ () => delete_recording( spoken.id ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    </Line>
}

/** A clip waiting in a message box: listen, or remove it. */
export function HeldClip( { clip, disabled = false } ) {
    return <Line data-voice-held>
        <Player clip={ clip } length={ clip.seconds } />
        <Button $bare $icon aria-label="Remove voice message" disabled={ disabled } onClick={ () => remove_clip( clip ) } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        { clip.recovered && <small>Recovered</small> }
    </Line>
}

// The last seconds of sound as bars: proof that the microphone hears you
function Levels( { stream } ) {
    const canvas = useRef( null )
    useEffect( () => {
        const context = new AudioContext()
        const analyser = context.createAnalyser()
        context.createMediaStreamSource( stream ).connect( analyser )
        // Phones start it paused
        context.resume().catch( () => {} )
        const samples = new Uint8Array( analyser.fftSize )
        const levels = []
        const timer = setInterval( () => {
            const element = canvas.current
            if( !element || document.hidden ) return
            analyser.getByteTimeDomainData( samples )
            levels.push( Math.max( ...samples.map( sample => Math.abs( sample - 128 ) ) ) / 128 )

            const scale = window.devicePixelRatio || 1
            const [ width, height ] = [ element.clientWidth, element.clientHeight ]
            element.width = width * scale
            element.height = height * scale
            const painter = element.getContext( `2d` )
            painter.scale( scale, scale )
            painter.fillStyle = getComputedStyle( element ).color
            const shown = levels.slice( -Math.floor( width / 5 ) )
            shown.forEach( ( level, index ) => {
                const tall = Math.max( 2, Math.min( 1, level * 2 ) * height )
                painter.fillRect( width - ( shown.length - index ) * 5, ( height - tall ) / 2, 3, tall )
            } )
        }, 100 )
        return () => {
            clearInterval( timer )
            context.close().catch( () => {} )
        }
    }, [ stream ] )
    return <canvas aria-hidden="true" ref={ canvas } style={ { color: `var(--primary)` } } />
}

/**
 * While it records: discard, time, level, Stop (keeps it in the box) and Send.
 * @param {Object} props
 * @param {Object} props.recording - From use_voice
 * @param {Function} [props.send] - Stops and sends; left out where Stop is all there is
 * @param {string} [props.label=Send]
 */
export function Recorder( { recording, send, label = `Send` } ) {

    const [ , tick ] = useState( 0 )
    useEffect( () => {
        const timer = setInterval( () => tick( count => count + 1 ), 250 )
        return () => clearInterval( timer )
    }, [] )
    const seconds = recording.started_at ? Math.min( MAX_SECONDS, ( Date.now() - recording.started_at ) / 1_000 ) : 0
    const busy = recording.starting || Boolean( recording.asked )
    const near_end = MAX_SECONDS - seconds < 60

    // data-unsaved: an update must not reload the page under it (pwa.js can_swap)
    return <RecordingBar aria-label="Recording" data-recording data-unsaved role="group">
        <Button $bare $icon aria-label="Discard recording" disabled={ busy } onClick={ () => stop_recording( `discard` ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        <i aria-hidden="true" />
        <time>{ clock_of( seconds ) }{ near_end && ` / ${ clock_of( MAX_SECONDS ) }` }</time>
        { recording.stream ? <Levels stream={ recording.stream } /> : <canvas /> }
        <Button $quiet disabled={ busy } onClick={ () => stop_recording() } type="button"><Square aria-hidden="true" strokeWidth={ 1.5 } />Stop</Button>
        { send && <Button disabled={ busy } onClick={ send } type="button"><Send aria-hidden="true" strokeWidth={ 1.5 } />{ label }</Button> }
    </RecordingBar>

}

/** Whether voice messages can be offered here: a browser that records, a host that transcribes, a person who may ask for it. */
export const use_can_speak = () => {
    const voice = use_store( state => state.snapshot?.voice )
    const writes = use_store( state => state.role === `write` )
    const admin = use_store( state => Boolean( state.me?.admin ) )
    return Boolean( writes && voice?.supported && ( voice.ready || voice.installing || admin ) && can_record() )
}

/** The microphone. On a server without the speech model, the admin's first tap offers the download. */
export function MicButton( { place, disabled = false, primary = false } ) {

    const voice = use_store( state => state.snapshot?.voice )
    const { elsewhere, held } = use_voice( place )

    const speak = async () => {
        if( voice.ready || voice.installing ) return start_recording( place )
        const sure = await confirm( {
            title: `Set up voice messages?`,
            body: `${ voice.error ? `${ voice.error }. ` : `` }Your server downloads a speech model once (${ disk_size( voice.bytes ) }, plus 1 GB of tools). Recordings are turned into text on your own server. Agents that can hear, such as Antigravity, also get the recording.`,
            action: `Download`,
        } )
        if( sure ) host( `voice_setup`, {}, `Voice messages` ).catch( error => toast( error.message, { error: true } ) )
    }

    return <Button $bare={ !primary } $icon aria-label="Record a voice message" disabled={ disabled || elsewhere || Boolean( held ) } onClick={ speak } title={ held ? `One voice message at a time` : `Record a voice message` } type="button"><Mic aria-hidden="true" strokeWidth={ 1.5 } /></Button>

}

// Without a Starting… row it shows in New thread, not in a thread that may never come
const starts_thread = kind => [ `launch`, `queue_launch` ].includes( kind )

/** Say so when a voice message that should start a thread failed: there is no thread to show it in. */
export const use_voice_failures = () => {
    const clips = use_store( state => state.snapshot?.voice?.clips )
    const me = use_store( state => state.me?.id )
    const told = useRef( new Set() )
    useEffect( () => {
        for( const { id, state, owner, kind, error } of clips || [] ) {
            // Failed again after a Retry: say it again
            if( state !== `failed` ) told.current.delete( id )
            if( state !== `failed` || owner !== me || !starts_thread( kind ) || told.current.has( id ) ) continue
            told.current.add( id )
            toast( `Your voice message did not start a thread: ${ error }. Open New thread to retry`, { error: true } )
        }
    }, [ clips, me ] )
}

/**
 * Voice messages on their way: still in this browser, or being transcribed on the host.
 * New thread leaves out launches that move along: they are no part of the next one.
 * @param {Object} props
 * @param {string} props.place - Thread id, or NEW_THREAD
 * @param {string} [props.thread_id] - Left out for messages that start a thread
 */
export function OutgoingVoice( { place, thread_id } ) {

    const voice = use_store( state => state.snapshot?.voice )
    const me = use_store( state => state.me )
    const launches = use_store( state => state.launches )
    const stale = use_store( state => state.stale )
    const { outgoing } = use_voice( place )
    const on_host = ( voice?.clips || [] ).filter( clip => starts_thread( clip.kind ) ? !thread_id && clip.owner === me?.id : clip.thread_ids.includes( thread_id ) )
    // The host has it a moment before this browser hears so
    const local = outgoing.filter( clip => !on_host.some( ( { id } ) => id === clip.id ) )

    const percent = voice?.bytes ? Math.floor( voice.done_bytes / voice.bytes * 100 ) : 0
    const status_of = clip => clip.state === `failed` ? clip.error
        : clip.sends ? navigator.onLine ? `Uploading…` : `Sends when you are back online`
            : clip.state === `sending` ? `Sending…`
                : voice.installing ? `Waiting for the speech model (${ percent }%)`
                    : voice.ready ? `Transcribing…` : `Waiting for the speech model. ${ voice.error || `` }`

    const retry = clip => clip.sends ? retry_clip( clip ) : host( `voice_clip`, { id: clip.id, op: `retry` }, `Retry` ).catch( error => toast( error.message, { error: true } ) )
    const remove = clip => {
        if( clip.sends ) return remove_clip( clip )
        forget_voice_launch( clip.id )
        return host( `voice_clip`, { id: clip.id, op: `delete` }, `Delete recording` ).catch( error => toast( error.message, { error: true } ) )
    }

    // Its Starting… row stands for it, unless it is held up: then its status and Cancel are here.
    // Once the host sends it out (no `sends` here) there is nothing left to cancel, row or no row
    const is_starting = clip => {
        if( clip.state === `failed` ) return false
        if( clip.state === `sending` && !clip.sends ) return true
        const held_up = !voice?.ready || clip.sends && ( stale || !navigator.onLine )
        return !held_up && launches.some( entry => entry.clip === clip.id )
    }
    const shown = [ ...local, ...on_host ].filter( clip => thread_id || !is_starting( clip ) )

    return shown.map( clip => {
        const spoken = read_spoken( read_files( clip.text ).text )
        const failed = clip.state === `failed`
        return <Pending data-voice={ clip.state } key={ clip.id }>
            <div>
                { spoken?.typed && <p>{ spoken.typed }</p> }
                { spoken?.transcript && <p>{ spoken.transcript }</p> }
                { clip.sends ? <Player clip={ clip } length={ clip.seconds } /> : clip.playable && failed ? <Player length={ clip.seconds } src={ `/api/voice/${ clip.id }` } /> : <Line><Mic aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock_of( clip.seconds ) }</time></Line> }
            </div>
            <small data-problem={ failed || undefined } role="status">
                { failed && <CircleAlert aria-hidden="true" strokeWidth={ 1.5 } /> }
                { status_of( clip ) }
                { failed && <Button $quiet onClick={ () => retry( clip ) } type="button"><RotateCw aria-hidden="true" strokeWidth={ 1.5 } />Retry</Button> }
                { ( failed || clip.state === `waiting` || clip.sends && !clip.attempt ) && <Button $bare onClick={ () => remove( clip ) } type="button">{ failed ? `Delete` : `Cancel` }</Button> }
            </small>
        </Pending>
    } )

}
