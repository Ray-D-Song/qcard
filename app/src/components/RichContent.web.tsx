import * as React from 'react';
import ReactMarkdown, { type Components, defaultUrlTransform } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { RichContentProps } from '~/components/RichContent.types';
import { resolveAssetUrl } from '~/lib/api';
import {
  CLOZE_MATCH_RE,
  CLOZE_SPLIT_RE,
  handleMathAwareCopy,
  preprocessMarkdownText,
  splitClozeAnswerAndHint,
} from '~/lib/markdown-math';
import { cn } from '~/lib/utils';
import '~/styles/typeset.css';

type SanitizeSchema = NonNullable<Parameters<typeof rehypeSanitize>[0]>;

const SAFE_MARKDOWN_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: '',
  tagNames: Array.from(
    new Set([
      ...(defaultSchema.tagNames ?? []),
      'sub',
      'sup',
      'u',
      'mark',
      'kbd',
      'br',
      'hr',
      'details',
      'summary',
      'div',
      'span',
    ])
  ),
  attributes: {
    ...defaultSchema.attributes,
    '*': Array.from(new Set([...(defaultSchema.attributes?.['*'] ?? []), 'id', 'title'])),
    a: ['href', 'id', 'name', 'title'],
    code: Array.from(new Set([...(defaultSchema.attributes?.code ?? []), 'className'])),
    span: Array.from(new Set([...(defaultSchema.attributes?.span ?? []), 'className', 'id'])),
    div: Array.from(new Set([...(defaultSchema.attributes?.div ?? []), 'className', 'id'])),
    img: ['src', 'alt', 'title', 'width', 'height'],
  },
};

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS: React.ComponentProps<typeof ReactMarkdown>['rehypePlugins'] = [
  rehypeRaw,
  [rehypeSanitize, SAFE_MARKDOWN_SCHEMA],
  [rehypeKatex, { throwOnError: false, strict: false }],
];
const SAFE_IMG_SRC_RE = /^(\/api\/|https?:\/\/|data:image\/)/i;

function safeUrlTransform(url: string): string {
  if (SAFE_IMG_SRC_RE.test(url)) return resolveAssetUrl(url);
  return defaultUrlTransform(url);
}

function buildMarkdownComponents(options: {
  inline?: boolean;
  document?: boolean;
  imageClassName?: string;
}): Components {
  return {
    ...(options.inline
      ? {
          p: ({ children }) => <span className="inline">{children}</span>,
        }
      : {
          table: ({ children }) => (
            <div className="typeset-scroll">
              <table>{children}</table>
            </div>
          ),
        }),
    img: ({ src, alt }) => {
      const rawSrc = typeof src === 'string' ? src : '';
      if (!SAFE_IMG_SRC_RE.test(rawSrc)) return null;
      const cleanSrc = resolveAssetUrl(rawSrc);
      return (
        <span data-slot="image-figure" className={cn('block', options.document ? 'my-4' : 'my-2.5')}>
          <img
            src={cleanSrc}
            data-raw-src={rawSrc}
            alt={alt || '资料配图'}
            loading="lazy"
            className={cn(
              'max-w-full h-auto rounded-lg border border-border bg-white mx-auto object-contain',
              options.document ? 'max-h-[420px]' : 'max-h-72',
              options.imageClassName
            )}
          />
          {alt && (
            <span className="block text-xs text-muted-foreground text-center mt-1.5">{alt}</span>
          )}
        </span>
      );
    },
    a: ({ href, id, children, ...rest }) => {
      if (!href) {
        return <a id={id} {...rest} className="scroll-mt-4">{children}</a>;
      }
      if (href.startsWith('#')) {
        return (
          <a
            href={href}
            id={id}
            onClick={(e) => {
              e.preventDefault();
              const targetId = decodeURIComponent(href.slice(1));
              if (!targetId || typeof document === 'undefined') return;
              const container = e.currentTarget.closest('[data-rich-content-root]');
              const escaped =
                typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                  ? CSS.escape(targetId)
                  : targetId.replace(/["\\]/g, '\\$&');
              const target =
                container?.querySelector(`[id="${escaped}"], [name="${escaped}"]`) ??
                document.getElementById(targetId);
              target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
            className="text-primary underline underline-offset-2 hover:opacity-80 cursor-pointer"
          >
            {children}
          </a>
        );
      }
      return (
        <a
          href={href}
          id={id}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2 hover:opacity-80"
        >
          {children}
        </a>
      );
    },
  };
}

export function RichContent({
  text,
  clozeMode = 'none',
  clozeInputs,
  onClozeInputChange,
  clozeInputEditable = true,
  onClozeSubmit,
  inline = false,
  preserveNewlines = true,
  variant = 'compact',
  className,
  imageClassName,
}: RichContentProps) {
  const inlineMode = inline || /\binline\b/.test(className ?? '');
  const isDoc = variant === 'document';
  const blockComponents = React.useMemo(
    () => buildMarkdownComponents({ inline: inlineMode, document: isDoc, imageClassName }),
    [inlineMode, isDoc, imageClassName]
  );
  const clozeInlineComponents = React.useMemo(
    () => buildMarkdownComponents({ inline: true, document: isDoc, imageClassName }),
    [isDoc, imageClassName]
  );

  const hasCloze = clozeMode !== 'none' && /\{\{c\d+::/.test(text);
  if (!hasCloze) {
    const prepared = preprocessMarkdownText(text, { preserveSingleNewlines: preserveNewlines });
    const Wrapper = inlineMode ? 'span' : 'div';
    return (
      <Wrapper
        data-rich-content-root={inlineMode ? undefined : 'true'}
        onCopy={handleMathAwareCopy}
        className={cn(
          inlineMode
            ? 'select-text break-words'
            : isDoc
              ? 'select-text typeset typeset-document'
              : 'select-text typeset typeset-compact',
          className
        )}
      >
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          urlTransform={safeUrlTransform}
          components={blockComponents}
        >
          {prepared}
        </ReactMarkdown>
      </Wrapper>
    );
  }

  const parts = text.split(CLOZE_SPLIT_RE);
  const Wrapper = inlineMode ? 'span' : 'div';
  let clozeBlankIdx = 0;
  return (
    <Wrapper onCopy={handleMathAwareCopy} className={cn('break-words', className)}>
      {parts.map((part, idx) => {
        if (!part) return null;
        const match = part.match(CLOZE_MATCH_RE);
        if (!match) {
          const prepared = preprocessMarkdownText(part, {
            preserveSingleNewlines: preserveNewlines,
          });
          return (
            <ReactMarkdown
              key={idx}
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={REHYPE_PLUGINS}
              urlTransform={safeUrlTransform}
              components={clozeInlineComponents}
            >
              {prepared}
            </ReactMarkdown>
          );
        }
        const currentBlankIdx = clozeBlankIdx++;
        const { answer, hint } = splitClozeAnswerAndHint(match[1] ?? '');
        if (clozeMode === 'input') {
          const val = clozeInputs?.[currentBlankIdx] ?? '';
          const charSpan = Math.max(val.length + 2, (hint?.length ?? 0) + 2, 8);
          return (
            <input
              key={idx}
              type="text"
              value={val}
              disabled={!clozeInputEditable}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onClozeInputChange?.(currentBlankIdx, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && onClozeSubmit) {
                  e.preventDefault();
                  onClozeSubmit();
                }
              }}
              placeholder={hint || `第 ${currentBlankIdx + 1} 空`}
              aria-label={hint ? `填空 ${currentBlankIdx + 1}: ${hint}` : `填空 ${currentBlankIdx + 1}`}
              style={{
                width: `${Math.min(34, charSpan)}ch`,
                minWidth: 78,
                maxWidth: '100%',
              }}
              className="inline-block align-baseline mx-1 px-2 py-0.5 rounded-md border border-primary/50 bg-primary/5 text-foreground placeholder:text-primary/60 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary disabled:opacity-60"
            />
          );
        }
        if (clozeMode === 'hidden') {
          return (
            <span
              key={idx}
              className="inline-block px-2 py-0.5 mx-0.5 rounded-md bg-primary/10 text-primary font-semibold border border-primary/25"
            >
              [{hint || '...'}]
            </span>
          );
        }
        const preparedAnswer = preprocessMarkdownText(answer, { preserveSingleNewlines: false });
        return (
          <span
            key={idx}
            className="inline-block px-2 py-0.5 mx-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-700 font-semibold"
          >
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={REHYPE_PLUGINS}
              urlTransform={safeUrlTransform}
              components={clozeInlineComponents}
            >
              {preparedAnswer}
            </ReactMarkdown>
          </span>
        );
      })}
    </Wrapper>
  );
}
