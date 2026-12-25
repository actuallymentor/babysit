import styled from 'styled-components'

export const Skeleton = styled.div`
    background: linear-gradient(90deg, var(--soft) 25%, var(--hover) 50%, var(--soft) 75%) 0 0 / 200% 100%;
    border-radius: 0.75rem;
    height: ${ ( { $height } ) => $height };
    animation: sweep 1800ms linear infinite;
    @keyframes sweep { from { background-position: 100% 0; } to { background-position: -100% 0; } }
`

/** A thread page whose code is still on its way. */
export const ThreadWaiting = () => <div aria-busy="true" style={ { display: `grid`, gap: `1rem`, margin: `0 auto`, maxWidth: `54rem`, padding: `1rem` } }>
    <Skeleton $height="5rem" /><Skeleton $height="8rem" /><Skeleton $height="12rem" />
</div>
