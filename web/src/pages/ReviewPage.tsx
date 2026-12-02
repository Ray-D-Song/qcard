import type { CardAnswerEvaluationResult, ReviewRating } from '@qcard/shared'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Eye,
  History,
  Layers,
  Loader2,
  MessageSquare,
  Play,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react'
import * as React from 'react'
import { AnkiReviewHistory } from '@/components/AnkiReviewHistory'
import { QuestionImageUploader } from '@/components/ImageUploadZone'
import { CardFollowUpChat } from '@/components/QuestionFollowUpChat'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/contexts/AuthContext'
import { type FlashcardItem, type ProjectSummary, api } from '@/lib/api'
import { getCached, invalidateCached, setCached } from '@/lib/cache'
import { extractImageFilesFromDataTransfer, uploadPreparedImage } from '@/lib/image-upload'
import { useRouter } from '@/lib/router'
import { cn } from '@/lib/utils'

type ReviewMode = 'recite' | 'ai_eval'

const REVIEW_MODE_STORAGE_KEY = 'qcard_review_mode'
const REVIEW_CHAT_OPEN_KEY = 'qcard_review_chat_open'

function loadSavedReviewMode(): ReviewMode {
  try {
    return window.localStorage.getItem(REVIEW_MODE_STORAGE_KEY) === 'ai_eval' ? 'ai_eval' : 'recite'
  } catch {
    return 'recite'
  }
}

function loadSavedDesktopChatOpen(): boolean {
  try {
    return window.localStorage.getItem(REVIEW_CHAT_OPEN_KEY) !== 'false'
  } catch {
    return true
  }
}

export function ReviewPage({ onDueCountChange }: { onDueCountChange?: () => void }) {
  const { search, navigate } = useRouter()
  const { capabilities } = useAuth()
  const supportsVision = capabilities.supportsVision
  const searchParams = new URLSearchParams(search)
  const projectId = searchParams.get('projectId')
  const rawScope = searchParams.get('scope')
  const isHub = !projectId && rawScope !== 'mixed'
  const fetchAllInScope = rawScope === 'all'
  const cacheKey = `review:${projectId ?? 'all'}:${fetchAllInScope ? 'all' : 'due'}`
  const cachedQueue = getCached<FlashcardItem[]>(cacheKey)
  const cachedProjects = getCached<ProjectSummary[]>('projects')

  const [view, setView] = React.useState<'review' | 'history'>('review')
  const [historyRefreshTick, setHistoryRefreshTick] = React.useState(0)
  const [projects, setProjects] = React.useState<ProjectSummary[]>(() => cachedProjects ?? [])
  const [projectsLoading, setProjectsLoading] = React.useState(() => cachedProjects === undefined)
  const [mode, setMode] = React.useState<ReviewMode>(loadSavedReviewMode)
  const [desktopChatOpen, setDesktopChatOpen] = React.useState<boolean>(loadSavedDesktopChatOpen)
  const [mobileChatOpen, setMobileChatOpen] = React.useState(false)
  const [queue, setQueue] = React.useState<FlashcardItem[]>(() => cachedQueue ?? [])
  const currentCardIdRef = React.useRef<string | undefined>(undefined)
  currentCardIdRef.current = queue[0]?.id
  const [totalInitial, setTotalInitial] = React.useState(() => cachedQueue?.length ?? 0)
  const [flipped, setFlipped] = React.useState(false)
  const [cardShownAt, setCardShownAt] = React.useState(() => Date.now())
  const [loading, setLoading] = React.useState(() => cachedQueue === undefined)
  const [submitting, setSubmitting] = React.useState(false)

  // AI evaluation mode per-card state
  const [userAnswer, setUserAnswer] = React.useState('')
  const [userImages, setUserImages] = React.useState<string[]>([])
  const [evaluating, setEvaluating] = React.useState(false)
  const [evaluation, setEvaluation] = React.useState<CardAnswerEvaluationResult | null>(null)
  const [evalError, setEvalError] = React.useState('')

  const resetCardInteraction = React.useCallback(() => {
    setFlipped(false)
    setUserAnswer('')
    setUserImages([])
    setEvaluation(null)
    setEvalError('')
    setCardShownAt(Date.now())
  }, [])

  const handleModeSwitch = (nextMode: ReviewMode) => {
    if (nextMode === mode) return
    setMode(nextMode)
    try {
      window.localStorage.setItem(REVIEW_MODE_STORAGE_KEY, nextMode)
    } catch {
      // Ignore storage errors
    }
    setEvalError('')
    if (nextMode === 'ai_eval' && flipped && !evaluation) {
      // Switching to AI eval while answer hasn't been evaluated yet hides answer for active recall
      setFlipped(false)
    }
  }

  const loadProjects = React.useCallback(async () => {
    try {
      const res = await api.listProjects()
      setProjects(res.projects)
      setCached('projects', res.projects)
      onDueCountChange?.()
    } finally {
      setProjectsLoading(false)
    }
  }, [onDueCountChange])

  const loadQueue = React.useCallback(async () => {
    if (isHub) {
      setLoading(false)
      return
    }
    try {
      const scopeParam = fetchAllInScope ? 'all' : 'due'
      const res = projectId
        ? await api.listProjectDueCards(projectId, scopeParam)
        : await api.listAllDueCards(scopeParam)
      const topCardChanged = currentCardIdRef.current !== res.cards[0]?.id
      setQueue(res.cards)
      setTotalInitial(res.cards.length)
      setCached(cacheKey, res.cards)
      if (topCardChanged) {
        resetCardInteraction()
      }
      onDueCountChange?.()
    } finally {
      setLoading(false)
    }
  }, [isHub, projectId, fetchAllInScope, cacheKey, onDueCountChange, resetCardInteraction])

  React.useEffect(() => {
    setView('review')
  }, [projectId, rawScope])

  React.useEffect(() => {
    const existingProj = getCached<ProjectSummary[]>('projects')
    if (existingProj) {
      setProjects(existingProj)
      setProjectsLoading(false)
    } else {
      setProjectsLoading(true)
    }
    void loadProjects()
  }, [loadProjects, isHub])

  React.useEffect(() => {
    if (isHub) {
      setLoading(false)
      return
    }
    const existing = getCached<FlashcardItem[]>(cacheKey)
    if (existing) {
      setQueue(existing)
      setTotalInitial(existing.length)
      setLoading(false)
    } else {
      setQueue([])
      setTotalInitial(0)
      setLoading(true)
    }
    void loadQueue()
  }, [isHub, cacheKey, loadQueue])

  const current = queue[0]
  const doneCount = Math.max(0, totalInitial - queue.length)

  const handleEvaluateAnswer = async () => {
    if (!current || evaluating) return
    if (!userAnswer.trim() && userImages.length === 0) {
      setEvalError('请先输入你的回答，或上传手写图片后再提交 AI 评估')
      return
    }
    setEvaluating(true)
    setEvalError('')
    try {
      const result = await api.evaluateCardAnswer(current.id, {
        userAnswer: userAnswer.trim(),
        ...(userImages.length > 0 ? { userImages } : {}),
      })
      setEvaluation(result)
      setFlipped(true)
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : 'AI 评估失败，请重试或直接查看答案')
    } finally {
      setEvaluating(false)
    }
  }

  const handlePasteImages = async (e: React.ClipboardEvent) => {
    if (!current || !supportsVision || flipped || evaluating) return
    const files = extractImageFilesFromDataTransfer(e.clipboardData)
    if (files.length === 0) return
    e.preventDefault()
    const remaining = 4 - userImages.length
    if (remaining <= 0) {
      setEvalError('单卡最多上传 4 张手写图片')
      return
    }
    setEvalError('')
    try {
      const uploaded: string[] = []
      for (const file of files.slice(0, remaining)) {
        const url = await uploadPreparedImage(current.projectId, file)
        uploaded.push(url)
      }
      setUserImages((prev) => Array.from(new Set([...prev, ...uploaded])).slice(0, 4))
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : '图片上传失败')
    }
  }

  const handleRate = async (rating: ReviewRating) => {
    if (!current || submitting) return
    setSubmitting(true)
    try {
      const durationMs = Math.max(0, Date.now() - cardShownAt)
      await api.reviewCard(current.id, rating, durationMs, {
        reviewMode: evaluation ? 'ai_eval' : mode,
        ...(evaluation
          ? {
              userAnswer: userAnswer.trim(),
              aiAccuracyScore: evaluation.accuracyScore,
              aiFeedback: evaluation.feedback,
            }
          : {}),
      })
      setQueue((prev) => {
        const next = prev.slice(1)
        setCached(cacheKey, next)
        return next
      })
      invalidateCached('projects')
      invalidateCached('reviewHistory:all')
      invalidateCached(`reviewHistory:${current.projectId}`)
      if (projectId) invalidateCached(`project:${projectId}`)
      setHistoryRefreshTick((t) => t + 1)
      resetCardInteraction()
      onDueCountChange?.()
    } finally {
      setSubmitting(false)
    }
  }

  const toggleDesktopChat = (nextOpen?: boolean) => {
    setDesktopChatOpen((prev) => {
      const next = nextOpen ?? !prev
      try {
        window.localStorage.setItem(REVIEW_CHAT_OPEN_KEY, next ? 'true' : 'false')
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }

  const handleCardMessageCountChange = React.useCallback(
    (cardId: string, action: 'inc' | 'clear') => {
      setQueue((prev) => {
        const next = prev.map((c) =>
          c.id === cardId
            ? {
                ...c,
                chatMessageCount: action === 'clear' ? 0 : (c.chatMessageCount ?? 0) + 2,
              }
            : c
        )
        setCached(cacheKey, next)
        return next
      })
    },
    [cacheKey]
  )

  const activeProject = projectId ? projects.find((p) => p.id === projectId) : undefined
  const currentCardProject = current ? projects.find((p) => p.id === current.projectId) : undefined

  if (view === 'history') {
    return (
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-primary" />
            <h1 className="text-lg font-bold">
              {activeProject ? `${activeProject.title} · 复习历史` : 'Anki 复习历史记录'}
            </h1>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setView('review')}>
            <Layers className="h-4 w-4" /> {isHub ? '返回按项目复习' : `返回复习队列 (${queue.length})`}
          </Button>
        </div>

        <AnkiReviewHistory
          projectId={projectId}
          refreshSignal={historyRefreshTick}
          onNavigateProject={(pid) => navigate(`/projects/${pid}`)}
        />
      </div>
    )
  }

  if (isHub) {
    const totalDue = projects.reduce((acc, p) => acc + p.dueCount, 0)
    const totalCards = projects.reduce((acc, p) => acc + p.cardCount, 0)
    const sortedProjects = [...projects].sort((a, b) => {
      if (b.dueCount !== a.dueCount) return b.dueCount - a.dueCount
      if (b.cardCount !== a.cardCount) return b.cardCount - a.cardCount
      return a.title.localeCompare(b.title)
    })

    return (
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Layers className="h-6 w-6 text-primary" /> 今日复习 · 按项目分科
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              {totalDue > 0
                ? `当前共有 ${totalDue} 张卡片到期（总计 ${totalCards} 张），请选择项目进入专注复习`
                : totalCards > 0
                  ? `今日到期卡片已全部清零（总计 ${totalCards} 张），可选择项目提前练习或查看历史`
                  : '还没有 Anki 卡片，进入项目上传资料并完成摸底测验后即可自动生成'}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setView('history')}>
              <History className="h-4 w-4" /> 复习历史
            </Button>
            {totalDue > 0 && (
              <Button type="button" size="sm" variant="secondary" onClick={() => navigate('/review?scope=mixed')}>
                <Play className="h-4 w-4" /> 全部混合复习 ({totalDue})
              </Button>
            )}
          </div>
        </div>

        {projectsLoading ? (
          <div className="grid gap-4 sm:grid-cols-2" aria-hidden="true">
            {[1, 2].map((i) => (
              <Card key={i} className="p-5 space-y-3">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-4 w-56" />
                <Skeleton className="h-9 w-full rounded-lg" />
              </Card>
            ))}
          </div>
        ) : sortedProjects.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-12 text-center space-y-3">
              <BookOpen className="h-8 w-8 mx-auto text-muted-foreground/60" />
              <div className="font-semibold">暂无知识库项目</div>
              <p className="text-xs text-muted-foreground">先在项目库中创建项目并制作 Anki 卡片</p>
              <Button onClick={() => navigate('/')}>前往项目库</Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {sortedProjects.map((project) => (
              <Card
                key={project.id}
                className={cn(
                  'transition-all',
                  project.dueCount > 0 ? 'border-primary/30 shadow-xs' : 'opacity-90'
                )}
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="text-base truncate">{project.title}</CardTitle>
                      <CardDescription className="line-clamp-1 mt-0.5 text-xs">
                        {project.description || '暂无项目描述'}
                      </CardDescription>
                    </div>
                    {project.dueCount > 0 ? (
                      <Badge variant="warning" className="shrink-0">
                        待复习 {project.dueCount}
                      </Badge>
                    ) : project.cardCount > 0 ? (
                      <Badge variant="success" className="shrink-0">
                        今日已完成
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="shrink-0">
                        暂无卡片
                      </Badge>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>卡片总数：{project.cardCount} 张</span>
                    {project.memoryProfile && (
                      <span>掌握度：{Math.round(project.memoryProfile.overallMastery)}%</span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {project.dueCount > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        className="flex-1"
                        onClick={() => navigate(`/review?projectId=${project.id}`)}
                      >
                        <Play className="h-3.5 w-3.5" /> 开始复习 ({project.dueCount})
                      </Button>
                    ) : project.cardCount > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="flex-1"
                        onClick={() => navigate(`/review?projectId=${project.id}&scope=all`)}
                      >
                        <Layers className="h-3.5 w-3.5" /> 提前练习全部 ({project.cardCount})
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="flex-1"
                        onClick={() => navigate(`/projects/${project.id}`)}
                      >
                        前往制作卡片 <ArrowRight className="h-3.5 w-3.5" />
                      </Button>
                    )}

                    {project.dueCount > 0 && project.cardCount > project.dueCount && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => navigate(`/review?projectId=${project.id}&scope=all`)}
                        title="练习该项目全部非暂停卡片"
                      >
                        全部 ({project.cardCount})
                      </Button>
                    )}

                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => navigate(`/projects/${project.id}`)}
                    >
                      项目详情
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    )
  }

  if (loading) {
    return (
      <div className="max-w-xl mx-auto space-y-4" aria-hidden="true">
        <div className="flex justify-between">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-5 w-20" />
        </div>
        <Skeleton className="h-2.5 w-full rounded-full" />
        <Skeleton className="h-80 w-full rounded-xl" />
        <div className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-14 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }

  if (!current) {
    return (
      <Card className="max-w-lg mx-auto mt-6">
        <CardContent className="py-12 text-center space-y-4">
          <div className="mx-auto h-14 w-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <div className="text-xl font-bold">
            {activeProject
              ? `「${activeProject.title}」${fetchAllInScope ? '本轮卡片已复习完成！' : '今日待复习卡片已完成！'}`
              : '本轮待复习卡片已全部完成！'}
          </div>
          <p className="text-sm text-muted-foreground">
            FSRS 调度器已根据你的记忆表现自动安排下次复习时间。你可以切换其他项目复习或进入项目做题巩固。
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={() => navigate('/review')}>
              <ArrowLeft className="h-4 w-4" /> 按项目选择复习
            </Button>
            {projectId && !fetchAllInScope && (activeProject?.cardCount ?? 0) > 0 && (
              <Button variant="outline" onClick={() => navigate(`/review?projectId=${projectId}&scope=all`)}>
                <Layers className="h-4 w-4" /> 提前练习全部卡片 ({activeProject?.cardCount})
              </Button>
            )}
            <Button variant="outline" onClick={() => setView('history')}>
              <History className="h-4 w-4" /> 复习历史
            </Button>
            <Button variant="outline" onClick={() => void loadQueue()}>
              <RotateCcw className="h-4 w-4" /> 刷新队列
            </Button>
            <Button onClick={() => navigate(projectId ? `/projects/${projectId}` : '/')}>
              {projectId ? '进入项目' : '返回项目库'}
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  const ratings: Array<{ rating: ReviewRating; label: string; color: string }> = [
    { rating: 1, label: '重来', color: 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100' },
    { rating: 2, label: '困难', color: 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' },
    { rating: 3, label: '良好', color: 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100' },
    { rating: 4, label: '简单', color: 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100' },
  ]
  const suggestedRatingMeta = evaluation ? ratings.find((r) => r.rating === evaluation.suggestedRating) : undefined

  const chatCount = current.chatMessageCount ?? 0

  return (
    <div className="mx-auto flex justify-center items-start w-full max-w-[1060px]">
      <div className="w-full max-w-xl space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/review')}
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> 按项目选择
            </button>
            <Badge variant="outline" className="max-w-[200px] truncate">
              {activeProject?.title ?? currentCardProject?.title ?? '全部项目混合'}
            </Badge>
            {fetchAllInScope && (
              <Badge variant="secondary" className="text-[11px]">
                自由练习模式
              </Badge>
            )}
          </div>
          {projectId && (
            <button
              type="button"
              onClick={() => navigate(`/projects/${projectId}`)}
              className="text-primary hover:underline cursor-pointer shrink-0"
            >
              进入项目
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex items-center gap-2">
            <span className="font-medium flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-primary" /> Anki 间隔复习
            </span>
            <span className="text-xs text-muted-foreground">
              剩余 {queue.length} / {totalInitial} 张
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-lg border bg-secondary/60 p-0.5 text-xs"
              role="group"
              aria-label="复习模式切换"
            >
              <button
                type="button"
                onClick={() => handleModeSwitch('recite')}
                className={cn(
                  'px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer inline-flex items-center gap-1',
                  mode === 'recite'
                    ? 'bg-card text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Eye className="h-3.5 w-3.5" /> 直接背诵
              </button>
              <button
                type="button"
                onClick={() => handleModeSwitch('ai_eval')}
                className={cn(
                  'px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer inline-flex items-center gap-1',
                  mode === 'ai_eval'
                    ? 'bg-card text-primary shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Sparkles className="h-3.5 w-3.5" /> 输入回答 AI 评估
              </button>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setView('history')}
              className="h-8 text-xs gap-1"
            >
              <History className="h-3.5 w-3.5" /> 复习历史
            </Button>
            <Button
              type="button"
              size="sm"
              variant={desktopChatOpen ? 'default' : 'outline'}
              onClick={() => toggleDesktopChat()}
              className="hidden lg:inline-flex h-8 text-xs gap-1"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {desktopChatOpen
                ? '收起对话'
                : chatCount > 0
                  ? `拓展对话 (${chatCount})`
                  : '拓展对话'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mobileChatOpen ? 'default' : 'outline'}
              onClick={() => setMobileChatOpen(true)}
              className="inline-flex lg:hidden h-8 text-xs gap-1"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {chatCount > 0 ? `拓展对话 (${chatCount})` : '拓展对话'}
            </Button>
          </div>
        </div>

      <Progress value={(doneCount / Math.max(1, totalInitial)) * 100} />

      <Card
        onClick={() => {
          if (mode === 'recite' && !flipped) setFlipped(true)
        }}
        className={cn(
          'min-h-[280px] sm:min-h-[320px] flex flex-col justify-between transition-transform',
          mode === 'recite' && !flipped && 'cursor-pointer active:scale-[0.995]'
        )}
      >
        <CardContent className="p-6 flex-1 flex flex-col justify-between space-y-6">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="outline">{current.conceptName}</Badge>
            <Badge variant="secondary">{current.cardType === 'cloze' ? 'Cloze' : '问答'}</Badge>
          </div>

          <div className="my-auto text-center space-y-5">
            <RichContent
              text={current.front}
              clozeMode={current.cardType === 'cloze' ? (flipped ? 'revealed' : 'hidden') : 'none'}
              className="text-lg sm:text-xl font-medium leading-relaxed"
            />

            {flipped && (
              <RichContent
                text={current.back}
                className="border-t pt-5 text-base text-slate-700 leading-relaxed"
              />
            )}
          </div>

          {!flipped && mode === 'recite' && (
            <div className="text-center text-xs text-muted-foreground flex items-center justify-center gap-1">
              <Eye className="h-3.5 w-3.5" /> 点击卡片显示答案
            </div>
          )}
        </CardContent>
      </Card>

      {mode === 'ai_eval' && !flipped && (
        <Card className="border-primary/20 bg-card">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-foreground flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-primary" /> 主动回忆作答（Ctrl+Enter 提交评估）
              </label>
              {supportsVision && (
                <span className="text-[11px] text-muted-foreground">支持粘贴或上传手写图片</span>
              )}
            </div>

            <Textarea
              rows={3}
              value={userAnswer}
              disabled={evaluating}
              onChange={(e) => setUserAnswer(e.target.value)}
              onPaste={(e) => void handlePasteImages(e)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void handleEvaluateAnswer()
                }
              }}
              placeholder="输入你回忆出的核心结论、公式或关键步骤..."
              className="text-sm resize-y"
            />

            {supportsVision && (
              <QuestionImageUploader
                projectId={current.projectId}
                images={userImages}
                onChange={setUserImages}
                variant="compact"
                maxImages={4}
              />
            )}

            {evalError && (
              <div className="rounded-lg bg-red-50 text-red-700 px-3 py-2 text-xs">{evalError}</div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="lg"
                disabled={evaluating}
                onClick={() => void handleEvaluateAnswer()}
                className="flex-1 min-w-[180px]"
              >
                {evaluating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> AI 正在对比参考答案评估...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" /> 提交 AI 评估并查看答案
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="lg"
                variant="outline"
                disabled={evaluating}
                onClick={() => {
                  setEvalError('')
                  setFlipped(true)
                }}
              >
                直接查看答案
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {evaluation && flipped && (
        <Card
          className={cn(
            'border',
            evaluation.isCorrect
              ? 'border-emerald-200 bg-emerald-50/50'
              : 'border-amber-200 bg-amber-50/60'
          )}
        >
          <CardContent className="p-4 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-sm">
                {evaluation.isCorrect ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                ) : (
                  <XCircle className="h-4 w-4 text-amber-600" />
                )}
                <span>{evaluation.isCorrect ? '回忆基本正确' : '存在遗漏或偏差'}</span>
                <Badge variant={evaluation.isCorrect ? 'success' : 'warning'}>
                  准确度 {evaluation.accuracyScore}%
                </Badge>
              </div>
              {suggestedRatingMeta && (
                <Badge variant="outline" className="bg-white/80">
                  AI 建议：{suggestedRatingMeta.label}
                </Badge>
              )}
            </div>

            {userAnswer.trim() && (
              <div className="rounded-lg bg-white/70 border px-2.5 py-1.5 text-muted-foreground">
                <span className="font-medium text-foreground">你的回答：</span>
                {userAnswer.trim()}
              </div>
            )}

            <RichContent
              text={evaluation.feedback}
              className="text-slate-700 leading-relaxed text-sm"
            />

            {suggestedRatingMeta && (
              <Button
                type="button"
                size="sm"
                disabled={submitting}
                onClick={() => void handleRate(evaluation.suggestedRating)}
                className="w-full"
              >
                采纳 AI 建议（{suggestedRatingMeta.label} · {current.intervals[evaluation.suggestedRating]}）并进入下一张
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {mode === 'recite' && !flipped && (
        <Button size="lg" className="w-full h-14 text-base" onClick={() => setFlipped(true)}>
          显示答案
        </Button>
      )}

      {flipped && (
        <div className="grid grid-cols-4 gap-2">
          {ratings.map((item) => {
            const isSuggested = evaluation?.suggestedRating === item.rating
            return (
              <button
                key={item.rating}
                type="button"
                disabled={submitting}
                onClick={() => void handleRate(item.rating)}
                className={cn(
                  'rounded-xl border py-3 px-1 flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer min-h-[64px]',
                  item.color,
                  isSuggested && 'ring-2 ring-primary ring-offset-1'
                )}
              >
                <span className="font-semibold text-sm flex items-center gap-1">
                  {item.label}
                  {isSuggested && (
                    <span className="text-[10px] px-1 rounded bg-primary text-primary-foreground font-normal">
                      推荐
                    </span>
                  )}
                </span>
                <span className="text-[11px] opacity-80">{current.intervals[item.rating]}</span>
              </button>
            )
          })}
        </div>
      )}
      </div>

      {/* Desktop Right Docked Extension Chat Panel */}
      <aside
        className={cn(
          'hidden lg:block shrink-0 lg:sticky lg:top-6 lg:h-[calc(100dvh-3.5rem)] rounded-xl overflow-hidden transition-[width,margin,opacity,transform] duration-300 ease-out',
          desktopChatOpen
            ? 'lg:w-[400px] xl:w-[440px] lg:ml-6 opacity-100 translate-x-0 border bg-card shadow-md'
            : 'lg:w-0 lg:ml-0 opacity-0 translate-x-4 border-transparent pointer-events-none'
        )}
      >
        <div className="w-[400px] xl:w-[440px] h-full">
          <CardFollowUpChat
            card={current}
            flipped={flipped}
            onClose={() => toggleDesktopChat(false)}
            onMessageCountChange={handleCardMessageCountChange}
          />
        </div>
      </aside>

      {/* Mobile / Tablet Slide-over Extension Chat Drawer */}
      <div
        className={cn(
          'fixed inset-0 z-50 lg:hidden flex justify-end bg-black/45 backdrop-blur-xs transition-opacity duration-300',
          mobileChatOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
        )}
        onClick={() => setMobileChatOpen(false)}
      >
        <div
          className={cn(
            'w-full max-w-md h-full bg-card shadow-2xl border-l overflow-hidden transition-transform duration-300 ease-out',
            mobileChatOpen ? 'translate-x-0' : 'translate-x-full'
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <CardFollowUpChat
            card={current}
            flipped={flipped}
            onClose={() => setMobileChatOpen(false)}
            onMessageCountChange={handleCardMessageCountChange}
          />
        </div>
      </div>
    </div>
  )
}
