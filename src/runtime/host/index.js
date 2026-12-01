// STUB (Lane A): the host runtime package (Lane R) replaces this file on merge.
// Only the names start.js imports exist here; the host-only ones throw.

const not_implemented = name => () => {
    throw new Error( `${ name }: host runtime not implemented` )
}

export const prepare_host_launch = async () => not_implemented( `prepare_host_launch` )()
export const host_identity = not_implemented( `host_identity` )

// Runs before every launch, Docker ones too, so the stub is a no-op
export const sweep_stale_host_sessions = () => {}
