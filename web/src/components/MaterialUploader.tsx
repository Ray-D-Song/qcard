import { SUPPORTED_UPLOAD_EXTENSIONS } from '@qcard/shared'
import { CheckCircle2, FileArchive, Loader2, Upload, XCircle } from 'lucide-react'
import * as React from 'react'
import { Progress } from '@/components/ui/progress'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

interface FileTaskState {
  id: string
  filename: string
  size: number
  status: 'queued' | 'uploading' | 'processing' | 'done' | 'error'
  percent: number
  detail: string
}

interface MaterialUploaderProps {
  projectId: string
  compact?: boolean
  onUploaded: () => Promise<void> | void
  onError?: (msg: string) => void
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function isSupportedFile(filename: string): boolean {
  const lower = filename.toLowerCase()
  return SUPPORTED_UPLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

export function MaterialUploader({ projectId, compact = false, onUploaded, onError }: MaterialUploaderProps) {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const dragDepthRef = React.useRef(0)
  const [isDragging, setIsDragging] = React.useState(false)
  const [tasks, setTasks] = React.useState<FileTaskState[]>([])
  const [running, setRunning] = React.useState(false)

  // Smoothly advance processing percentage while waiting for server-side PDF/DOCX/ZIP parsing
  React.useEffect(() => {
    const hasProcessing = tasks.some((t) => t.status === 'processing')
    if (!hasProcessing) return
    const timer = window.setInterval(() => {
      setTasks((prev) =>
        prev.map((t) =>
          t.status === 'processing' && t.percent < 95
            ? { ...t, percent: Math.min(95, t.percent + 2) }
            : t
        )
      )
    }, 350)
    return () => window.clearInterval(timer)
  }, [tasks])

  const processFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || running) return
    const allFiles = Array.from(fileList)
    if (allFiles.length === 0) return

    const unsupported = allFiles.filter((f) => !isSupportedFile(f.name))
    const validFiles = allFiles.filter((f) => isSupportedFile(f.name))

    if (unsupported.length > 0) {
      onError?.(
        `已忽略不支持的文件：${unsupported.map((f) => f.name).join('、')}（支持 .md / .txt / .docx / .pdf / .zip）`
      )
    } else {
      onError?.('')
    }

    if (validFiles.length === 0) return

    const initialTasks: FileTaskState[] = validFiles.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}`,
      filename: file.name,
      size: file.size,
      status: 'queued',
      percent: 0,
      detail: '等待处理...',
    }))

    setTasks(initialTasks)
    setRunning(true)

    const updateTask = (id: string, patch: Partial<FileTaskState>) => {
      setTasks((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)))
    }

    let anySuccess = false
    for (let i = 0; i < validFiles.length; i++) {
      const file = validFiles[i]!
      const taskId = initialTasks[i]!.id
      const isZip = file.name.toLowerCase().endsWith('.zip')

      updateTask(taskId, {
        status: 'uploading',
        percent: 5,
        detail: `正在上传 0% (0 / ${formatBytes(file.size)})`,
      })

      try {
        const res = await api.uploadDocuments(projectId, [file], (info) => {
          if (info.phase === 'uploading') {
            const barPercent = Math.max(5, Math.round(info.uploadPercent * 0.65))
            updateTask(taskId, {
              status: 'uploading',
              percent: barPercent,
              detail: `正在上传 ${info.uploadPercent}% (${formatBytes(info.loaded)} / ${formatBytes(info.total)})`,
            })
          } else {
            updateTask(taskId, {
              status: 'processing',
              percent: 70,
              detail: isZip
                ? '上传完成，正在解压文档、托管图片并构建知识分块...'
                : '上传完成，正在解析文档内容并构建知识分块...',
            })
          }
        })

        const totalChars = res.documents.reduce((sum, d) => sum + d.charCount, 0)
        const totalChunks = res.documents.reduce((sum, d) => sum + d.chunkCount, 0)
        const assetsSuffix = res.assetsCount ? `，${res.assetsCount} 张配图` : ''

        updateTask(taskId, {
          status: 'done',
          percent: 100,
          detail: `完成：${res.documents.length} 份文档（${totalChars.toLocaleString()} 字，${totalChunks} 个分块${assetsSuffix}）`,
        })
        anySuccess = true
      } catch (err) {
        const message = err instanceof Error ? err.message : '上传或解析失败'
        updateTask(taskId, {
          status: 'error',
          percent: 100,
          detail: message,
        })
        onError?.(message)
      }
    }

    setRunning(false)
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (anySuccess) {
      await onUploaded()
    }
  }

  const totalPercent =
    tasks.length === 0
      ? 0
      : Math.round(tasks.reduce((sum, t) => sum + t.percent, 0) / tasks.length)

  const activeTask =
    tasks.find((t) => t.status === 'uploading' || t.status === 'processing') ?? tasks[tasks.length - 1]

  return (
    <div className="space-y-3">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".md,.markdown,.txt,.docx,.pdf,.zip"
        className="hidden"
        onChange={(e) => void processFiles(e.target.files)}
      />

      <div
        role="button"
        tabIndex={0}
        onClick={() => !running && fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !running) {
            e.preventDefault()
            fileInputRef.current?.click()
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault()
          e.stopPropagation()
          dragDepthRef.current += 1
          setIsDragging(true)
        }}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onDragLeave={(e) => {
          e.preventDefault()
          e.stopPropagation()
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
          if (dragDepthRef.current === 0) {
            setIsDragging(false)
          }
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          dragDepthRef.current = 0
          setIsDragging(false)
          void processFiles(e.dataTransfer.files)
        }}
        className={cn(
          'w-full rounded-xl border-2 border-dashed transition-all text-center select-none',
          compact ? 'p-6' : 'p-8',
          running ? 'cursor-wait opacity-85' : 'cursor-pointer',
          isDragging
            ? 'border-sky-500 bg-sky-50/90 ring-2 ring-sky-400/50 scale-[1.01]'
            : 'border-slate-300 bg-slate-50/70 hover:border-sky-500 hover:bg-sky-50/40'
        )}
      >
        {running ? (
          <Loader2 className="h-8 w-8 mx-auto text-sky-600 mb-2 animate-spin" />
        ) : isDragging ? (
          <FileArchive className="h-8 w-8 mx-auto text-sky-600 mb-2 animate-bounce" />
        ) : (
          <Upload className="h-8 w-8 mx-auto text-sky-600 mb-2" />
        )}

        <div className="font-medium text-sm">
          {running
            ? `正在处理资料（总进度 ${totalPercent}%）...`
            : isDragging
              ? '松开鼠标即可开始上传并解析'
              : '拖拽文件到此处，或点击选择文件（支持多选）'}
        </div>
        <div className="text-xs text-muted-foreground mt-1">
          支持 DOCX / PDF / Markdown / TXT / ZIP（含图包）
        </div>
      </div>

      {tasks.length > 0 && (
        <div className="rounded-xl border bg-card p-4 space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 truncate pr-2">
                {running && activeTask ? activeTask.detail : '处理队列'}
              </span>
              <span className="font-semibold text-sky-700 shrink-0">{totalPercent}%</span>
            </div>
            <Progress
              value={totalPercent}
              indicatorClassName={
                tasks.every((t) => t.status === 'done')
                  ? 'bg-emerald-500'
                  : tasks.some((t) => t.status === 'error')
                    ? 'bg-amber-500'
                    : 'bg-sky-600'
              }
            />
          </div>

          <div className="space-y-2 max-h-48 overflow-y-auto">
            {tasks.map((task) => (
              <div key={task.id} className="text-xs flex items-start justify-between gap-2 pt-1.5 border-t first:border-t-0 first:pt-0">
                <div className="flex items-start gap-2 min-w-0">
                  {task.status === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : task.status === 'error' ? (
                    <XCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                  ) : (
                    <Loader2 className="h-4 w-4 text-sky-600 shrink-0 mt-0.5 animate-spin" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium truncate">{task.filename}</div>
                    <div
                      className={cn(
                        'text-[11px] mt-0.5',
                        task.status === 'error' ? 'text-red-600' : 'text-muted-foreground'
                      )}
                    >
                      {task.detail}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] font-medium text-slate-500 shrink-0">{task.percent}%</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
