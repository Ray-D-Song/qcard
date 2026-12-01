import { api } from '@/lib/api'

const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024 // 15 MB
const MAX_PASSTHROUGH_BYTES = 700 * 1024 // ~700 KB
const MAX_IMAGE_DIMENSION = 1600
const IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|gif)$/i

export function isSupportedImageFile(file: File): boolean {
  if (file.type && file.type.toLowerCase().startsWith('image/')) {
    return /^image\/(png|jpe?g|webp|gif)$/i.test(file.type)
  }
  return IMAGE_EXTENSION_RE.test(file.name || '')
}

/** Extracts image files from a clipboard paste or drag-and-drop DataTransfer object. */
export function extractImageFilesFromDataTransfer(dt: DataTransfer | null | undefined): File[] {
  if (!dt) return []
  const collected: File[] = []
  const seen = new Set<string>()

  const pushUnique = (f: File | null) => {
    if (!f || !isSupportedImageFile(f)) return
    const key = `${f.name}:${f.size}:${f.type}`
    if (seen.has(key)) return
    seen.add(key)
    collected.push(f)
  }

  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') {
        pushUnique(item.getAsFile())
      }
    }
  }
  if (collected.length === 0 && dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      pushUnique(file)
    }
  }

  return collected
}

/** Resizes/compresses large mobile/handwriting images so they stay fast and within D1/Worker limits. */
export async function compressImageForUpload(file: File): Promise<File> {
  if (file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error(`图片「${file.name || 'clipboard'}」超过 15 MB 上限`)
  }
  if (file.type === 'image/gif' || file.size <= MAX_PASSTHROUGH_BYTES) {
    return file
  }
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return file
  }

  try {
    const bitmap = await createImageBitmap(file)
    const longest = Math.max(bitmap.width, bitmap.height)
    const scale = longest > MAX_IMAGE_DIMENSION ? MAX_IMAGE_DIMENSION / longest : 1
    const targetW = Math.max(1, Math.round(bitmap.width * scale))
    const targetH = Math.max(1, Math.round(bitmap.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return file
    }
    // White background prevents transparent PNGs turning black in JPEG
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, targetW, targetH)
    ctx.drawImage(bitmap, 0, 0, targetW, targetH)
    bitmap.close()

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86))
    if (!blob) return file
    if (blob.size >= file.size && scale === 1) return file

    const baseName = (file.name || 'handwriting').replace(/\.[^.]+$/, '')
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' })
  } catch {
    return file
  }
}

export async function uploadPreparedImage(projectId: string, rawFile: File): Promise<string> {
  if (!isSupportedImageFile(rawFile)) {
    throw new Error('仅支持上传 PNG、JPEG、WebP 或 GIF 图片')
  }
  const prepared = await compressImageForUpload(rawFile)
  const res = await api.uploadImageAsset(projectId, prepared)
  return res.asset.url
}
