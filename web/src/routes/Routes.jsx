import { useEffect } from 'react'
import { Navigate, Route, Routes as RouterRoutes, useParams } from 'react-router-dom'
import { BoardPage } from '../components/pages/BoardPage.jsx'
import { ThreadWaiting } from '../components/organisms/ThreadWaiting.jsx'
import { ThreadList } from '../components/organisms/ThreadList.jsx'
import { later } from '../later.jsx'
import { set_ui, watch_thread } from '../modules/store.js'
import { use_model } from '../modules/triage.js'
import { use_desktop } from '../hooks/use_media.js'

const ThreadView = later( `thread`, `ThreadView`, ThreadWaiting )
const ArtifactTab = later( `artifacts`, `ArtifactTab` )
const [ AdminPage, ApiDocsPage, UsagePage ] = [ `AdminPage`, `ApiDocsPage`, `UsagePage` ].map( page => later( `pages`, page ) )

// Remount the thread view when navigation changes the thread
const ThreadRoute = () => {
    const { thread_id } = useParams()
    // Its messages come along while the page's code is still on its way
    useEffect( () => watch_thread( thread_id ), [ thread_id ] )
    return <ThreadView key={ thread_id } thread_id={ thread_id } />
}

// An artifact filling its own tab; Shell drops the app's chrome here
const ArtifactRoute = () => {
    const { artifact_id } = useParams()
    return <ArtifactTab artifact_id={ artifact_id } key={ artifact_id } />
}

// Old deep links named the session; send them to its thread
const LegacySessionRoute = () => {
    const { session_id } = useParams()
    const { sessions } = use_model()
    const session = sessions.find( candidate => candidate.session_id === session_id )
    return <Navigate replace to={ `/t/${ session?.thread_id || session_id }` } />
}

// Phone Threads tab; on desktop the sidebar already is the list
const ThreadsRoute = () => {
    const desktop = use_desktop()
    if( desktop ) return <Navigate replace to="/" />
    return <div style={ { padding: `0.5rem 0.5rem 1rem` } }><ThreadList new_thread={ prefill => set_ui( { sheet: prefill || {} } ) } /></div>
}

// Old About page: its content lives in Settings → System now
const AboutRoute = () => {
    useEffect( () => set_ui( { settings: `system` } ), [] )
    return <Navigate replace to="/" />
}

/** Maps authenticated application routes; deep link per thread at /t/:thread_id. */
export function Routes() {
    return <RouterRoutes>
        <Route element={ <BoardPage /> } path="/" />
        <Route element={ <ThreadsRoute /> } path="/threads" />
        <Route element={ <ThreadRoute /> } path="/t/:thread_id" />
        <Route element={ <ArtifactRoute /> } path="/artifact/:artifact_id" />
        <Route element={ <LegacySessionRoute /> } path="/sessions/:session_id" />
        <Route element={ <AboutRoute /> } path="/about" />
        <Route element={ <UsagePage /> } path="/usage" />
        <Route element={ <ApiDocsPage /> } path="/api-docs" />
        <Route element={ <AdminPage /> } path="/admin" />
        <Route element={ <Navigate replace to="/" /> } path="*" />
    </RouterRoutes>
}
