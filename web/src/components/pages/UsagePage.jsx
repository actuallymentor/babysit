import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { SectionHeading, Surface } from '../atoms/Layout.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { DailyUsage } from '../molecules/DailyUsage.jsx'
import { HourlyUsage } from '../molecules/HourlyUsage.jsx'
import { RecentThreads } from '../molecules/RecentThreads.jsx'
import { UsageRanking } from '../molecules/UsageRanking.jsx'
import { clock } from '../../modules/format.js'
import { use_store } from '../../modules/store.js'
import { dollar_count, DIMENSIONS, MEASURE_TEXT, MEASURES, RANGES, summarize_usage, token_count, UNLINKED, usage_picks, with_starters } from '../../modules/usage_stats.js'
import { use_usage_stats } from '../../hooks/use_usage_stats.js'

const Page = styled.div`
    align-content: start;
    display: grid;
    gap: 1rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0 auto;
    max-width: 68rem;
    padding: 1rem 1rem 2.5rem;
    width: 100%;
`

const Header = styled.header`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;

    h1 { font-size: 1.625rem; margin: 0; }
    .updated { align-items: center; color: var(--muted); display: inline-flex; font-size: 0.8125rem; gap: 0.25rem; margin-right: auto; }
    .controls { display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

const Totals = styled.div`
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 2.5rem;

    p { margin: 0; }
    small { flex-basis: 100%; font-size: 0.8125rem; }
    strong { color: var(--text); font-size: 2.75rem; font-weight: 600; line-height: 1.1; margin-right: 0.5rem; }
`

const Panel = styled( Surface ).attrs( { as: `section` } )`
    padding: 1rem;
    @media (min-width: 48rem) { padding: 1.25rem; }
`

const sweep = keyframes`
    from { background-position: 150% 0; }
    to { background-position: -50% 0; }
`

const Bone = styled.div`
    animation: ${ sweep } 1800ms linear infinite;
    background: linear-gradient(100deg, var(--soft) 40%, var(--hover) 50%, var(--soft) 60%) 0 0 / 200% 100%;
    border-radius: 0.75rem;
`

const Skeleton = () => <div aria-label="Loading usage" role="status" style={ { display: `grid`, gap: `1rem` } }>
    <Bone style={ { height: `3rem`, width: `min(16rem, 100%)` } } />
    { [ `22rem`, `16rem`, `20rem` ].map( height => <Bone key={ height } style={ { height } } /> ) }
</div>

// What the page says instead of, or above, the charts
const status_text = ( stats, older_host ) => {
    if( !stats && older_host ) return `This host runs an older babysit. Update it to see usage.`
    if( !stats ) return `No usage yet. The host is still counting; check back in a few minutes.`
    if( stats.status === `building` ) return `The host is still counting older work, so these numbers will go up.`
    if( stats.status === `error` ) return `The host could not count usage, so these numbers may be old. It tries again every 10 minutes; the babysit web log says why.`
    if( stats.status === `archive_off` ) return `The transcript archive is off, so new work is not counted. Set transcript_archive in the babysit config to turn it on.`
    if( stats.counted_from ) return `There is too much usage to show in full: these numbers start on ${ new Date( stats.counted_from ).toLocaleDateString() }.`
    return null
}

const PANELS = { model: `By model`, repo: `By repo`, person: `By user` }

const DATE = new Intl.DateTimeFormat( undefined, { day: `numeric`, month: `long`, year: `numeric`, timeZone: `UTC` } )

/** Tokens or cost for one range and dimension: totals, days, ranking and hours. */
function Charts( { stats, days, dimension, measure } ) {

    const usage = useMemo( () => summarize_usage( stats, { days, dimension, measure } ), [ stats, days, dimension, measure ] )
    if( !usage.tokens && !usage.cost && !usage.unpriced.length ) return <Panel><p style={ { color: `var(--muted)`, margin: 0 } }>Nothing was written in the last { days } days.</p></Panel>

    const text = MEASURE_TEXT[ measure ]
    const unlinked = usage.ranking.some( ( { id } ) => id === UNLINKED )

    return <>
        <Totals>
            <p><strong>{ token_count( usage.tokens ) }</strong>tokens written in the last { days } days</p>
            { stats.prices_at && <p><strong>{ dollar_count( usage.cost ) }</strong>estimated API cost</p> }
            { stats.prices_at && <small>
                What the same work would cost per token on each provider&apos;s API, input and cache included, at list prices of { DATE.format( stats.prices_at ) }. Not what your subscriptions cost.
                { usage.unpriced.length > 0 && ` No known price, so left out: ${ usage.unpriced.join( `, ` ) }.` }
            </small> }
        </Totals>

        { measure === `cost` && usage.cost === null ? <Panel><p style={ { color: `var(--muted)`, margin: 0 } }>No known price for the models used in the last { days } days.</p></Panel> : <>
            <Panel>
                <SectionHeading><h2>Per day</h2></SectionHeading>
                <DailyUsage days={ usage.days } series={ usage.series } text={ text } />
            </Panel>

            <Panel>
                <SectionHeading><h2>{ PANELS[ dimension ] }</h2></SectionHeading>
                <UsageRanking key={ dimension } ranking={ usage.ranking } text={ text } />
                { unlinked && <p style={ { color: `var(--muted)`, fontSize: `0.8125rem`, margin: `0.75rem 0 0` } }>Unlinked: work that babysit cannot match to a thread, such as agents started by other agents before this was tracked.</p> }
            </Panel>

            <Panel>
                <SectionHeading><h2>Week by hour</h2></SectionHeading>
                <HourlyUsage hours={ usage.hours } text={ text } />
            </Panel>
        </> }
    </>

}

/** Usage statistics and the newest threads with who started them. */
export function UsagePage() {

    const { stats, recent, loading, error, counting, recount } = use_usage_stats()

    // Picks live in the address: they survive rotation, reloads and app updates
    const [ params, set_params ] = useSearchParams()
    const { days, dimension: picked, measure: wanted } = usage_picks( params )
    const pick = ( name, value ) => set_params( before => {
        before.set( name, value )
        return before
    }, { replace: true } )

    const me = use_store( state => state.me )
    const users = use_store( state => state.users )
    const threads = useMemo( () => recent && with_starters( recent, [ ...me ? [ me ] : [], ...users || [], ...stats?.people || [] ] ), [ recent, stats, users, me ] )
    // Colleagues get only their own work: nobody to split by
    const dimensions = me?.admin === false ? DIMENSIONS.filter( ( [ id ] ) => id !== `person` ) : DIMENSIONS
    const dimension = dimensions.some( ( [ id ] ) => id === picked ) ? picked : `model`

    const measure = stats?.prices_at ? wanted : `tokens`

    const first_load = loading && !stats && !error
    const notice = first_load || error ? null : status_text( stats, !threads )

    return <Page>
        <Header>
            <h1>Usage</h1>
            <span className="updated">
                { counting ? `Counting…` : stats?.generated_at ? `Counted ${ clock( stats.generated_at ) }` : `` }
                <Button $bare $icon aria-label="Refresh usage" disabled={ loading || counting } onClick={ recount } title="Count again at current prices" type="button"><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            </span>
            <div className="controls">
                { stats?.prices_at && <Segmented change={ value => pick( `show`, value ) } label="Measure" options={ MEASURES } value={ measure } /> }
                <Segmented change={ value => pick( `days`, value ) } label="Range" options={ RANGES } value={ days } />
                <Segmented change={ value => pick( `by`, value ) } label="Split by" options={ dimensions } value={ dimension } />
            </div>
        </Header>

        { error && <Notice $error role="alert">Could not refresh usage: { error }. <Button $quiet disabled={ loading || counting } onClick={ recount } type="button">Try again</Button></Notice> }
        { notice && <Notice role="status">{ notice }</Notice> }

        { first_load && <Skeleton /> }
        { stats && ( stats.rows.length > 0 || stats.status === `ok` ) && <Charts days={ days } dimension={ dimension } measure={ measure } stats={ stats } /> }

        { threads && <Panel>
            <SectionHeading><h2>Recent threads</h2></SectionHeading>
            { threads.length ? <RecentThreads threads={ threads } /> : <p style={ { color: `var(--muted)`, margin: 0 } }>No threads yet.</p> }
        </Panel> }
    </Page>

}
