import type * as React from 'react';
import { resolveAssetUrl } from '~/lib/api';

const FENCE_OR_CODE_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g;

const PROTECTED_SPAN_RE =
  /(\$\$[\s\S]+?\$\$|(?<!\\)\$[^$\n]+?(?<!\\)\$|!?\[[^\]\n]*\]\([^)\n]+\)|https?:\/\/\S+|\/api\/\S+)/g;

const LATEX_CMD =
  '\\\\(?:oplus|neg|overline|underline|bar|hat|vec|frac|sqrt|sum|prod|int|cdot|times|div|pm|le|leq|ge|geq|ne|neq|approx|equiv|sim|to|rightarrow|Rightarrow|leftarrow|Leftarrow|leftrightarrow|Leftrightarrow|land|lor|forall|exists|in|notin|subset|subseteq|cup|cap|alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|tau|phi|omega|Delta|Sigma|Omega)(?![A-Za-z])';

const SCRIPTED_ATOM =
  '(?:' +
  LATEX_CMD +
  '(?:\\{[^{}\\n]*\\})*|' +
  '(?:[A-Za-z0-9)\\]}]+(?:[_^]\\{[^{}\\n]+\\})+|(?:(?<![A-Za-z])[A-Za-z]|\\d+)(?:[_^](?:\\{[^{}\\n]+\\}|[A-Za-z0-9]))+)' +
  ')';

const ATOM =
  '(?:' +
  SCRIPTED_ATOM +
  '|\\([^()\\n]{1,48}\\)|' +
  '[A-Za-z]{1,4}\\d*|' +
  '\\d+(?:\\.\\d+)?' +
  ')';

const OP = '(?:\\s*[=+\\-*/<>≤≥≠≈⊕¬∧∨→⇒↔·×÷±]\\s*|\\s*,\\s*(?=' + ATOM + '))';
const PREFIX_OP = '(?:¬\\s*|\\\\neg\\s*)?';

const BARE_FORMULA_RE = new RegExp(
  '(?<![A-Za-z0-9_\\\\/])(' + PREFIX_OP + ATOM + '(?:' + OP + PREFIX_OP + ATOM + ')*)(?![A-Za-z0-9_])',
  'g'
);

const HAS_MATH_TRIGGER_RE = new RegExp(
  '(?:^|[^A-Za-z0-9_])(?:[A-Za-z0-9)\\]}][_^]\\{[^{}\\n]+\\}|(?<![A-Za-z])[A-Za-z\\d][_^][A-Za-z0-9](?!_)|' +
    LATEX_CMD +
    ')'
);

const MARKDOWN_BLOCK_LINE_RE = /^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\||```|~~~|\$\$|<a\b[^>]*>\s*<\/a>\s*$)/;
const INDENTED_LINK_LINE_RE = /^[ \t]{4,}(\[[^\]\n]+\]\([^)\n]+\)\s*)$/;

export const CLOZE_SPLIT_RE = /(\{\{c\d+::[\s\S]*?\}\}(?!\}))/g;
export const CLOZE_MATCH_RE = /^\{\{c\d+::([\s\S]*?)\}\}$/;

export function countClozeBlanks(text: string): number {
  if (!text) return 0;
  return text.split(CLOZE_SPLIT_RE).filter((part) => CLOZE_MATCH_RE.test(part)).length;
}

export function formatClozeUserAnswer(clozeCount: number, answers: string[]): string {
  if (clozeCount <= 0) return '';
  const cleaned = Array.from({ length: clozeCount }, (_, idx) => (answers[idx] ?? '').trim());
  if (cleaned.every((val) => val.length === 0)) return '';
  if (clozeCount === 1) return cleaned[0] ?? '';
  return cleaned.map((val, idx) => `第 ${idx + 1} 空：${val || '（未填）'}`).join('；');
}

export function splitClozeAnswerAndHint(inner: string): { answer: string; hint?: string } {
  let depth = 0;
  for (let i = 0; i < inner.length - 1; i++) {
    const ch = inner[i];
    if (ch === '{') depth++;
    else if (ch === '}' && depth > 0) depth--;
    else if (depth === 0 && ch === ':' && inner[i + 1] === ':') {
      return {
        answer: inner.slice(0, i),
        hint: inner.slice(i + 2),
      };
    }
  }
  return { answer: inner };
}

function wrapBareMathInProse(prose: string): string {
  if (!prose) return prose;
  return prose.replace(BARE_FORMULA_RE, (full) => {
    const trimmed = full.trim();
    if (!trimmed || !HAS_MATH_TRIGGER_RE.test(trimmed)) return full;
    const leading = full.slice(0, full.length - full.trimStart().length);
    const trailing = full.slice(full.trimEnd().length);
    return `${leading}$${trimmed}$${trailing}`;
  });
}

const UNICODE_SUB: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '₊': '+', '₋': '-', 'ₙ': 'n', 'ᵢ': 'i', 'ⱼ': 'j', 'ₖ': 'k', 'ₐ': 'a', 'ₓ': 'x',
};
const UNICODE_SUP: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁺': '+', '⁻': '-', 'ⁿ': 'n', 'ⁱ': 'i',
};
const UNICODE_SUB_CLASS = '[₀-₉₊₋ₙᵢⱼₖₐₓ]';
const UNICODE_SUP_CLASS = '[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿⁱ]';
const SYMBOL_TO_LATEX: Record<string, string> = {
  π: '\\pi', θ: '\\theta', α: '\\alpha', β: '\\beta', γ: '\\gamma', λ: '\\lambda', μ: '\\mu',
  σ: '\\sigma', φ: '\\phi', ω: '\\omega', Δ: '\\Delta', Σ: '\\Sigma', Ω: '\\Omega', '∞': '\\infty',
  '≤': '\\le ', '≥': '\\ge ', '≠': '\\ne ', '×': '\\times ', '·': '\\cdot ', '÷': '\\div ', '±': '\\pm ',
  '√': '\\sqrt', '∫': '\\int', '∑': '\\sum', '∏': '\\prod',
};
const OPERATOR_NAMES_RE = /(?<![A-Za-z\\])(arcsin|arccos|arctan|sin|cos|tan|cot|sec|csc|ln|log|exp|lim)(?![A-Za-z])/g;

const BIG_OPERATOR_RE = new RegExp(
  '([∫∑∏])' +
    '((?:' + UNICODE_SUB_CLASS + '+|_\\{[^{}\\n]+\\}|_[A-Za-z0-9])?)' +
    '((?:' + UNICODE_SUP_CLASS + '+|\\^\\{[^{}\\n]+\\}|\\^[A-Za-z0-9∞])?)' +
    '([^\\u4e00-\\u9fff，。？！；：、\\n?;]*)',
  'g'
);

function unicodeScriptToLatex(raw: string, table: Record<string, string>): string {
  return Array.from(raw)
    .map((ch) => table[ch] ?? ch)
    .join('');
}

function convertMathSymbols(raw: string): string {
  return raw
    .replace(new RegExp(UNICODE_SUP_CLASS + '+', 'g'), (m) => `^{${unicodeScriptToLatex(m, UNICODE_SUP)}}`)
    .replace(new RegExp(UNICODE_SUB_CLASS + '+', 'g'), (m) => `_{${unicodeScriptToLatex(m, UNICODE_SUB)}}`)
    .replace(/[πθαβγλμσφωΔΣΩ∞≤≥≠×·÷±√]/g, (ch) => SYMBOL_TO_LATEX[ch] ?? ch)
    .replace(OPERATOR_NAMES_RE, '\\$1');
}

/** Wraps Unicode/mixed calculus expressions such as `∫₀^{π/2} sin⁴x dx` into `$...$` LaTeX. */
export function wrapUnicodeBigOperators(prose: string): string {
  if (!prose || !/[∫∑∏]/.test(prose)) return prose;
  return prose.replace(BIG_OPERATOR_RE, (_full, op: string, sub: string, sup: string, body: string) => {
    const trailingMatch = body.match(/[\s.,)）]*$/);
    let trailing = trailingMatch ? trailingMatch[0] : '';
    let core = body.slice(0, body.length - trailing.length);
    // Keep an unmatched closing paren out of the formula, but keep balanced ones.
    const opens = (core.match(/\(/g) ?? []).length;
    const closes = (core.match(/\)/g) ?? []).length;
    if (closes > opens) {
      const extra = closes - opens;
      const m = core.match(new RegExp('\\){' + extra + '}$'));
      if (m) {
        core = core.slice(0, core.length - extra);
        trailing = ')'.repeat(extra) + trailing;
      }
    }
    const subTex = sub
      ? sub.startsWith('_')
        ? sub.length > 1 && sub[1] !== '{' ? `_{${sub.slice(1)}}` : sub
        : `_{${unicodeScriptToLatex(sub, UNICODE_SUB)}}`
      : '';
    const supTex = sup
      ? sup.startsWith('^')
        ? sup.length > 1 && sup[1] !== '{' ? `^{${sup.slice(1)}}` : sup
        : `^{${unicodeScriptToLatex(sup, UNICODE_SUP)}}`
      : '';
    const head = `${SYMBOL_TO_LATEX[op]}${convertMathSymbols(subTex)}${convertMathSymbols(supTex)}`;
    const tail = convertMathSymbols(core).replace(/\s+d([a-zA-Z])\s*$/, '\\,d$1').replace(/\s+/g, ' ');
    const leadingSpace = tail.startsWith(' ') ? '' : ' ';
    const formula = `${head}${tail ? `${leadingSpace}${tail}` : ''}`.trim();
    return `$${formula}$${trailing}`;
  });
}

function wrapProseMath(part: string): string {
  return wrapUnicodeBigOperators(part)
    .split(PROTECTED_SPAN_RE)
    .map((p, idx) => (idx % 2 === 1 ? p : wrapBareMathInProse(p)))
    .join('');
}

function normalizeAndWrapSegment(segment: string): string {
  const normalized = segment
    .replace(/(?<!\\)\\\[([\s\S]+?)(?<!\\)\\\]/g, (_full, inner: string) => {
      return `\n$$\n${inner.trim()}\n$$\n`;
    })
    .replace(/(?<!\\)\\\(([\s\S]+?)(?<!\\)\\\)/g, (_full, inner: string) => {
      return `$${inner.trim().replace(/\s*\n+\s*/g, ' ')}$`;
    });

  return normalized
    .split(PROTECTED_SPAN_RE)
    .map((part, idx) => (idx % 2 === 1 ? part : wrapProseMath(part)))
    .join('');
}

export function preprocessMathDelimiters(text: string): string {
  if (!text) return text;
  return text
    .split(FENCE_OR_CODE_RE)
    .map((seg, idx) => (idx % 2 === 1 ? seg : normalizeAndWrapSegment(seg)))
    .join('');
}

export function preprocessMarkdownText(
  text: string,
  options?: { preserveSingleNewlines?: boolean }
): string {
  const withMath = preprocessMathDelimiters(text);
  if (!options?.preserveSingleNewlines) return withMath;

  return withMath
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|\$\$[\s\S]*?\$\$)/g)
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      const lines = seg.split('\n').map((line) => {
        const m = line.match(INDENTED_LINK_LINE_RE);
        return m ? m[1]! : line;
      });
      for (let i = 0; i < lines.length - 1; i++) {
        const cur = lines[i]!;
        const next = lines[i + 1]!;
        if (
          cur.trim().length > 0 &&
          next.trim().length > 0 &&
          !cur.endsWith('  ') &&
          !cur.endsWith('\\') &&
          !MARKDOWN_BLOCK_LINE_RE.test(cur) &&
          !MARKDOWN_BLOCK_LINE_RE.test(next)
        ) {
          lines[i] = `${cur}  `;
        }
      }
      return lines.join('\n');
    })
    .join('');
}

/** Rewrites relative `/api/...` markdown links/images so Native fetches from full server URL. */
export function rewriteAssetLinksInMarkdown(markdown: string): string {
  if (!markdown) return markdown;
  return markdown.replace(/(!?\[[^\]]*\]\()(\/api\/[^)\s]+)(\))/g, (_m, pre: string, url: string, post: string) => {
    return `${pre}${resolveAssetUrl(url)}${post}`;
  });
}

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'PRE',
  'TR',
]);

function serializeSelectedFragment(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    let out = '';
    node.childNodes.forEach((child) => {
      out += serializeSelectedFragment(child);
    });
    return out;
  }

  const el = node as Element;
  if (el.classList.contains('katex-display')) {
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    if (tex) return `\n$$\n${tex}\n$$\n`;
  }
  if (el.classList.contains('katex')) {
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    if (tex) return `$${tex}$`;
  }
  if (el.classList.contains('katex-mathml')) {
    return '';
  }
  if (el.tagName === 'BR') return '\n';

  if (el.tagName === 'TR') {
    const cells = Array.from(el.children).map((c) => serializeSelectedFragment(c).trim());
    return `${cells.join('\t')}\n`;
  }

  let inner = '';
  el.childNodes.forEach((child) => {
    inner += serializeSelectedFragment(child);
  });
  if (BLOCK_TAGS.has(el.tagName)) {
    return `${inner.replace(/\n+$/, '')}\n`;
  }
  return inner;
}

export function handleMathAwareCopy(e: React.ClipboardEvent): void {
  if (typeof window === 'undefined') return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !e.clipboardData) return;

  const range = sel.getRangeAt(0);
  const frag = range.cloneContents();
  if (!frag.querySelector('.katex, .katex-display, .katex-mathml')) return;

  const text = serializeSelectedFragment(frag)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return;

  e.preventDefault();
  e.clipboardData.setData('text/plain', text);
}
