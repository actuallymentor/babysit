import { Check, Copy } from 'lucide-react'
import { createContext, memo, useContext, useRef } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import styled, { css } from 'styled-components'
import { use_copy } from '../../hooks/use_copy.js'
import { block_html, block_markdown } from '../../modules/copy.js'

const Message = styled.article`
    color: var(--text);
    font-size: inherit;
    max-width: 65ch;
    width: 100%;
    line-height: 1.65;
    overflow-wrap: anywhere;

    > :first-child { margin-top: 0; }
    > :last-child { margin-bottom: 0; }

    h1, h2, h3, h4 {
        font-family: 'Montserrat', system-ui, sans-serif;
        font-weight: 400;
        line-height: 1.3;
        margin: 1.6em 0 0.6em;
    }

    h1 { font-size: 1.55rem; }
    h2 { font-size: 1.3rem; }
    h3, h4 { font-size: 1.1rem; }

    p, ul, ol, pre, blockquote, table { margin: 0 0 1.15rem; }
    ul, ol { padding-left: 1.5rem; }
    li + li { margin-top: 0.35rem; }

    code {
        background: var(--soft);
        border-radius: 0.2rem;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.88em;
        padding: 0.12em 0.28em;
        letter-spacing: normal;
        word-spacing: normal;
    }

    pre {
        background: var(--code-bg);
        border-radius: 0.25rem;
        color: var(--code-text);
        max-width: 100%;
        overflow: auto;
        padding: 1rem;
        white-space: pre;
        letter-spacing: normal;
        word-spacing: normal;
    }

    pre code { background: none; padding: 0; }

    blockquote {
        border-left: 0.25rem solid var(--accent);
        color: var(--muted);
        padding-left: 1rem;
    }

    table { border-collapse: collapse; display: block; font-size: 0.9375em; overflow-x: auto; }
    th, td { border-bottom: 1px solid var(--line); padding: 0.5rem 0.75rem 0.5rem 0; text-align: left; vertical-align: top; }
    th { color: var(--muted); font-weight: 600; white-space: nowrap; }
    td:first-child code { white-space: nowrap; }
    a { color: var(--primary); font-weight: 600; text-decoration: underline; text-underline-offset: 0.15em; }
`

// Small quiet button; ::before widens the hit area to 44px
const copy_button = css`
    align-items: center;
    border-radius: 999px;
    cursor: pointer;
    display: inline-flex;
    font: inherit;
    font-size: 0.8125rem;
    min-height: 1.75rem;
    position: relative;
    transition: background 160ms ease;

    &::before { content: ''; inset: -0.5rem; position: absolute; }
    svg { height: 0.875rem; width: 0.875rem; }
`

const CodeBlock = styled.div`
    background: var(--code-bg);
    border-radius: 0.5rem;
    margin-bottom: 1.15rem;
    overflow: hidden;

    > div {
        align-items: center;
        display: flex;
        gap: 0.5rem;
        justify-content: flex-end;
        padding: 0.5rem 0.5rem 0;
    }

    button {
        ${ copy_button }
        background: var(--code-bg);
        border: 1px solid rgb(255 255 255 / 22%);
        color: var(--code-text);
        gap: 0.25rem;
        padding: 0 0.625rem;
    }
    button::before { inset: -0.5rem -0.25rem; }
    button:hover { background: rgb(255 255 255 / 10%); }
    span { color: var(--code-text); font-size: 0.8125rem; }
    pre { margin: 0; padding-top: 0.5rem; }
`

// A table or quote with its copy icon. The icon has a column of its own: it never
// covers text, also when a wide table scrolls sideways
const Copyable = styled.div`
    align-items: start;
    display: grid;
    gap: 0 0.5rem;
    grid-template-columns: minmax(0, max-content) auto;
    justify-content: start;
    margin: 0 0 1.15rem;
    position: relative;

    > :is(table, blockquote) { margin: 0; }
    > blockquote > :last-child { margin-bottom: 0; }

    > button {
        ${ copy_button }
        background: var(--surface);
        border: 1px solid var(--line);
        color: var(--muted);
        justify-content: center;
        padding: 0;
        width: 1.75rem;
    }
    > button:hover { background: var(--hover); color: var(--text); }
    /* As wide as the block and its icon, never wider: a message must not move the icon, so it
       runs past a narrow table instead */
    > small { color: var(--muted); font-size: 0.8125rem; grid-column: 1 / -1; min-width: 100%; white-space: nowrap; width: 0; }
`

const CopyIcon = ( { copied } ) => copied ? <Check aria-hidden="true" strokeWidth={ 1.5 } /> : <Copy aria-hidden="true" strokeWidth={ 1.5 } />

// Read rendered code text so fenced language labels never enter the clipboard.
const CopyableCode = ( { children } ) => {
    const code_ref = useRef( null )
    const { copy, copied, failed } = use_copy( () => ( { text: code_ref.current.textContent } ) )

    return <CodeBlock>
        <div data-copy-ui>
            <span role="status">{ copied && `Copied` }{ failed && `Copy failed. Select the code to copy it.` }</span>
            <button aria-label="Copy code" onClick={ copy } type="button"><CopyIcon copied={ copied } />Copy</button>
        </div>
        <pre aria-label="Code block" ref={ code_ref } tabIndex="0">{ children }</pre>
    </CodeBlock>
}

// The reply being rendered, for the blocks in it. Null: tables and quotes get no button
const Source = createContext( null )

const CopyableBlock = ( { children, node } ) => {
    const { tagName: Tag } = node
    const source = useContext( Source )
    const block_ref = useRef( null )
    const { copy, copied, failed } = use_copy( () => ( { text: block_markdown( source, node ), html: block_html( block_ref.current ) } ) )

    // One button is enough for a block inside a quote
    const block = <Tag ref={ block_ref }>{ Tag === `blockquote` ? <Source value={ null }>{ children }</Source> : children }</Tag>
    if( source === null ) return block

    const label = Tag === `table` ? `Copy table` : `Copy quote`
    return <Copyable data-copyable>
        { block }
        <button aria-label={ label } onClick={ copy } title={ label } type="button"><CopyIcon copied={ copied } /></button>
        <small role="status">{ copied && <span className="visually-hidden">Copied</span> }{ failed && `Copy failed. Select the text to copy it.` }</small>
    </Copyable>
}

const safe_link = ( { children, href, title } ) => {
    const allowed_href = defaultUrlTransform( href || `` )
    if( !allowed_href ) return <span>{ children }</span>
    return <a href={ allowed_href } rel="noreferrer" target="_blank" title={ title }>{ children }</a>
}

// Module-level stable references prevent ReactMarkdown from re-initializing its
// component/plugin pipeline and let React.memo skip re-parsing unchanged replies.
const MARKDOWN_COMPONENTS = { a: safe_link, img: () => null, pre: CopyableCode, table: CopyableBlock, blockquote: CopyableBlock }
const REMARK_PLUGINS = [ remarkGfm, remarkBreaks ]

/**
 * Renders a deliberately restricted Markdown subset without raw HTML or images.
 * @param {Object} props
 * @param {string} props.children - Markdown source
 * @param {boolean} [props.copy_blocks] - Copy buttons on tables and quotes; code always has one
 */
export const MarkdownMessage = memo( function MarkdownMessage( { children, copy_blocks = true } ) {
    return <Message data-testid="markdown-message">
        <Source value={ copy_blocks ? children : null }>
            <ReactMarkdown
                components={ MARKDOWN_COMPONENTS }
                remarkPlugins={ REMARK_PLUGINS }
                skipHtml
            >
                { children }
            </ReactMarkdown>
        </Source>
    </Message>
} )
