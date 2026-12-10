import { note_parts } from '../../modules/notes.js'

/**
 * A note's text with its http(s) links clickable, built without HTML.
 * Wrap it in an element with `white-space: pre-wrap` to keep line breaks.
 * @param {Object} props
 * @param {string} props.text - Note text
 */
export function NoteText( { text } ) {
    return note_parts( text ).map( ( part, index ) => part.url
        ? <a href={ part.url } key={ index } rel="noreferrer noopener" target="_blank">{ part.text }</a>
        : part.text )
}
