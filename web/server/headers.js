/** Headers every response carries; the CSP already allows EventSource via `connect-src 'self'`. */
export const security_headers = {
    'Content-Security-Policy': `default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'`,
    'Cross-Origin-Opener-Policy': `same-origin`,
    'Referrer-Policy': `no-referrer`,
    'X-Content-Type-Options': `nosniff`,
    'X-Frame-Options': `DENY`,
}
