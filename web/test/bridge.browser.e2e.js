import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'

/** Exercises browser delivery against the integration fixture's real server and monitor. */
export async function drive_bridge_browser( { origin, token, session_id, message, verify_receipt } ) {
    const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( existsSync )
    if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )
    const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true } )

    try {
        const page = await browser.newPage()
        const errors = []
        page.on( `pageerror`, error => errors.push( error.message ) )
        // A touch phone: Enter in the composer is a newline there, so multi-line text types as-is
        await page.setViewport( { deviceScaleFactor: 2, hasTouch: true, height: 844, isMobile: true, width: 390 } )
        await page.goto( origin, { waitUntil: `networkidle2` } )
        await page.type( `input[name="access-key"]`, token )
        await page.click( `button[type="submit"]` )
        await page.waitForSelector( `nav[aria-label="Main"]` )

        // The old session deep link resolves to the session's thread
        await page.goto( `${ origin }/sessions/${ session_id }`, { waitUntil: `networkidle2` } )
        await page.waitForFunction( () => location.pathname.startsWith( `/t/` ) )
        await page.waitForSelector( `textarea[aria-label="Message"]` )
        await page.type( `textarea[aria-label="Message"]`, message )
        assert.equal( await page.$eval( `textarea[aria-label="Message"]`, element => element.value ), message )
        await page.waitForFunction( () => !document.querySelector( `form[aria-label="Composer"] button[type="submit"]` ).disabled )
        await page.click( `form[aria-label="Composer"] button[type="submit"]` )

        // Receipt comes from the actual terminal, never a fabricated bridge result.
        if( verify_receipt ) await verify_receipt( message )
        // Delivery status sits under your own bubble in the stream
        await page.waitForFunction( expected => [ ...document.querySelectorAll( `[aria-label="Timeline"] li` ) ].some( item =>
            item.querySelector( `p` )?.textContent === expected && item.querySelector( `[role="status"]` )?.textContent.includes( `Delivered` )
        ), { timeout: 20_000 }, message )
        assert.equal( await page.$eval( `textarea[aria-label="Message"]`, element => element.value ), `` )
        assert.deepEqual( errors, [] )
    } finally {
        await browser.close()
    }
}

/** Moves a live session to the quiet drawer through its ⋯ menu, as a person would. */
export async function drive_bridge_menu( { origin, token, name } ) {
    const chrome_path = process.env.CHROME_PATH || [ `/usr/bin/google-chrome`, `/usr/bin/chromium` ].find( existsSync )
    if( !chrome_path ) throw new Error( `Set CHROME_PATH to run the browser test` )
    const browser = await puppeteer.launch( { executablePath: chrome_path, headless: true } )

    try {
        const page = await browser.newPage()
        const errors = []
        page.on( `pageerror`, error => errors.push( error.message ) )
        await page.setViewport( { height: 900, width: 1280 } )
        await page.goto( origin, { waitUntil: `networkidle2` } )
        await page.type( `input[name="access-key"]`, token )
        await page.click( `button[type="submit"]` )

        // Desktop rows carry a ⋯ menu; the item needs monitor-published actions, which can land late
        const trigger = `[aria-label="Actions for ${ name }"]`
        await page.waitForSelector( trigger )
        const deadline = Date.now() + 20_000
        while( true ) {
            await page.click( trigger )
            // Session actions sit in a collapsible group
            await page.waitForSelector( `[role="menu"] [data-group="Session"]`, { timeout: 2_000 } ).then( group => group.click() ).catch( () => null )
            const item = await page.waitForSelector( `[role="menu"] [data-item="quiet"]`, { timeout: 2_000 } ).catch( () => null )
            if( item && !await item.evaluate( element => element.disabled ) ) {
                await item.click()
                break
            }
            if( Date.now() > deadline ) throw new Error( `Move to quiet never became available` )
            await page.keyboard.press( `Escape` )
            await new Promise( resolve_wait => setTimeout( resolve_wait, 500 ) )
        }

        // The thread lands in the quiet drawer once the monitor parks it
        await page.click( `summary::-p-text(Quiet)` )
        await page.waitForFunction( expected => [ ...document.querySelectorAll( `details[open] [data-thread]` ) ].some( row => row.textContent.includes( expected ) ), { timeout: 20_000 }, name )
        assert.doesNotMatch( await page.$eval( `body`, element => element.textContent ), /Invalid request schema/ )
        assert.deepEqual( errors, [] )
    } finally {
        await browser.close()
    }
}
