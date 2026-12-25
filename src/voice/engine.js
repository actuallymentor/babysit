import { lstatSync, readFileSync, readlinkSync, rmSync, statSync } from 'fs'
import { basename } from 'path'

import { docker_command_prefix } from '../docker/run.js'
import { run } from '../utils/exec.js'
import { log } from '../utils/log.js'
import { VOICE_MAX_SECONDS } from '../web_bridge/protocol.js'

/**
 * Speech to text on this host: Whisper large in a container without a network.
 *
 *   setup       pulls the image, downloads the models into a docker volume (checksummed)
 *   transcribe  recording → `.m4a` every browser plays → the parts with speech → text
 *
 * The container starts on demand and stops itself after IDLE_MINUTES. Whisper loads
 * per recording (about a second once cached), so nothing holds GPU memory in between.
 * Recordings go in over stdin and results out with `docker cp`: no host folder is mounted.
 */

// whisper.cpp with Vulkan (AMD, Intel) and a CPU fallback; amd64 only
const IMAGE = `ghcr.io/ggml-org/whisper.cpp@sha256:49cca87204813de4fca8476163c1bbe60ee04a7cda0ef6b33c6ae73841e4c40f`
const IDLE_MINUTES = 15

const WHISPER = `https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1`
const MODELS = {
    // The most accurate one: about 5x faster than speech on an integrated GPU
    large: { file: `ggml-large-v3.bin`, url: `${ WHISPER }/ggml-large-v3.bin`, bytes: 3_095_033_483, sha256: `64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2` },
    // Without a GPU large-v3 takes minutes per message; its faster sibling keeps up with speech
    turbo: { file: `ggml-large-v3-turbo.bin`, url: `${ WHISPER }/ggml-large-v3-turbo.bin`, bytes: 1_624_555_275, sha256: `1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69` },
    // Finds speech, so silence never becomes invented sentences
    speech: { file: `silero.bin`, url: `https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v5.1.2.bin`, bytes: 885_098, sha256: `29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf` },
}

// Whisper reads 30 s at a time. Longer files lost up to 45% of their words in tests, parts
// cut at pauses under 10% (Dutch), and each part gets its own language
const MAX_PART_S = 28
const MIN_PART_S = 12
const RATE = 16_000
// Quiet voices up to the level of loud ones: unlevelled, a soft speaker goes unheard
const LEVEL = `speechnorm=e=25:r=0.0001:l=1`

/** A recording that can't be used; the message is safe to show. */
export class VoiceError extends Error {}

// What a browser says about its length is only a claim: a small file can decode to days
const MAX_SECONDS = VOICE_MAX_SECONDS + 30

/**
 * Cut a recording into parts Whisper reads well, each cut at the quietest moment
 * around: a pause when there is one.
 * @param {Int16Array} samples - 16 kHz mono
 * @returns {{ from: number, to: number }[]} Seconds, back to back over the whole recording
 */
export const quiet_parts = samples => {

    // Loudness per hundredth of a second, compared over a third of one
    const step = RATE / 100
    const loudness = Array.from( { length: Math.ceil( samples.length / step ) }, ( _, index ) => samples.subarray( index * step, ( index + 1 ) * step ).reduce( ( sum, value ) => sum + value * value, 0 ) )
    const window = 33

    const quietest = ( first, last ) => {
        let sum = loudness.slice( first, first + window ).reduce( ( total, value ) => total + value, 0 )
        let best = { at: first, sum }
        for( let at = first + 1; at + window <= last; at++ ) {
            sum += loudness[ at + window - 1 ] - loudness[ at - 1 ]
            if( sum < best.sum ) best = { at, sum }
        }
        return best.at + Math.floor( window / 2 )
    }

    const cuts = [ 0 ]
    while( loudness.length - cuts.at( -1 ) > MAX_PART_S * 100 ) cuts.push( quietest( cuts.at( -1 ) + MIN_PART_S * 100, cuts.at( -1 ) + MAX_PART_S * 100 ) )
    return cuts.map( ( from, index ) => ( { from: from / 100, to: ( cuts[ index + 1 ] ?? loudness.length ) / 100 } ) )

}

/** Stretches of speech from `whisper-vad-speech-segments` output (hundredths of a second). */
export const parse_speech = output => [ ...output.matchAll( /start = ([\d.]+), end = ([\d.]+)/g ) ]
    .map( ( [ , from, to ] ) => ( { from: Number( from ) / 100, to: Number( to ) / 100 } ) )

// A GPU the image can use, with the group that may open it. NVIDIA needs its own runtime: CPU there
const find_gpu = ( device = `/dev/dri/renderD128` ) => {
    try {
        const driver = basename( readlinkSync( `/sys/class/drm/${ basename( device ) }/device/driver` ) )
        return [ `amdgpu`, `i915`, `xe` ].includes( driver ) ? { device, group: statSync( device ).gid } : null
    } catch {
        return null
    }
}

/**
 * @param {Object} [options]
 * @param {string} [options.name=babysit-voice] - Container and volume name
 * @param {Function} [options.run_command=run] - Test seam
 * @param {Object|null} [options.gpu] - `{ device, group }`, found when left out
 * @param {string} [options.arch=process.arch] - Test seam
 * @returns {{ supported: boolean, model: string, bytes: number, setup: Function, transcribe: Function }}
 */
export const create_engine = ( { name = `babysit-voice`, run_command = run, gpu = find_gpu(), arch = process.arch } = {} ) => {

    const model = gpu ? MODELS.large : MODELS.turbo
    const bytes = model.bytes + MODELS.speech.bytes
    const docker = ( args, timeout_ms = 60_000, input = null ) => {
        const [ command, ...prefix ] = docker_command_prefix()
        return run_command( command, [ ...prefix, ...args ], { input }, timeout_ms )
    }
    // Every use puts off the idle stop
    const inside = ( script, timeout_ms ) => docker( [ `exec`, name, `sh`, `-c`, `touch /tmp/used; ${ script }` ], timeout_ms )

    // docker cp keeps a link a link: never follow one out of a container that parses strangers' files
    const copy_out = async ( from, to ) => {
        rmSync( to, { force: true, recursive: true } )
        await docker( [ `cp`, `${ name }:${ from }`, to ] )
        const found = lstatSync( to )
        if( !found.isFile() || found.size > MAX_SECONDS * RATE * 2 ) throw new Error( `Unexpected output` )
    }

    const start = async () => {
        // Asks and puts off the idle stop in one go, or it could stop right after the answer
        const running = await docker( [ `exec`, name, `touch`, `/tmp/used` ] ).then( () => true, () => false )
        if( running ) return
        await docker( [ `rm`, `--force`, name ] ).catch( () => {} )
        const until_idle = `touch /tmp/used; while [ -n "$(find /tmp/used -mmin -${ IDLE_MINUTES })" ] || pidof whisper-cli whisper-vad-speech-segments ffmpeg >/dev/null; do sleep 20; done`
        await docker( [
            `run`, `--detach`, `--rm`, `--init`, `--name`, name,
            // It parses whatever a browser uploaded: no network, no privileges
            `--network`, `none`, `--cap-drop`, `ALL`, `--security-opt`, `no-new-privileges`, `--pids-limit`, `256`, `--memory`, `8g`, `--memory-swap`, `8g`,
            ...gpu ? [ `--device`, gpu.device, `--group-add`, String( gpu.group ) ] : [],
            `--volume`, `${ name }:/models:ro`, `--entrypoint`, `sh`, IMAGE, `-c`, until_idle,
        ], 3 * 60_000 )
    }

    return {

        supported: arch === `x64`,
        model: model.file.replace( /^ggml-|\.bin$/g, `` ),
        bytes,

        /**
         * Download what is missing; run again after a failure it goes on where it stopped.
         * @param {Function} [on_progress] - ( bytes so far ) => void
         */
        async setup( on_progress = () => {} ) {

            const loader = `${ name }-setup`
            await docker( [ `pull`, `--quiet`, IMAGE ], 30 * 60_000 )
            await docker( [ `rm`, `--force`, loader ] ).catch( () => {} )

            const script = [ MODELS.speech, model ].map( ( { file, url, sha256 } ) => [
                `cd /models`,
                `[ -f ${ file } ] || { curl --fail --silent --show-error --location --retry 5 --continue-at - --output ${ file }.part ${ url }`,
                // A broken download must not be continued next time
                `echo "${ sha256 }  ${ file }.part" | sha256sum --check --status || { rm -f ${ file }.part; echo "Checksum of ${ file } does not match" >&2; exit 1; }`,
                `mv ${ file }.part ${ file }; }`,
            ].join( `; ` ) ).join( `; ` )

            const progress = setInterval( () => {
                docker( [ `exec`, loader, `du`, `-sb`, `/models` ] ).then( output => on_progress( Math.min( bytes, Number.parseInt( output, 10 ) || 0 ) ) ).catch( () => {} )
            }, 3_000 )
            try {
                await docker( [ `run`, `--rm`, `--name`, loader, `--volume`, `${ name }:/models`, `--entrypoint`, `sh`, IMAGE, `-ec`, script ], 6 * 60 * 60_000 )
            } finally {
                clearInterval( progress )
            }

        },

        /**
         * @param {string} recording - What the browser uploaded, any format
         * @param {string} playable - Where to put the `.m4a`, ready before the transcript is
         * @param {Object} [options]
         * @param {string} [options.id] - Names the work folder
         * @param {Function} [options.on_playable] - Called once the `.m4a` is there
         * @returns {Promise<{ text: string, seconds: number }>} `text` is empty without speech
         */
        async transcribe( recording, playable, { id = `clip`, on_playable = () => {} } = {} ) {

            await start()
            const work = `/tmp/${ id }`
            const samples_path = `${ playable }.pcm`
            try {
                await inside( `rm -rf ${ work } && mkdir ${ work }` )
                // Over stdin: a copied file stays the owner's alone, and this container may not read past that
                await docker( [ `exec`, `--interactive`, name, `sh`, `-c`, `cat > ${ work }/in` ], 60_000, readFileSync( recording ) )

                // One pass over the untrusted file: a copy for the player, and levelled 16 kHz for Whisper
                await inside( `cd ${ work } && ffmpeg -nostdin -loglevel error -i in -t ${ MAX_SECONDS } -map 0:a:0 -ac 1 -b:a 48k -movflags +faststart out.m4a -t ${ MAX_SECONDS } -map 0:a:0 -ac 1 -ar ${ RATE } -af ${ LEVEL } in.wav && ffmpeg -nostdin -loglevel error -i in.wav -f s16le in.pcm`, 3 * 60_000 ).catch( error => {
                    if( /timed out/.test( error.message ) ) throw error
                    log.warn( `Recording ${ id } can't be read: ${ error.message }` )
                    throw new VoiceError( `The recording can't be read` )
                } )
                await copy_out( `${ work }/in.pcm`, samples_path )
                const pcm = readFileSync( samples_path )
                const seconds = pcm.length / 2 / RATE
                if( !seconds ) throw new VoiceError( `The recording is empty` )
                await copy_out( `${ work }/out.m4a`, playable )
                on_playable()

                // Whisper invents sentences for a part without speech: leave those out
                const speech = parse_speech( await inside( `whisper-vad-speech-segments -vm /models/${ MODELS.speech.file } -f ${ work }/in.wav -vt 0.3 -np`, 3 * 60_000 ) )
                const parts = quiet_parts( new Int16Array( pcm.buffer, pcm.byteOffset, pcm.length >> 1 ) )
                    .filter( part => speech.some( ( { from, to } ) => from < part.to && to > part.from ) )
                if( !parts.length ) return { text: ``, seconds }

                const cut = parts.map( ( { from, to }, index ) => `-ss ${ from } -to ${ to } p${ index }.wav` ).join( ` ` )
                const files = parts.map( ( _, index ) => `-f p${ index }.wav` ).join( ` ` )
                // Measured: a fifth of the recording's length on a GPU, a bit over its length without
                const output = await inside( `cd ${ work } && ffmpeg -nostdin -loglevel error -i in.wav ${ cut } && whisper-cli -m /models/${ model.file } -l auto -t 8 -np -nt ${ files }`, ( 180 + 6 * seconds ) * 1_000 )
                return { text: output.split( `\n` ).map( line => line.trim() ).filter( Boolean ).join( ` ` ), seconds }
            } catch ( error ) {
                // Docker lets a timed out command run on: end it, or it holds the GPU for good
                if( /timed out/.test( error.message ) ) await docker( [ `rm`, `--force`, name ] ).catch( () => {} )
                throw error
            } finally {
                rmSync( samples_path, { force: true, recursive: true } )
                await inside( `rm -rf ${ work }` ).catch( () => {} )
            }

        },

    }

}
