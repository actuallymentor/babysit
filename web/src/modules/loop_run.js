/**
 * Run now, previewed: what the agent will be sent once the loop is triggered.
 * The executor types queued one-offs first (in order), then the loop's next
 * === step. Mirrors src/queue/executor.js and src/babysit/segments.js;
 * `%initial_prompt%` is filled in by the host, so it shows as written.
 */

// LOOP.md / yaml steps; web-typed items are always one message
const steps_of = item => [ `loop`, `yaml` ].includes( item.source )
    ? item.text.split( /^={3,}$/m ).map( step => step.trim() ).filter( Boolean )
    : [ item.text ]

/**
 * @param {Object[]} items - The thread's queue items
 * @param {Object} repeat - The loop's repeat item
 * @param {number} [now=Date.now()] - Epoch ms, for timed items already due
 * @returns {{ label: string, text: string }[]} Prompts in sending order
 */
export const loop_run_prompts = ( items, repeat, now = Date.now() ) => {

    // One-offs that go out at the next idle ahead of the loop
    const ahead = items.filter( item => item.state === `pending` && item.id !== repeat.id
        && ( item.trigger === `idle` || item.trigger === `at` && Date.parse( item.at ) <= now ) )

    const steps = steps_of( repeat )
    const step = Math.min( repeat.segment || 0, steps.length - 1 )
    const loop_label = steps.length > 1 ? `Loop, step ${ step + 1 } of ${ steps.length }` : `Loop`

    // A multi-step one-off sends only its remaining steps
    const first = ahead.flatMap( item => steps_of( item ).slice( item.segment || 0 ) )

    return [
        ...first.map( text => ( { label: `Queued first`, text } ) ),
        { label: loop_label, text: steps[ step ] ?? repeat.text },
    ]

}
