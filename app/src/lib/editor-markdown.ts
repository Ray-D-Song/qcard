const CODE_SEGMENT_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g;

function normalizeMathSegment(segment: string): string {
  // Process line-by-line for table rows first so display math inside tables stays single-line
  const lines = segment.split('\n');
  const tableSafe = lines
    .map((line) => {
      if (/^\s*\|/.test(line)) {
        return line
          .replace(/(?<!\\)\\\[([\s\S]+?)(?<!\\)\\\]/g, (_m, inner: string) => `$${inner.trim()}$`)
          .replace(/(?<!\\)\\\(([\s\S]+?)(?<!\\)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`)
          .replace(/\$\$([^$\n]+?)\$\$/g, (_m, inner: string) => `$${inner.trim()}$`);
      }
      return line;
    })
    .join('\n');

  return tableSafe
    .replace(/(?<!\\)\\\[([\s\S]+?)(?<!\\)\\\]/g, (_m, inner: string) => {
      return `\n\n$$\n${inner.trim()}\n$$\n\n`;
    })
    .replace(/(?<!\\)\\\(([\s\S]+?)(?<!\\)\\\)/g, (_m, inner: string) => {
      return `$${inner.trim().replace(/\s*\n+\s*/g, ' ')}$`;
    })
    .replace(/(?:^|\n)[ \t]*\$\$([\s\S]+?)\$\$[ \t]*(?=\n|$)/g, (full, inner: string) => {
      const prefix = full.startsWith('\n') ? '\n\n' : '';
      return `${prefix}$$\n${inner.trim()}\n$$\n\n`;
    })
    .replace(/\n{3,}/g, '\n\n');
}

export function normalizeMathForEditor(markdown: string): string {
  if (!markdown) return '';
  const unified = markdown.replace(/\r\n/g, '\n');
  return unified
    .split(CODE_SEGMENT_RE)
    .map((part, idx) => (idx % 2 === 1 ? part : normalizeMathSegment(part)))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
