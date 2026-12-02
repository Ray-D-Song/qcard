export interface NearbyDocumentImage {
  url: string;
  alt: string;
}

interface MarkdownImageMatch extends NearbyDocumentImage {
  lineIndex: number;
  charStart: number;
  charEnd: number;
}

const MAX_NEARBY_IMAGES = 10;
const LOOKBACK_LINES = 4;
const LOOKAHEAD_LINES = 6;
const MAX_LOOKBACK_CHARS = 900;
const MAX_LOOKAHEAD_CHARS = 1200;
const API_ASSET_PATH_RE = /(\/api\/(?:projects\/[^/\s)"']+\/assets\/[a-zA-Z0-9-]+|chat\/assets\/[a-zA-Z0-9-]+))/;
const HEADING_LINE_RE = /^\s{0,3}#{1,6}\s+/;

export function normalizeDocumentImageUrl(raw: string): string {
  const trimmed = raw.trim().replace(/^<|>$/g, '');
  if (!trimmed || /^data:/i.test(trimmed)) return '';
  const apiMatch = API_ASSET_PATH_RE.exec(trimmed);
  if (apiMatch?.[1]) return apiMatch[1];
  if (/^(\/api\/|https?:\/\/)/i.test(trimmed)) return trimmed;
  return '';
}

function stripHtmlTags(input: string): string {
  return input.replace(/<[^>]+>/g, '');
}

function stripMarkdownForMatch(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, ' $1 ')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*[-*+>]\s+/, '')
    .replace(/[`*_~\\$]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeCompact(text: string): string {
  return stripMarkdownForMatch(text).replace(/\s+/g, '');
}

function buildBigrams(text: string): Set<string> {
  const set = new Set<string>();
  if (text.length < 2) {
    if (text.length === 1) set.add(text);
    return set;
  }
  for (let i = 0; i < text.length - 1; i++) {
    set.add(text.slice(i, i + 2));
  }
  return set;
}

function extractMarkdownImagesWithLines(markdown: string): {
  lines: string[];
  lineStarts: number[];
  images: MarkdownImageMatch[];
} {
  const lines = markdown.split(/\r?\n/);
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  const lineIndexForOffset = (pos: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid]! <= pos) lo = mid + 1;
      else hi = mid - 1;
    }
    return Math.max(0, hi);
  };

  const images: MarkdownImageMatch[] = [];
  const mdImageRe = /!\[([^\]]*)\]\(([^)\n]+)\)/g;
  for (const match of markdown.matchAll(mdImageRe)) {
    const rawTarget = (match[2] ?? '').trim().split(/\s+/)[0] ?? '';
    const url = normalizeDocumentImageUrl(rawTarget);
    if (!url || match.index === undefined) continue;
    images.push({
      url,
      alt: stripHtmlTags(match[1] ?? '').trim(),
      lineIndex: lineIndexForOffset(match.index),
      charStart: match.index,
      charEnd: match.index + match[0].length,
    });
  }

  const htmlImgRe = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  for (const match of markdown.matchAll(htmlImgRe)) {
    const url = normalizeDocumentImageUrl(match[1] ?? '');
    if (!url || match.index === undefined) continue;
    const altMatch = /\balt\s*=\s*["']([^"']*)["']/i.exec(match[0]);
    images.push({
      url,
      alt: (altMatch?.[1] ?? '').trim(),
      lineIndex: lineIndexForOffset(match.index),
      charStart: match.index,
      charEnd: match.index + match[0].length,
    });
  }

  images.sort((a, b) => a.charStart - b.charStart);
  return { lines, lineStarts, images };
}

function findSelectionLineRange(
  lines: string[],
  selectedText: string
): { startLine: number; endLine: number } | null {
  const compactQuery = normalizeCompact(selectedText);
  if (compactQuery.length < 2) return null;

  const lineCompacts = lines.map((line) => stripMarkdownForMatch(line).replace(/\s+/g, ''));

  // Build cumulative character offsets for exact compact substring matching
  let joined = '';
  const lineRanges: Array<{ start: number; end: number }> = [];
  for (const lc of lineCompacts) {
    const start = joined.length;
    joined += lc;
    lineRanges.push({ start, end: joined.length });
  }

  const mapSpanToLines = (charStart: number, charEnd: number) => {
    let startLine = 0;
    let endLine = lines.length - 1;
    for (let i = 0; i < lineRanges.length; i++) {
      if (lineRanges[i]!.end > charStart) {
        startLine = i;
        break;
      }
    }
    for (let i = startLine; i < lineRanges.length; i++) {
      if (lineRanges[i]!.start < charEnd) {
        endLine = i;
      } else {
        break;
      }
    }
    return { startLine, endLine };
  };

  // Strategy 1: Full normalized substring match
  const exactIdx = joined.indexOf(compactQuery);
  if (exactIdx >= 0) {
    return mapSpanToLines(exactIdx, exactIdx + compactQuery.length);
  }

  // Strategy 2: Prefix + suffix anchor match for long selections with slightly differing formula text
  if (compactQuery.length >= 24) {
    const anchor = compactQuery.slice(0, 18);
    const anchorIdx = joined.indexOf(anchor);
    if (anchorIdx >= 0) {
      return mapSpanToLines(anchorIdx, Math.min(joined.length, anchorIdx + compactQuery.length));
    }
  }

  // Strategy 3: Sliding line-window bigram Dice similarity fallback
  const queryBigrams = buildBigrams(compactQuery);
  if (queryBigrams.size === 0) return null;

  const selLineCount = Math.max(1, selectedText.split(/\r?\n/).filter((l) => l.trim()).length);
  const maxWin = Math.min(lines.length, Math.max(4, selLineCount + 3));
  let bestScore = 0;
  let bestSpan: { startLine: number; endLine: number } | null = null;

  for (let start = 0; start < lines.length; start++) {
    if (!lineCompacts[start]) continue;
    let windowText = '';
    for (let end = start; end < Math.min(lines.length, start + maxWin); end++) {
      windowText += lineCompacts[end];
      if (!lineCompacts[end]) continue;
      if (windowText.length > compactQuery.length * 2.5 + 80) break;

      const winBigrams = buildBigrams(windowText);
      let hits = 0;
      for (const bg of queryBigrams) {
        if (winBigrams.has(bg)) hits++;
      }
      const dice = (2 * hits) / (queryBigrams.size + winBigrams.size);
      if (dice > bestScore) {
        bestScore = dice;
        bestSpan = { startLine: start, endLine: end };
      }
    }
  }

  return bestScore >= 0.45 ? bestSpan : null;
}

export function deduplicateNearbyImages(images: NearbyDocumentImage[]): NearbyDocumentImage[] {
  const byUrl = new Map<string, NearbyDocumentImage>();
  for (const img of images) {
    const url = normalizeDocumentImageUrl(img.url);
    if (!url) continue;
    const prev = byUrl.get(url);
    if (!prev || (!prev.alt && img.alt.trim())) {
      byUrl.set(url, { url, alt: img.alt.trim() });
    }
  }
  return Array.from(byUrl.values()).slice(0, MAX_NEARBY_IMAGES);
}

/**
 * Combines DOM-selected images (Web) with document Markdown images located closely
 * around `selectedText` (respecting heading section boundaries on both Web & Native).
 */
export function extractNearbyMarkdownImages(
  markdown: string,
  selectedText: string,
  domSelectedImages: NearbyDocumentImage[] = []
): NearbyDocumentImage[] {
  const cleanDom = deduplicateNearbyImages(domSelectedImages);
  if (!markdown.trim()) return cleanDom;

  const { lines, lineStarts, images } = extractMarkdownImagesWithLines(markdown);
  if (images.length === 0) return cleanDom;

  const span = findSelectionLineRange(lines, selectedText);
  if (!span) return cleanDom;

  let minLine = Math.max(0, span.startLine - LOOKBACK_LINES);
  for (let l = span.startLine - 1; l >= minLine; l--) {
    if (HEADING_LINE_RE.test(lines[l] ?? '')) {
      minLine = l;
      break;
    }
  }

  let maxLine = Math.min(lines.length - 1, span.endLine + LOOKAHEAD_LINES);
  for (let l = span.endLine + 1; l <= maxLine; l++) {
    if (HEADING_LINE_RE.test(lines[l] ?? '')) {
      maxLine = l - 1;
      break;
    }
  }

  const selStartChar = lineStarts[span.startLine] ?? 0;
  const selEndChar = (lineStarts[span.endLine] ?? selStartChar) + (lines[span.endLine]?.length ?? 0);

  const nearbyDoc = images.filter((img) => {
    if (img.lineIndex < minLine || img.lineIndex > maxLine) return false;
    if (img.charEnd < selStartChar - MAX_LOOKBACK_CHARS) return false;
    if (img.charStart > selEndChar + MAX_LOOKAHEAD_CHARS) return false;
    return true;
  });

  return deduplicateNearbyImages([
    ...cleanDom,
    ...nearbyDoc.map(({ url, alt }) => ({ url, alt })),
  ]);
}
