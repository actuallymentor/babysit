import { useMemo } from 'react'
import { ChartSvg, ChartTable, Legend, series_color } from '../atoms/Chart.jsx'
import { ChartTip, use_chart_tip } from '../atoms/ChartTip.jsx'
import { use_width } from '../../hooks/use_width.js'
import { axis_ticks } from '../../modules/usage_stats.js'

const HEIGHT = 280
const LEFT = 48
const BASE = HEIGHT - 24
const TOP = 12

const DAY = new Intl.DateTimeFormat( undefined, { day: `numeric`, month: `short` } )

// A day with only unpriced work has no known sum
const sum_of = ( { total, unknown } ) => total || !unknown ? total : null

// One column: parts stacked with a hairline gap, only the top one rounded
const column_paths = ( values, y, x, width ) => {
    let sum = 0
    const parts = values.map( ( value, index ) => {
        const from = y( sum )
        sum += value
        return { index, from, size: from - y( sum ) }
    } )
    // On a quiet day nothing clears the gap: draw the biggest part alone, never an empty day
    const seen = parts.filter( part => part.size > 2.6 )
    const drawn = seen.length ? seen : parts.filter( part => part.size > 0 ).sort( ( a, b ) => b.size - a.size ).slice( 0, 1 )

    return drawn.map( ( { index, from, size }, position ) => {
        const last = position === drawn.length - 1
        const height = Math.max( 1.5, last ? size : size - 2 )
        const r = last ? Math.min( 4, height, width / 2 ) : 0
        return { index, d: `M${ x },${ from }v${ r - height }q0,${ -r } ${ r },${ -r }h${ width - 2 * r }q${ r },0 ${ r },${ r }V${ from }Z` }
    } )
}

/** Tokens or cost per day, stacked by the chosen dimension. `text` from MEASURE_TEXT. */
export function DailyUsage( { days, series, text } ) {

    const [ ref, width ] = use_width()
    const { tip, mark } = use_chart_tip( days, days.length )

    const ticks = useMemo( () => axis_ticks( Math.max( ...days.map( day => day.total ) ) ), [ days ] )
    const y = value => BASE - value / ( ticks.at( -1 ) || 1 ) * ( BASE - TOP )

    const step = Math.max( 0, width - LEFT ) / days.length
    const bar = Math.min( 24, Math.max( 1, step - ( step > 12 ? 6 : step > 5 ? 2 : 1 ) ) )
    // Date labels need about 64px each
    const every = Math.max( 1, Math.ceil( 64 / ( step || 1 ) ) )

    return <div>
        <Legend series={ series } />
        <div ref={ ref } style={ { height: HEIGHT } }>
            { width > 0 && <ChartSvg aria-label={ `${ text.title } per day` } height={ HEIGHT } role="group" width={ width }>
                { ticks.map( tick => <g key={ tick }>
                    <line x1={ LEFT } x2={ width } y1={ y( tick ) } y2={ y( tick ) } />
                    <text textAnchor="end" x={ LEFT - 8 } y={ y( tick ) + 4 }>{ text.format( tick ).replace( `.0K`, `K` ) }</text>
                </g> ) }
                { days.map( ( day, index ) => {
                    const left = LEFT + index * step
                    const label = DAY.format( day.at )
                    const rows = [ [ null, `Total`, text.format( sum_of( day ) ) ], ...day.values.map( ( value, slot ) => [ series_color( series[ slot ].id ), series[ slot ].name, text.format( value ) ] ).filter( ( _, slot ) => day.values[ slot ] ) ]
                    return <g key={ day.key }>
                        { column_paths( day.values, y, left + ( step - bar ) / 2, bar ).map( path => <path d={ path.d } fill={ series_color( series[ path.index ].id ) } key={ path.index } /> ) }
                        { index % every === 0 && left + 40 < width && <text x={ left + ( step - bar ) / 2 } y={ HEIGHT - 6 }>{ label }</text> }
                        <rect data-hit fill="transparent" height={ BASE } width={ step } x={ left } y={ 0 } { ...mark( index, label, rows ) } />
                    </g>
                } ) }
            </ChartSvg> }
        </div>
        <ChartTable head={ [ `Day`, `Total`, ...series.map( ( { name } ) => name ) ] } rows={ days.map( day => [ DAY.format( day.at ), ...[ sum_of( day ), ...day.values ].map( text.format ) ] ) } />
        <ChartTip tip={ tip } />
    </div>

}
