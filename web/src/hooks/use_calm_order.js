import { useEffect, useRef, useState } from 'react'
import { hold_order, settle_groups, settle_rows } from '../modules/group_order.js'

/**
 * Freeze reordering while a mouse or pen is over the element, and for
 * `hold_ms` after any click in it (touch included), so a row never moves
 * out from under the pointer.
 * @param {number} [hold_ms=5000] - Hold after a click
 * @returns {[boolean, Object]} Whether order is frozen, and handlers to spread on the element
 */
export const use_freeze = ( hold_ms = 5_000 ) => {

    const [ hovering, set_hovering ] = useState( false )
    const [ held, set_held ] = useState( false )
    const timer = useRef( null )

    useEffect( () => () => clearTimeout( timer.current ), [] )

    const hold = () => {
        clearTimeout( timer.current )
        set_held( true )
        timer.current = setTimeout( () => set_held( false ), hold_ms )
    }

    const bind = {
        onPointerEnter: event => event.pointerType !== `touch` && set_hovering( true ),
        onPointerLeave: () => set_hovering( false ),
        onClickCapture: hold,
    }

    return [ hovering || held, bind ]

}

// Latest activity of a group = its freshest row
const group_recent = group => Math.max( 0, ...group.rows.map( row => row.recent_at || 0 ) )

// A group's score = its best row score; null (holds its place) while any row is unknown,
// so a repo does not sink when its soonest loop starts running
const group_score = ( group, score ) => {
    const scores = group.rows.map( score )
    return scores.some( value => value === null || value === undefined ) ? null : Math.max( ...scores )
}

/**
 * Calm order for the sidebar: repo groups settle with a freshness margin
 * (see `settle_groups`), and so do the rows in each group and in the
 * `settled` lists (see `settle_rows`: a row passes the one above only when
 * minutes fresher). While frozen, everything keeps the order last shown and
 * the pending order applies once it thaws.
 * @param {Object} input
 * @param {{ key: string, rows: Object[] }[]} input.groups - Repo groups in natural order
 * @param {Object<string, Object[]>} [input.lists={}] - Other row lists by name
 * @param {Function|null} [input.tier_of] - Group rows → tier for settle_rows (pins, State column); null keeps their order (ranked or timed sorts)
 * @param {Function} [input.score] - Row → settle_rows score (higher first, null = unknown); default recency. Groups then settle by their best score
 * @param {boolean} [input.settle_groups=true] - Settle groups (by freshness, or by their best `score` when given); false keeps their natural order (first row's place)
 * @param {string} [input.view=``] - The section's sort and grouping: a change shows the new order at once, freeze or not
 * @param {Object<string, Function>} [input.settled={}] - Lists to settle by recency, name → their tier function (Needs you keeps its rank order)
 * @param {boolean} frozen - Hold the current order
 * @returns {{ groups: Object[], lists: Object<string, Object[]> }}
 */
export const use_calm_order = ( { groups, lists = {}, tier_of = () => 0, score, settled = {}, settle_groups: settle = true, view = `` }, frozen_input ) => {

    const memory = useRef( { groups: [], rows: {}, view } )
    // The person just picked a sort or grouping: that is the change they asked to see
    const fresh_view = memory.current.view !== view
    const frozen = frozen_input && !fresh_view
    const { groups: shown_groups, rows: shown_rows } = fresh_view ? { groups: [], rows: {} } : memory.current

    const natural = groups.map( group => group.key )
    const by_score = () => settle_rows( shown_groups, groups.map( group => ( { thread_id: group.key, group } ) ), () => 0, undefined, ( { group } ) => group_score( group, score ) )
        .map( entry => entry.thread_id )
    const settled_keys = () => {
        if( frozen ) return hold_order( shown_groups, natural )
        if( !settle ) return natural
        if( score ) return by_score()
        return settle_groups( shown_groups, groups.map( group => ( { key: group.key, recent_at: group_recent( group ) } ) ) )
    }
    const group_keys = settled_keys()

    const hold = ( name, rows, tier = null, by ) => frozen
        ? hold_order( shown_rows[ name ] || [], rows, row => row.thread_id )
        : tier ? settle_rows( shown_rows[ name ] || [], rows, tier, undefined, by ) : rows
    const by_key = new Map( groups.map( group => [ group.key, group ] ) )
    const calm_groups = group_keys.map( key => by_key.get( key ) ).map( group => ( { ...group, rows: hold( `repo:${ group.key }`, group.rows, tier_of, score ) } ) )
    const calm_lists = Object.fromEntries( Object.entries( lists ).map( ( [ name, rows ] ) => [ name, hold( name, rows, settled[ name ] ) ] ) )

    // Remember what was shown once it is on screen
    useEffect( () => {
        const ids = rows => rows.map( row => row.thread_id )
        memory.current = {
            view,
            groups: group_keys,
            rows: Object.fromEntries( [
                ...calm_groups.map( group => [ `repo:${ group.key }`, ids( group.rows ) ] ),
                ...Object.entries( calm_lists ).map( ( [ name, rows ] ) => [ name, ids( rows ) ] ),
            ] ),
        }
    } )

    return { groups: calm_groups, lists: calm_lists }

}
