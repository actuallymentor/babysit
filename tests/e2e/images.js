#!/usr/bin/env node

/**
 * Build the two E2E images every Docker suite starts from.
 *
 *   node tests/e2e/images.js
 *
 *   BABYSIT_E2E_BASE_IMAGE=ref        base tag (default babysit:e2e-base): the production Dockerfile
 *   BABYSIT_E2E_FAKE_IMAGE=ref        fake tag (default babysit:e2e-fake): base + fake agent CLIs
 *   BABYSIT_E2E_SKIP_BASE_BUILD=1     trust an existing base tag (CI pulls a cached one)
 *
 * test:all runs this once, then `e2e`, `close` and `slice` start together.
 * A plain `npm run test:e2e` still builds through here on its own.
 */

import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo_root = resolve( dirname( fileURLToPath( import.meta.url ) ), `../..` )
const base_image = process.env.BABYSIT_E2E_BASE_IMAGE || `babysit:e2e-base`
const fake_image = process.env.BABYSIT_E2E_FAKE_IMAGE || `babysit:e2e-fake`

// Same rule as run.js: plain docker first, passwordless sudo as the fallback
const quiet = { stdio: `ignore` }
const use_sudo = spawnSync( `docker`, [ `info` ], quiet ).status !== 0
    && spawnSync( `sudo`, [ `-n`, `docker`, `info` ], quiet ).status === 0

/**
 * Run docker with output streamed, so a slow or failing layer is visible live.
 * @param {string[]} args - docker arguments
 */
const docker = args => {
    const [ command, argv ] = use_sudo ? [ `sudo`, [ `docker`, ...args ] ] : [ `docker`, args ]
    const { status, error } = spawnSync( command, argv, { cwd: repo_root, stdio: `inherit` } )
    if( error || status !== 0 ) throw new Error( `${ [ command, ...argv ].join( ` ` ) } failed${ error ? `: ${ error.message }` : ` (exit ${ status })` }` )
}

const started_at = Date.now()
const elapsed = () => `${ ( ( Date.now() - started_at ) / 1000 ).toFixed( 1 ) }s`

if( process.env.BABYSIT_E2E_SKIP_BASE_BUILD === `1` ) {
    // Fail here, not halfway through a case, when the promised tag is missing
    docker( [ `image`, `inspect`, `--format`, `{{.Id}}`, base_image ] )
    console.log( `Using existing base image ${ base_image }` )
} else {
    console.log( `Building ${ base_image }` )
    docker( [ `build`, `-t`, base_image, join( repo_root, `src/docker/assets` ) ] )
    console.log( `Built ${ base_image } in ${ elapsed() }` )
}

console.log( `Building ${ fake_image }` )
docker( [
    `build`, `-t`, fake_image,
    `--build-arg`, `BASE_IMAGE=${ base_image }`,
    `-f`, join( repo_root, `tests/e2e/assets/Dockerfile.fake` ),
    join( repo_root, `tests/e2e/assets` ),
] )
console.log( `E2E images ready in ${ elapsed() }` )
