import { useMemo } from 'react'
import { ChartSvg, ChartTable, HeatLegend } from '../atoms/Chart.jsx'
import { ChartTip, use_chart_tip } from '../atoms/ChartTip.jsx'
import { use_width } from '../../hooks/use_width.js'
import { heat_level, WEEKDAYS } from '../../modules/usage_stats.js'

const LEFT = 36
const clock = hour => `${ String( hour ).padStart( 2, `0` ) }:00`

/** Weekday × hour grid in the browser's time zone; darker means more. `text` from MEASURE_TEXT. */
export function HourlyUsage( { hours, text } ) {

    const [ ref, width ] = use_width()
    const { tip, mark } = use_chart_tip( hours, 7 * 24, 24 )
    const max = useMemo( () => Math.max( ...hours.flat() ), [ hours ] )

    const cell = Math.max( 0, width - LEFT ) / 24
    const tall = Math.max( 20, Math.min( 34, cell ) )
    const gap = cell > 16 ? 3 : 1.5
    const height = tall * 7 + 22
    const every = cell * 3 < 40 ? 6 : 3

    return <div>
        <HeatLegend />
        <div ref={ ref } style={ { minHeight: height } }>
            { width > 0 && <ChartSvg aria-label={ `${ text.title } by weekday and hour` } height={ height } role="group" width={ width }>
                { hours.map( ( row, day ) => <g key={ day }>
                    <text x={ 0 } y={ day * tall + tall / 2 + 4 }>{ WEEKDAYS[ day ] }</text>
                    { row.map( ( value, hour ) => <rect
                        data-cell fill={ `var(--heat-${ heat_level( value, max ) })` } height={ tall - gap } key={ hour } rx={ cell > 16 ? 4 : 2 }
                        width={ cell - gap } x={ LEFT + hour * cell } y={ day * tall }
                        { ...mark( day * 24 + hour, `${ WEEKDAYS[ day ] } ${ clock( hour ) }`, [ [ null, text.column, text.format( value ) ] ] ) }
                    /> ) }
                </g> ) }
                { Array.from( { length: 24 / every }, ( _, index ) => index * every ).map( hour => <text key={ hour } x={ LEFT + hour * cell } y={ tall * 7 + 15 }>{ clock( hour ) }</text> ) }
            </ChartSvg> }
        </div>
        <ChartTable head={ [ `Hour`, ...WEEKDAYS ] } rows={ Array.from( { length: 24 }, ( _, hour ) => [ clock( hour ), ...hours.map( row => text.format( row[ hour ] ) ) ] ) } />
        <ChartTip tip={ tip } />
    </div>

}
