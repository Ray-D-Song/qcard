import type * as React from 'react'
import { cn } from '@/lib/utils'

interface RichContentProps {
  text: string
  clozeMode?: 'none' | 'hidden' | 'revealed'
  className?: string
  imageClassName?: string
}

function renderClozeSegments(segment: string, clozeMode: 'none' | 'hidden' | 'revealed'): React.ReactNode[] {
  if (clozeMode === 'none') return [segment]
  const parts = segment.split(/(\{\{c\d+::[^}]+\}\})/g)
  return parts.map((part, idx) => {
    const match = part.match(/^\{\{c\d+::([^}:]+)(?:::([^}]+))?\}\}$/)
    if (!match) return <span key={idx}>{part}</span>
    const answer = match[1]!
    const hint = match[2]
    if (clozeMode === 'hidden') {
      return (
        <span
          key={idx}
          className="inline-block px-2 py-0.5 mx-0.5 rounded-md bg-primary/10 text-primary font-semibold border border-primary/25"
        >
          [{hint || '...'}]
        </span>
      )
    }
    return (
      <span
        key={idx}
        className="inline-block px-2 py-0.5 mx-0.5 rounded-md bg-emerald-100 text-emerald-800 font-semibold border border-emerald-300"
      >
        {answer}
      </span>
    )
  })
}

export function RichContent({
  text,
  clozeMode = 'none',
  className,
  imageClassName,
}: RichContentProps) {
  const imagePattern = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  const nodes: React.ReactNode[] = []
  let lastIndex = 0
  let key = 0

  for (const match of text.matchAll(imagePattern)) {
    const idx = match.index ?? 0
    if (idx > lastIndex) {
      const slice = text.slice(lastIndex, idx)
      nodes.push(
        <span key={`t-${key++}`} className="whitespace-pre-wrap">
          {renderClozeSegments(slice, clozeMode)}
        </span>
      )
    }
    const alt = match[1] ?? ''
    const src = match[2] ?? ''
    if (/^(\/api\/|https?:\/\/|data:image\/)/i.test(src)) {
      nodes.push(
        <span key={`img-${key++}`} className="block my-2.5">
          <img
            src={src}
            alt={alt || '资料配图'}
            loading="lazy"
            className={cn('max-w-full h-auto max-h-72 rounded-xl border bg-white mx-auto object-contain', imageClassName)}
          />
          {alt && <span className="block text-[11px] text-muted-foreground text-center mt-1">{alt}</span>}
        </span>
      )
    }
    lastIndex = idx + match[0].length
  }

  if (lastIndex < text.length) {
    nodes.push(
      <span key={`t-${key++}`} className="whitespace-pre-wrap">
        {renderClozeSegments(text.slice(lastIndex), clozeMode)}
      </span>
    )
  }

  return <div className={cn('break-words', className)}>{nodes}</div>
}
