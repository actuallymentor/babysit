#!/usr/bin/env node

import { log } from 'mentie'
import { create_app } from './app.js'
import { announce_origin } from './bridge.js'
import { read_config, request_dir_of } from './config.js'

// Tell the host where this app lives, so `babysit artifact` can print full links.
// Clear first, before anything can fail (a hard-killed predecessor may have
// left a note; a bad config or failed bind must not keep it), and announce
// only once this app actually serves.
announce_origin( request_dir_of(), null )

const config = read_config()
const server = create_app( config )
const origin = config.public_origin?.origin
let announced = false

// Only the note this process wrote: a companion without an origin leaves others alone
const retract = () => {
    if( announced ) announced = !announce_origin( config.request_dir, null )
}

server.listen( config.port, `0.0.0.0`, () => {
    log.info( `Babysit Web listening on port ${ config.port }` )
    if( origin ) announced = announce_origin( config.request_dir, origin )
} )

// Crashes and normal exits too, not only signals (SIGKILL/OOM still leave it)
process.once( `exit`, retract )

const shutdown = signal => {
    log.info( `${ signal } received; stopping Babysit Web` )
    // A stopped app should not keep handing agents links to its domain
    retract()
    server.close( error => {
        if( error ) log.error( `Failed to stop cleanly:`, error )
        process.exitCode = error ? 1 : 0
    } )
}

process.once( `SIGINT`, () => shutdown( `SIGINT` ) )
process.once( `SIGTERM`, () => shutdown( `SIGTERM` ) )
