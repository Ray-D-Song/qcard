import type { AgentStepLog, QuizStatus } from '@qcard/shared'
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  BrainCircuit,
  CheckCircle2,
  Circle,
  Lightbulb,
  Loader2,
  MessageSquare,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react'
import * as React from 'react'
import { DiagnosticCoverageBar } from '@/components/DiagnosticCoverageBar'
import { ImageLightbox, QuestionImageUploader } from '@/components/ImageUploadZone'
import { QuestionFollowUpChat } from '@/components/QuestionFollowUpChat'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/contexts/AuthContext'
import { type MemoryProfileDetail, type QuizQuestionItem, api } from '@/lib/api'
import { getCached, invalidateCached, setCached } from '@/lib/cache'
import { extractImageFilesFromDataTransfer, uploadPreparedImage } from '@/lib/image-upload'
import { useRouter } from '@/lib/router'
import { cn } from '@/lib/utils'

function AgentTimeline({ logs }: { logs: AgentStepLog[] }) {
  return (
    <div className="space-y-3">
      {logs.map((step) => (
        <div
          key={step.step}
          className={cn(
            'rounded-xl border p-3.5 transition-colors bg-card',
            step.status === 'running' && 'border-primary/60 ring-1 ring-primary/20',
            step.status === 'error' && 'border-red-300 bg-red-50/50'
          )}
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 shrink-0">
              {step.status === 'done' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : step.status === 'running' ? (
                <Loader2 className="h-4 w-4 text-primary animate-spin" />
              ) : step.status === 'error' ? (
                <XCircle className="h-4 w-4 text-red-600" />
              ) : (
                <Circle className="h-4 w-4 text-slate-300" />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-sm">{step.title}</span>
                <span className="text-[11px] text-muted-foreground">
                  {step.status === 'done'
                    ? '完成'
                    : step.status === 'running'
                      ? '执行中'
                      : step.status === 'error'
                        ? '失败'
                        : '等待中'}
                </span>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">{step.detail}</p>
              {step.items && step.items.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {step.items.map((item, idx) => (
                    <Badge
                      key={idx}
                      variant="secondary"
                      className="text-[11px] font-normal max-w-full whitespace-normal break-words rounded-lg py-1 leading-snug text-left"
                    >
                      {item}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

interface QuizRunnerCache {
  session: {
    id: string
    mode: string
    status: QuizStatus
    questionCount: number
    score: number | null
    aiFeedback: string
    generationLogs: AgentStepLog[]
    createdAt: string
  }
  questions: QuizQuestionItem[]
  memoryProfile: MemoryProfileDetail | null
}

export function QuizRunnerPage({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const { navigate } = useRouter()
  const { capabilities } = useAuth()
  const supportsVision = capabilities.supportsVision
  const cacheKey = `quiz:${sessionId}`
  const cached = getCached<QuizRunnerCache>(cacheKey)

  const [session, setSession] = React.useState<QuizRunnerCache['session'] | null>(() => cached?.session ?? null)
  const [questions, setQuestions] = React.useState<QuizQuestionItem[]>(() => cached?.questions ?? [])
  const [answers, setAnswers] = React.useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const q of cached?.questions ?? []) {
      if (q.userAnswer) init[q.id] = q.userAnswer
    }
    return init
  })
  const [answerImages, setAnswerImages] = React.useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {}
    for (const q of cached?.questions ?? []) {
      if (q.userImages && q.userImages.length > 0) init[q.id] = q.userImages
    }
    return init
  })
  const [updatedProfile, setUpdatedProfile] = React.useState<MemoryProfileDetail | null>(
    () => cached?.memoryProfile ?? null
  )
  const [loading, setLoading] = React.useState(() => !cached)
  const [submitting, setSubmitting] = React.useState(false)
  const [generatingCards, setGeneratingCards] = React.useState(false)
  const [elapsedSec, setElapsedSec] = React.useState(0)
  const [phaseStartedAt, setPhaseStartedAt] = React.useState<number>(() => Date.now())
  const [activeChatQuestionId, setActiveChatQuestionId] = React.useState<string | null>(null)
  const [renderedChatId, setRenderedChatId] = React.useState<string | null>(null)
  const [chatVisible, setChatVisible] = React.useState(false)
  const [hintModalQuestionId, setHintModalQuestionId] = React.useState<string | null>(null)
  const [previewImageSrc, setPreviewImageSrc] = React.useState<string | null>(null)
  const [draftStatus, setDraftStatus] = React.useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [error, setError] = React.useState('')
  const pendingDraftRef = React.useRef<Map<string, { userAnswer: string; userImages: string[] }>>(new Map())
  const draftTimerRef = React.useRef<number | null>(null)
  const answersRef = React.useRef(answers)
  answersRef.current = answers
  const answerImagesRef = React.useRef(answerImages)
  answerImagesRef.current = answerImages
  const activePasteQuestionIdRef = React.useRef<string | null>(null)
  const initialDeepLinkHandledRef = React.useRef(false)

  React.useEffect(() => {
    if (initialDeepLinkHandledRef.current) return
    if (session?.status !== 'completed' || questions.length === 0) return
    const targetQId = new URLSearchParams(window.location.search).get('questionId')
    if (!targetQId || !questions.some((q) => q.id === targetQId)) return
    initialDeepLinkHandledRef.current = true
    setActiveChatQuestionId(targetQId)
    window.requestAnimationFrame(() => {
      document.getElementById(`quiz-question-${targetQId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [session?.status, questions])

  const flushDraft = React.useCallback(
    async (keepalive = false) => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
      if (pendingDraftRef.current.size === 0) return
      const entries = Array.from(pendingDraftRef.current.entries())
      pendingDraftRef.current.clear()
      if (!keepalive) setDraftStatus('saving')
      try {
        await api.saveQuizDraft(
          sessionId,
          entries.map(([questionId, payload]) => ({
            questionId,
            userAnswer: payload.userAnswer,
            userImages: payload.userImages,
          })),
          keepalive
        )
        if (!keepalive) setDraftStatus('saved')
      } catch {
        for (const [k, v] of entries) {
          if (!pendingDraftRef.current.has(k)) {
            pendingDraftRef.current.set(k, v)
          }
        }
        if (!keepalive) setDraftStatus('error')
      }
    },
    [sessionId]
  )

  React.useEffect(() => {
    const onBeforeUnload = () => {
      void flushDraft(true)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushDraft(true)
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      void flushDraft(true)
    }
  }, [flushDraft])

  React.useEffect(() => {
    if (activeChatQuestionId) {
      setRenderedChatId(activeChatQuestionId)
      let raf2 = 0
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setChatVisible(true))
      })
      return () => {
        window.cancelAnimationFrame(raf1)
        window.cancelAnimationFrame(raf2)
      }
    }
    setChatVisible(false)
    const timer = window.setTimeout(() => setRenderedChatId(null), 300)
    return () => window.clearTimeout(timer)
  }, [activeChatQuestionId])

  const fetchQuiz = React.useCallback(async () => {
    const res = await api.getQuiz(sessionId)
    const mergedQuestions = res.questions.map((q) => {
      const pending = pendingDraftRef.current.get(q.id)
      return pending ? { ...q, userAnswer: pending.userAnswer, userImages: pending.userImages } : q
    })
    setSession(res.session)
    setQuestions(mergedQuestions)
    if (res.memoryProfile) {
      setUpdatedProfile(res.memoryProfile)
    }
    setCached<QuizRunnerCache>(cacheKey, {
      session: res.session,
      questions: mergedQuestions,
      memoryProfile: res.memoryProfile ?? null,
    })
    if (res.session.status === 'completed') {
      invalidateCached(`project:${projectId}`)
      invalidateCached('projects')
    }
    setAnswers((prev) => {
      const next = { ...prev }
      for (const q of mergedQuestions) {
        if (!pendingDraftRef.current.has(q.id) && next[q.id] === undefined && q.userAnswer) {
          next[q.id] = q.userAnswer
        }
      }
      return next
    })
    setAnswerImages((prev) => {
      const next = { ...prev }
      for (const q of mergedQuestions) {
        if (!pendingDraftRef.current.has(q.id) && next[q.id] === undefined && q.userImages?.length) {
          next[q.id] = q.userImages
        }
      }
      return next
    })
    return res
  }, [sessionId, cacheKey, projectId])

  React.useEffect(() => {
    setDraftStatus('idle')
    const existing = getCached<QuizRunnerCache>(cacheKey)
    if (existing) {
      setSession(existing.session)
      setQuestions(existing.questions)
      const init: Record<string, string> = {}
      const initImages: Record<string, string[]> = {}
      for (const q of existing.questions) {
        if (q.userAnswer) init[q.id] = q.userAnswer
        if (q.userImages?.length) initImages[q.id] = q.userImages
      }
      setAnswers(init)
      setAnswerImages(initImages)
      if (existing.memoryProfile) setUpdatedProfile(existing.memoryProfile)
      setLoading(false)
    } else {
      setAnswers({})
      setAnswerImages({})
      setLoading(true)
    }
    fetchQuiz()
      .then((res) => {
        const logs = res.session.generationLogs ?? []
        const firstTs = logs[0]?.updatedAt ? Date.parse(logs[0].updatedAt) : Date.parse(res.session.createdAt)
        setPhaseStartedAt(Number.isFinite(firstTs) ? firstTs : Date.now())
      })
      .catch((err) => setError(err instanceof Error ? err.message : '加载测验失败'))
      .finally(() => setLoading(false))
  }, [cacheKey, fetchQuiz])

  const isBackgroundActive = session?.status === 'generating' || session?.status === 'grading'

  // Poll every 1s while Agent background workflow is generating or grading
  React.useEffect(() => {
    if (!isBackgroundActive) return
    const pollTimer = window.setInterval(() => {
      void fetchQuiz().catch(() => {})
    }, 1000)
    return () => window.clearInterval(pollTimer)
  }, [isBackgroundActive, fetchQuiz])

  // Live elapsed timer while Agent is running
  React.useEffect(() => {
    if (!isBackgroundActive) return
    const updateElapsed = () => {
      setElapsedSec(Math.max(0, Math.round((Date.now() - phaseStartedAt) / 1000)))
    }
    updateElapsed()
    const timer = window.setInterval(updateElapsed, 1000)
    return () => window.clearInterval(timer)
  }, [isBackgroundActive, phaseStartedAt])

  const answeredCount = questions.filter(
    (q) => (answers[q.id] ?? '').trim().length > 0 || (answerImages[q.id]?.length ?? 0) > 0
  ).length

  const queueDraftSync = React.useCallback(
    (questionId: string, userAnswer: string, userImages: string[], immediate = false) => {
      pendingDraftRef.current.set(questionId, { userAnswer, userImages })
      setDraftStatus('saving')
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
      if (immediate) {
        void flushDraft(false)
      } else {
        draftTimerRef.current = window.setTimeout(() => {
          void flushDraft(false)
        }, 300)
      }
    },
    [flushDraft]
  )

  const handleAnswerChange = React.useCallback(
    (questionId: string, value: string) => {
      const currentImages = answerImagesRef.current[questionId] ?? []
      answersRef.current = { ...answersRef.current, [questionId]: value }
      setAnswers((prev) => ({ ...prev, [questionId]: value }))
      setQuestions((prev) => {
        const nextQuestions = prev.map((q) => (q.id === questionId ? { ...q, userAnswer: value } : q))
        if (session) {
          setCached<QuizRunnerCache>(cacheKey, {
            session,
            questions: nextQuestions,
            memoryProfile: updatedProfile,
          })
        }
        return nextQuestions
      })
      queueDraftSync(questionId, value, currentImages)
    },
    [session, cacheKey, updatedProfile, queueDraftSync]
  )

  const handleImagesChange = React.useCallback(
    (questionId: string, nextImages: string[]) => {
      const currentAnswer = answersRef.current[questionId] ?? ''
      answerImagesRef.current = { ...answerImagesRef.current, [questionId]: nextImages }
      setAnswerImages((prev) => ({ ...prev, [questionId]: nextImages }))
      setQuestions((prev) => {
        const nextQuestions = prev.map((q) => (q.id === questionId ? { ...q, userImages: nextImages } : q))
        if (session) {
          setCached<QuizRunnerCache>(cacheKey, {
            session,
            questions: nextQuestions,
            memoryProfile: updatedProfile,
          })
        }
        return nextQuestions
      })
      queueDraftSync(questionId, currentAnswer, nextImages, true)
    },
    [session, cacheKey, updatedProfile, queueDraftSync]
  )

  const handleUploadFilesForQuestion = React.useCallback(
    async (questionId: string, files: File[]) => {
      if (files.length === 0) return
      const existing = answerImagesRef.current[questionId] ?? []
      const remaining = 4 - existing.length
      if (remaining <= 0) {
        setError('单题最多上传 4 张手写图片')
        return
      }
      setError('')
      let current = existing
      try {
        for (const file of files.slice(0, remaining)) {
          const url = await uploadPreparedImage(projectId, file)
          current = Array.from(new Set([...current, url])).slice(0, 4)
          handleImagesChange(questionId, current)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '图片上传失败')
      }
    },
    [projectId, handleImagesChange]
  )

  // Support global Ctrl+V paste onto the active question card during an in-progress quiz
  React.useEffect(() => {
    if (!supportsVision || session?.status !== 'in_progress') return
    const onWindowPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || hintModalQuestionId) return
      const files = extractImageFilesFromDataTransfer(e.clipboardData)
      if (files.length === 0) return
      const targetId =
        activePasteQuestionIdRef.current ||
        questions.find((q) => q.questionType === 'short_answer')?.id ||
        questions[0]?.id
      if (!targetId) return
      e.preventDefault()
      void handleUploadFilesForQuestion(targetId, files)
    }
    document.addEventListener('paste', onWindowPaste)
    return () => document.removeEventListener('paste', onWindowPaste)
  }, [supportsVision, session?.status, hintModalQuestionId, questions, handleUploadFilesForQuestion])

  const handleSubmit = async () => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    pendingDraftRef.current.clear()
    setSubmitting(true)
    setError('')
    try {
      const payload = questions.map((q) => ({
        questionId: q.id,
        userAnswer: answers[q.id] ?? '',
        userImages: answerImages[q.id] ?? [],
        hintViewed: Boolean(q.hintViewed),
      }))
      const res = await api.submitQuiz(sessionId, payload)
      setPhaseStartedAt(Date.now())
      invalidateCached(`project:${projectId}`)
      setSession((prev) => {
        if (!prev) return null
        const nextSession = {
          ...prev,
          status: res.session.status,
          aiFeedback: '',
          generationLogs: res.session.generationLogs,
        }
        setCached<QuizRunnerCache>(cacheKey, {
          session: nextSession,
          questions,
          memoryProfile: updatedProfile,
        })
        return nextSession
      })
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交批改失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleGenerateCards = async () => {
    setGeneratingCards(true)
    try {
      await api.generateCards(projectId, { count: 10, preferWeak: true, cardTypes: ['basic', 'cloze'] })
      invalidateCached(`project:${projectId}`)
      invalidateCached('projects')
      navigate(`/projects/${projectId}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '制卡失败')
    } finally {
      setGeneratingCards(false)
    }
  }

  const handleDeleteQuiz = async (confirmDelete: boolean) => {
    if (confirmDelete && !window.confirm('确定放弃并删除这场测验吗？')) return
    await api.deleteQuiz(sessionId)
    invalidateCached(cacheKey)
    invalidateCached(`project:${projectId}`)
    invalidateCached('projects')
    navigate(`/projects/${projectId}`)
  }

  const handleOpenHint = (q: QuizQuestionItem) => {
    setHintModalQuestionId(q.id)
    if (!q.hintViewed) {
      setQuestions((prev) => {
        const nextQuestions = prev.map((item) => (item.id === q.id ? { ...item, hintViewed: true } : item))
        if (session) {
          setCached<QuizRunnerCache>(cacheKey, {
            session,
            questions: nextQuestions,
            memoryProfile: updatedProfile,
          })
        }
        return nextQuestions
      })
      void api.recordQuestionHint(q.id).catch(() => {})
    }
  }

  if (loading) {
    return (
      <div className="space-y-5 max-w-2xl mx-auto" aria-hidden="true">
        <div className="flex justify-between">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-5 w-24 rounded-full" />
        </div>
        <Skeleton className="h-16 w-full rounded-xl" />
        {[0, 1, 2].map((i) => (
          <Card key={i} className="p-5 space-y-3">
            <Skeleton className="h-5 w-36 rounded-full" />
            <Skeleton className="h-5 w-4/5" />
            <div className="space-y-2 pt-1">
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
            </div>
          </Card>
        ))}
      </div>
    )
  }
  if (!session) return <div className="py-12 text-center text-red-600">{error || '测验不存在'}</div>

  const logs = session.generationLogs ?? []
  const doneSteps = logs.filter((l) => l.status === 'done').length
  const agentProgress = logs.length > 0 ? Math.round((doneSteps / logs.length) * 100) : 15

  if (session.status === 'generating' || session.status === 'grading' || session.status === 'failed') {
    const isFailed = session.status === 'failed'
    const isGrading = session.status === 'grading'
    return (
      <div className="space-y-5 max-w-2xl mx-auto">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => navigate(`/projects/${projectId}`)}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" /> 返回项目
          </button>
          <Badge variant={isFailed ? 'destructive' : 'default'}>
            {isFailed
              ? '出题任务失败'
              : isGrading
                ? `后台批改中 · ${elapsedSec}s`
                : `后台出题中 · ${elapsedSec}s`}
          </Badge>
        </div>

        <Card className={cn(isFailed ? 'border-red-200' : 'border-primary/20 bg-gradient-to-b from-primary/5 to-card')}>
          <CardHeader>
            <div className="flex items-center gap-2.5">
              <div
                className={cn(
                  'h-10 w-10 rounded-xl flex items-center justify-center',
                  isFailed ? 'bg-red-100 text-red-600' : 'bg-primary text-primary-foreground'
                )}
              >
                {isFailed ? <AlertTriangle className="h-5 w-5" /> : <Bot className="h-5 w-5 animate-pulse" />}
              </div>
              <div>
                <CardTitle className="text-lg">
                  {isFailed
                    ? 'AI 出题 Agent 执行中断'
                    : isGrading
                      ? 'AI 批改 Agent 正在评判并更新记忆档案'
                      : 'AI 出题 Agent 正在为你命题'}
                </CardTitle>
                <CardDescription>
                  {isFailed
                    ? session.aiFeedback || '请检查 AI 模型配置后重新发起'
                    : '任务已在服务端持久工作流运行，刷新或离开页面后重新进入仍可恢复进度'}
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-5">
            {!isFailed && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Agent 执行进度</span>
                  <span>
                    {doneSteps} / {logs.length || 4} 阶段
                  </span>
                </div>
                <Progress value={Math.max(12, agentProgress)} />
              </div>
            )}

            <AgentTimeline logs={logs} />

            {isFailed && (
              <div className="flex gap-2">
                <Button onClick={() => navigate(`/projects/${projectId}`)}>返回项目重新出题</Button>
                <Button variant="outline" className="text-red-600" onClick={() => void handleDeleteQuiz(false)}>
                  <Trash2 className="h-4 w-4" /> 删除记录
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  const isCompleted = session.status === 'completed'
  const activeChatIdx = activeChatQuestionId ? questions.findIndex((q) => q.id === activeChatQuestionId) : -1
  const activeChatQuestion = isCompleted && activeChatIdx >= 0 ? questions[activeChatIdx]! : null
  const renderedChatIdx = renderedChatId ? questions.findIndex((q) => q.id === renderedChatId) : -1
  const renderedChatQuestion = isCompleted && renderedChatIdx >= 0 ? questions[renderedChatIdx]! : null
  const hintModalIdx = hintModalQuestionId ? questions.findIndex((q) => q.id === hintModalQuestionId) : -1
  const hintModalQuestion = hintModalIdx >= 0 ? questions[hintModalIdx]! : null

  return (
    <div className="max-w-6xl mx-auto lg:flex lg:items-start lg:justify-center">
      <div className="w-full max-w-2xl min-w-0 mx-auto lg:mx-0 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate(`/projects/${projectId}`)}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" /> 返回项目
        </button>
        <div className="flex items-center gap-2">
          <Badge variant={session.mode === 'diagnostic' ? 'default' : 'secondary'}>
            {session.mode === 'diagnostic'
              ? '摸底建档测验'
              : session.mode === 'weak_focus'
                ? '薄弱项强化'
                : '综合做题模式'}
          </Badge>
          {!isCompleted && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
              onClick={() => void handleDeleteQuiz(true)}
            >
              <Trash2 className="h-3.5 w-3.5" /> 删除测验
            </Button>
          )}
        </div>
      </div>

      {!isCompleted && (
        <Card className="sticky top-14 md:top-3 z-20 bg-card/95 backdrop-blur-md shadow-xs border-border">
          <CardContent className="p-3.5 sm:p-4 space-y-2">
            <div className="flex justify-between items-center text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <span className="font-medium text-foreground">答题进度</span>
                {draftStatus === 'saving' && <span className="text-[11px] text-muted-foreground">同步草稿...</span>}
                {draftStatus === 'saved' && <span className="text-[11px] text-emerald-600">已云端保存</span>}
                {draftStatus === 'error' && <span className="text-[11px] text-destructive">草稿同步失败</span>}
              </div>
              <span className="font-semibold text-primary">
                {answeredCount} / {questions.length} 题
              </span>
            </div>
            <Progress value={(answeredCount / Math.max(1, questions.length)) * 100} />
          </CardContent>
        </Card>
      )}

      {!isCompleted && session.aiFeedback && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 text-sm flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{session.aiFeedback}</span>
        </div>
      )}

      {isCompleted && (
        <Card className="border-primary/20 bg-gradient-to-br from-primary/5 to-card">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BrainCircuit className="h-5 w-5 text-primary" />
                <CardTitle>
                  {updatedProfile ? `记忆档案已更新至 v${updatedProfile.version}` : '测验已完成'}
                </CardTitle>
              </div>
              <div className="text-2xl font-bold text-primary">{Math.round(session.score ?? 0)} 分</div>
            </div>
            <CardDescription className="text-foreground/80 mt-2">{session.aiFeedback}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {updatedProfile && (
              <DiagnosticCoverageBar
                coverage={updatedProfile.diagnosticCoverage ?? 0}
                note={updatedProfile.coverageNote}
                compact
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button disabled={generatingCards} onClick={() => void handleGenerateCards()}>
                <Sparkles className="h-4 w-4" />
                {generatingCards ? 'AI 正在制卡...' : '按最新档案生成 Anki 记忆卡'}
              </Button>
              <Button variant="outline" onClick={() => navigate(`/projects/${projectId}`)}>
                查看完整记忆档案
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="space-y-4">
        {questions.map((q, idx) => {
          const isChatSelected = activeChatQuestion?.id === q.id
          const currentQImages = answerImages[q.id] ?? q.userImages ?? []
          return (
          <Card
            key={q.id}
            id={`quiz-question-${q.id}`}
            onMouseDownCapture={() => {
              activePasteQuestionIdRef.current = q.id
            }}
            onFocusCapture={() => {
              activePasteQuestionIdRef.current = q.id
            }}
            onPaste={(e) => {
              if (!supportsVision || isCompleted) return
              const files = extractImageFilesFromDataTransfer(e.clipboardData)
              if (files.length === 0) return
              e.preventDefault()
              e.stopPropagation()
              void handleUploadFilesForQuestion(q.id, files)
            }}
            className={cn(isChatSelected && 'border-primary ring-2 ring-primary/20')}
          >
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <Badge variant="outline" className="min-w-0 max-w-full truncate">
                  第 {idx + 1} 题 · {q.conceptName}
                </Badge>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!isCompleted && q.hint && (
                    <Button
                      type="button"
                      size="sm"
                      variant={q.hintViewed ? 'secondary' : 'outline'}
                      className="h-7 px-2.5 text-xs gap-1"
                      onClick={() => handleOpenHint(q)}
                    >
                      <Lightbulb className={cn('h-3.5 w-3.5', q.hintViewed ? 'text-amber-500' : 'text-primary')} />
                      {q.hintViewed ? '已查看提示' : '显示提示'}
                    </Button>
                  )}
                  {isCompleted && q.hintViewed && (
                    <Badge variant="warning" className="text-[11px] gap-1">
                      <Lightbulb className="h-3 w-3" /> 曾查看提示
                    </Badge>
                  )}
                  {isCompleted &&
                    (q.isCorrect ? (
                      <Badge variant="success" className="gap-1">
                        <CheckCircle2 className="h-3 w-3" /> 正确
                      </Badge>
                    ) : (
                      <Badge variant="destructive" className="gap-1">
                        <XCircle className="h-3 w-3" /> 需加强
                      </Badge>
                    ))}
                </div>
              </div>
              <CardTitle className="text-base leading-relaxed mt-2 font-medium">
                <RichContent text={q.prompt} />
              </CardTitle>
            </CardHeader>

            <CardContent className="space-y-3">
              {q.questionType === 'short_answer' ? (
                <div className="space-y-2.5">
                  <Textarea
                    disabled={isCompleted}
                    placeholder={
                      supportsVision
                        ? '输入你的理解或关键要点（也可直接 Ctrl+V 粘贴或拖拽上传手写解答图片）...'
                        : '输入你的理解或关键要点...'
                    }
                    value={answers[q.id] ?? ''}
                    onChange={(e) => handleAnswerChange(q.id, e.target.value)}
                  />
                  {!isCompleted && (supportsVision || currentQImages.length > 0) && (
                    <QuestionImageUploader
                      projectId={projectId}
                      images={currentQImages}
                      onChange={(next) => handleImagesChange(q.id, next)}
                    />
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="grid gap-2">
                    {q.options.map((opt) => {
                      const selected = answers[q.id] === opt
                      const isAnswer = isCompleted && q.correctAnswer === opt
                      const isWrongSelected = isCompleted && selected && !q.isCorrect
                      return (
                        <button
                          key={opt}
                          type="button"
                          disabled={isCompleted}
                          onClick={() => handleAnswerChange(q.id, opt)}
                          className={cn(
                            'w-full text-left rounded-xl border px-4 py-3 text-sm transition-all cursor-pointer min-h-[44px]',
                            !isCompleted && selected && 'border-primary bg-primary/8 text-primary font-medium ring-1 ring-primary',
                            !isCompleted && !selected && 'hover:bg-secondary/70',
                            isCompleted && isAnswer && 'border-emerald-500 bg-emerald-50 text-emerald-900 font-medium',
                            isCompleted && isWrongSelected && 'border-red-400 bg-red-50 text-red-900'
                          )}
                        >
                          {opt}
                        </button>
                      )
                    })}
                  </div>
                  {!isCompleted && (supportsVision || currentQImages.length > 0) && (
                    <QuestionImageUploader
                      projectId={projectId}
                      images={currentQImages}
                      onChange={(next) => handleImagesChange(q.id, next)}
                      variant="compact"
                    />
                  )}
                </div>
              )}

              {isCompleted && currentQImages.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-muted-foreground">提交的手写 / 图片作答</div>
                  <div className="flex flex-wrap gap-2">
                    {currentQImages.map((url, imgIdx) => (
                      <button
                        key={url}
                        type="button"
                        onClick={() => setPreviewImageSrc(url)}
                        className="h-20 w-20 rounded-xl border bg-white overflow-hidden cursor-pointer hover:ring-2 hover:ring-primary/40 transition-all"
                        title="点击放大查看"
                      >
                        <img src={url} alt={`手写回答 ${imgIdx + 1}`} className="w-full h-full object-cover" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {isCompleted && (
                <div className="rounded-xl bg-secondary/60 p-3 text-xs space-y-2">
                  <div className="space-y-1">
                    <div>
                      <span className="font-semibold">参考答案：</span>
                      {q.correctAnswer}
                    </div>
                    {q.aiGradingNote && (
                      <div>
                        <span className="font-semibold">AI 批注：</span>
                        {q.aiGradingNote}
                      </div>
                    )}
                    {q.explanation && (
                      <div className="text-muted-foreground">
                        <span className="font-semibold text-foreground">解析：</span>
                        <RichContent text={q.explanation} className="inline" />
                      </div>
                    )}
                  </div>
                  <div className="pt-1 flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant={isChatSelected ? 'default' : q.isCorrect ? 'outline' : 'secondary'}
                      className={cn(
                        'h-8 text-xs gap-1.5',
                        !isChatSelected && !q.isCorrect && 'border border-primary/30 text-primary bg-primary/5 hover:bg-primary/10'
                      )}
                      onClick={() => setActiveChatQuestionId(isChatSelected ? null : q.id)}
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      {isChatSelected
                        ? '收起对话框'
                        : (q.chatMessageCount ?? 0) > 0
                          ? `查看历史对话 (${q.chatMessageCount})`
                          : q.isCorrect
                            ? '追问 AI'
                            : '错题追问 AI'}
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
          )
        })}
      </div>

      {error && <div className="rounded-lg bg-red-50 text-red-700 px-3 py-2 text-sm">{error}</div>}

      {!isCompleted && (
        <Button size="lg" className="w-full" disabled={submitting} onClick={() => void handleSubmit()}>
          {submitting ? '正在保存答卷并启动批改 Agent...' : '提交答卷并生成/修正记忆档案'}
        </Button>
      )}
      </div>

      {renderedChatQuestion && (
        <>
          {/* Desktop Right Docked Chat Panel */}
          <aside
            className={cn(
              'hidden lg:block shrink-0 lg:sticky lg:top-6 lg:h-[calc(100dvh-3.5rem)] rounded-xl overflow-hidden transition-[width,margin,opacity,transform] duration-300 ease-out',
              chatVisible
                ? 'lg:w-[400px] xl:w-[440px] lg:ml-6 opacity-100 translate-x-0 border bg-card shadow-md'
                : 'lg:w-0 lg:ml-0 opacity-0 translate-x-4 border-transparent pointer-events-none'
            )}
          >
            <div className="w-[400px] xl:w-[440px] h-full">
              <QuestionFollowUpChat
                projectId={projectId}
                question={renderedChatQuestion}
                questionIndex={renderedChatIdx + 1}
                onClose={() => setActiveChatQuestionId(null)}
              />
            </div>
          </aside>

          {/* Mobile / Tablet Slide-over Right Drawer */}
          <div
            className={cn(
              'fixed inset-0 z-50 lg:hidden flex justify-end bg-black/45 backdrop-blur-xs transition-opacity duration-300',
              chatVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
            )}
            onClick={() => setActiveChatQuestionId(null)}
          >
            <div
              className={cn(
                'w-full max-w-md h-full bg-card shadow-2xl border-l overflow-hidden transition-transform duration-300 ease-out',
                chatVisible ? 'translate-x-0' : 'translate-x-full'
              )}
              onClick={(e) => e.stopPropagation()}
            >
              <QuestionFollowUpChat
                projectId={projectId}
                question={renderedChatQuestion}
                questionIndex={renderedChatIdx + 1}
                onClose={() => setActiveChatQuestionId(null)}
              />
            </div>
          </div>
        </>
      )}
      <Dialog open={Boolean(hintModalQuestion)} onOpenChange={(open) => !open && setHintModalQuestionId(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Lightbulb className="h-4 w-4 text-amber-500" />
              {hintModalQuestion ? `第 ${hintModalIdx + 1} 题 · 做题提示` : '做题提示'}
            </DialogTitle>
          </DialogHeader>
          {hintModalQuestion && (
            <div className="space-y-4">
              <div className="rounded-xl border bg-secondary/40 p-4 text-sm leading-relaxed">
                <RichContent text={hintModalQuestion.hint || '暂无提示'} />
              </div>
              <p className="text-xs text-muted-foreground">
                系统已记录本次提示查看，AI 评估知识点熟练度时会将其作为独立掌握度的参考依据。
              </p>
              <div className="flex justify-end">
                <Button type="button" onClick={() => setHintModalQuestionId(null)}>
                  继续作答
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <ImageLightbox src={previewImageSrc} onClose={() => setPreviewImageSrc(null)} title="手写作答图片" />
    </div>
  )
}
