/**
 * Normalizes LaTeX math delimiters (`\(...\)` -> `$...$`, `\[...\]` -> `$$...$$`)
 * outside fenced code blocks and inline code spans so remark-math + rehype-katex
 * renders formulas emitted by any LLM consistently.
 */
export function preprocessMathDelimiters(text: string): string {
  if (!text) return text

  const segments = text.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g)
  return segments
    .map((seg, idx) => {
      // Odd segments are fenced code blocks or inline code spans; keep verbatim
      if (idx % 2 === 1) return seg

      return seg
        .replace(/(?<!\\)\\\[([\s\S]+?)(?<!\\)\\\]/g, (_full, inner: string) => {
          return `\n$$\n${inner.trim()}\n$$\n`
        })
        .replace(/(?<!\\)\\\(([\s\S]+?)(?<!\\)\\\)/g, (_full, inner: string) => {
          return `$${inner.trim().replace(/\s*\n+\s*/g, ' ')}$`
        })
    })
    .join('')
}
