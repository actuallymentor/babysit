import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse( readFileSync( new URL( `./package.json`, import.meta.url ), `utf8` ) )

// `npm run dev:fixture`: proxy the API to dev/fixture-server.js; SSE passes through unbuffered
const fixture_proxy = process.env.BABYSIT_FIXTURE && {
    '/api': {
        target: `http://127.0.0.1:${ process.env.BABYSIT_FIXTURE_PORT || 4318 }`,
        configure: proxy => proxy.on( `proxyRes`, response => {
            if( response.headers[ `content-type` ]?.startsWith( `text/event-stream` ) ) response.headers[ `x-accel-buffering` ] = `no`
        } ),
    },
}

export default defineConfig( {
    define: { __APP_VERSION__: JSON.stringify( version ) },
    ...fixture_proxy && { server: { proxy: fixture_proxy } },
    plugins: [
        react(),
        VitePWA( {
            injectRegister: null,
            registerType: `prompt`,
            manifest: {
                name: `Babysit Web`,
                short_name: `Babysit`,
                description: `A focused mobile interface for Babysit sessions`,
                start_url: `/`,
                display: `standalone`,
                background_color: `#fafbfc`,
                theme_color: `#286477`,
                icons: [
                    {
                        src: `/icon-192.png`,
                        sizes: `192x192`,
                        type: `image/png`,
                        purpose: `any`,
                    },
                    {
                        src: `/icon-512.png`,
                        sizes: `512x512`,
                        type: `image/png`,
                        purpose: `any maskable`,
                    },
                ],
            },
            workbox: {
                // A first visit is controlled straight away, so it hears later updates too (pwa.js)
                clientsClaim: true,
                // A new worker takes over by itself (no message from a page needed);
                // each page then reloads at its own break (pwa.js)
                skipWaiting: true,
                cleanupOutdatedCaches: true,
                navigateFallback: `/index.html`,
                // Artifacts (/a/) and public links (/p/) must always hit the
                // server: its sandbox CSP is what isolates agent pages. Nothing
                // there is precached and there is no runtimeCaching.
                navigateFallbackDenylist: [ /^\/api\//, /^\/healthz$/, /^\/a\//, /^\/a$/, /^\/p\//, /^\/p$/ ],
            },
        } ),
    ],
} )
