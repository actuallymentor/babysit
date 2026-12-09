/**
 * Plan bookkeeping shared by ingest (the agent's own todo list) and the
 * summary (the model's guess). `plan_at` says when the plan last really
 * changed, so the web can tell a plan finished in this turn from an old one.
 */

// Steps as the comparison sees them: trimmed text plus status, nothing else
const shape = plan => JSON.stringify( ( plan || [] ).map( step => [ String( step?.text || `` ).trim(), step?.status || `` ] ) )

/**
 * The plan to store, stamped only when a step's text or status moved.
 * A re-summary that says the same thing keeps the old stamp.
 * @param {Object} meta - Current thread meta
 * @param {Object[]} plan - Incoming plan
 * @param {string} at - ISO time of this change
 * @returns {{ plan: Object[], plan_at: string|null }} Fields to merge into meta
 */
export const stamp_plan = ( meta, plan, at ) => ( {
    plan,
    plan_at: shape( meta?.plan ) === shape( plan ) ? meta?.plan_at || null : at,
} )

/**
 * A transcript time as ISO: Claude and Codex write ISO strings, OpenCode
 * epoch milliseconds. Missing or garbled falls back to now.
 * @param {string|number|null} at - Transcript time
 * @returns {string} ISO time
 */
export const iso_time = at => {
    const ms = typeof at === `number` ? at : Date.parse( at )
    return new Date( Number.isFinite( ms ) ? ms : Date.now() ).toISOString()
}
