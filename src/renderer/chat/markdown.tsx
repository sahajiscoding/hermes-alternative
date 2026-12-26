import { createContext, useContext } from 'react'
import { FilePlus2 } from 'lucide-react'
import { memo, useRef, type ComponentProps, type ReactElement } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import { useCopy } from '../lib/copy'


export interface ApplyCodeDraft {
  code: string
  language: string
  suggestedPath: string
}

const ApplyCodeContext = createContext<((draft: ApplyCodeDraft) => void) | null>(null)

const EXT_BY_LANGUAGE: Record<string, string> = {
  ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js', py: 'py', rb: 'rb',
  go: 'go', rs: 'rs', java: 'java', c: 'c', cpp: 'cpp', cs: 'cs', json: 'json', md: 'md',
  html: 'html', css: 'css', scss: 'scss', sh: 'sh', bash: 'sh', sql: 'sql', yaml: 'yml',
  yml: 'yml', toml: 'toml', xml: 'xml', text: 'txt',
}

/** A path hint from a leading comment line (`// src/app.ts`), else `snippet.<ext>`. */
function suggestedPathFor(code: string, language: string): string {
  const first = code.split('\n').find((line) => line.trim()) ?? ''
  const comment = first.match(/^\s*(?:\/\/|#)\s*([\w./-]+\.[A-Za-z0-9]+)\s*$/)?.[1]
  if (comment && !comment.startsWith('.')) return comment
  return `snippet.${EXT_BY_LANGUAGE[language] ?? 'txt'}`
}

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const pre = useRef<HTMLPreElement>(null)
  const [copied, copy] = useCopy()
  const apply = useContext(ApplyCodeContext)
  const className = (children as ReactElement<{ className?: string }> | undefined)?.props?.className
  const language = className?.match(/language-(\S+)/)?.[1] ?? 'text'
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-ground">
      <div className="flex items-center justify-between border-b border-line py-1 pr-1.5 pl-3.5 text-xs text-muted">
        <span className="font-mono">{language}</span>
        {apply && (
          <button
            type="button"
            onClick={() =>
              apply({
                code: pre.current?.textContent ?? '',
                language,
                suggestedPath: suggestedPathFor(pre.current?.textContent ?? '', language),
              })
            }
            title="Write this code block to a file in this chat's folder"
            className="flex items-center gap-1.5 rounded px-2 py-1 hover:bg-hover hover:text-ink pointer-coarse:py-2"
          >
            <FilePlus2 className="size-3.5" />
            Apply
          </button>
        )}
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

export const Markdown = memo(function Markdown({
  text,
  onApplyCode,
}: {
  text: string
  /** Shows an Apply button on code blocks (desktop chats with a folder). */
  onApplyCode?: (draft: ApplyCodeDraft) => void
}) {
  return (
    <ApplyCodeContext.Provider value={onApplyCode ?? null}>
      <div className="prose-reply">
        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components}>
          {text}
        </ReactMarkdown>
      </div>
    </ApplyCodeContext.Provider>
  )
})
