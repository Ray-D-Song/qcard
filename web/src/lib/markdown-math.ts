const FENCE_OR_CODE_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g

const PROTECTED_SPAN_RE =
  /(\$\$[\s\S]+?\$\$|(?<!\\)\$[^$\n]+?(?<!\\)\$|!?\[[^\]\n]*\]\([^)\n]+\)|https?:\/\/\S+|\/api\/\S+)/g

const LATEX_CMD =
  '\\\\(?:oplus|neg|overline|underline|bar|hat|vec|frac|sqrt|sum|prod|int|cdot|times|div|pm|le|leq|ge|geq|ne|neq|approx|equiv|sim|to|rightarrow|Rightarrow|leftarrow|Leftarrow|leftrightarrow|Leftrightarrow|land|lor|forall|exists|in|notin|subset|subseteq|cup|cap|alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|tau|phi|omega|Delta|Sigma|Omega)(?![A-Za-z])'

const SCRIPTED_ATOM =
  '(?:' +
  LATEX_CMD +
  '(?:\\{[^{}\\n]*\\})*|' +
  '(?:[A-Za-z0-9)\\]}]+(?:[_^]\\{[^{}\\n]+\\})+|(?:(?<![A-Za-z])[A-Za-z]|\\d+)(?:[_^](?:\\{[^{}\\n]+\\}|[A-Za-z0-9]))+)' +
  ')'

const ATOM =
  '(?:' +
  SCRIPTED_ATOM +
  '|\\([^()\\n]{1,48}\\)|' +
  '[A-Za-z]{1,4}\\d*|' +
  '\\d+(?:\\.\\d+)?' +
  ')'

const OP = '(?:\\s*[=+\\-*/<>≤≥≠≈⊕¬∧∨→⇒↔·×÷±]\\s*|\\s*,\\s*(?=' + ATOM + '))'
const PREFIX_OP = '(?:¬\\s*|\\\\neg\\s*)?'

const BARE_FORMULA_RE = new RegExp(
  '(?<![A-Za-z0-9_\\\\/])(' + PREFIX_OP + ATOM + '(?:' + OP + PREFIX_OP + ATOM + ')*)(?![A-Za-z0-9_])',
  'g'
)

const HAS_MATH_TRIGGER_RE = new RegExp(
  '(?:^|[^A-Za-z0-9_])(?:[A-Za-z0-9)\\]}][_^]\\{[^{}\\n]+\\}|(?<![A-Za-z])[A-Za-z\\d][_^][A-Za-z0-9](?!_)|' +
    LATEX_CMD +
    ')'
)

const MARKDOWN_BLOCK_LINE_RE = /^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\||```|~~~|\$\$)/

function wrapBareMathInProse(prose: string): string {
  if (!prose) return prose
  return prose.replace(BARE_FORMULA_RE, (full) => {
    const trimmed = full.trim()
    if (!trimmed || !HAS_MATH_TRIGGER_RE.test(trimmed)) return full
    const leading = full.slice(0, full.length - full.trimStart().length)
    const trailing = full.slice(full.trimEnd().length)
    return `${leading}$${trimmed}$${trailing}`
  })
}

function normalizeAndWrapSegment(segment: string): string {
  const normalized = segment
    .replace(/(?<!\\)\\\[([\s\S]+?)(?<!\\)\\\]/g, (_full, inner: string) => {
      return `\n$$\n${inner.trim()}\n$$\n`
    })
    .replace(/(?<!\\)\\\(([\s\S]+?)(?<!\\)\\\)/g, (_full, inner: string) => {
      return `$${inner.trim().replace(/\s*\n+\s*/g, ' ')}$`
    })

  // Protect existing $...$, $$...$$, markdown links/images, and URLs before wrapping bare formulas
  return normalized
    .split(PROTECTED_SPAN_RE)
    .map((part, idx) => (idx % 2 === 1 ? part : wrapBareMathInProse(part)))
    .join('')
}

/**
 * Normalizes LaTeX math delimiters (`\(...\)` -> `$...$`, `\[...\]` -> `$$...$$`)
 * and wraps bare LLM-emitted math formulas (e.g. `g_i = b_i ⊕ b_{i+1}`) outside
 * fenced code blocks, inline code spans, URLs, and existing math delimiters so
 * remark-math + rehype-katex renders formulas consistently across chat, cards, and quizzes.
 */
export function preprocessMathDelimiters(text: string): string {
  if (!text) return text

  return text
    .split(FENCE_OR_CODE_RE)
    .map((seg, idx) => (idx % 2 === 1 ? seg : normalizeAndWrapSegment(seg)))
    .join('')
}

/**
 * Converts single newlines between plain prose lines into Markdown hard breaks (`  \n`)
 * outside fenced code blocks, display math blocks, and block-level Markdown elements,
 * so multi-line Anki cards / feedback preserve their intended line breaks.
 */
export function preprocessMarkdownText(text: string, options?: { preserveSingleNewlines?: boolean }): string {
  const withMath = preprocessMathDelimiters(text)
  if (!options?.preserveSingleNewlines) return withMath

  return withMath
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|\$\$[\s\S]*?\$\$)/g)
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg
      const lines = seg.split('\n')
      for (let i = 0; i < lines.length - 1; i++) {
        const cur = lines[i]!
        const next = lines[i + 1]!
        if (
          cur.trim().length > 0 &&
          next.trim().length > 0 &&
          !cur.endsWith('  ') &&
          !cur.endsWith('\\') &&
          !MARKDOWN_BLOCK_LINE_RE.test(cur) &&
          !MARKDOWN_BLOCK_LINE_RE.test(next)
        ) {
          lines[i] = `${cur}  `
        }
      }
      return lines.join('\n')
    })
    .join('')
}
