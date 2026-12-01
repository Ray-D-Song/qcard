import { ImagePlus, Loader2, X, ZoomIn } from 'lucide-react'
import * as React from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { extractImageFilesFromDataTransfer, uploadPreparedImage } from '@/lib/image-upload'
import { cn } from '@/lib/utils'

interface ImageLightboxProps {
  src: string | null
  onClose: () => void
  title?: string
}

export function ImageLightbox({ src, onClose, title = '图片预览' }: ImageLightboxProps) {
  return (
    <Dialog open={Boolean(src)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl p-4 sm:p-5">
        <DialogHeader>
          <DialogTitle className="text-sm font-medium">{title}</DialogTitle>
        </DialogHeader>
        {src && (
          <div className="rounded-xl border bg-slate-50/80 p-2 flex items-center justify-center max-h-[75dvh] overflow-auto">
            <img src={src} alt={title} className="max-w-full max-h-[70dvh] object-contain rounded-lg" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

interface QuestionImageUploaderProps {
  projectId: string
  images: string[]
  onChange: (nextImages: string[]) => void
  variant?: 'default' | 'compact'
  maxImages?: number
}

export function QuestionImageUploader({
  projectId,
  images,
  onChange,
  variant = 'default',
  maxImages = 4,
}: QuestionImageUploaderProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const dragDepthRef = React.useRef(0)
  const imagesRef = React.useRef(images)
  imagesRef.current = images

  const [isDragging, setIsDragging] = React.useState(false)
  const [uploadingCount, setUploadingCount] = React.useState(0)
  const [error, setError] = React.useState('')
  const [previewSrc, setPreviewSrc] = React.useState<string | null>(null)

  const handleFiles = React.useCallback(
    async (files: File[]) => {
      if (files.length === 0) return
      const remaining = maxImages - imagesRef.current.length
      if (remaining <= 0) {
        setError(`单题最多上传 ${maxImages} 张图片`)
        return
      }
      const batch = files.slice(0, remaining)
      setError('')
      setUploadingCount((n) => n + batch.length)
      try {
        for (const file of batch) {
          const url = await uploadPreparedImage(projectId, file)
          const next = Array.from(new Set([...imagesRef.current, url])).slice(0, maxImages)
          imagesRef.current = next
          onChange(next)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '图片上传失败')
      } finally {
        setUploadingCount((n) => Math.max(0, n - batch.length))
      }
    },
    [projectId, maxImages, onChange]
  )

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setIsDragging(false)
    const files = extractImageFilesFromDataTransfer(e.dataTransfer)
    if (files.length > 0) {
      void handleFiles(files)
    }
  }

  const handlePaste = (e: React.ClipboardEvent) => {
    const files = extractImageFilesFromDataTransfer(e.clipboardData)
    if (files.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    void handleFiles(files)
  }

  return (
    <div
      className="space-y-2"
      onPaste={handlePaste}
      onDragEnter={(e) => {
        e.preventDefault()
        dragDepthRef.current += 1
        setIsDragging(true)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        e.preventDefault()
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setIsDragging(false)
      }}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        className="hidden"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? [])
          if (picked.length > 0) void handleFiles(picked)
          e.target.value = ''
        }}
      />

      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((url, idx) => (
            <div
              key={url}
              className="group relative h-20 w-20 rounded-xl border bg-white overflow-hidden shrink-0 shadow-2xs"
            >
              <button
                type="button"
                onClick={() => setPreviewSrc(url)}
                className="w-full h-full cursor-pointer block"
                title="点击放大查看"
              >
                <img src={url} alt={`手写作答图 ${idx + 1}`} className="w-full h-full object-cover" />
                <span className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                  <ZoomIn className="h-4 w-4 text-white" />
                </span>
              </button>
              <button
                type="button"
                aria-label="删除图片"
                onClick={() => onChange(images.filter((item) => item !== url))}
                className="absolute top-1 right-1 h-5 w-5 rounded-full bg-black/65 text-white flex items-center justify-center hover:bg-destructive transition-colors cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {images.length < maxImages && (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className={cn(
            'w-full rounded-xl border border-dashed text-left transition-colors cursor-pointer flex items-center gap-2',
            variant === 'compact' ? 'px-3 py-2 text-xs' : 'px-3.5 py-2.5 text-xs',
            isDragging
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border/80 bg-secondary/25 text-muted-foreground hover:border-primary/50 hover:text-foreground hover:bg-secondary/45'
          )}
        >
          {uploadingCount > 0 ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          ) : (
            <ImagePlus className="h-3.5 w-3.5 shrink-0 text-primary" />
          )}
          <span className="truncate">
            {uploadingCount > 0
              ? `正在上传手写图片（${uploadingCount}）...`
              : isDragging
                ? '松开鼠标即可添加手写图片'
                : variant === 'compact'
                  ? '附手写演算图（点击上传、拖拽或 Ctrl+V 粘贴）'
                  : '上传手写解答图片（点击选择、拖拽至此，或在本题 Ctrl+V 粘贴）'}
          </span>
        </button>
      )}

      {error && <div className="text-xs text-destructive">{error}</div>}
      <ImageLightbox src={previewSrc} onClose={() => setPreviewSrc(null)} title="手写作答图片预览" />
    </div>
  )
}
