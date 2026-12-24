import { GitMerge, Power, UserRound } from 'lucide-react'
import { Badge } from './Badge.jsx'

/**
 * Whose thread it is, for the admin looking at a colleague's (their own
 * threads carry none). Icon plus name, never color alone.
 * @param {Object} props
 * @param {string|null} props.name - Owner name; nothing renders without one
 */
export function OwnerPill( { name, ...props } ) {
    if( !name ) return null
    return <Badge data-owner="" title={ `${ name }'s thread` } { ...props }><UserRound aria-hidden="true" strokeWidth={ 1.5 } />{ name }</Badge>
}

/** A colleague's clone flagged ready to merge. */
export function ReadyBadge( props ) {
    return <Badge $color="var(--success)" data-merge-ready="" { ...props }><GitMerge aria-hidden="true" strokeWidth={ 1.5 } />Ready to merge</Badge>
}

/** A thread that closes itself once nothing would be lost. */
export function ClosingBadge( props ) {
    return <Badge data-close-when-safe="" title="Closes by itself once nothing would be lost; Close offers Keep open" { ...props }><Power aria-hidden="true" strokeWidth={ 1.5 } />Closes when safe</Badge>
}
