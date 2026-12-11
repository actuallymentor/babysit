import { mkdirSync } from 'node:fs'

import { read_babysit_config } from '../babysit/config.js'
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
 * @returns {Promise<{ source: string, target: string }[]>}
 */
export const transcript_mounts = async ( {
    config = read_babysit_config(),
    timeout_ms = REMOTE_CHECK_MS,
} = {} ) => {

    const mounts = []
    const local = config.transcript_archive
    const remote = config.transcript_remote

    if( local ) {

        // Docker would create a missing source as root; the archive is 0700 like its mirror makes it
        mkdirSync( local, { recursive: true, mode: 0o700 } )
        mounts.push( { source: local, target: `${ TRANSCRIPTS_CONTAINER_ROOT }/local` } )

    }

    if( remote ) {

        // Same gate as shipping: an unmounted share is an empty local dir, not the archive
        const problem = await Promise.race( [
            remote_problem( remote, local || remote.path ).catch( error => error.message ),
            new Promise( resolve => setTimeout( resolve, timeout_ms, `no answer in ${ timeout_ms / 1000 }s` ).unref?.() ),
        ] )

        if( problem ) log.warn( `--read-transcripts: remote archive ${ remote.path } left out: ${ problem }` )
        else mounts.push( { source: remote.path, target: `${ TRANSCRIPTS_CONTAINER_ROOT }/remote` } )

    }

    if( !mounts.length ) log.warn( `--read-transcripts: transcript archive is off (babysit config --transcripts); nothing to mount` )

    return mounts

}
