import { mkdirSync } from 'node:fs'

import { DEFAULT_TRANSCRIPT_ARCHIVE, read_babysit_config } from '../babysit/config.js'
import { remote_problem } from './archive_remote.js'
import { log } from '../utils/log.js'

/*
 * --read-transcripts: every Babysit transcript, mounted read-only.
 *
 *   /transcripts/local   this host's archive (config transcript_archive)
 *   /transcripts/remote  the bound share, every host: <hostname>/…
 *
 * Read-only is the bind mount's `:ro`, so the kernel enforces it, not the
 * agent. The archive itself is described in README "Transcript archive".
 */

export const TRANSCRIPTS_CONTAINER_ROOT = `/transcripts`
export const TRANSCRIPTS_ENV = `BABYSIT_TRANSCRIPTS`

// A dead share must not hang the launch; past this the remote is left out
const REMOTE_CHECK_MS = 5_000

/**
 * Read-only bind mounts for a --read-transcripts session.
 * @param {Object} [options]
 * @param {Object} [options.config] - Babysit host config (read_babysit_config)
 * @param {number} [options.timeout_ms] - Remote share check budget
 * @param {Function} [options.check] - Why the remote can't be read, or null (remote_problem)
 * @returns {Promise<{ source: string, target: string }[]>}
 */
export const transcript_mounts = async ( {
    config = read_babysit_config(),
    timeout_ms = REMOTE_CHECK_MS,
    check = remote_problem,
} = {} ) => {

    const mounts = []
    const local = config.transcript_archive
    const remote = config.transcript_remote

    if( local ) {

        // Docker would create a missing source as root; the archive is 0700 like its mirror makes it
        try {
            mkdirSync( local, { recursive: true, mode: 0o700 } )
            mounts.push( { source: local, target: `${ TRANSCRIPTS_CONTAINER_ROOT }/local` } )
        } catch ( error ) {
            log.warn( `--read-transcripts: local archive ${ local } left out: ${ error.message }` )
        }

    }

    if( remote ) {

        // Same gate as shipping: an unmounted share is an empty local dir, not the archive
        // With local off the share still must not sit on the default archive's disk (never itself)
        const problem = await Promise.race( [
            check( remote, local || DEFAULT_TRANSCRIPT_ARCHIVE ).catch( error => error.message ),
            new Promise( resolve => setTimeout( resolve, timeout_ms, `no answer in ${ timeout_ms / 1000 }s` ).unref?.() ),
        ] )

        if( problem ) log.warn( `--read-transcripts: remote archive ${ remote.path } left out: ${ problem }` )
        else mounts.push( { source: remote.path, target: `${ TRANSCRIPTS_CONTAINER_ROOT }/remote` } )

    }

    return mounts

}

export const NOTHING_TO_MOUNT = `--read-transcripts: nothing to mount (transcript archive off, no reachable remote share). Turn it on with babysit config --transcripts default, or mount the share.`

/**
 * A fresh launch that asked for history it can't have fails; a resume
 * degrades with a warning rather than strand the session.
 * @param {Object[]} mounts - transcript_mounts result
 * @param {Object} [options]
 * @param {boolean} [options.resuming] - Resume, restart or recovery
 * @returns {Object[]} The mounts
 */
export const require_transcripts = ( mounts, { resuming = false } = {} ) => {

    if( mounts.length ) return mounts
    if( !resuming ) throw new Error( NOTHING_TO_MOUNT )

    log.warn( NOTHING_TO_MOUNT )
    return mounts

}
