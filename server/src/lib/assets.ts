import { and, eq } from 'drizzle-orm'
import type { QCardDb, StorageAdapter } from '../adapters/types.js'
import { projectAssets } from '../db/schema.js'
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

export function normalizeProjectImageUrls(projectId: string, urls?: string[], maxCount = 6): string[] {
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
