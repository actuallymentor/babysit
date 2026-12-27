// Draws avatar-style/drawings.js: every style on the options page, by the host's own CLI call and safety check.
// `node avatar-style-draw.mjs [style:key …]` redraws only those; without arguments, whatever is missing.
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { read_drawing } from '/workspace/src/web_host/picture_svg.js'

// The same subjects in every style, so only the style differs
const SUBJECTS = {
    babysit: `an owl keeping watch`,
    couchcaster: `a television with a play button, on two short legs`,
    dolist: `a checklist on a clipboard with one big tick`,
    mentie: `a toolbox with a handle and one tool sticking out`,
    airier: `a paper plane gliding`,
    'notes-site': `an open notebook with a bookmark ribbon`,
    // Earlier pictures of babysit
    'babysit-1': `a baby's pram`,
    'babysit-2': `a lighthouse`,
    'babysit-3': `a friendly robot with one antenna`,
    'babysit-4': `a baby monitor with an aerial`,
}

// Color slots: the model paints with these, the page (and later the host) swaps them for any scheme
export const SLOTS = { BACK: `#073642`, BACK2: `#0e4553`, MAIN: `#7ec0d0`, SIDE: `#376675`, LIGHT: `#eaf4f7`, POP: `#e07c5a`, GOLD: `#f0c040`, INK: `#002b36` }

const BUDDY = `<rect width="400" height="400" fill="#073642"/>
<ellipse cx="200" cy="352" rx="120" ry="16" fill="#0e4553"/>
<g class="buddy"><path d="M200 84c78 0 122 58 122 142 0 82-46 122-122 122S78 308 78 226C78 142 122 84 200 84z" fill="#7ec0d0"/>
<path d="M200 348c76 0 122-40 122-122 0-14-1-27-4-39-8 74-54 113-126 113-50 0-88-18-109-52 10 66 54 100 117 100z" fill="#376675"/>
<circle cx="164" cy="190" r="15" fill="#002b36"/><circle cx="236" cy="190" r="15" fill="#002b36"/>
<path d="M182 222q18 16 36 0" fill="none" stroke="#002b36" stroke-width="9" stroke-linecap="round"/></g>`

const STYLES = {
    paper: `Style: cut paper. The subject is built from 5 to 10 big flat shapes with softly rounded corners, no outlines. Depth comes from one thing only: the lower right side of each big shape is a flat SIDE-colored layer. Behind the subject, one large BACK2 circle (cx 200, cy 200, r 160).`,
    line: `Style: line icon, like the Lucide icon set. Everything is drawn with strokes: stroke-width 20, round caps and joins, stroke MAIN, fill none. Exactly one small part of the subject is a solid POP shape. No other fills, no SIDE, no GOLD, no BACK2, no thinner lines. At most 9 strokes, with at least 24 units of air between them.`,
    blocks: `Style: geometric blocks, like a Bauhaus poster. The subject is built ONLY from circles, half circles, quarter circles, squares and right triangles that sit exactly on a grid of 40 units, between 40 and 360. Flat fills, no strokes, no other curves. At most 14 blocks, most of them 80 or 160 units big. Abstract, but the subject is recognizable.`,
    buddy: `Style: one mascot that every project shares. Use exactly this markup for it, unchanged, first in the drawing:
${ BUDDY }
Then add the subject as ONE big prop in front of its belly, held in the lower half (about 170 units wide, centered near x 200, y 285, never covering the eyes or mouth, which end at y 235), and optionally one simple thing on top of its head (y 50 to 110). Two small round MAIN hands (r 20) hold the prop at its sides. Prop and hat use LIGHT, POP, GOLD and INK so they stand out from the body.`,
}

// Round 2: the owner picked `blocks` and asked for a mix with the mascot. One grid, one pair of eyes, five ways
const GRID = `built ONLY from circles, half circles, quarter circles, squares, rectangles and right triangles that sit exactly on a grid of 20 units, most of them 80 or 160 units big. Flat fills, no strokes, no outlines, no other curves, no rounded corners. Like a Bauhaus poster.`
const eyes = ( left, right, y, size ) => `<g class="eyes">${ [ left, right ].map( x => `<circle cx="${ x }" cy="${ y }" r="${ size }" fill="#eaf4f7"/><circle cx="${ x }" cy="${ y }" r="${ size / 2 }" fill="#002b36"/>` ).join( `` ) }</g>`
const HOLDER = `<rect width="400" height="400" fill="#073642"/>
<g class="body"><path d="M100 180a100 100 0 0 1 200 0z" fill="#7ec0d0"/><rect x="100" y="180" width="200" height="160" fill="#7ec0d0"/>
<path d="M200 80a100 100 0 0 1 100 100v160h-100z" fill="#376675"/>
<path d="M120 360a30 30 0 0 1 60 0zM220 360a30 30 0 0 1 60 0z" fill="#eaf4f7"/>
${ eyes( 160, 240, 160, 28 ) }</g>`
const PEEKER = `<rect width="400" height="400" fill="#073642"/>
<g class="body"><path d="M40 400v-40a160 160 0 0 1 320 0v40z" fill="#7ec0d0"/><path d="M200 200a160 160 0 0 1 160 160v40h-160z" fill="#376675"/>
${ eyes( 140, 260, 310, 40 ) }</g>`
const MIXES = {
    holder: `Style: one block mascot that every project shares. Use exactly this markup for it, unchanged, first in the drawing:
${ HOLDER }
Then add the subject as ONE prop in front of its belly, inside x 100 to 300 and y 210 to 350, never above y 200, so the eyes stay free. The prop is ${ GRID } At most 8 blocks. It uses LIGHT, POP, GOLD and INK so it stands out from the body. Nothing else.`,
    peeker: `Style: one block mascot that every project shares, peeking up from the bottom edge with the subject balanced on its head. Use exactly this markup for it, unchanged, first in the drawing:
${ PEEKER }
Then add the subject standing on top of its head, inside x 100 to 300 and y 30 to 210, its lowest blocks touching y 210, never covering the eyes. The subject is ${ GRID } At most 8 blocks, in LIGHT, POP and GOLD, with INK for small details. Nothing else.`,
    alive: `Style: the subject itself is the character. The subject is ${ GRID } At most 10 blocks, filling x 60 to 340 and y 60 to 340. Then it gets one pair of eyes, exactly this markup, moved as a whole with a transform to where a face would be, on a MAIN, SIDE, POP or GOLD block that is big enough: ${ eyes( 160, 240, 200, 32 ) }. No mouth, no arms. Nothing covers the eyes, also not while it moves.`,
    // The page shows this one as the host's own prompt draws it (src/web_host/pictures.js): with this one every project got an owl
    heads: `Style: a portrait. One creature's head, seen from the front, that would fit this project: its ears, hat, hair or horns come from the subject. The head is ${ GRID } At most 10 blocks, symmetric in its big shapes, filling x 60 to 340 and y 60 to 400, so it stands on the bottom edge. Left half MAIN, right half SIDE. Exactly these eyes, unchanged: ${ eyes( 140, 260, 220, 40 ) }. A simple beak, nose or mouth of one or two blocks below them. No body.`,
    tiles: `Style: abstract tiles. The whole frame is a grid of 3 by 3 tiles, each 120 units, starting at x 20 and y 20, on BACK. Each tile holds one or two flat shapes that fill it exactly: a quarter circle, half circle, circle, right triangle or square, in MAIN, SIDE, LIGHT, POP, GOLD or BACK2. Together the tiles hint at the subject in an abstract way; neighbouring shapes connect across tiles into bigger ones. Leave one or two tiles empty. At most two tiles have POP or GOLD. The middle row's first two tiles are plain MAIN squares and carry exactly these eyes, last in the drawing: ${ eyes( 80, 200, 200, 40 ) }. No strokes, no rounded corners.`,
}

const prompt_of = ( style, subject ) => `Draw an animated SVG as a small profile picture. It is shown 64 pixels small, in a set with others in exactly the same style, so follow the style strictly.

Subject: ${ subject }.

${ STYLES[ style ] || MIXES[ style ] }

Colors: only these hex values, written out in full. No others, no gradients, no opacity.
- BACK ${ SLOTS.BACK }: the background, one rect that fills everything
- BACK2 ${ SLOTS.BACK2 }: quiet shapes on the background
- MAIN ${ SLOTS.MAIN }: the subject's body
- SIDE ${ SLOTS.SIDE }: the shaded side of MAIN
- LIGHT ${ SLOTS.LIGHT }: light parts, on MAIN or SIDE
- INK ${ SLOTS.INK }: small dark details such as eyes, only on MAIN, LIGHT, POP or GOLD
- POP ${ SLOTS.POP } and GOLD ${ SLOTS.GOLD }: small accents, together less than a fifth of the subject

Frame: viewBox="0 0 400 400". One bold subject, centered, about 75% of the frame, all of it inside x 60 to 340. Simple: it has to read at 64 pixels. No words, letters or logos.

Movement: CSS animations in one <style> inside the svg: 2 or 3 parts, periods of 3 to 7 seconds, seamless loops, calm but visible: parts move by 10 to 20 units. transform-box: fill-box and a transform-origin on everything that rotates or scales. Animate a <g> around a part that has its own transform attribute. Without its animations the picture is complete and nothing is out of place.

Rules: valid XML. Start with a <title> that names the subject. Only shapes, paths, groups and clip paths: no filters, masks, scripts, links, images, fonts, foreignObject or SMIL. Under 5000 characters.
Answer with only the SVG markup.`

// Any login may draw, so the style has to hold on every model: `codex` and `gemini` draw two of the paper pictures as well
const ARTISTS = {
    claude: prompt => [ `claude`, `-p`, prompt, `--model`, `sonnet`, `--no-session-persistence`, `--safe-mode`, `--strict-mcp-config`, `--tools`, `` ],
    codex: prompt => [ `codex`, `exec`, `--ephemeral`, `--skip-git-repo-check`, `--sandbox`, `read-only`, `--color`, `never`, `-c`, `mcp_servers={}`, `-c`, `features.shell_tool=false`, `-c`, `model_reasoning_effort=low`, prompt ],
    gemini: prompt => [ `agy`, `--effort`, `low`, `--disable-slash-commands`, `--settings`, `{"permissions":{"deny":["read_file(*)","write_file(*)","command(*)","read_url(*)","execute_url(*)","mcp(*)"]}}`, `--print`, prompt ],
}

const ask = ( prompt, artist = `claude` ) => new Promise( ( done, fail ) => {
    const [ bin, ...args ] = ARTISTS[ artist ]( prompt )
    const child = execFile( bin, args, { cwd: mkdtempSync( join( tmpdir(), `avatar-` ) ), timeout: 240_000, maxBuffer: 1e7 }, ( error, out ) => error ? fail( error ) : done( out ) )
    child.stdin.end()
} )

// Whatever a model paints outside the slots goes to the nearest one: the palette is a promise, not a request
const rgb = hex => [ 1, 3, 5 ].map( at => parseInt( hex.slice( at, at + 2 ), 16 ) )
const distance = ( first, second ) => Math.hypot( ...rgb( first ).map( ( part, index ) => part - rgb( second )[ index ] ) )
const nearest = hex => Object.values( SLOTS ).reduce( ( best, slot ) => distance( hex, slot ) < distance( hex, best ) ? slot : best )
export const snap = svg => svg.replace( /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi, hex => nearest( hex.length === 4 ? `#${ [ ...hex.slice( 1 ) ].map( digit => digit + digit ).join( `` ) }` : hex.toLowerCase() ) )

const FILE = new URL( `avatar-style/drawings.js`, import.meta.url )
const drawings = existsSync( FILE ) ? JSON.parse( readFileSync( FILE, `utf8` ).replace( /^window\.DRAWINGS = /, `` ) ) : { today: {} }
const keep = () => writeFileSync( FILE, `window.DRAWINGS = ${ JSON.stringify( drawings, null, 1 ).replaceAll( `</`, `<\\/` ) }\n` )

const wanted = process.argv.slice( 2 )
const jobs = [
    ...Object.keys( STYLES ).flatMap( style => Object.entries( SUBJECTS ).map( ( [ key, subject ] ) => ( { style, key, prompt: prompt_of( style, subject ) } ) ) ),
    ...Object.keys( MIXES ).flatMap( style => Object.entries( SUBJECTS ).slice( 0, 6 ).map( ( [ key, subject ] ) => ( { style, key, prompt: prompt_of( style, subject ) } ) ) ),
    ...[ `codex`, `gemini` ].flatMap( artist => [ `babysit`, `mentie` ].map( key => ( { style: artist, artist, key, prompt: prompt_of( `paper`, SUBJECTS[ key ] ) } ) ) ),
].filter( ( { style, key } ) => wanted.length ? wanted.includes( `${ style }:${ key }` ) : !drawings[ style ]?.[ key ] )

const work = async () => {
    for( let job = jobs.shift(); job; job = jobs.shift() ) {
        const { style, key, prompt, artist } = job
        const started = Date.now()
        for( const attempt of [ 1, 2, 3 ] ) try {
            const { svg } = read_drawing( await ask( prompt, artist ) )
            drawings[ style ] = { ...drawings[ style ], [ key ]: snap( svg ) }
            keep()
            console.log( style, key, `${ Math.round( ( Date.now() - started ) / 1000 ) }s`, svg.length )
            break
        } catch ( error ) {
            console.log( style, key, `attempt ${ attempt }`, error.message.slice( -120 ) )
        }
    }
}
await Promise.all( Array.from( { length: 8 }, work ) )
