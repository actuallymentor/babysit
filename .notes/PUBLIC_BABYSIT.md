# Babysit for everyone (research, 2026-12-27)

- Ask (voice): make Babysit usable by the world; we own a domain so users need none. Decision page: Babysit artifact 014ee2417adc5a51c7248580fa5943ca (read with `babysit artifact answers <id>`), source `artifacts/public-babysit/index.html`. Live: `address`, `logins`; folded until we build a relay: `signup`, `public`, `money`. Nothing built yet.
- Recommended first step: Tailscale Funnel (`tailscale funnel`, `*.ts.net`, relay does not decrypt, on the PSL, free ≤ 6 users, beta, unpublished bandwidth cap, macOS needs the open source client). Docs only, NOT tested with Babysit. Own relay once ~10 strangers keep using it
- Tailscale default should be private (`tailscale serve`, phone needs the app); Funnel is the opt-in for any browser
- Own relay design: wildcard DNS `*.users-domain` → our relay (SNI passthrough, no TLS termination) → user's box dials out, own ACME cert via TLS-ALPN-01 through the tunnel. No per-user DNS.

## Proven locally (frp 0.72.1 + Caddy 2.11.9 + Pebble + real web server)
- Cert in 4.7 s, login + SSE fine; relay capture held the hostname, no token/path/body
- frp alone only refuses *simultaneous* claims. A `NewProxy` server plugin checking per-client `metadatas.key` refuses a stranger while the owner is offline: required
- `transport.proxyProtocolVersion = "v2"` + Caddy `listener_wrappers { proxy_protocol … tls }` gives the real visitor IP. Without it all visitors share one login-limit bucket (8/min) → owner lockout
- Sibling subdomain can set `babysit_web_session` with `Domain=parent; Path=/api` → victim gets 401 even after re-login. `__Host-` prefix fixes it (also needed for `babysit_unlock`; plain-http local mode can't use the prefix)
- `SameSite=Strict` does not hold between siblings until the domain is on the Public Suffix List (a neighbour's link carried the cookie). Refuse `Sec-Fetch-Site: same-site` meanwhile

## Facts to recheck before acting
- Let's Encrypt: 50 new certs / registered domain / 7 days, ARI renewals exempt, override on request. PSL refuses small projects and rate-limit motives
- Cloudflare Tunnels for Platforms (2026-10-16): 1,000 tunnels free, then $4.50/tunnel/month; Cloudflare terminates TLS
- Anthropic legal page: own-plan sign-in to unmodified Claude Code OK; developers may not "collect, store, or intermediate" logins → our setup-token flow is grey, ask in writing. Anthropic, OpenAI ban sharing a login; Google bans pooling, allows wrapping the unmodified agy
- EU CRA: unmonetised FOSS out of scope, charging can bring it in
- Current gaps: updates/installer verify no signature (`checksums.txt` is published, never read); sign-outs in memory only; web New thread defaults to YOLO; no SECURITY.md
- Logout revocations only matter for copied cookies: the browser that signed out stays signed out. Containers take a Claude setup-token or API key only, never `/login`. OpenCode borrows the Codex login
- `web/server/auth.js` LoginLimiter keeps 1,024 clients, oldest evicted: IP rotation resets it. `install.sh` suggests `--yolo` first
- Own relay, untested idea: CAA `accounturi` per name + DNS credentials kept off the relay, so breaking into the relay alone can't get a certificate
