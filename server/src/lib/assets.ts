import { and, eq } from 'drizzle-orm'
import type { QCardDb, StorageAdapter } from '../adapters/types.js'
import { chatAssets, projectAssets } from '../db/schema.js'
import { newId, nowIso } from './crypto.js'

export const MAX_IMAGE_ASSET_BYTES = 8 * 1024 * 1024 // 8 MB
export const MAX_INLINE_ASSET_BYTES = 1_200_000 // ~1.2 MB D1 fallback cap when R2 is unbound

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
])

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function normalizeProjectImageUrls(projectId: string, urls?: string[], maxCount = 10): string[] {
  if (!Array.isArray(urls)) return []
  const prefix = `/api/projects/${projectId}/assets/`
  return Array.from(
    new Set(urls.filter((u): u is string => typeof u === 'string' && u.startsWith(prefix)))
  ).slice(0, maxCount)
}

export function inferImageMimeType(filename: string, rawMimeType?: string): string | null {
  const mime = (rawMimeType || '').toLowerCase().trim()
  if (ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
    return mime === 'image/jpg' ? 'image/jpeg' : mime
  }
  const lower = filename.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return null
}

/** Saves an uploaded user image into project asset storage (with D1 base64 fallback when needed). */
export async function saveProjectImageAsset(options: {
  db: QCardDb
  storage: StorageAdapter
  userId: string
  projectId: string
  filename: string
  mimeType: string
  bytes: Uint8Array
}): Promise<{ id: string; url: string; mimeType: string; byteSize: number }> {
  const assetId = newId()
  const safeName = (options.filename.split(/[/\\]/).pop() || 'handwriting.png').replace(/[^a-zA-Z0-9._-]/g, '_')
  const storageKey = `${options.userId}/${options.projectId}/assets/${assetId}-${safeName}`

  if (options.storage.isPersistent === false && options.bytes.byteLength > MAX_INLINE_ASSET_BYTES) {
    throw new Error('当前环境未绑定对象存储，单张图片请控制在 1.2 MB 以内')
  }

  await options.storage.put(storageKey, options.bytes, options.mimeType)
  const dataBase64 =
    options.storage.isPersistent === false && options.bytes.byteLength <= MAX_INLINE_ASSET_BYTES
      ? bytesToBase64(options.bytes)
      : null

  await options.db.insert(projectAssets).values({
    id: assetId,
    projectId: options.projectId,
    userId: options.userId,
    documentId: null,
    assetPath: `user-uploads/${safeName}`,
    mimeType: options.mimeType,
    byteSize: options.bytes.byteLength,
    storageKey,
    dataBase64,
    createdAt: nowIso(),
  })

  return {
    id: assetId,
    url: `/api/projects/${options.projectId}/assets/${assetId}`,
    mimeType: options.mimeType,
    byteSize: options.bytes.byteLength,
  }
}

/** Resolves tenant-owned project asset URLs into base64 data URIs suitable for vision LLMs. */
export async function resolveProjectImagesToDataUris(options: {
  db: QCardDb
  storage: StorageAdapter
  userId: string
  projectId: string
  imageUrls: string[]
}): Promise<Array<{ url: string; dataUri: string; mimeType: string }>> {
  const prefix = `/api/projects/${options.projectId}/assets/`
  const results: Array<{ url: string; dataUri: string; mimeType: string }> = []

  for (const url of options.imageUrls) {
    if (typeof url !== 'string' || !url.startsWith(prefix)) continue
    const assetId = url.slice(prefix.length).split('?')[0]?.trim()
    if (!assetId) continue

    const [asset] = await options.db
      .select()
      .from(projectAssets)
      .where(
        and(
          eq(projectAssets.id, assetId),
          eq(projectAssets.projectId, options.projectId),
          eq(projectAssets.userId, options.userId)
        )
      )
      .limit(1)

    if (!asset) continue

    let base64 = asset.dataBase64 ?? ''
    if (!base64) {
      const bytes = await options.storage.get(asset.storageKey)
      if (!bytes) continue
      base64 = bytesToBase64(bytes)
    }

    results.push({
      url,
      mimeType: asset.mimeType,
      dataUri: `data:${asset.mimeType};base64,${base64}`,
    })
  }

  return results
}

export function normalizeChatImageUrls(urls?: string[], maxCount = 10): string[] {
  if (!Array.isArray(urls)) return []
  return Array.from(
    new Set(
      urls.filter(
        (u): u is string =>
          typeof u === 'string' &&
          (u.startsWith('/api/chat/assets/') || /^\/api\/projects\/[^/]+\/assets\/[^/]+/.test(u))
      )
    )
  ).slice(0, maxCount)
}

/** Saves a user-uploaded image for standalone global/project Chat threads. */
export async function saveChatImageAsset(options: {
  db: QCardDb
  storage: StorageAdapter
  userId: string
  filename: string
  mimeType: string
  bytes: Uint8Array
}): Promise<{ id: string; url: string; mimeType: string; byteSize: number }> {
  const assetId = newId()
  const safeName = (options.filename.split(/[/\\]/).pop() || 'chat-image.png').replace(/[^a-zA-Z0-9._-]/g, '_')
  const storageKey = `${options.userId}/chat/assets/${assetId}-${safeName}`

  if (options.storage.isPersistent === false && options.bytes.byteLength > MAX_INLINE_ASSET_BYTES) {
    throw new Error('当前环境未绑定对象存储，单张图片请控制在 1.2 MB 以内')
  }

  await options.storage.put(storageKey, options.bytes, options.mimeType)
  const dataBase64 =
    options.storage.isPersistent === false && options.bytes.byteLength <= MAX_INLINE_ASSET_BYTES
      ? bytesToBase64(options.bytes)
      : null

  await options.db.insert(chatAssets).values({
    id: assetId,
    userId: options.userId,
    mimeType: options.mimeType,
    byteSize: options.bytes.byteLength,
    storageKey,
    dataBase64,
    createdAt: nowIso(),
  })

  return {
    id: assetId,
    url: `/api/chat/assets/${assetId}`,
    mimeType: options.mimeType,
    byteSize: options.bytes.byteLength,
  }
}

/** Resolves tenant-owned chat asset or project asset URLs (and optionally base64 data URIs). */
export async function resolveChatImagesToDataUris(options: {
  db: QCardDb
  storage: StorageAdapter
  userId: string
  imageUrls: string[]
  includeDataUri?: boolean
}): Promise<Array<{ url: string; dataUri: string; mimeType: string }>> {
  const includeDataUri = options.includeDataUri ?? true
  const results: Array<{ url: string; dataUri: string; mimeType: string }> = []

  for (const url of options.imageUrls) {
    if (typeof url !== 'string') continue
    if (url.startsWith('/api/chat/assets/')) {
      const assetId = url.slice('/api/chat/assets/'.length).split('?')[0]?.trim()
      if (!assetId) continue
      const [asset] = await options.db
        .select()
        .from(chatAssets)
        .where(and(eq(chatAssets.id, assetId), eq(chatAssets.userId, options.userId)))
        .limit(1)
      if (!asset) continue
      if (!includeDataUri) {
        results.push({ url, mimeType: asset.mimeType, dataUri: '' })
        continue
      }
      let base64 = asset.dataBase64 ?? ''
      if (!base64) {
        const bytes = await options.storage.get(asset.storageKey)
        if (!bytes) continue
        base64 = bytesToBase64(bytes)
      }
      results.push({
        url,
        mimeType: asset.mimeType,
        dataUri: `data:${asset.mimeType};base64,${base64}`,
      })
      continue
    }

    const match = /^\/api\/projects\/([^/]+)\/assets\/([^?]+)/.exec(url)
    if (match?.[1] && match[2]) {
      if (!includeDataUri) {
        const [asset] = await options.db
          .select({ mimeType: projectAssets.mimeType })
          .from(projectAssets)
          .where(
            and(
              eq(projectAssets.id, match[2]),
              eq(projectAssets.projectId, match[1]),
              eq(projectAssets.userId, options.userId)
            )
          )
          .limit(1)
        if (asset) {
          results.push({ url, mimeType: asset.mimeType, dataUri: '' })
        }
        continue
      }
      const resolved = await resolveProjectImagesToDataUris({
        db: options.db,
        storage: options.storage,
        userId: options.userId,
        projectId: match[1],
        imageUrls: [url],
      })
      results.push(...resolved)
    }
  }

  return results
}

function extFromMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase()
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg'
  if (lower.includes('webp')) return 'webp'
  if (lower.includes('gif')) return 'gif'
  if (lower.includes('svg')) return 'svg'
  return 'png'
}

async function ensureTransferredProjectAsset(options: {
  db: QCardDb
  storage: StorageAdapter
  userId: string
  targetProjectId: string
  dedupPath: string
  storageSuffix: string
  source: { mimeType: string; storageKey: string; dataBase64: string | null }
}): Promise<string | null> {
  const [existingCopy] = await options.db
    .select({ id: projectAssets.id })
    .from(projectAssets)
    .where(
      and(
        eq(projectAssets.projectId, options.targetProjectId),
        eq(projectAssets.userId, options.userId),
        eq(projectAssets.assetPath, options.dedupPath)
      )
    )
    .limit(1)
  if (existingCopy) {
    return `/api/projects/${options.targetProjectId}/assets/${existingCopy.id}`
  }

  let bytes = await options.storage.get(options.source.storageKey)
  if (!bytes && options.source.dataBase64) bytes = base64ToBytes(options.source.dataBase64)
  if (!bytes) return null

  const newAssetId = newId()
  const storageKey = `${options.userId}/${options.targetProjectId}/assets/${newAssetId}-${options.storageSuffix}`
  await options.storage.put(storageKey, bytes, options.source.mimeType)
  const dataBase64 =
    options.storage.isPersistent === false && bytes.byteLength <= MAX_INLINE_ASSET_BYTES
      ? bytesToBase64(bytes)
      : null

  await options.db.insert(projectAssets).values({
    id: newAssetId,
    projectId: options.targetProjectId,
    userId: options.userId,
    documentId: null,
    assetPath: options.dedupPath,
    mimeType: options.source.mimeType,
    byteSize: bytes.byteLength,
    storageKey,
    dataBase64,
    createdAt: nowIso(),
  })
  return `/api/projects/${options.targetProjectId}/assets/${newAssetId}`
}

/**
 * Ensures a tenant-owned chat asset or project asset is stored inside `targetProjectId`'s
 * `project_assets` so cards & `.apkg` exports always have canonical project-scoped asset URLs.
 */
export async function copyUserImageAssetToProject(options: {
  db: QCardDb
  storage: StorageAdapter
  userId: string
  targetProjectId: string
  sourceUrl: string
}): Promise<string | null> {
  const trimmed = options.sourceUrl.trim()
  const projectMatch = /^\/api\/projects\/([^/]+)\/assets\/([^?#\s)]+)/.exec(trimmed)
  if (projectMatch?.[1] && projectMatch[2]) {
    const [, sourceProjectId, sourceAssetId] = projectMatch
    const [asset] = await options.db
      .select()
      .from(projectAssets)
      .where(
        and(
          eq(projectAssets.id, sourceAssetId),
          eq(projectAssets.projectId, sourceProjectId),
          eq(projectAssets.userId, options.userId)
        )
      )
      .limit(1)
    if (!asset) return null
    if (sourceProjectId === options.targetProjectId) {
      return `/api/projects/${options.targetProjectId}/assets/${asset.id}`
    }

    const ext = asset.assetPath.split('.').pop()?.toLowerCase() || extFromMimeType(asset.mimeType)
    return ensureTransferredProjectAsset({
      db: options.db,
      storage: options.storage,
      userId: options.userId,
      targetProjectId: options.targetProjectId,
      dedupPath: `transferred-assets/${asset.id}.${ext}`,
      storageSuffix: `${asset.id}.${ext}`,
      source: asset,
    })
  }

  if (trimmed.startsWith('/api/chat/assets/')) {
    const chatAssetId = trimmed
      .slice('/api/chat/assets/'.length)
      .split(/[?#\s)]/)[0]
      ?.trim()
    if (!chatAssetId) return null

    const [asset] = await options.db
      .select()
      .from(chatAssets)
      .where(and(eq(chatAssets.id, chatAssetId), eq(chatAssets.userId, options.userId)))
      .limit(1)
    if (!asset) return null

    const ext = extFromMimeType(asset.mimeType)
    return ensureTransferredProjectAsset({
      db: options.db,
      storage: options.storage,
      userId: options.userId,
      targetProjectId: options.targetProjectId,
      dedupPath: `chat-assets/${asset.id}.${ext}`,
      storageSuffix: `chat.${ext}`,
      source: asset,
    })
  }

  return null
}

/**
 * Rewrites `qcard-img://N` references and any `/api/chat/assets/...` or cross-project
 * `/api/projects/.../assets/...` URLs in card markdown into canonical project asset URLs.
 */
export async function materializeCardAssetReferences(options: {
  db: QCardDb
  storage: StorageAdapter
  userId: string
  targetProjectId: string
  content: string
  refToSourceUrl?: Map<string, string>
  transferredCache?: Map<string, string>
}): Promise<string> {
  const cache = options.transferredCache ?? new Map<string, string>()

  const resolveOrCopy = async (sourceUrl: string): Promise<string | null> => {
    const key = `${options.targetProjectId}::${sourceUrl}`
    if (cache.has(key)) return cache.get(key)!
    const copied = await copyUserImageAssetToProject({
      db: options.db,
      storage: options.storage,
      userId: options.userId,
      targetProjectId: options.targetProjectId,
      sourceUrl,
    })
    if (copied) cache.set(key, copied)
    return copied
  }

  let output = options.content

  // 1. Replace `![alt](qcard-img://N)` and bare `qcard-img://N`
  const refMatches = Array.from(output.matchAll(/qcard-img:\/\/\d+/g))
  for (const m of refMatches) {
    const ref = m[0]
    const mappedSource = options.refToSourceUrl?.get(ref)
    const resolvedUrl = mappedSource ? await resolveOrCopy(mappedSource) : null
    if (resolvedUrl) {
      output = output.split(ref).join(resolvedUrl)
    } else {
      // Strip broken/unknown placeholder markdown images rather than persisting dead links
      const escapedRef = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      output = output.replace(new RegExp(`!\\[[^\\]]*\\]\\(${escapedRef}\\)`, 'g'), '')
      output = output.split(ref).join('')
    }
  }

  // 2. Replace any direct `/api/chat/assets/...` or cross-project `/api/projects/.../assets/...` URLs
  const assetMatches = Array.from(
    output.matchAll(/(\/api\/(?:chat\/assets\/[a-zA-Z0-9-]+|projects\/[^/\s)"']+\/assets\/[a-zA-Z0-9-]+))/g)
  )
  for (const m of assetMatches) {
    const rawUrl = m[1]!
    const targetPrefix = `/api/projects/${options.targetProjectId}/assets/`
    if (rawUrl.startsWith(targetPrefix)) continue
    const resolvedUrl = await resolveOrCopy(rawUrl)
    if (resolvedUrl) {
      output = output.split(rawUrl).join(resolvedUrl)
    }
  }

  return output.trim()
}
