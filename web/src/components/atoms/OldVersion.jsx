import { CircleArrowUp } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from './Badge.jsx'
import { old_version_text } from '../../modules/versions.js'

// Quiet brand blue: yellow and red mean a thread needs you, an old version does not
const Mark = styled.span`
    color: var(--primary);
    display: inline-flex;
    flex-shrink: 0;

    svg { height: 0.875rem; width: 0.875rem; }
`

const Labelled = styled( Badge )`
    svg { color: var(--primary); }
`

const Link = styled.button`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.375rem;
    color: var(--primary);
    cursor: pointer;
    display: inline-flex;
    font: inherit;
    gap: 0.3rem;
    padding: 0;
    position: relative;

    /* A whole touch target around one small line of text */
    &::before { content: ''; height: 2.75rem; inset: 50% -0.375rem auto; position: absolute; transform: translateY(-50%); }
    > span { text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 45%, transparent); text-underline-offset: 3px; }
    &:hover > span { text-decoration-color: currentColor; }
`

/**
 * An arrow for a thread that runs an older Babysit than its server: a restart updates it.
 * Bare on cards and rows; `labelled` adds the words; with `onClick` it is a button that says them.
 * @param {Object} props
 * @param {{ runs: string, host: string }|null} props.old - Row `old_version`; nothing renders without one
 * @param {boolean} [props.labelled] - A badge that says "Old version"
 * @param {Function} [props.onClick] - Makes it a button
 */
export function OldVersion( { old, labelled = false, onClick, ...props } ) {

    if( !old ) return null
    const title = old_version_text( old )
    const icon = <CircleArrowUp aria-hidden="true" strokeWidth={ 1.75 } />

    if( onClick ) return <Link aria-label={ title } data-old-version="" onClick={ onClick } title={ title } type="button" { ...props }>{ icon }<span>Old version</span></Link>
    if( labelled ) return <Labelled data-old-version="" title={ title } { ...props }>{ icon }Old version</Labelled>
    return <Mark data-old-version="" title={ title } { ...props }>{ icon }<span className="visually-hidden">Old version</span></Mark>

}
