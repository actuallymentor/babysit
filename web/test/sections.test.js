import assert from 'node:assert/strict'
import test from 'node:test'
import { SECTION_IDS, group_closed, repo_label, merge_sections, patch_section, section_view, sort_archive, sort_keys, sort_loops, sort_needs } from '../src/modules/sections.js'
import { closed_facts, live_facts, matches_facts, parse_query } from '../src/modules/query.js'
import { normalize_prefs, normalize_queue_item } from '../src/modules/data.js'
import { thread_sender } from '../src/modules/format.js'
import { SECTION_SORTS, validate_prefs_patch } from '../server/protocol.js'

// ── Fixtures ────────────────────────────────────────────────────────

const row = ( name, fields = {} ) => ( {
    thread_id: name,
    name,
    repo: fields.repo || `babysit`,
    repo_key: fields.repo_key || fields.repo || `babysit`,
    labels: fields.labels || [],
    pinned: fields.pinned || false,
    needs: fields.needs || null,
    recent_at: fields.recent_at || 0,
    session: { agent: fields.agent || `claude`, activity: fields.activity || `idle`, title: ``, preview: ``, queue: { next_at: fields.next_at || null, loop_at: fields.loop_at || null } },
} )

// Shaped like data.js normalize_fleet output: times are epoch ms
const ms = iso => iso ? Date.parse( iso ) : null
const closed = ( name, fields = {} ) => ( {
    thread_id: name,
    name,
    agent: `claude`,
    repo_key: fields.repo_key || fields.dir,
    directory: fields.dir || `~/code/babysit`,
    closed_at: ms( fields.closed_at || `2026-12-01T10:00:00Z` ),
    archived: fields.archived === undefined ? { at: ms( fields.closed_at || `2026-12-01T10:00:00Z` ), wake_at: ms( fields.wake_at ) } : fields.archived,
    disk_bytes: fields.disk_bytes ?? null,
} )

// Pure stand-in for triage.sort_rows (Recent): pins first, newest first
const sort_rows = rows => [ ...rows ].sort( ( first, second ) => Number( second.pinned ) - Number( first.pinned ) || second.recent_at - first.recent_at )

const names = list => list.map( item => item.name )

// ── Section views ───────────────────────────────────────────────────

test( `section views: defaults group everything but Needs you; Threads reads view`, () => {
    const prefs = normalize_prefs( {} )
    assert.deepEqual( section_view( prefs, `needs` ), { sort: `rank`, group_repo: false } )
    assert.deepEqual( section_view( prefs, `loops` ), { sort: `next`, group_repo: true } )
    assert.deepEqual( section_view( prefs, `archive` ), { sort: `archived`, group_repo: true } )
    assert.deepEqual( section_view( normalize_prefs( { view: { sort: `state`, group_repo: false } } ), `threads` ), { sort: `state`, group_repo: false } )
} )

test( `section views: unknown stored sorts fall back, bad shapes are ignored`, () => {
    const prefs = normalize_prefs( { sections: { loops: { sort: `state`, group_repo: false }, archive: { sort: `bogus` }, needs: `junk` } } )
    assert.deepEqual( prefs.sections.loops, { sort: `state`, group_repo: false } )
    assert.deepEqual( prefs.sections.archive, { sort: `archived`, group_repo: true } )
    assert.deepEqual( prefs.sections.needs, { sort: `rank`, group_repo: false } )
} )

test( `patch_section: Threads patches view, others send only their own section`, () => {
    const prefs = normalize_prefs( { view: { sort: `recent` } } )
    assert.deepEqual( patch_section( prefs, `threads`, { sort: `state` } ).view.sort, `state` )
    const patch = patch_section( prefs, `loops`, { group_repo: false } )
    // Only the changed field: a stale device can't revert another field
    assert.deepEqual( patch, { sections: { loops: { group_repo: false } } } )
    // What the client sends, the protocol accepts
    assert.doesNotThrow( () => validate_prefs_patch( patch ) )
    // Pending patches stack per id; the other sections keep what they had
    const merged = normalize_prefs( { sections: merge_sections( { archive: { sort: `size` }, loops: { sort: `state` } }, patch.sections ) } )
    assert.deepEqual( merged.sections.archive, { sort: `size`, group_repo: true } )
    assert.deepEqual( merged.sections.loops, { sort: `state`, group_repo: false } )
} )

test( `the host accepts exactly the sorts the client offers`, () => {
    assert.deepEqual( Object.keys( SECTION_SORTS ).sort(), [ ...SECTION_IDS ].sort() )
    for( const id of SECTION_IDS ) assert.deepEqual( SECTION_SORTS[ id ], sort_keys( id ), id )
} )

test( `protocol: sections validate per section; view patches stay as before`, () => {
    assert.doesNotThrow( () => validate_prefs_patch( { sections: { archive: { sort: `size` } } } ) )
    assert.doesNotThrow( () => validate_prefs_patch( { view: { sort: `state`, group_repo: true } } ) )
    assert.throws( () => validate_prefs_patch( { sections: { loops: { sort: `size` } } } ), /Invalid sort/ )
    assert.throws( () => validate_prefs_patch( { sections: { history: { sort: `closed` } } } ) )
    assert.throws( () => validate_prefs_patch( { sections: { needs: { group_repo: `yes` } } } ), /group_repo/ )
    assert.throws( () => validate_prefs_patch( { sections: { needs: { sort: `rank`, extra: 1 } } } ) )
    assert.throws( () => validate_prefs_patch( { view: { sections: {} } } ) )
} )

// ── Sorting ─────────────────────────────────────────────────────────

test( `sort_needs: Priority keeps the rank, Recent is newest first`, () => {
    const ranked = [ row( `a`, { recent_at: 1 } ), row( `b`, { recent_at: 3 } ), row( `c`, { recent_at: 2 } ) ]
    assert.deepEqual( names( sort_needs( ranked, `rank` ) ), [ `a`, `b`, `c` ] )
    assert.deepEqual( names( sort_needs( ranked, `recent` ) ), [ `b`, `c`, `a` ] )
} )

test( `sort_loops: Next run soonest first, unknown times last, pins lead`, () => {
    const loops = [
        row( `later`, { next_at: `2026-12-09T18:00:00Z`, recent_at: 5 } ),
        row( `unknown`, { recent_at: 9 } ),
        // The loop countdown wins over a later timed item
        row( `soon`, { loop_at: `2026-12-09T14:30:00Z`, next_at: `2026-12-09T20:00:00Z`, recent_at: 1 } ),
        row( `pinned`, { pinned: true, recent_at: 0 } ),
    ]
    assert.deepEqual( names( sort_loops( loops, sort_rows, `next` ) ), [ `pinned`, `soon`, `later`, `unknown` ] )
    assert.deepEqual( names( sort_loops( loops, sort_rows, `recent` ) ), [ `pinned`, `unknown`, `later`, `soon` ] )
} )

test( `sort_archive: archived, wakes next, size`, () => {
    const threads = [
        closed( `old-big`, { closed_at: `2026-11-01T00:00:00Z`, disk_bytes: 900 } ),
        closed( `new-small`, { closed_at: `2026-12-05T00:00:00Z`, disk_bytes: 10, wake_at: `2026-12-20T09:00:00Z` } ),
        closed( `mid-wakes-soon`, { closed_at: `2026-11-20T00:00:00Z`, wake_at: `2026-12-10T09:00:00Z` } ),
    ]
    assert.deepEqual( names( sort_archive( threads, `archived` ) ), [ `new-small`, `mid-wakes-soon`, `old-big` ] )
    assert.deepEqual( names( sort_archive( threads, `wake` ) ), [ `mid-wakes-soon`, `new-small`, `old-big` ] )
    assert.deepEqual( names( sort_archive( threads, `size` ) ), [ `old-big`, `new-small`, `mid-wakes-soon` ] )
} )

test( `group_closed: per repo, order of first appearance, labelled by folder`, () => {
    const groups = group_closed( [
        closed( `a`, { dir: `~/code/dolist`, repo_key: `k1` } ),
        closed( `b`, { dir: `~/code/babysit`, repo_key: `k2` } ),
        closed( `c`, { dir: `~/code/dolist`, repo_key: `k1` } ),
    ] )
    assert.deepEqual( groups.map( group => [ group.name, names( group.rows ) ] ), [ [ `dolist`, [ `a`, `c` ] ], [ `babysit`, [ `b` ] ] ] )
} )

// ── Search tokens ───────────────────────────────────────────────────

test( `parse_query: a token without a value (mid-typing) filters nothing`, () => {
    assert.deepEqual( parse_query( `repo: is:` ), { words: [], tokens: [] } )
} )

test( `parse_query: known tokens split out, anything else stays a word`, () => {
    assert.deepEqual( parse_query( `Repo:Babysit fix is:pinned https://x.io` ), {
        words: [ `fix`, `https://x.io` ],
        tokens: [ { key: `repo`, value: `babysit` }, { key: `is`, value: `pinned` } ],
    } )
} )

test( `tokens filter live and closed threads alike`, () => {
    const live = row( `deploy`, { repo: `couchcaster`, agent: `codex`, labels: [ `urgent` ], pinned: true, activity: `running` } )
    const facts = live_facts( live )
    assert.equal( matches_facts( facts, `repo:couch` ), true )
    assert.equal( matches_facts( facts, `repo:babysit` ), false )
    assert.equal( matches_facts( facts, `agent:codex is:pinned is:running` ), true )
    assert.equal( matches_facts( facts, `label:urg deploy` ), true )
    assert.equal( matches_facts( facts, `is:waiting` ), false )
    assert.equal( matches_facts( facts, `is:nonsense` ), false )
    // Prototype keys are not states: no throw, no match-all
    for( const token of [ `is:__proto__`, `is:constructor`, `is:tostring`, `is:hasownproperty` ] ) assert.equal( matches_facts( facts, token ), false, token )
    assert.equal( matches_facts( facts, null ), true )
    assert.equal( matches_facts( { ...facts, loop: true }, `is:loop` ), true )

    const archived = closed_facts( closed( `old`, { dir: `~/code/dolist` } ) )
    assert.equal( matches_facts( archived, `repo:dolist is:archived` ), true )
    assert.equal( matches_facts( archived, `is:pinned` ), false )
    // Labels and pins outlive the session: closed threads match them too
    const prefs = { labels: { old: [ `infra` ] }, pins: [ `old` ] }
    assert.equal( matches_facts( closed_facts( closed( `old` ), prefs ), `label:infra is:pinned` ), true )
} )

test( `workspace threads group as "<name> · all repos", apart from repos with the same label`, () => {
    assert.equal( repo_label( `code/dev` ), `dev` )
    assert.equal( repo_label( `code/dev`, `workspace` ), `dev · all repos` )
    assert.equal( repo_label( ``, `workspace` ), `Unknown repo · all repos` )
    const groups = group_closed( [
        { thread_id: `a`, repo_key: `k1`, directory: `me/dev`, workspace_kind: `workspace` },
        { thread_id: `b`, repo_key: `k2`, directory: `me/app`, workspace_kind: `repo` },
    ] )
    assert.deepEqual( groups.map( group => [ group.name, group.workspace ] ), [ [ `dev · all repos`, true ], [ `app`, false ] ] )
} )

test( `thread queue items name their sender: from_name, else the id tail's first 8`, () => {
    const item = normalize_queue_item( { id: `q`, text: `hi`, source: `thread`, meta: { from_thread: `20261210-114438-626f0ae3206c`, from_name: `api-work` } } )
    assert.equal( item.source, `thread` )
    assert.equal( thread_sender( item.meta ), `api-work` )
    // Old items carry only the id: its random tail, never the date head
    assert.equal( thread_sender( { from_thread: `20261210-114438-626f0ae3206c` } ), `626f0ae3` )
    assert.equal( thread_sender( {} ), `thread` )
} )
