// Drawings → pictures. A drawing holds color slots; a scheme says what each slot becomes. Shared by the page and its previews.

const SLOTS = { back: `#073642`, back2: `#0e4553`, main: `#7ec0d0`, side: `#376675`, light: `#eaf4f7`, pop: `#e07c5a`, gold: `#f0c040`, ink: `#002b36` }

// One line per background. Only colors the app already has, and two in-between shades of them for a subject's shaded side
const PAINTS = {
    // Darker than a card in dark mode, so the picture keeps its edge there
    deep: { ...SLOTS, back: `#002b36`, back2: `#0a3d4a` },
    teal: { back: `#7ec0d0`, back2: `#a3d3de`, main: `#ffffff`, side: `#c5dfe6`, light: `#eaf4f7`, pop: `#e07c5a`, gold: `#f0c040`, ink: `#073642` },
    slate: { back: `#376675`, back2: `#457988`, main: `#f0c040`, side: `#c7951a`, light: `#ffffff`, pop: `#e07c5a`, gold: `#7ec0d0`, ink: `#002b36` },
    pale: { back: `#d3e8ee`, back2: `#b3d6e0`, main: `#376675`, side: `#073642`, light: `#ffffff`, pop: `#e07c5a`, gold: `#f0c040`, ink: `#002b36` },
    ember: { back: `#002b36`, back2: `#0a3d4a`, main: `#e07c5a`, side: `#a4431f`, light: `#ffffff`, pop: `#7ec0d0`, gold: `#f0c040`, ink: `#002b36` },
    mist: { back: `#7ec0d0`, back2: `#a3d3de`, main: `#376675`, side: `#073642`, light: `#ffffff`, pop: `#f0c040`, gold: `#e07c5a`, ink: `#002b36` },
    coral: { back: `#e07c5a`, back2: `#ea9c81`, main: `#ffffff`, side: `#f2d3c8`, light: `#eaf4f7`, pop: `#376675`, gold: `#f0c040`, ink: `#073642` },
    gold: { back: `#f0c040`, back2: `#f5d57e`, main: `#376675`, side: `#073642`, light: `#ffffff`, pop: `#e07c5a`, gold: `#7ec0d0`, ink: `#002b36` },
}

const REPOS = [ `babysit`, `couchcaster`, `dolist`, `mentie`, `airier`, `notes-site` ]

// Which paint each repository gets, in the order they come in
const SCHEMES = {
    one: [ `deep` ],
    blues: [ `deep`, `teal`, `slate`, `pale`, `ember`, `mist` ],
    all: [ `deep`, `coral`, `teal`, `gold`, `slate`, `pale` ],
}

const STILL = `<style>*{animation:none!important}</style>`

/**
 * A picture as an image address.
 * @param {string} style - `today`, or one of the styles
 * @param {string} scheme - Key of SCHEMES
 * @param {string} key - Repository, or one of its earlier pictures (`babysit-2`)
 * @param {boolean} [moving=false]
 */
const picture = ( style, scheme, key, moving = false ) => {
    let svg = DRAWINGS[ style ][ key ]
    if( style !== `today` ) {
        const paints = SCHEMES[ scheme ]
        const paint = PAINTS[ paints[ REPOS.indexOf( key.replace( /-\d$/, `` ) ) % paints.length ] ]
        const by_hex = Object.fromEntries( Object.entries( SLOTS ).map( ( [ slot, hex ] ) => [ hex, paint[ slot ] ] ) )
        svg = svg.replace( /#[0-9a-f]{6}\b/gi, hex => by_hex[ hex.toLowerCase() ] || hex )
    }
    if( !moving ) svg = svg.replace( /<\/svg>\s*$/, `${ STILL }</svg>` )
    return `data:image/svg+xml,${ encodeURIComponent( svg ) }`
}
