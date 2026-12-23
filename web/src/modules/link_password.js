/*
 * Passwords for public links, made for people to read out: `maple-river-stone-42`.
 * Identical in src/artifacts/ (babysit share) and web/src/modules/ (Make public),
 * which can't import each other; a test keeps them so.
 */

// 256 words, so one random byte picks one without bias
const WORDS = `
    acorn agate alder almond amber anchor antler apple apron arch arrow aspen atlas autumn badge bagel bamboo
    banjo barley basil basket beacon beaver bench berry birch bishop bison blanket blossom bobbin bonfire bottle
    boulder bramble brass bread breeze brick bridge bronze brook bucket buffalo butter button cabin cactus camel
    candle canoe canyon carbon carpet carrot castle cedar cello cherry chestnut cider cinder citrus clover
    cobalt cobble coconut comet compass copper coral cotton cradle crane crater cricket crimson crystal cypress
    daisy dapple desert diamond dolphin donkey dragon drizzle ember emerald engine falcon feather fennel ferry
    fiddle finch fjord flannel flint forest fossil fountain foxglove galaxy garden garlic garnet gazelle ginger
    glacier glider granite grape gravel grove guitar hammer hammock harbor harvest hazel heather hedge heron
    hickory hollow honey horizon husky indigo island ivory jacket jaguar jasmine jigsaw juniper kayak kettle
    kitten ladder lagoon lantern lapis lattice laurel lavender lemon lentil lilac linen lizard llama lobster
    locket lotus lupine magnet mango mantle maple marble marigold marina meadow melon mermaid meteor midnight
    mimosa mint mitten mocha mosaic mountain muffin mustard nectar needle nettle nickel nutmeg oasis ocean olive
    onyx opal orange orbit orchard orchid otter oyster paddle panda papaya paprika parsley pasture peach peanut
    pearl pebble pelican pepper petal piano pigeon pillow pine pistachio planet plaster plum pocket pollen poppy
    prairie pretzel puffin pumpkin puzzle quail quartz quill rabbit raccoon radish raven reef ribbon river robin
    rocket rosemary saddle saffron salmon sandal sapphire satin scarlet shadow silver sparrow spruce stone
    summit sunset tango thistle thunder timber topaz trumpet tulip
`.trim().split( /\s+/ )

// The companion's own rule (link_lock.js PASSWORD_LENGTH); the dialog says so before sending
export const PASSWORD_LENGTH = { min: 10, max: 128 }

/**
 * A fresh password: three words and two digits, about 30 random bits. Enough
 * behind the companion's guess limits and a slow hash (link_lock.js).
 * @returns {string} e.g. `maple-river-stone-42`
 */
export const make_password = () => {
    const [ first, second, third, ...rest ] = globalThis.crypto.getRandomValues( new Uint8Array( 35 ) )
    // 10–99; bytes past the last full run of 90 would favour the low numbers
    const digits = 10 + ( rest.find( byte => byte < 180 ) ?? 0 ) % 90
    return [ WORDS[ first ], WORDS[ second ], WORDS[ third ], digits ].join( `-` )
}
