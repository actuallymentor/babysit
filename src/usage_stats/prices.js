/*
 * Built-in list prices in USD per million tokens, for the estimated API cost on the Usage page.
 * Only the fallback: live_prices.js fetches current ones daily, these fill in for a host
 * without internet and for models the catalog no longer lists.
 *
 *   model: [ input, cached input, output ], then for long prompts [ over, input, cached, output ], lowest first:
 *   once a request reads more than `over` tokens, all of it costs that set
 *
 * Copied by hand; update PRICES_AT with it. Sources:
 *   https://platform.claude.com/docs/en/about-claude/pricing
 *   https://developers.openai.com/api/docs/pricing
 *   https://ai.google.dev/gemini-api/docs/pricing
 *
 * A model missing here has no estimate: the page names it instead of counting $0.
 */
export const PRICES_AT = `2026-12-23`

// Storing a prompt costs this many times its input price: Claude for 5 minutes and
// GPT-5.6+ for 30, then Claude for an hour (only Claude's transcripts say how long)
export const CACHE_WRITE = 1.25
export const CACHE_WRITE_LONG = 2

// Anthropic's fast mode, times every price above
export const FAST = 2

export const PRICES = {

    'claude-fable-5-2': [ 8, 0.2, 40 ],
    'claude-fable-5-1': [ 10, 0.25, 50 ],
    'claude-fable-5': [ 10, 1, 50 ],
    'claude-opus-5-6': [ 4, 0.2, 20 ],
    'claude-opus-5-5': [ 4, 0.2, 20 ],
    'claude-opus-5': [ 5, 0.5, 25 ],
    'claude-opus-4-8': [ 5, 0.5, 25 ],
    'claude-opus-4-7': [ 5, 0.5, 25 ],
    'claude-opus-4-6': [ 5, 0.5, 25 ],
    'claude-opus-4-5': [ 5, 0.5, 25 ],
    'claude-sonnet-5-6': [ 2, 0.1, 10 ],
    'claude-sonnet-5-5': [ 2, 0.1, 10 ],
    'claude-sonnet-5': [ 2, 0.2, 10 ],
    'claude-sonnet-4-6': [ 3, 0.3, 15 ],
    'claude-sonnet-4-5': [ 3, 0.3, 15 ],
    'claude-haiku-5-5': [ 0.1, 0.01, 0.5, [ 100_000, 0.5, 0.05, 2.5 ] ],
    'claude-haiku-4-5': [ 1, 0.1, 5 ],

    'gpt-6.3-astra': [ 8, 0.4, 40, [ 272_000, 16, 0.8, 60 ] ],
    'gpt-6.2-astra': [ 8, 0.4, 40, [ 272_000, 16, 0.8, 60 ] ],
    'gpt-6-astra': [ 10, 1, 50, [ 272_000, 20, 2, 75 ] ],
    'gpt-6.2-sol': [ 2, 0.1, 10, [ 272_000, 4, 0.2, 15 ] ],
    'gpt-6.1-sol': [ 2, 0.1, 10, [ 272_000, 4, 0.2, 15 ] ],
    'gpt-6-sol': [ 2, 0.2, 10, [ 272_000, 4, 0.4, 15 ] ],
    'gpt-6.1-terra': [ 1, 0.05, 5, [ 272_000, 2, 0.1, 7.5 ] ],
    'gpt-6-luna': [ 0.1, 0.01, 0.5, [ 272_000, 0.2, 0.02, 0.75 ] ],
    'gpt-5.6-sol': [ 5, 0.5, 30, [ 272_000, 10, 1, 45 ] ],
    'gpt-5.6': [ 5, 0.5, 30, [ 272_000, 10, 1, 45 ] ],
    'gpt-5.6-terra': [ 2, 0.2, 12, [ 272_000, 4, 0.4, 18 ] ],
    'gpt-5.6-luna': [ 0.2, 0.02, 1.2, [ 272_000, 0.4, 0.04, 1.8 ] ],
    'gpt-5.5': [ 5, 0.5, 30, [ 272_000, 10, 1, 45 ] ],
    'gpt-5.4': [ 2.5, 0.25, 15, [ 272_000, 5, 0.5, 22.5 ] ],
    'gpt-5.4-mini': [ 0.75, 0.075, 4.5 ],
    'gpt-5.3-codex': [ 1.75, 0.175, 14 ],
    'gpt-5.2': [ 1.75, 0.175, 14 ],
    'gpt-5.1': [ 1.25, 0.125, 10 ],

    'gemini-4-carbon': [ 4, 0.2, 20 ],
    'gemini-4-argon': [ 4, 0.2, 20 ],
    'gemini-4-neon': [ 3, 0.15, 15 ],
    'gemini-4-hydrogen': [ 1.5, 0.075, 7.5 ],
    'gemini-helium': [ 1.5, 0.075, 7.5 ],
    'gemini-3.8-flash': [ 1.5, 0.15, 7.5 ],
    'gemini-3.1-pro': [ 2, 0.2, 12, [ 200_000, 4, 0.4, 18 ] ],

}
