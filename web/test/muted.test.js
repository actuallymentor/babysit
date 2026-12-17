import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_REGEX_TEXT, clean_patterns, effective_muted, muted_by, muted_for, muting_pattern, pattern_error, pattern_matcher } from '../src/modules/muted.js'
import { timeline_items, turn_cards } from '../src/modules/flow.js'
import { normalize_prefs } from '../src/modules/data.js'
import { muted_reply, validate_prefs_patch } from '../server/protocol.js'


// ── Matching ────────────────────────────────────────────────────────

test( `plain text is a literal match of the whole reply, surrounding whitespace aside`, () => {

    const idle = muted_by( [ `idle` ] )

    for( const reply of [ `idle`, `  idle\n` ] ) assert.equal( idle( reply ), true, reply )
    for( const reply of [ `Idle`, `Idle.`, `IDLE`, `**idle**`, `idle.`, `The idle timer fired`, `idler`, ``, undefined ] ) assert.equal( idle( reply ), false, String( reply ) )

} )

test( `/regex/flags tests the whole reply`, () => {

    const nothing = muted_by( [ `/^nothing to (do|update)/i` ] )
    assert.equal( nothing( `Nothing to update: every dependency is current.` ), true )
    assert.equal( nothing( `Found nothing to do` ), false )
    assert.equal( nothing( `Found nothing to do` ), false )

    // Flags outside i/m/s/u never compile into a predicate
    assert.equal( muted_by( [ `/idle/y` ] )( `still idle` ), false )

} )

test( `perf guards: long replies skip plain compares and (past the cap) regexes`, () => {

    // Long replies never reach the compare
    const long = `a${ `| --- `.repeat( 20_000 ) }b`
    const started = performance.now()
    assert.equal( muted_by( [ `idle` ] )( long ), false )
    assert.ok( performance.now() - started < 50 )

    assert.equal( muted_by( [ `/^a/` ] )( `a`.repeat( MAX_REGEX_TEXT ) ), true )
    // Every pattern the validator lets through stays fast on a hostile reply at the cap
    const hostile = `${ `a`.repeat( MAX_REGEX_TEXT - 1 ) }!`
    const timed = performance.now()
    for( const pattern of [ `/a*$/`, `/a+!b/`, `/^(a|aa)b/`, `/.*x/s` ] ) muted_by( [ pattern ] )( hostile )
    assert.ok( performance.now() - timed < 500 )
    assert.equal( muted_by( [ `/^a/` ] )( `a`.repeat( MAX_REGEX_TEXT + 1 ) ), false )

} )

test( `pattern_error: one reason per kind of bad pattern; clean_patterns keeps usable ones once`, () => {

    assert.equal( pattern_error( `idle` ), null )
    assert.equal( pattern_error( `/^no changes/i` ), null )
    assert.match( pattern_error( `/(/` ), /regex/ )
    assert.match( pattern_error( `...` ), /letter or digit/ )
    assert.match( pattern_error( `/(a+)+$/` ), /Repeated groups/ )
    for( const risky of [ `/(a|aa)+$/`, `/((a)+)+/`, `/(?:a+)+/`, `/(a{1,})+/` ] ) assert.ok( pattern_error( risky ), risky )
    // One quantifier of any kind, four | at most: the grammar with a real bound
    for( const risky of [ `/a?a?a?aaa/`, `/^a{0,2000}a{0,2000}b$/`, `/a+a+b/` ] ) assert.match( pattern_error( risky ), /One repeat/, risky )
    assert.match( pattern_error( `/(a|a)(a|a)(a|a)(a|a)(a|a)x/` ), /Four/ )
    assert.equal( pattern_error( `/^nothing to (do|update)\\b.*/i` ), null )
    assert.equal( pattern_error( `/(?:x|y)z/` ), null )
    assert.match( pattern_error( `/a+a+$/` ), /One/ )
    assert.match( pattern_error( `/(a)\\1/` ), /backreferences/ )
    assert.match( pattern_error( `/idle/y` ), /Flags/ )
    assert.match( pattern_error( `x`.repeat( 201 ) ), /200/ )
    // Escaped parens and [classes] are not groups or repeats
    assert.equal( pattern_error( `/\\(a+\\)/` ), null )
    assert.equal( pattern_error( `/^(idle|nothing to do)\\b/i` ), null )
    assert.match( pattern_error( `a\nb` ), /One line/ )
    assert.match( pattern_error( `   ` ), /Empty/ )

    assert.deepEqual( clean_patterns( [ `idle`, `idle`, `...`, `/(/`, `done` ] ), [ `idle`, `done` ] )
    assert.equal( muted_for( [ `idle` ] ), muted_for( [ `idle` ] ) )

} )


// ── Flow ────────────────────────────────────────────────────────────

let clock = 0
const entry = ( kind, text, meta ) => ( { id: `e${ ++clock }`, at: clock * 1000, kind, text, meta: meta || {} } )
const loop_run = reply => [
    entry( `event`, `Continue with LOOP.md`, { type: `queue`, trigger: `repeat`, source: `loop` } ),
    entry( `user`, `Continue with LOOP.md` ),
    entry( `reply`, reply ),
]
const flow_of = ( entries, patterns = [ `idle` ] ) => turn_cards( timeline_items( entries ), { muted: muted_by( patterns ) } ).flow
const kinds = flow => flow.map( node => node.kind === `turn` ? `turn:${ node.run ?? `-` }` : node.kind === `muted` ? `muted:${ node.turns.length }` : node.kind )

test( `loop turns that reply "idle" fold into one muted line, deliveries included`, () => {

    const flow = flow_of( [ ...loop_run( `Bumped vite` ), ...loop_run( `idle` ), ...loop_run( `idle` ), ...loop_run( `Bumped react` ) ] )

    // Run numbers count the muted runs: Run 4 stays Run 4
    assert.deepEqual( kinds( flow ), [ `events`, `turn:1`, `muted:2`, `events`, `turn:4` ] )
    const muted = flow.find( node => node.kind === `muted` )
    // Keyed on its first turn: the open/closed state survives new arrivals
    assert.equal( muted.id, `muted-${ muted.turns[ 0 ].id }` )
    assert.deepEqual( muted.turns.map( turn => turn.run ), [ 2, 3 ] )

} )

test( `a muted reply to you (or the queue, or an answer) folds; your prompt stays`, () => {

    for( const source of [ `you`, `queue`, `ask` ] ) {
        const prompt = source === `you` ? entry( `user`, `anything left?` ) : entry( `user`, `anything left?`, { source } )
        const flow = flow_of( [ prompt, entry( `reply`, `idle` ) ] )
        assert.deepEqual( kinds( flow ), [ `muted:1` ], source )
        assert.deepEqual( flow[ 0 ].prompts.map( said => said.text ), [ `anything left?` ], source )
    }

} )

test( `a human prompt starts its own muted line; loop runs after it join that line`, () => {

    const flow = flow_of( [ ...loop_run( `idle` ), entry( `user`, `status?` ), entry( `reply`, `idle` ), ...loop_run( `idle` ) ] )

    assert.deepEqual( kinds( flow ), [ `muted:1`, `muted:2` ] )
    assert.deepEqual( flow[ 1 ].prompts.map( said => said.text ), [ `status?` ] )

} )

test( `a prompt only guessed to be the loop's stays visible; a "Queue sent" line stays`, () => {

    // Loop delivery, then a prompt that matches no delivery text: source_of guesses `loop`
    const flow = flow_of( [
        entry( `event`, `Continue with LOOP.md`, { type: `queue`, trigger: `repeat`, source: `loop` } ),
        entry( `user`, `wait, check the lockfile first` ),
        entry( `reply`, `idle` ),
    ] )
    assert.deepEqual( kinds( flow ), [ `muted:1` ] )
    assert.deepEqual( flow[ 0 ].prompts.map( said => said.text ), [ `wait, check the lockfile first` ] )

    // A queued item of yours keeps its delivery line when the reply is muted
    const queued = flow_of( [ entry( `event`, `Run the suite`, { type: `queue`, trigger: `idle`, source: `web` } ), entry( `user`, `Run the suite` ), entry( `reply`, `idle` ) ] )
    assert.deepEqual( kinds( queued ), [ `events`, `muted:1` ] )

} )

test( `a partial text match is a person, not proof of the loop: it stays`, () => {

    const flow = flow_of( [
        entry( `event`, `Check CI`, { type: `queue`, trigger: `repeat`, source: `loop` } ),
        entry( `user`, `Check CI and explain the timeout` ),
        entry( `reply`, `idle` ),
    ] )
    assert.deepEqual( flow[ 0 ].prompts.map( said => said.text ), [ `Check CI and explain the timeout` ] )

} )

test( `a delivery split from its muted turn by an ask is still removed`, () => {

    const [ event, prompt, reply ] = loop_run( `idle` )
    const ask = { ...entry( `ask`, `Majors too?`, { ask_id: `a1` } ), at: event.at + 1 }
    const flow = flow_of( [ event, ask, prompt, reply ] )

    assert.deepEqual( kinds( flow ), [ `ask`, `muted:1` ] )

} )

test( `your own message that matches folds too, behind the line; an unmuted reply keeps its card`, () => {

    // A muted reply to a muted message: one line holding both, nothing above it
    const both = flow_of( [ entry( `user`, `continue` ), entry( `reply`, `idle` ) ], [ `idle`, `continue` ] )
    assert.deepEqual( kinds( both ), [ `muted:1` ] )
    assert.deepEqual( both[ 0 ].prompts, [] )
    assert.deepEqual( both[ 0 ].sent.map( said => said.text ), [ `continue` ] )

    // A reply worth reading keeps its card; your muted message leaves it
    const reply = flow_of( [ entry( `user`, `continue` ), entry( `reply`, `Bumped vite` ) ], [ `continue` ] )
    assert.deepEqual( kinds( reply ), [ `turn:-` ] )
    assert.deepEqual( reply[ 0 ].prompts, [] )
    assert.deepEqual( reply[ 0 ].hushed.map( said => said.text ), [ `continue` ] )
    assert.equal( reply[ 0 ].asked_at, reply[ 0 ].hushed[ 0 ].at )

    // Only the matching message folds; the other stays on the card
    const mixed = flow_of( [ entry( `user`, `continue` ), entry( `user`, `and fix CI` ), entry( `reply`, `Fixed` ) ], [ `continue` ] )
    assert.deepEqual( mixed[ 0 ].prompts.map( said => said.text ), [ `and fix CI` ] )

    // A prompt the loop provably sent stays on its card: muting is about what you say
    const loop = flow_of( loop_run( `Bumped vite` ), [ `Continue with LOOP.md` ] )
    assert.deepEqual( kinds( loop ), [ `events`, `turn:1` ] )
    assert.equal( loop[ 1 ].prompts.length, 1 )

    // So does another thread's message
    const thread = flow_of( [ entry( `user`, `continue`, { source: `thread` } ), entry( `reply`, `On it` ) ], [ `continue` ] )
    assert.equal( thread[ 0 ].prompts.length, 1 )

    // Its queue delivery line goes with it (the one it claimed, not any same-text line)
    const queued = flow_of( [ entry( `event`, `continue`, { type: `queue`, trigger: `idle`, source: `web` } ), entry( `user`, `continue` ), entry( `reply`, `Done` ) ], [ `continue` ] )
    assert.deepEqual( kinds( queued ), [ `turn:-` ] )

} )

test( `muted messages: a guessed delivery stays, consecutive muted turns share one line`, () => {

    // `continue` only prefix-matches the queued `continue reviewing`: the line is someone else's, it stays
    const guessed = flow_of( [ entry( `event`, `continue reviewing`, { type: `queue`, trigger: `idle`, source: `web` } ), entry( `user`, `continue` ), entry( `reply`, `On it` ) ], [ `continue` ] )
    assert.deepEqual( kinds( guessed ), [ `events`, `turn:-` ] )

    // Muted message + muted reply, twice: one line, both messages listed behind it
    const twice = flow_of( [ entry( `user`, `continue` ), entry( `reply`, `idle` ), entry( `user`, `continue` ), entry( `reply`, `idle` ) ], [ `idle`, `continue` ] )
    assert.deepEqual( kinds( twice ), [ `muted:2` ] )
    assert.equal( twice[ 0 ].sent.length, 2 )

} )

test( `an unanswered message always shows, muted or not`, () => {

    const { flow, open } = turn_cards( timeline_items( [ entry( `user`, `continue` ) ] ), { muted: muted_by( [ `continue` ] ) } )
    assert.deepEqual( flow, [] )
    assert.deepEqual( open.map( said => said.text ), [ `continue` ] )

} )

test( `nothing muted: the flow is unchanged`, () => {

    const entries = [ ...loop_run( `idle` ) ]
    assert.deepEqual( kinds( flow_of( entries, [] ) ), [ `events`, `turn:1` ] )

} )


// ── Prefs ───────────────────────────────────────────────────────────

test( `prefs: the host owns the default; a host that sends none mutes nothing`, () => {

    assert.deepEqual( normalize_prefs( null ).muted, [] )
    assert.deepEqual( normalize_prefs( { rev: 3 } ).muted, [] )
    assert.deepEqual( normalize_prefs( { muted: [ `idle` ] } ).muted, [ `idle` ] )
    assert.deepEqual( normalize_prefs( { muted: [ `done`, 4, `  ` ] } ).muted, [ `done` ] )

} )

test( `effective list: only on a host that advertises muting (a downgraded host may republish one)`, () => {

    const prefs = { muted: [ `idle` ] }
    assert.deepEqual( effective_muted( prefs, { host_features: [ `prompts`, `muted` ] } ), [ `idle` ] )
    assert.deepEqual( effective_muted( prefs, { host_features: [ `prompts` ] } ), [] )
    assert.deepEqual( effective_muted( prefs, null ), [] )

} )

test( `validator: same rules as pattern_error, plus no duplicates`, () => {

    assert.doesNotThrow( () => validate_prefs_patch( { muted: [ `idle`, `/^no changes/i` ] } ) )
    assert.doesNotThrow( () => validate_prefs_patch( { muted: [] } ) )
    assert.throws( () => validate_prefs_patch( { muted: [ `/(/` ] } ), /regex/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `/(a+)+$/` ] } ), /repeated group/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `/(a|aa)+$/` ] } ), /repeated group/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `/a+a+$/` ] } ), /more than one repeat/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `/(a)\\1/` ] } ), /backreference/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `/idle/g` ] } ), /flags/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `...` ] } ), /letter or digit/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `a\nb` ] } ), /muted/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `idle`, `idle` ] } ), /Duplicate/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `` ] } ), /muted/ )
    assert.throws( () => validate_prefs_patch( { muted: `idle` } ), /muted/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `x`.repeat( 201 ) ] } ), /muted/ )

} )

test( `muting_pattern names the pattern that mutes a text, literals before regexes (Settings › Muted › Test)`, () => {

    const patterns = [ `idle`, `/^nothing to do/i`, `/waits/` ]

    assert.equal( muting_pattern( patterns, `  idle\n` ), `idle` )
    assert.equal( muting_pattern( patterns, `Nothing to do right now.` ), `/^nothing to do/i` )
    assert.equal( muting_pattern( patterns, `Idle.` ), null )
    // Regexes skip long texts, exactly as the timeline does
    assert.equal( muting_pattern( patterns, `waits ${ `x`.repeat( MAX_REGEX_TEXT ) }` ), null )
    // Each literal allows its own whitespace, as on the host: a longer literal in the list changes nothing
    const padded = `${ ' '.repeat( 70 ) }idle`
    assert.equal( muting_pattern( [ `idle`, `x`.repeat( 100 ) ], padded ), null )
    assert.equal( muted_by( [ `idle`, `x`.repeat( 100 ) ] )( padded ), false )
    assert.equal( muted_reply( [ `idle`, `x`.repeat( 100 ) ], padded ), false )
    // Junk entries are ignored, never thrown on
    assert.equal( muting_pattern( [ `/(a+)+/`, `` ], `aaaa` ), null )
    assert.equal( pattern_matcher( [ `/(a+)+/`, `idle` ] ).regexes, false )
    assert.equal( pattern_matcher( [ `/waits/` ] ).regexes, true )
    // A blank paste is still tested: a whitespace regex matches it, as in the timeline
    assert.equal( pattern_matcher( [ `/^\\s+$/` ] ).match( `   ` ), `/^\\s+$/` )
    assert.equal( muted_by( [ `/^\\s+$/` ] )( `   ` ), true )
    // A padded stored literal gets the host's allowance (its untrimmed length + 64)
    const stored = ` idle `
    assert.equal( muting_pattern( [ stored ], `${ ' '.repeat( 66 ) }idle` ), stored )
    assert.equal( muted_reply( [ stored ], `${ ' '.repeat( 66 ) }idle` ), true )

} )
