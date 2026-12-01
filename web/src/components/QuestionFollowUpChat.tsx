import {
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  type ImageMessagePart,
  MessagePrimitive,
  type ReasoningMessagePartProps,
  ThreadPrimitive,
  type ThreadMessageLike,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
} from '@assistant-ui/react'
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown'
import { Brain, Check, ChevronDown, Copy, ImagePlus, Loader2, RefreshCw, RotateCcw, Send, Sparkles, X } from 'lucide-react'
import * as React from 'react'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { ImageLightbox } from '@/components/ImageUploadZone'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/contexts/AuthContext'
import { type FlashcardItem, type QuestionChatMessageItem, type QuizQuestionItem, api } from '@/lib/api'
import { getCached, invalidateCached, setCached } from '@/lib/cache'
import { extractImageFilesFromDataTransfer, uploadPreparedImage } from '@/lib/image-upload'
import { handleMathAwareCopy, preprocessMathDelimiters } from '@/lib/markdown-math'
import { cn } from '@/lib/utils'

interface LegacyStoredMessage {
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  images?: string[]
}

interface PendingChatImage {
  id: string
  previewUrl: string
  uploadedUrl?: string
  uploading: boolean
  error?: string
}

function loadLegacyMessages(legacyStorageKey?: string): QuestionChatMessageItem[] {
  if (!legacyStorageKey) return []
  try {
    const raw = window.localStorage.getItem(legacyStorageKey)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const now = new Date().toISOString()
    return parsed
      .filter(
        (item): item is LegacyStoredMessage =>
          Boolean(item) &&
          typeof item === 'object' &&
          ((item as LegacyStoredMessage).role === 'user' || (item as LegacyStoredMessage).role === 'assistant') &&
          typeof (item as LegacyStoredMessage).content === 'string'
      )
      .map((item, idx) => ({
        id: `legacy-${idx}`,
        role: item.role,
        status: 'completed' as const,
        content: item.content,
        reasoning: item.reasoning,
        images: item.images,
        createdAt: now,
        updatedAt: now,
      }))
  } catch {
    return []
  }
}

const REMARK_PLUGINS = [remarkGfm, remarkMath]
const REHYPE_PLUGINS: NonNullable<React.ComponentProps<typeof MarkdownTextPrimitive>['rehypePlugins']> = [
  [rehypeKatex, { throwOnError: false, strict: false }],
]

function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      preprocess={preprocessMathDelimiters}
      smooth={false}
      className="min-w-0 text-sm leading-relaxed space-y-2 [&>p]:my-1 [&>ul]:list-disc [&>ul]:pl-5 [&>ol]:list-decimal [&>ol]:pl-5 [&>pre]:rounded-lg [&>pre]:bg-background [&>pre]:p-2.5 [&>pre]:text-xs [&>pre]:overflow-x-auto [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[12px]"
    />
  )
}

function CopyMarkdownButton({ content }: { content: string }) {
  const [copied, setCopied] = React.useState(false)
  const timerRef = React.useRef<number | null>(null)

  React.useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    []
  )

  const handleCopy = async () => {
    if (!content.trim()) return
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Ignore clipboard permission errors
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title="复制 Markdown 原文（无多余换行）"
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground hover:bg-background/80 transition-colors cursor-pointer"
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-600" />
          <span className="text-emerald-600">已复制</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          <span>复制</span>
        </>
      )}
    </button>
  )
}

function ReasoningBlock({ text, status }: ReasoningMessagePartProps) {
  const [expanded, setExpanded] = React.useState(false)
  if (!text?.trim()) return null
  const isStreaming = status?.type === 'running'

  return (
    <div className="mb-1.5 rounded-lg border border-border/70 bg-background/70">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
      >
        <span className="flex items-center gap-1.5">
          <Brain className={cn('h-3 w-3 text-primary/80 shrink-0', isStreaming && 'animate-pulse')} />
          <span>{isStreaming ? '思考过程中（点击展开）' : '思考过程'}</span>
          <span className="text-[10px] font-normal text-muted-foreground/80">
            ({text.trim().length} 字)
          </span>
        </span>
        <ChevronDown
          className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-200', expanded && 'rotate-180')}
        />
      </button>
      {expanded && (
        <div className="px-2.5 pb-2 pt-0.5 text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap border-t border-border/50 max-h-60 overflow-y-auto">
          {text.trim()}
        </div>
      )}
    </div>
  )
}

function extractAppendParts(parts: readonly { type: string; text?: string; image?: string }[]): {
  content: string
  images: string[]
} {
  const content = parts
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text!)
    .join('\n')
    .trim()
  const images = parts
    .filter((p) => p.type === 'image' && typeof p.image === 'string')
    .map((p) => p.image!)
  return { content, images }
}

const suggestionsCache = new Map<string, string[]>()

function getFallbackSuggestions(question: QuizQuestionItem): string[] {
  return question.isCorrect
    ? [
        '这道题容易混淆的变式考法有哪些？',
        '结合原资料再帮我深入梳理一下这个概念',
      ]
    : [
        '为什么我选的答案不对？错在哪里？',
        '用一个最直观的例子帮我搞懂这道题',
        '总结这类题下次快速判断的规律',
      ]
}

function convertToThreadMessage(m: QuestionChatMessageItem): ThreadMessageLike {
  if (m.role === 'user') {
    const parts: Array<{ type: 'text'; text: string } | { type: 'image'; image: string }> = []
    if (m.content) parts.push({ type: 'text', text: m.content })
    for (const url of m.images ?? []) {
      parts.push({ type: 'image', image: url })
    }
    return {
      id: m.id,
      role: 'user',
      content: parts.length > 0 ? parts : [{ type: 'text', text: '' }],
    }
  }

  if (m.status === 'generating') {
    const parts: Array<{ type: 'reasoning'; text: string } | { type: 'text'; text: string }> = []
    if (m.reasoning) parts.push({ type: 'reasoning', text: m.reasoning })
    if (m.content) parts.push({ type: 'text', text: m.content })
    return {
      id: m.id,
      role: 'assistant',
      content: parts,
      status: { type: 'running' },
    }
  }

  if (m.status === 'failed') {
    return {
      id: m.id,
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      status: { type: 'incomplete', reason: 'error', error: m.errorMessage || '请求失败' },
    }
  }

  const parts: Array<{ type: 'reasoning'; text: string } | { type: 'text'; text: string }> = []
  if (m.reasoning) parts.push({ type: 'reasoning', text: m.reasoning })
  parts.push({ type: 'text', text: m.content })
  return {
    id: m.id,
    role: 'assistant',
    content: parts,
    status: { type: 'complete', reason: 'stop' },
  }
}

interface FollowUpChatAdapter {
  subjectId: string
  projectId: string
  cacheKey: string
  legacyStorageKey?: string
  conceptName: string
  badgeLabel: string
  badgeVariant: 'success' | 'destructive' | 'secondary' | 'outline'
  clearTitle: string
  placeholderWithVision: string
  placeholderNoVision: string
  renderContextStrip: (openLightbox: (src: string) => void) => React.ReactNode
  getFallbackSuggestions: () => string[]
  fetchSuggestions: (signal?: AbortSignal) => Promise<{ suggestions: string[] }>
  fetchMessages: (signal?: AbortSignal) => Promise<{ messages: QuestionChatMessageItem[] }>
  sendChat: (
    messages: Array<{ role: 'user' | 'assistant'; content: string; images?: string[] }>
  ) => Promise<{ userMessage: QuestionChatMessageItem; assistantMessage: QuestionChatMessageItem }>
  retryMessage: (messageId: string) => Promise<{ message: QuestionChatMessageItem }>
  clearMessages: () => Promise<unknown>
  onMessageSent?: () => void
  onCleared?: () => void
}

function FollowUpChatBody({
  adapter,
  supportsVision,
  suggestions,
  loadingSuggestions,
  chatMessages,
  loadingHistory,
  elapsedSec,
  onRetryMessage,
  onClear,
  onClose,
}: {
  adapter: FollowUpChatAdapter
  supportsVision: boolean
  suggestions: string[]
  loadingSuggestions: boolean
  chatMessages: QuestionChatMessageItem[]
  loadingHistory: boolean
  elapsedSec: number
  onRetryMessage: (messageId: string) => void
  onClear: () => void
  onClose: () => void
}) {
  const aui = useAui()
  const composerText = useAuiState((s) => s.composer.text)
  const isRunning = useAuiState((s) => s.thread.isRunning)

  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const dragDepthRef = React.useRef(0)
  const pendingImagesRef = React.useRef<PendingChatImage[]>([])
  const [pendingImages, setPendingImages] = React.useState<PendingChatImage[]>([])
  pendingImagesRef.current = pendingImages

  const [isDragging, setIsDragging] = React.useState(false)
  const [uploadError, setUploadError] = React.useState('')
  const [lightboxSrc, setLightboxSrc] = React.useState<string | null>(null)

  const messagesById = React.useMemo(() => {
    const map = new Map<string, QuestionChatMessageItem>()
    for (const m of chatMessages) map.set(m.id, m)
    return map
  }, [chatMessages])

  React.useEffect(() => {
    return () => {
      for (const item of pendingImagesRef.current) {
        if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl)
      }
    }
  }, [])

  const handleImageFiles = React.useCallback(
    async (files: File[]) => {
      if (!supportsVision || files.length === 0) return
      const remaining = 4 - pendingImagesRef.current.length
      if (remaining <= 0) {
        setUploadError('单条消息最多附加 4 张图片')
        return
      }
      setUploadError('')
      const batch = files.slice(0, remaining)
      const created: PendingChatImage[] = batch.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        previewUrl: URL.createObjectURL(file),
        uploading: true,
      }))
      setPendingImages((prev) => [...prev, ...created])

      await Promise.all(
        batch.map(async (file, i) => {
          const itemId = created[i]!.id
          try {
            const url = await uploadPreparedImage(adapter.projectId, file)
            setPendingImages((prev) =>
              prev.map((img) => (img.id === itemId ? { ...img, uploadedUrl: url, uploading: false } : img))
            )
          } catch (err) {
            const message = err instanceof Error ? err.message : '图片上传失败'
            setUploadError(message)
            setPendingImages((prev) =>
              prev.map((img) => (img.id === itemId ? { ...img, uploading: false, error: message } : img))
            )
          }
        })
      )
    },
    [adapter.projectId, supportsVision]
  )

  const removePendingImage = React.useCallback((id: string) => {
    setPendingImages((prev) => {
      const target = prev.find((i) => i.id === id)
      if (target?.previewUrl.startsWith('blob:')) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((i) => i.id !== id)
    })
  }, [])

  const readyImageUrls = pendingImages.filter((i) => i.uploadedUrl && !i.uploading).map((i) => i.uploadedUrl!)
  const hasUploading = pendingImages.some((i) => i.uploading)
  const canSend = !isRunning && !hasUploading && (composerText.trim().length > 0 || readyImageUrls.length > 0)

  const handleSend = React.useCallback(() => {
    if (!canSend) return
    const text = aui.composer().getState().text.trim()
    const imgs = pendingImagesRef.current.filter((i) => i.uploadedUrl && !i.uploading).map((i) => i.uploadedUrl!)
    if (!text && imgs.length === 0) return

    const contentParts: Array<{ type: 'text'; text: string } | { type: 'image'; image: string }> = []
    if (text) contentParts.push({ type: 'text', text })
    for (const url of imgs) {
      contentParts.push({ type: 'image', image: url })
    }

    aui.composer().setText('')
    for (const item of pendingImagesRef.current) {
      if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl)
    }
    setPendingImages([])
    setUploadError('')
    aui.thread().append({ role: 'user', content: contentParts })
  }, [aui, canSend])

  const handlePasteImages = React.useCallback(
    (e: React.ClipboardEvent) => {
      if (!supportsVision) return
      const files = extractImageFilesFromDataTransfer(e.clipboardData)
      if (files.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      void handleImageFiles(files)
    },
    [supportsVision, handleImageFiles]
  )

  const UserImagePart = React.useCallback(
    (part: ImageMessagePart) => (
      <button
        type="button"
        onClick={() => setLightboxSrc(part.image)}
        className="block my-1.5 rounded-lg overflow-hidden border border-white/25 bg-white/95 cursor-pointer hover:opacity-95 transition-opacity"
        title="点击放大查看"
      >
        <img src={part.image} alt="追问图片" className="max-h-48 max-w-full object-contain" />
      </button>
    ),
    []
  )

  return (
    <ThreadPrimitive.Root
      onPaste={handlePasteImages}
      onDragEnter={(e) => {
        if (!supportsVision) return
        e.preventDefault()
        dragDepthRef.current += 1
        setIsDragging(true)
      }}
      onDragOver={(e) => {
        if (!supportsVision) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        if (!supportsVision) return
        e.preventDefault()
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setIsDragging(false)
      }}
      onDrop={(e) => {
        if (!supportsVision) return
        e.preventDefault()
        e.stopPropagation()
        dragDepthRef.current = 0
        setIsDragging(false)
        const files = extractImageFilesFromDataTransfer(e.dataTransfer)
        if (files.length > 0) void handleImageFiles(files)
      }}
      className="relative flex h-full flex-col bg-card text-card-foreground"
    >
      {supportsVision && isDragging && (
        <div className="absolute inset-0 z-30 bg-primary/10 backdrop-blur-[2px] border-2 border-dashed border-primary rounded-xl flex flex-col items-center justify-center gap-2 pointer-events-none">
          <ImagePlus className="h-8 w-8 text-primary" />
          <span className="text-sm font-medium text-primary">松开即可上传图片到追问对话</span>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Badge variant={adapter.badgeVariant} className="text-[11px]">
            {adapter.badgeLabel}
          </Badge>
          <span className="font-medium text-sm text-foreground truncate">{adapter.conceptName}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-muted-foreground"
            title={adapter.clearTitle}
            onClick={onClear}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-muted-foreground"
            title="关闭对话框"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Subject Context Strip */}
      {adapter.renderContextStrip((src) => setLightboxSrc(src))}

      {/* Thread Messages */}
      <ThreadPrimitive.Viewport className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        <AuiIf condition={(s) => s.thread.isEmpty}>
          <div className="py-2 space-y-2.5">
            {loadingSuggestions || loadingHistory ? (
              <div className="space-y-2.5" aria-hidden="true">
                <div className="h-3.5 w-14 rounded bg-muted animate-pulse" />
                <div className="flex flex-col gap-1.5">
                  {['w-4/5', 'w-3/4', 'w-2/3'].map((barWidth, i) => (
                    <div
                      key={i}
                      className="h-9 rounded-lg border border-border/60 bg-muted/40 px-3 flex items-center animate-pulse"
                    >
                      <div className={cn('h-3 rounded bg-muted-foreground/15', barWidth)} />
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div className="text-[11px] font-medium text-muted-foreground">快速提问</div>
                <div className="flex flex-col gap-1.5">
                  {suggestions.map((prompt) => (
                    <ThreadPrimitive.Suggestion
                      key={prompt}
                      prompt={prompt}
                      send
                      className="text-left text-xs px-3 py-2 rounded-lg border bg-background hover:bg-primary/5 hover:border-primary/40 transition-colors cursor-pointer"
                    >
                      {prompt}
                    </ThreadPrimitive.Suggestion>
                  ))}
                </div>
              </>
            )}
          </div>
        </AuiIf>

        <ThreadPrimitive.Messages>
          {({ message }) => {
            const rawMsg = messagesById.get(message.id)
            return (
              <MessagePrimitive.Root
                className={cn('flex w-full', message.role === 'user' ? 'justify-end' : 'justify-start')}
              >
                {message.role === 'user' ? (
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary text-primary-foreground px-3.5 py-2 text-sm leading-relaxed shadow-xs space-y-1">
                    <MessagePrimitive.Parts components={{ Image: UserImagePart }} />
                  </div>
                ) : (
                  <div
                    onCopy={handleMathAwareCopy}
                    className="min-w-0 max-w-[92%] rounded-2xl rounded-bl-sm border bg-secondary/50 text-foreground px-3.5 py-2.5 shadow-xs space-y-1.5"
                  >
                    {rawMsg?.status === 'generating' && (
                      <div className="space-y-1 py-0.5">
                        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
                          <span>
                            {rawMsg.content?.trim()
                              ? `AI 助教正在输出回复... · ${elapsedSec}s`
                              : rawMsg.reasoning?.trim()
                                ? `AI 助教正在深度思考... · ${elapsedSec}s`
                                : `AI 助教正在后台深度思考... · ${elapsedSec}s`}
                          </span>
                        </div>
                        {!rawMsg.reasoning?.trim() && !rawMsg.content?.trim() && (
                          <p className="text-[11px] text-muted-foreground">
                            已提交持久工作流执行，刷新或收起对话框后可恢复结果
                          </p>
                        )}
                      </div>
                    )}
                    {rawMsg?.status === 'failed' ? (
                      <div className="space-y-2 py-0.5">
                        <div className="text-xs text-destructive leading-relaxed break-words">
                          {rawMsg.errorMessage || '请求失败，请检查 AI 配置后重试。'}
                        </div>
                        {!rawMsg.id.startsWith('temp-') && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-xs gap-1"
                            onClick={() => onRetryMessage(rawMsg.id)}
                          >
                            <RefreshCw className="h-3 w-3" /> 重新生成
                          </Button>
                        )}
                      </div>
                    ) : (
                      <>
                        <MessagePrimitive.Parts
                          components={{ Text: MarkdownText, Image: UserImagePart, Reasoning: ReasoningBlock }}
                        />
                        {rawMsg?.status === 'completed' && rawMsg.content.trim() && (
                          <div className="flex justify-end pt-0.5">
                            <CopyMarkdownButton content={rawMsg.content} />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </MessagePrimitive.Root>
            )
          }}
        </ThreadPrimitive.Messages>
      </ThreadPrimitive.Viewport>

      {/* Composer */}
      <div className="p-3 border-t bg-card shrink-0 space-y-2">
        {uploadError && <div className="text-xs text-destructive px-1">{uploadError}</div>}

        <ComposerPrimitive.Root className="rounded-xl border border-input bg-background px-3 py-2 focus-within:ring-2 focus-within:ring-ring space-y-2">
          {pendingImages.length > 0 && (
            <div className="flex flex-wrap gap-2 pb-1 border-b border-border/60">
              {pendingImages.map((img) => (
                <div
                  key={img.id}
                  className={cn(
                    'relative h-14 w-14 rounded-lg border overflow-hidden bg-white shrink-0',
                    img.error && 'border-destructive'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setLightboxSrc(img.uploadedUrl || img.previewUrl)}
                    className="w-full h-full block cursor-pointer"
                  >
                    <img src={img.previewUrl} alt="待发送图片" className="w-full h-full object-cover" />
                  </button>
                  {img.uploading && (
                    <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                      <Loader2 className="h-4 w-4 text-white animate-spin" />
                    </div>
                  )}
                  <button
                    type="button"
                    aria-label="移除图片"
                    onClick={() => removePendingImage(img.id)}
                    className="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-destructive cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2">
            {supportsVision && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? [])
                    if (picked.length > 0) void handleImageFiles(picked)
                    e.target.value = ''
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="上传图片（也支持 Ctrl+V 粘贴或拖拽）"
                  aria-label="上传图片"
                  className="h-8 w-8 rounded-lg text-muted-foreground hover:text-primary hover:bg-secondary flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                >
                  <ImagePlus className="h-4 w-4" />
                </button>
              </>
            )}

            <ComposerPrimitive.Input
              submitMode="none"
              onPaste={handlePasteImages}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  handleSend()
                }
              }}
              placeholder={
                supportsVision ? adapter.placeholderWithVision : adapter.placeholderNoVision
              }
              rows={1}
              className="flex-1 max-h-28 resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground py-1"
            />

            <button
              type="button"
              aria-label="发送"
              disabled={!canSend}
              onClick={handleSend}
              className="h-8 w-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center shrink-0 hover:bg-primary/90 disabled:opacity-40 cursor-pointer transition-colors"
            >
              {isRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            </button>
          </div>
        </ComposerPrimitive.Root>
      </div>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} title="对话图片预览" />
    </ThreadPrimitive.Root>
  )
}

function FollowUpChatThread({
  adapter,
  onClose,
}: {
  adapter: FollowUpChatAdapter
  onClose: () => void
}) {
  const { capabilities } = useAuth()
  const supportsVision = capabilities.supportsVision
  const initialCached = getCached<QuestionChatMessageItem[]>(adapter.cacheKey)

  const [chatMessages, setChatMessages] = React.useState<QuestionChatMessageItem[]>(
    () => initialCached ?? loadLegacyMessages(adapter.legacyStorageKey)
  )
  const chatMessagesRef = React.useRef(chatMessages)
  chatMessagesRef.current = chatMessages

  const [loadingHistory, setLoadingHistory] = React.useState(() => initialCached === undefined)
  const [elapsedSec, setElapsedSec] = React.useState(0)

  const [suggestions, setSuggestions] = React.useState<string[]>(
    () => suggestionsCache.get(adapter.cacheKey) ?? []
  )
  const [loadingSuggestions, setLoadingSuggestions] = React.useState(
    () => !suggestionsCache.has(adapter.cacheKey)
  )

  const adapterRef = React.useRef(adapter)
  adapterRef.current = adapter

  const refreshMessages = React.useCallback(
    async (signal?: AbortSignal) => {
      const res = await adapterRef.current.fetchMessages(signal)
      if (res.messages.length > 0) {
        setChatMessages(res.messages)
        setCached(adapter.cacheKey, res.messages)
        if (adapter.legacyStorageKey) {
          try {
            window.localStorage.removeItem(adapter.legacyStorageKey)
          } catch {
            // Ignore storage errors
          }
        }
      } else {
        const legacy = loadLegacyMessages(adapter.legacyStorageKey)
        if (legacy.length > 0) {
          setChatMessages(legacy)
        } else {
          setChatMessages([])
          setCached(adapter.cacheKey, [])
        }
      }
      return res.messages
    },
    [adapter.cacheKey, adapter.legacyStorageKey]
  )

  React.useEffect(() => {
    const controller = new AbortController()
    refreshMessages(controller.signal)
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoadingHistory(false)
      })
    return () => controller.abort()
  }, [refreshMessages])

  React.useEffect(() => {
    const cached = suggestionsCache.get(adapter.cacheKey)
    if (cached) {
      setSuggestions(cached)
      setLoadingSuggestions(false)
      return
    }
    const controller = new AbortController()
    setLoadingSuggestions(true)
    adapterRef.current
      .fetchSuggestions(controller.signal)
      .then((res) => {
        const next =
          res.suggestions.length > 0 ? res.suggestions : adapterRef.current.getFallbackSuggestions()
        suggestionsCache.set(adapter.cacheKey, next)
        setSuggestions(next)
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === 'AbortError') return
        setSuggestions(adapterRef.current.getFallbackSuggestions())
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingSuggestions(false)
        }
      })
    return () => controller.abort()
  }, [adapter.cacheKey])

  const generatingMsg = chatMessages.find((m) => m.status === 'generating')
  const isGenerating = Boolean(generatingMsg)

  // Poll every 1s while background ChatWorkflow is executing
  React.useEffect(() => {
    if (!isGenerating) return
    const timer = window.setInterval(() => {
      void refreshMessages().catch(() => {})
    }, 1000)
    return () => window.clearInterval(timer)
  }, [isGenerating, refreshMessages])

  React.useEffect(() => {
    if (!generatingMsg) {
      setElapsedSec(0)
      return
    }
    const startMs = Date.parse(generatingMsg.createdAt) || Date.now()
    const update = () => setElapsedSec(Math.max(0, Math.round((Date.now() - startMs) / 1000)))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [generatingMsg])

  const handleNewMessage = React.useCallback(
    async (appendMessage: { content: readonly { type: string; text?: string; image?: string }[] }) => {
      const { content, images } = extractAppendParts(appendMessage.content)
      if (!content && images.length === 0) return

      const now = new Date().toISOString()
      const tempUserId = `temp-user-${Date.now()}`
      const tempAssistantId = `temp-assistant-${Date.now()}`

      const completedHistory = chatMessagesRef.current
        .filter((m) => m.status === 'completed' && (m.content.trim().length > 0 || (m.images?.length ?? 0) > 0))
        .map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.images && m.images.length > 0 ? { images: m.images } : {}),
        }))

      const newTurn = {
        role: 'user' as const,
        content,
        ...(images.length > 0 ? { images } : {}),
      }

      const optimisticUser: QuestionChatMessageItem = {
        id: tempUserId,
        role: 'user',
        status: 'completed',
        content,
        images,
        createdAt: now,
        updatedAt: now,
      }
      const optimisticAssistant: QuestionChatMessageItem = {
        id: tempAssistantId,
        role: 'assistant',
        status: 'generating',
        content: '',
        createdAt: now,
        updatedAt: now,
      }

      setChatMessages((prev) => [...prev, optimisticUser, optimisticAssistant])

      try {
        const res = await adapterRef.current.sendChat([...completedHistory, newTurn])
        setChatMessages((prev) => {
          const filtered = prev.filter((m) => m.id !== tempUserId && m.id !== tempAssistantId)
          const next = [...filtered, res.userMessage, res.assistantMessage]
          setCached(adapter.cacheKey, next)
          return next
        })
        adapterRef.current.onMessageSent?.()
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '发送失败，请重试'
        setChatMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId ? { ...m, status: 'failed', errorMessage: errMsg } : m
          )
        )
      }
    },
    [adapter.cacheKey]
  )

  const handleRetryMessage = React.useCallback(
    async (messageId: string) => {
      setChatMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? { ...m, status: 'generating', content: '', reasoning: '', errorMessage: '' }
            : m
        )
      )
      try {
        const res = await adapterRef.current.retryMessage(messageId)
        setChatMessages((prev) => {
          const next = prev.map((m) => (m.id === messageId ? res.message : m))
          setCached(adapter.cacheKey, next)
          return next
        })
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '重试失败'
        setChatMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, status: 'failed', errorMessage: errMsg } : m))
        )
      }
    },
    [adapter.cacheKey]
  )

  const handleClear = React.useCallback(async () => {
    setChatMessages([])
    invalidateCached(adapter.cacheKey)
    if (adapter.legacyStorageKey) {
      try {
        window.localStorage.removeItem(adapter.legacyStorageKey)
      } catch {
        // Ignore storage errors
      }
    }
    await adapterRef.current.clearMessages().catch(() => {})
    adapterRef.current.onCleared?.()
  }, [adapter.cacheKey, adapter.legacyStorageKey])

  const runtime = useExternalStoreRuntime({
    messages: chatMessages,
    isRunning: isGenerating,
    convertMessage: convertToThreadMessage,
    onNew: handleNewMessage,
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <FollowUpChatBody
        adapter={adapter}
        supportsVision={supportsVision}
        suggestions={suggestions}
        loadingSuggestions={loadingSuggestions}
        chatMessages={chatMessages}
        loadingHistory={loadingHistory}
        elapsedSec={elapsedSec}
        onRetryMessage={(id) => void handleRetryMessage(id)}
        onClear={() => void handleClear()}
        onClose={onClose}
      />
    </AssistantRuntimeProvider>
  )
}

export function QuestionFollowUpChat({
  projectId,
  question,
  questionIndex,
  onClose,
}: {
  projectId: string
  question: QuizQuestionItem
  questionIndex: number
  onClose: () => void
}) {
  const adapter: FollowUpChatAdapter = {
    subjectId: question.id,
    projectId,
    cacheKey: `qchat:${question.id}`,
    legacyStorageKey: `qcard_qchat_${question.id}`,
    conceptName: question.conceptName,
    badgeLabel: `第 ${questionIndex} 题`,
    badgeVariant: question.isCorrect ? 'success' : 'destructive',
    clearTitle: '清空此题对话',
    placeholderWithVision: '继续提问，或 Ctrl+V / 拖拽图片...（Enter 发送）',
    placeholderNoVision: '针对这道题继续提问...（Enter 发送）',
    renderContextStrip: (openLightbox) => (
      <div className="px-4 py-2.5 bg-secondary/45 border-b text-xs space-y-1.5 shrink-0">
        <div className="font-medium text-foreground line-clamp-2">
          <RichContent text={question.prompt} inline />
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
          <span>
            你的作答：
            <strong className={question.isCorrect ? 'text-emerald-700' : 'text-red-600'}>
              {question.userAnswer || (question.userImages?.length ? '（见手写图片）' : '未作答')}
            </strong>
          </span>
          <span>
            参考答案：
            <strong className="text-foreground">
              <RichContent text={question.correctAnswer ?? ''} inline />
            </strong>
          </span>
        </div>
        {question.userImages && question.userImages.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {question.userImages.map((url, idx) => (
              <button
                key={url}
                type="button"
                onClick={() => openLightbox(url)}
                className="h-11 w-11 rounded-md border bg-white overflow-hidden cursor-pointer hover:ring-2 hover:ring-primary/40"
                title={`作答图片 ${idx + 1}`}
              >
                <img src={url} alt={`作答图片 ${idx + 1}`} className="w-full h-full object-cover" />
              </button>
            ))}
          </div>
        )}
      </div>
    ),
    getFallbackSuggestions: () => getFallbackSuggestions(question),
    fetchSuggestions: (signal) => api.getQuestionSuggestions(question.id, signal),
    fetchMessages: (signal) => api.getQuestionMessages(question.id, signal),
    sendChat: (messages) => api.chatQuestionFollowUp(question.id, messages),
    retryMessage: (messageId) => api.retryQuestionChatMessage(question.id, messageId),
    clearMessages: () => api.clearQuestionMessages(question.id),
  }

  return <FollowUpChatThread key={question.id} adapter={adapter} onClose={onClose} />
}

export function CardFollowUpChat({
  card,
  flipped,
  onClose,
  onMessageCountChange,
}: {
  card: FlashcardItem
  flipped: boolean
  onClose: () => void
  onMessageCountChange?: (cardId: string, delta: 'inc' | 'clear') => void
}) {
  const adapter: FollowUpChatAdapter = {
    subjectId: card.id,
    projectId: card.projectId,
    cacheKey: `cchat:${card.id}`,
    conceptName: card.conceptName,
    badgeLabel: card.cardType === 'cloze' ? 'Cloze' : 'Anki 问答',
    badgeVariant: 'secondary',
    clearTitle: '清空此卡拓展对话',
    placeholderWithVision: '对这张卡追问原理、对比或粘贴手写图...（Enter 发送）',
    placeholderNoVision: '对这张卡追问底层原理或举一反三...（Enter 发送）',
    renderContextStrip: () => (
      <div className="px-4 py-2.5 bg-secondary/45 border-b text-xs space-y-1.5 shrink-0">
        <div className="font-medium text-foreground line-clamp-2">
          <RichContent
            text={card.front}
            clozeMode={card.cardType === 'cloze' ? (flipped ? 'revealed' : 'hidden') : 'none'}
            inline
          />
        </div>
        {flipped ? (
          <div className="text-[11px] text-muted-foreground line-clamp-2">
            <span className="font-medium text-foreground">参考背面：</span>
            <RichContent text={card.back} inline />
          </div>
        ) : (
          <div className="text-[11px] text-muted-foreground flex items-center gap-1">
            <Sparkles className="h-3 w-3 text-primary/70 shrink-0" />
            <span>尚未翻面：可先向助教索要记忆提示，翻面后可继续深挖原理</span>
          </div>
        )}
      </div>
    ),
    getFallbackSuggestions: () => [
      `${card.conceptName}为什么是这个结论？`,
      '有哪些容易混淆的变式或陷阱？',
      '用一个直白具体的例子帮我记牢',
    ],
    fetchSuggestions: (signal) => api.getCardSuggestions(card.id, signal),
    fetchMessages: (signal) => api.getCardMessages(card.id, signal),
    sendChat: (messages) => api.chatCardFollowUp(card.id, messages),
    retryMessage: (messageId) => api.retryCardChatMessage(card.id, messageId),
    clearMessages: () => api.clearCardMessages(card.id),
    onMessageSent: () => onMessageCountChange?.(card.id, 'inc'),
    onCleared: () => onMessageCountChange?.(card.id, 'clear'),
  }

  return <FollowUpChatThread key={card.id} adapter={adapter} onClose={onClose} />
}
