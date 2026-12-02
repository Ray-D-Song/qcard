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
  imageClassName?: string;
}): Components {
  return {
    ...(options.inline
      ? {
          p: ({ children }) => <span className="inline">{children}</span>,
        }
      : {}),
    img: ({ src, alt }) => {
      const rawSrc = typeof src === 'string' ? src : '';
      if (!SAFE_IMG_SRC_RE.test(rawSrc)) return null;
      const cleanSrc = resolveAssetUrl(rawSrc);
      return (
        <span className="block my-2.5">
          <img
            src={cleanSrc}
            alt={alt || '资料配图'}
            loading="lazy"
            className={cn(
              'max-w-full h-auto max-h-72 rounded-xl border border-border bg-white mx-auto object-contain',
              options.imageClassName
            )}
          />
          {alt && (
            <span className="block text-[11px] text-muted-foreground text-center mt-1">{alt}</span>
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

const PROSE_MARKDOWN_CLASSES =
  'select-text break-words text-sm leading-relaxed text-foreground [&>h1]:text-xl [&>h1]:font-bold [&>h1]:text-foreground [&>h1]:mt-5 [&>h1]:mb-2.5 [&>h1]:pb-1.5 [&>h1]:border-b [&>h1]:border-border [&>h2]:text-lg [&>h2]:font-bold [&>h2]:text-foreground [&>h2]:mt-4 [&>h2]:mb-2 [&>h2]:pb-1 [&>h2]:border-b [&>h2]:border-border/70 [&>h3]:text-base [&>h3]:font-semibold [&>h3]:text-foreground [&>h3]:mt-3.5 [&>h3]:mb-1.5 [&>h4]:text-sm [&>h4]:font-semibold [&>h4]:text-foreground [&>h4]:mt-3 [&>h4]:mb-1 [&>hr]:my-4 [&>hr]:border-border [&>p]:my-1.5 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0 [&>ul]:my-1.5 [&>ul]:list-disc [&>ul]:pl-5 [&>ol]:my-1.5 [&>ol]:list-decimal [&>ol]:pl-5 [&>blockquote]:my-2 [&>blockquote]:border-l-2 [&>blockquote]:border-border [&>blockquote]:pl-3 [&>blockquote]:text-muted-foreground [&>pre]:my-2 [&>pre]:rounded-lg [&>pre]:bg-muted [&>pre]:p-2.5 [&>pre]:text-xs [&>pre]:overflow-x-auto [&>pre_code]:bg-transparent [&>pre_code]:p-0 [&>pre_code]:text-inherit [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[0.85em] [&_sub]:text-[0.75em] [&_sub]:align-sub [&_sup]:text-[0.75em] [&_sup]:align-super [&>table]:my-2.5 [&>table]:w-full [&>table]:border-collapse [&>table]:text-xs [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1.5 [&_th]:bg-muted/60 [&_th]:font-semibold [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5';

export function RichContent({
  text,
  clozeMode = 'none',
  inline = false,
  preserveNewlines = true,
  className,
  imageClassName,
}: RichContentProps) {
  const inlineMode = inline || /\binline\b/.test(className ?? '');
  const blockComponents = React.useMemo(
    () => buildMarkdownComponents({ inline: inlineMode, imageClassName }),
    [inlineMode, imageClassName]
  );
  const clozeInlineComponents = React.useMemo(
    () => buildMarkdownComponents({ inline: true, imageClassName }),
    [imageClassName]
  );

  const hasCloze = clozeMode !== 'none' && /\{\{c\d+::/.test(text);
  if (!hasCloze) {
    const prepared = preprocessMarkdownText(text, { preserveSingleNewlines: preserveNewlines });
    const Wrapper = inlineMode ? 'span' : 'div';
    return (
      <Wrapper
        data-rich-content-root={inlineMode ? undefined : 'true'}
        onCopy={handleMathAwareCopy}
        className={cn(inlineMode ? 'select-text break-words' : PROSE_MARKDOWN_CLASSES, className)}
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
        const { answer, hint } = splitClozeAnswerAndHint(match[1] ?? '');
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
