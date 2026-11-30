import {
  AssistantRuntimeProvider,
  AuiIf,
  type ChatModelAdapter,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  type ThreadMessageLike,
  useLocalRuntime,
} from '@assistant-ui/react'
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown'
import { Bot, Loader2, RotateCcw, Send, Square, X } from 'lucide-react'
import * as React from 'react'
import remarkGfm from 'remark-gfm'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { type QuizQuestionItem, api } from '@/lib/api'
import { cn } from '@/lib/utils'

interface StoredChatMessage {
  role: 'user' | 'assistant'
  content: string
}

function getStorageKey(questionId: string) {
  return `qcard_qchat_${questionId}`
}

function loadStoredMessages(questionId: string): StoredChatMessage[] {
  try {
    const raw = window.localStorage.getItem(getStorageKey(questionId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is StoredChatMessage =>
        Boolean(item) &&
        typeof item === 'object' &&
        ((item as StoredChatMessage).role === 'user' || (item as StoredChatMessage).role === 'assistant') &&
        typeof (item as StoredChatMessage).content === 'string'
    )
  } catch {
    return []
  }
}

function saveStoredMessages(questionId: string, messages: StoredChatMessage[]) {
  try {
    window.localStorage.setItem(getStorageKey(questionId), JSON.stringify(messages))
  } catch {
    // Ignore storage quota errors
  }
}

function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      smooth={false}
      className="text-sm leading-relaxed space-y-2 [&>p]:my-1 [&>ul]:list-disc [&>ul]:pl-5 [&>ol]:list-decimal [&>ol]:pl-5 [&>pre]:rounded-lg [&>pre]:bg-background [&>pre]:p-2.5 [&>pre]:text-xs [&>pre]:overflow-x-auto [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[12px]"
    />
  )
}

function extractTextContent(parts: readonly { type: string; text?: string }[]): string {
  return parts
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text!)
    .join('\n')
    .trim()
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

function QuestionFollowUpThread({
  question,
  questionIndex,
  onClear,
  onClose,
}: {
  question: QuizQuestionItem
  questionIndex: number
  onClear: () => void
  onClose: () => void
}) {
  const [suggestions, setSuggestions] = React.useState<string[]>(
    () => suggestionsCache.get(question.id) ?? []
  )
  const [loadingSuggestions, setLoadingSuggestions] = React.useState(
    () => !suggestionsCache.has(question.id)
  )

  React.useEffect(() => {
    const cached = suggestionsCache.get(question.id)
    if (cached) {
      setSuggestions(cached)
      setLoadingSuggestions(false)
      return
    }
    const controller = new AbortController()
    setLoadingSuggestions(true)
    api
      .getQuestionSuggestions(question.id, controller.signal)
      .then((res) => {
        const next = res.suggestions.length > 0 ? res.suggestions : getFallbackSuggestions(question)
        suggestionsCache.set(question.id, next)
        setSuggestions(next)
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === 'AbortError') return
        setSuggestions(getFallbackSuggestions(question))
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingSuggestions(false)
        }
      })
    return () => controller.abort()
  }, [question])

  const initialMessages = React.useMemo<ThreadMessageLike[]>(() => {
    return loadStoredMessages(question.id).map((m) => ({
      role: m.role,
      content: [{ type: 'text' as const, text: m.content }],
    }))
  }, [question.id])

  const adapter = React.useMemo<ChatModelAdapter>(
    () => ({
      async run({ messages, abortSignal }) {
        const history: StoredChatMessage[] = messages
          .filter((m): m is typeof m & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({
            role: m.role,
            content: extractTextContent(m.content as readonly { type: string; text?: string }[]),
          }))
          .filter((m) => m.content.length > 0)

        const { reply } = await api.chatQuestionFollowUp(question.id, history, abortSignal)
        saveStoredMessages(question.id, [...history, { role: 'assistant', content: reply }])

        return {
          content: [{ type: 'text', text: reply }],
        }
      },
    }),
    [question.id]
  )

  const runtime = useLocalRuntime(adapter, { initialMessages })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="flex h-full flex-col bg-card text-card-foreground">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="h-8 w-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Bot className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-sm truncate">错题 AI 追问</span>
                <Badge variant={question.isCorrect ? 'success' : 'destructive'} className="text-[10px] px-1.5 py-0">
                  第 {questionIndex} 题
                </Badge>
              </div>
              <div className="text-[11px] text-muted-foreground truncate">{question.conceptName}</div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 text-muted-foreground"
              title="清空此题对话"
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

        {/* Question Context Strip */}
        <div className="px-4 py-2.5 bg-secondary/45 border-b text-xs space-y-1 shrink-0">
          <div className="font-medium text-foreground line-clamp-2">{question.prompt}</div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
            <span>
              你的作答：<strong className={question.isCorrect ? 'text-emerald-700' : 'text-red-600'}>{question.userAnswer || '未作答'}</strong>
            </span>
            <span>
              参考答案：<strong className="text-foreground">{question.correctAnswer}</strong>
            </span>
          </div>
        </div>

        {/* Thread Messages */}
        <ThreadPrimitive.Viewport className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
          <AuiIf condition={(s) => s.thread.isEmpty}>
            <div className="py-2 space-y-2.5">
              {loadingSuggestions ? (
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
            {({ message }) => (
              <MessagePrimitive.Root
                className={cn('flex w-full', message.role === 'user' ? 'justify-end' : 'justify-start')}
              >
                {message.role === 'user' ? (
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary text-primary-foreground px-3.5 py-2 text-sm leading-relaxed shadow-xs">
                    <MessagePrimitive.Parts />
                  </div>
                ) : (
                  <div className="max-w-[92%] rounded-2xl rounded-bl-sm border bg-secondary/50 text-foreground px-3.5 py-2.5 shadow-xs space-y-1.5">
                    <AuiIf condition={(s) => s.message.status?.type === 'running' && s.message.content.length === 0}>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground py-0.5">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                        <span>AI 助教思考中...</span>
                      </div>
                    </AuiIf>
                    <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
                    <MessagePrimitive.Error>
                      <div className="text-xs text-destructive pt-1">
                        请求失败，请检查 AI 配置后重试。
                      </div>
                    </MessagePrimitive.Error>
                  </div>
                )}
              </MessagePrimitive.Root>
            )}
          </ThreadPrimitive.Messages>
        </ThreadPrimitive.Viewport>

        {/* Composer */}
        <div className="p-3 border-t bg-card shrink-0">
          <ComposerPrimitive.Root className="flex items-end gap-2 rounded-xl border border-input bg-background px-3 py-2 focus-within:ring-2 focus-within:ring-ring">
            <ComposerPrimitive.Input
              placeholder="针对这道题继续提问...（Enter 发送）"
              rows={1}
              className="flex-1 max-h-28 resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground py-1"
            />
            <AuiIf condition={(s) => !s.thread.isRunning}>
              <ComposerPrimitive.Send
                aria-label="发送"
                className="h-8 w-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center shrink-0 hover:bg-primary/90 disabled:opacity-40 cursor-pointer transition-colors"
              >
                <Send className="h-3.5 w-3.5" />
              </ComposerPrimitive.Send>
            </AuiIf>
            <AuiIf condition={(s) => s.thread.isRunning}>
              <ComposerPrimitive.Cancel
                aria-label="停止"
                className="h-8 w-8 rounded-lg bg-destructive text-white flex items-center justify-center shrink-0 hover:bg-destructive/90 cursor-pointer transition-colors"
              >
                <Square className="h-3 w-3 fill-current" />
              </ComposerPrimitive.Cancel>
            </AuiIf>
          </ComposerPrimitive.Root>
        </div>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  )
}

export function QuestionFollowUpChat({
  question,
  questionIndex,
  onClose,
}: {
  question: QuizQuestionItem
  questionIndex: number
  onClose: () => void
}) {
  const [resetNonce, setResetNonce] = React.useState(0)

  const handleClear = React.useCallback(() => {
    try {
      window.localStorage.removeItem(getStorageKey(question.id))
    } catch {
      // Ignore storage errors
    }
    setResetNonce((n) => n + 1)
  }, [question.id])

  return (
    <QuestionFollowUpThread
      key={`${question.id}-${resetNonce}`}
      question={question}
      questionIndex={questionIndex}
      onClear={handleClear}
      onClose={onClose}
    />
  )
}
