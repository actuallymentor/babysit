import assert from 'node:assert/strict'
import test from 'node:test'
import { follow, is_due, is_measuring, normalize_disk_map, pack_blocks } from '../src/modules/disk_map.js'
import { scope_host_document } from '../server/scope.js'

test( `blocks fill the box exactly, each as large as its share`, () => {
    const parts = [ 6, 6, 4, 3, 2, 2, 1 ].map( ( bytes, id ) => ( { id, bytes } ) )
    const blocks = pack_blocks( parts, 600, 400 )
    assert.equal( blocks.length, parts.length )
    for( const { part, x, y, width, height } of blocks ) {
        assert.ok( Math.abs( width * height - part.bytes * 10_000 ) < 1, `block ${ part.id } has another size` )
        assert.ok( x >= -0.01 && y >= -0.01 && x + width <= 600.01 && y + height <= 400.01, `block ${ part.id } sticks out` )
        assert.ok( Math.max( width / height, height / width ) < 4, `block ${ part.id } is a sliver` )
    }
    assert.deepEqual( pack_blocks( [], 600, 400 ), [] )
} )

test( `a map is due after an hour, and one whose host went quiet is not being measured`, () => {
    const now = Date.parse( `2026-12-28T12:00:00Z` )
    const map = fields => normalize_disk_map( { disks: [], checked_at: new Date( now ).toISOString(), ...fields } )
    const ago = minutes => new Date( now - minutes * 60_000 ).toISOString()
    assert.equal( is_due( null, now ), true )
    assert.equal( is_due( map( { measured_at: ago( 59 ) } ), now ), false )
    assert.equal( is_due( map( { measured_at: ago( 61 ) } ), now ), true )
    assert.equal( is_due( map( { measuring: true } ), now ), false )
    assert.equal( is_measuring( map( { measuring: true, checked_at: ago( 5 ) } ), now ), false )
    assert.equal( is_due( map( { measuring: true, checked_at: ago( 5 ) } ), now ), true )
    // Stopped halfway a refresh: the recent old map is no reason to wait
    assert.equal( is_due( map( { measuring: true, checked_at: ago( 5 ), measured_at: ago( 30 ) } ), now ), true )
} )

test( `broken nodes are dropped; a zoom path stops where a folder is gone; colleagues get nothing`, () => {
    const raw = { disks: [ { path: `/`, total_bytes: 10, used_bytes: 5, free_bytes: 5, groups: [ { id: `home`, name: `Home`, bytes: 5, kids: [ { name: `a`, path: `~/a`, bytes: 3 }, { name: `b`, bytes: -1 }, null ] } ] }, null ] }
    const { disks } = normalize_disk_map( raw )
    assert.equal( disks.length, 1 )
    assert.deepEqual( disks[ 0 ].groups[ 0 ].kids.map( ( { id } ) => id ), [ `~/a` ] )
    assert.deepEqual( follow( disks[ 0 ].groups, [ `home`, `~/gone`, `x` ] ).map( ( { id } ) => id ), [ `home` ] )
    assert.equal( scope_host_document( `disk_map`, raw, { admin: false, user: `u_aaaaaaaaaaaa`, grants: {} } ), null )
} )
