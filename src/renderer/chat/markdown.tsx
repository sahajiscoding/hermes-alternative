import { memo, useRef, type ComponentProps, type ReactElement } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import { useCopy } from '../lib/copy'

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const pre = useRef<HTMLPreElement>(null)
  const [copied, copy] = useCopy()
  const className = (children as ReactElement<{ className?: string }> | undefined)?.props?.className
  const language = className?.match(/language-(\S+)/)?.[1] ?? 'text'
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-ground">
      <div className="flex items-center justify-between border-b border-line py-1 pr-1.5 pl-3.5 text-xs text-muted">
        <span className="font-mono">{language}</span>
        <button
          type="button"
          onClick={() => copy(pre.current?.textContent ?? '')}
          className="flex items-center gap-1.5 rounded px-2 py-1 hover:bg-hover hover:text-ink pointer-coarse:py-2"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre ref={pre} className="overflow-x-auto px-3.5 py-3 font-mono text-[0.84em] leading-relaxed [overflow-wrap:normal]">
        {children}
      </pre>
    </div>
  )
}

const components: Components = {
  pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  table: ({ node: _node, ...props }) => (
    <div className="table-scroll">
      <table {...props} />
    </div>
  ),
  // Loading an image tells its server that you read this, so it stays a link.
  img: ({ src, alt }) => (
    <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer">
      {alt || 'Image'}
    </a>
  ),
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-reply">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
