import { XMLParser } from 'fast-xml-parser'
import { unzipSync } from 'fflate'
import { extractText, getDocumentProxy } from 'unpdf'
import type { SystemAiConfig } from '../adapters/types.js'

export interface ParsedDocument {
  markdown: string
  chunks: Array<{
    chunkIndex: number
    heading: string
    content: string
    tokenEstimate: number
  }>
}

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.')
  return idx >= 0 ? filename.slice(idx).toLowerCase() : ''
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractTextFromDocxNode(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(extractTextFromDocxNode).join('')
  }
  if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>
    if ('w:t' in record) {
      return extractTextFromDocxNode(record['w:t'])
    }
    if ('w:tab' in record) {
      return '\t'
    }
    if ('w:br' in record) {
      return '\n'
    }
    return Object.entries(record)
      .filter(([key]) => !key.startsWith('@_'))
      .map(([, val]) => extractTextFromDocxNode(val))
      .join('')
  }
  return ''
}

export function parseDocxToMarkdown(bytes: Uint8Array): string {
  const files = unzipSync(bytes)
  const docXmlBytes = files['word/document.xml']
  if (!docXmlBytes) {
    throw new Error('无效的 DOCX 文件：缺少 word/document.xml')
  }

  const xml = new TextDecoder('utf-8').decode(docXmlBytes)
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    preserveOrder: false,
    trimValues: false,
  })

  const parsed = parser.parse(xml) as Record<string, unknown>
  const body = (parsed['w:document'] as Record<string, unknown> | undefined)?.['w:body'] as
    | Record<string, unknown>
    | undefined
  if (!body) return ''

  const rawParagraphs = body['w:p']
  const paragraphs = Array.isArray(rawParagraphs) ? rawParagraphs : rawParagraphs ? [rawParagraphs] : []

  const lines: string[] = []
  for (const p of paragraphs) {
    const pObj = p as Record<string, unknown>
    const pPr = pObj['w:pPr'] as Record<string, unknown> | undefined
    const pStyle = (pPr?.['w:pStyle'] as Record<string, unknown> | undefined)?.['@_w:val']
    const text = extractTextFromDocxNode(pObj['w:r'] ?? pObj).trim()
    if (!text) continue

    if (typeof pStyle === 'string') {
      const headingMatch = pStyle.match(/Heading(\d)|标题\s*(\d)/i)
      const level = headingMatch ? Number(headingMatch[1] ?? headingMatch[2]) : 0
      if (level >= 1 && level <= 6) {
        lines.push(`${'#'.repeat(level)} ${text}`)
        continue
      }
    }
    lines.push(text)
  }

  // Also extract text from tables if present
  const rawTables = body['w:tbl']
  const tables = Array.isArray(rawTables) ? rawTables : rawTables ? [rawTables] : []
  for (const tbl of tables) {
    const tblText = extractTextFromDocxNode(tbl)
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' | ')
    if (tblText) {
      lines.push(tblText)
    }
  }

  return normalizeWhitespace(lines.join('\n\n'))
}

export async function parsePdfToMarkdown(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(bytes)
  const { text } = await extractText(pdf, { mergePages: false })
  if (Array.isArray(text)) {
    const formatted = text
      .map((pageText, index) => {
        const cleaned = normalizeWhitespace(pageText)
        return cleaned ? `## Page ${index + 1}\n\n${cleaned}` : ''
      })
      .filter(Boolean)
      .join('\n\n')
    return normalizeWhitespace(formatted)
  }
  return normalizeWhitespace(String(text ?? ''))
}

async function tryCloudflareToMarkdown(
  filename: string,
  mimeType: string,
  bytes: Uint8Array,
  aiConfig: SystemAiConfig
): Promise<string | null> {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const blob = new Blob([buffer], { type: mimeType || 'application/octet-stream' })

  if (aiConfig.cfAiBinding) {
    try {
      const result = await aiConfig.cfAiBinding.toMarkdown([{ name: filename, blob }])
      const md = result?.[0]?.data
      if (md && md.trim().length > 0) {
        return normalizeWhitespace(md)
      }
    } catch {
      // Fallback to local parser if toMarkdown binding rejects or is unavailable locally
    }
  }

  if (aiConfig.cfAccountId && aiConfig.cfApiToken) {
    try {
      const form = new FormData()
      form.append('file', blob, filename)
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${aiConfig.cfAccountId}/ai/tomarkdown`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${aiConfig.cfApiToken}` },
          body: form,
        }
      )
      if (res.ok) {
        const json = (await res.json()) as {
          result?: Array<{ data?: string }> | { data?: string }
        }
        const md = Array.isArray(json.result) ? json.result[0]?.data : json.result?.data
        if (md && md.trim().length > 0) {
          return normalizeWhitespace(md)
        }
      }
    } catch {
      // Fallback to local parser
    }
  }

  return null
}

export function chunkMarkdown(
  markdown: string,
  maxChars = 1500
): Array<{ chunkIndex: number; heading: string; content: string; tokenEstimate: number }> {
  const normalized = normalizeWhitespace(markdown)
  if (!normalized) return []

  const blocks = normalized.split(/\n{2,}/)
  const chunks: Array<{ chunkIndex: number; heading: string; content: string; tokenEstimate: number }> = []
  let currentHeading = '正文'
  let buffer = ''

  const flush = () => {
    const trimmed = buffer.trim()
    if (!trimmed) return
    chunks.push({
      chunkIndex: chunks.length,
      heading: currentHeading,
      content: trimmed,
      tokenEstimate: Math.ceil(trimmed.length / 2.5),
    })
    buffer = ''
  }

  for (const block of blocks) {
    const headingMatch = block.match(/^#{1,4}\s+(.+)$/m)
    if (headingMatch && block.trim().startsWith('#')) {
      if (buffer.length > maxChars * 0.4) {
        flush()
      }
      currentHeading = headingMatch[1]!.trim().slice(0, 120)
    }

    if (block.length > maxChars) {
      flush()
      for (let i = 0; i < block.length; i += maxChars) {
        const slice = block.slice(i, i + maxChars).trim()
        if (slice) {
          chunks.push({
            chunkIndex: chunks.length,
            heading: currentHeading,
            content: slice,
            tokenEstimate: Math.ceil(slice.length / 2.5),
          })
        }
      }
      continue
    }

    if (buffer.length + block.length + 2 > maxChars) {
      flush()
    }
    buffer = buffer ? `${buffer}\n\n${block}` : block
  }

  flush()
  return chunks
}

export function parseRawMarkdown(rawMarkdown: string): ParsedDocument {
  const markdown = normalizeWhitespace(rawMarkdown)
  if (!markdown) {
    throw new Error('Markdown 内容不能为空')
  }
  return {
    markdown,
    chunks: chunkMarkdown(markdown),
  }
}

export async function parseDocumentToMarkdown(options: {
  filename: string
  mimeType: string
  bytes: Uint8Array
  aiConfig: SystemAiConfig
  transformMarkdown?: (md: string) => string
}): Promise<ParsedDocument> {
  const ext = getExtension(options.filename)
  let markdown = ''

  if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    markdown = normalizeWhitespace(new TextDecoder('utf-8').decode(options.bytes))
  } else if (ext === '.docx') {
    const cfMd = await tryCloudflareToMarkdown(
      options.filename,
      options.mimeType || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      options.bytes,
      options.aiConfig
    )
    markdown = cfMd ?? parseDocxToMarkdown(options.bytes)
  } else if (ext === '.pdf') {
    const cfMd = await tryCloudflareToMarkdown(
      options.filename,
      options.mimeType || 'application/pdf',
      options.bytes,
      options.aiConfig
    )
    markdown = cfMd ?? (await parsePdfToMarkdown(options.bytes))
  } else {
    throw new Error(`不支持的文件格式: ${ext || '未知'}`)
  }

  if (options.transformMarkdown) {
    markdown = options.transformMarkdown(markdown)
  }

  if (!markdown) {
    throw new Error('未能从文档中提取到有效文本内容')
  }

  return {
    markdown,
    chunks: chunkMarkdown(markdown),
  }
}

const ZIP_DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.docx', '.pdf'])
const ZIP_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
}

export interface ExtractedZipBundle {
  documents: Array<{ path: string; filename: string; mimeType: string; bytes: Uint8Array }>
  assets: Array<{ path: string; mimeType: string; bytes: Uint8Array }>
}

function normalizeZipPath(rawPath: string): string | null {
  const clean = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (!clean || clean.endsWith('/')) return null
  if (clean.includes('..')) return null
  const segments = clean.split('/')
  if (segments.some((s) => s === '__MACOSX' || s === '.DS_Store' || s === 'Thumbs.db')) {
    return null
  }
  return clean
}

export function extractZipBundle(zipBytes: Uint8Array): ExtractedZipBundle {
  const entries = unzipSync(zipBytes)
  const keys = Object.keys(entries)
  if (keys.length > 500) {
    throw new Error('压缩包内文件过多（最多支持 500 个条目）')
  }

  let totalBytes = 0
  const maxTotalBytes = 50 * 1024 * 1024
  const docs: ExtractedZipBundle['documents'] = []
  const assets: ExtractedZipBundle['assets'] = []

  for (const rawKey of keys) {
    const path = normalizeZipPath(rawKey)
    if (!path) continue
    const bytes = entries[rawKey]!
    totalBytes += bytes.byteLength
    if (totalBytes > maxTotalBytes) {
      throw new Error('压缩包解压后体积过大（最大 50MB）')
    }
    if (bytes.byteLength === 0) continue

    const ext = getExtension(path)
    const filename = path.split('/').pop() ?? path
    if (ZIP_DOC_EXTS.has(ext)) {
      const mimeType =
        ext === '.pdf'
          ? 'application/pdf'
          : ext === '.docx'
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : ext === '.md' || ext === '.markdown'
              ? 'text/markdown'
              : 'text/plain'
      docs.push({ path, filename, mimeType, bytes })
    } else if (ext in ZIP_IMAGE_MIME) {
      assets.push({ path, mimeType: ZIP_IMAGE_MIME[ext]!, bytes })
    }
  }

  return { documents: docs, assets }
}

function resolveRelativeZipPath(docPath: string, refPath: string): string {
  let decoded = refPath.trim()
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // Keep original if malformed URI component
  }
  const cleanRef = decoded.replace(/\\/g, '/').split('#')[0]!.split('?')[0]!
  const docParts = docPath.replace(/\\/g, '/').split('/')
  docParts.pop()

  for (const part of cleanRef.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      docParts.pop()
    } else {
      docParts.push(part)
    }
  }
  return docParts.join('/')
}

export function rewriteMarkdownImageLinks(
  markdown: string,
  docPathInZip: string,
  assetUrlByPath: Map<string, string>
): string {
  const resolveAssetUrl = (rawRef: string): string | null => {
    const trimmed = rawRef.trim()
    if (/^(https?:|data:|\/api\/)/i.test(trimmed)) return null
    const resolved = resolveRelativeZipPath(docPathInZip, trimmed)
    const direct = assetUrlByPath.get(resolved) ?? assetUrlByPath.get(trimmed.replace(/^\.\//, ''))
    if (direct) return direct

    const basename = resolved.split('/').pop()
    if (!basename) return null
    for (const [assetPath, url] of assetUrlByPath.entries()) {
      if (assetPath === basename || assetPath.endsWith(`/${basename}`)) {
        return url
      }
    }
    return null
  }

  let out = markdown.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (full, alt, ref, title) => {
    const url = resolveAssetUrl(ref)
    if (!url) return full
    return title ? `![${alt}](${url} "${title}")` : `![${alt}](${url})`
  })

  out = out.replace(/<img\s+([^>]*?)src=["']([^"']+)["']([^>]*?)>/gi, (full, before, ref, after) => {
    const url = resolveAssetUrl(ref)
    if (!url) return full
    return `<img ${before}src="${url}"${after}>`
  })

  return out
}
