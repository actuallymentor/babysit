import { ago } from './format.js'

/**
 * What to say about the host's last `babysit update` (fleet `update`).
 * @param {Object|null} update - Normalized: `{ state, started_at, finished_at, steps }`
 * @param {number} [now=Date.now()]
 * @returns {{ text: string, tone: string|null, steps: Object[] }} `steps` are the rows worth
 *   showing: all of them while it runs, only what failed after
 */
export const update_summary = ( update, now = Date.now() ) => {

    if( !update ) return { text: ``, tone: null, steps: [] }

    const { state, steps } = update
    if( state === `running` ) {
        const at = steps.findIndex( step => step.state === `running` )
        return { text: at < 0 ? `Updating…` : `Updating ${ steps[ at ].label } (${ at + 1 } of ${ steps.length })`, tone: null, steps }
    }

    const age = ago( update.finished_at || update.started_at, now )
    const when = age === `now` ? `just now` : `${ age } ago`
    const failed = steps.filter( step => step.state === `failed` )

    if( state === `stopped` ) return { text: `The last update stopped halfway, ${ when }`, tone: `warning`, steps: failed }
    if( failed.length ) return { text: `Updated ${ when }, but ${ failed.length } of ${ steps.length } steps failed`, tone: `warning`, steps: failed }
    return { text: `Updated ${ when }`, tone: null, steps: [] }

}
