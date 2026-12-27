/**
 * The Markdown of one block, cut from the agent's own text. Inside a list the
 * following lines are indented: a table drops that, a quote also its `>`.
 * @param {string} source - The whole reply
 * @param {Object} node - The block's syntax tree node (position, tagName)
 * @returns {string} Markdown that stands on its own
 */
export const block_markdown = ( source, { position, tagName } ) => {
    const lines = source.slice( position.start.offset, position.end.offset ).split( /\r?\n/ )
    // One level only: a quote in the quote keeps its sign, code in it its indent
    const strip = tagName === `blockquote` ? /^\s*> ?/ : /^\s+/
    return lines.map( line => line.replace( strip, `` ) ).join( `\n` ).trim()
}

/**
 * The formatted version of a block as shown, without the app's styling and buttons.
 * @param {HTMLElement} block - A rendered table or quote
 * @returns {string} HTML for a document, email or spreadsheet
 */
export const block_html = block => {

    const copy = block.cloneNode( true )
    copy.querySelectorAll( `[data-copy-ui]` ).forEach( node => node.remove() )

    // Class names mean nothing elsewhere; links keep their address
    const nodes = [ copy, ...copy.querySelectorAll( `*` ) ]
    nodes.forEach( node => node.getAttributeNames().filter( name => name !== `href` ).forEach( name => node.removeAttribute( name ) ) )

    // Without lines a pasted table is hard to read
    nodes.filter( node => node.tagName === `TABLE` ).forEach( table => {
        table.setAttribute( `border`, `1` )
        table.setAttribute( `style`, `border-collapse: collapse` )
    } )

    // A quote is meant to be sent on: its text, not the quote around it
    return copy.tagName === `BLOCKQUOTE` ? copy.innerHTML : copy.outerHTML
}

/**
 * Puts text on the clipboard, with a formatted version beside it if there is
 * one: the app it is pasted into takes the one it supports.
 * @param {Object} content
 * @param {string} content.text - Plain text or Markdown
 * @param {string} [content.html] - The formatted version
 */
export const write_clipboard = async ( { text, html } ) => {
    if( !html || !window.ClipboardItem ) return navigator.clipboard.writeText( text )
    const as_blob = ( content, type ) => new Blob( [ content ], { type } )
    await navigator.clipboard.write( [ new ClipboardItem( {
        'text/plain': as_blob( text, `text/plain` ),
        'text/html': as_blob( html, `text/html` ),
    } ) ] )
}
