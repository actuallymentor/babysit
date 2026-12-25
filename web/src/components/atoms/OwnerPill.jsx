import { GitMerge, Power, UserRound } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from './Badge.jsx'

// A long name ends in …: the thread's title matters more
const Owner = styled( Badge )`
    flex-shrink: 1;
    max-width: min(9rem, 40%);
    /* Fits a short name */
    min-width: 3.25rem;

    > svg { flex-shrink: 0; }
    > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }

    /* Enlarged text in a tablet's sidebar: the icon says it is a colleague's, the row's label says whose */
    @container row (max-width: 14rem) {
        min-width: 0;
        > span { display: none; }
    }
`

const Ready = styled( Badge )`
    flex-shrink: 1;
    max-width: 100%;
    min-width: 0;

    > svg { flex-shrink: 0; }
    > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
`

/**
 * Whose thread it is, for the admin looking at a colleague's (their own
 * threads carry none). Icon plus name, never color alone.
 * @param {Object} props
 * @param {string|null} props.name - Owner name; nothing renders without one
 */
export function OwnerPill( { name, ...props } ) {
    if( !name ) return null
    return <Owner data-owner="" title={ `${ name }'s thread` } { ...props }><UserRound aria-hidden="true" strokeWidth={ 1.5 } /><span>{ name }</span></Owner>
}

/** A colleague's clone flagged ready to merge. */
export function ReadyBadge( props ) {
    return <Ready $color="var(--success)" data-merge-ready="" title="Ready to merge" { ...props }><GitMerge aria-hidden="true" strokeWidth={ 1.5 } /><span>Ready to merge</span></Ready>
}

/** A thread that closes itself once nothing would be lost. */
export function ClosingBadge( props ) {
    return <Badge data-close-when-safe="" title="Closes by itself once nothing would be lost; Close offers Keep open" { ...props }><Power aria-hidden="true" strokeWidth={ 1.5 } /><span>Closes when safe</span></Badge>
}
