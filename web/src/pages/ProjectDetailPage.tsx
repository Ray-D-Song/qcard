import type { CardGenerationJobItem } from '@qcard/shared'
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  BrainCircuit,
  Download,
  ExternalLink,
  Eye,
  FileText,
  History,
  Layers,
  MessageSquare,
  Play,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react'
import * as React from 'react'
import { AgentTimeline } from '@/components/AgentTimeline'
import { AnkiReviewHistory } from '@/components/AnkiReviewHistory'
import { DiagnosticCoverageBar } from '@/components/DiagnosticCoverageBar'
import { MaterialUploader } from '@/components/MaterialUploader'
import { QuestionFollowUpChat } from '@/components/QuestionFollowUpChat'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  type DocumentItem,
  type FlashcardItem,
  type MemoryProfileDetail,
  type ProjectChatHistoryItem,
  type ProjectSummary,
  api,
} from '@/lib/api'
import { getCached, invalidateCached, setCached } from '@/lib/cache'
import { useRouter } from '@/lib/router'
import { cn } from '@/lib/utils'

const statusLabels: Record<string, { label: string; variant: 'destructive' | 'warning' | 'success' | 'secondary' }> = {
  weak: { label: '薄弱', variant: 'destructive' },
  learning: { label: '巩固中', variant: 'warning' },
  mastered: { label: '已掌握', variant: 'success' },
  unassessed: { label: '待评估', variant: 'secondary' },
}

interface ProjectDetailCache {
  project: ProjectSummary
  documents: DocumentItem[]
  profile: MemoryProfileDetail | null
  stats: { cardCount: number; dueCount: number }
  cards: FlashcardItem[]
  cardJob?: CardGenerationJobItem | null
  chatHistories?: ProjectChatHistoryItem[]
  quizzes: Array<{
    id: string
    mode: string
    status: 'generating' | 'in_progress' | 'grading' | 'completed' | 'failed'
    questionCount: number
    score: number | null
    aiFeedback: string
    createdAt: string
  }>
}

export function ProjectDetailPage({
  projectId,
  onDueCountChange,
}: {
  projectId: string
  onDueCountChange?: () => void
}) {
  const { navigate } = useRouter()
  const cacheKey = `project:${projectId}`
  const tabKey = `projectTab:${projectId}`
  const cached = getCached<ProjectDetailCache>(cacheKey)

  const [project, setProject] = React.useState<ProjectSummary | null>(() => cached?.project ?? null)
  const [documents, setDocuments] = React.useState<DocumentItem[]>(() => cached?.documents ?? [])
  const [profile, setProfile] = React.useState<MemoryProfileDetail | null>(() => cached?.profile ?? null)
  const [cards, setCards] = React.useState<FlashcardItem[]>(() => cached?.cards ?? [])
  const [cardJob, setCardJob] = React.useState<CardGenerationJobItem | null>(() => cached?.cardJob ?? null)
  const [cardElapsedSec, setCardElapsedSec] = React.useState(0)
  const [chatHistories, setChatHistories] = React.useState<ProjectChatHistoryItem[]>(() => cached?.chatHistories ?? [])
  const [quizzes, setQuizzes] = React.useState<ProjectDetailCache['quizzes']>(() => cached?.quizzes ?? [])
  const [stats, setStats] = React.useState(() => cached?.stats ?? { cardCount: 0, dueCount: 0 })
  const [tab, setTab] = React.useState(() => getCached<string>(tabKey) ?? 'profile')
  const [loading, setLoading] = React.useState(() => !cached)
  const [generatingQuiz, setGeneratingQuiz] = React.useState(false)
  const [generatingCards, setGeneratingCards] = React.useState(false)
  const [evaluatingCoverage, setEvaluatingCoverage] = React.useState(false)
  const [quizCount, setQuizCount] = React.useState(6)
  const [quizMode, setQuizMode] = React.useState<'diagnostic' | 'weak_focus' | 'practice'>('practice')
  const [focusTopic, setFocusTopic] = React.useState('')
  const [chatSearch, setChatSearch] = React.useState('')
  const [activeChatHistory, setActiveChatHistory] = React.useState<ProjectChatHistoryItem | null>(null)
  const [chatDrawerVisible, setChatDrawerVisible] = React.useState(false)
  const [previewDoc, setPreviewDoc] = React.useState<{ filename: string; markdownContent: string } | null>(null)
  const [cardsSubView, setCardsSubView] = React.useState<'cards' | 'history'>('cards')
  const [cardConceptFilter, setCardConceptFilter] = React.useState<string>('all')
  const [error, setError] = React.useState('')

  const handleTabChange = React.useCallback(
    (nextTab: string) => {
      setTab(nextTab)
      setCached(tabKey, nextTab)
    },
    [tabKey]
  )

  const loadAll = React.useCallback(async () => {
    try {
      const [projRes, cardsRes, quizzesRes, chatsRes, cardJobRes] = await Promise.all([
        api.getProject(projectId),
        api.listProjectCards(projectId),
        api.listQuizzes(projectId),
        api.listProjectChatHistories(projectId),
        api.getCardGenJob(projectId),
      ])
      const next: ProjectDetailCache = {
        project: projRes.project,
        documents: projRes.documents,
        profile: projRes.memoryProfile,
        stats: projRes.stats,
        cards: cardsRes.cards,
        cardJob: cardJobRes.job,
        chatHistories: chatsRes.histories,
        quizzes: quizzesRes.quizzes,
      }
      setProject(next.project)
      setDocuments(next.documents)
      setProfile(next.profile)
      setStats(next.stats)
      setCards(next.cards)
      setCardJob(cardJobRes.job)
      setChatHistories(chatsRes.histories)
      setQuizzes(next.quizzes)
      setCached(cacheKey, next)
      if (!projRes.memoryProfile) {
        setQuizMode('diagnostic')
      }
      onDueCountChange?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载项目失败')
    } finally {
      setLoading(false)
    }
  }, [projectId, cacheKey, onDueCountChange])

  React.useEffect(() => {
    const existing = getCached<ProjectDetailCache>(cacheKey)
    if (existing) {
      setProject(existing.project)
      setDocuments(existing.documents)
      setProfile(existing.profile)
      setStats(existing.stats)
      setCards(existing.cards)
      setCardJob(existing.cardJob ?? null)
      setChatHistories(existing.chatHistories ?? [])
      setQuizzes(existing.quizzes)
      setLoading(false)
    } else {
      setLoading(true)
    }
    setTab(getCached<string>(tabKey) ?? 'profile')
    void loadAll()
  }, [cacheKey, tabKey, loadAll])

  // Poll live Anki generation job while running
  const isCardJobGenerating = cardJob?.status === 'generating'
  React.useEffect(() => {
    if (!isCardJobGenerating) {
      setCardElapsedSec(0)
      return
    }
    const startMs = Date.parse(cardJob?.createdAt || '') || Date.now()
    const updateClock = () => setCardElapsedSec(Math.max(0, Math.round((Date.now() - startMs) / 1000)))
    updateClock()
    const clockTimer = window.setInterval(updateClock, 1000)

    const pollTimer = window.setInterval(() => {
      Promise.all([api.getCardGenJob(projectId), api.listProjectCards(projectId)])
        .then(([jobRes, cardsRes]) => {
          setCards(cardsRes.cards)
          setStats((prev) => ({ ...prev, cardCount: cardsRes.cards.length }))
          if (jobRes.job) {
            setCardJob(jobRes.job)
            if (jobRes.job.status !== 'generating') {
              invalidateCached('projects')
              void loadAll()
            }
          }
        })
        .catch(() => {})
    }, 1200)

    return () => {
      window.clearInterval(clockTimer)
      window.clearInterval(pollTimer)
    }
  }, [isCardJobGenerating, cardJob?.createdAt, projectId, loadAll])

  const openChatHistory = React.useCallback((item: ProjectChatHistoryItem) => {
    setActiveChatHistory(item)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => setChatDrawerVisible(true))
    })
  }, [])

  const closeChatHistory = React.useCallback(() => {
    setChatDrawerVisible(false)
    window.setTimeout(() => setActiveChatHistory(null), 260)
    void loadAll()
  }, [loadAll])

  const handleDeleteChatHistory = async (e: React.MouseEvent, item: ProjectChatHistoryItem) => {
    e.stopPropagation()
    if (!window.confirm(`确定清空「${item.question.conceptName}」下的全部历史对话吗？`)) return
    await api.clearQuestionMessages(item.questionId)
    invalidateCached(`chat_${item.questionId}`)
    invalidateCached(`quiz:${item.sessionId}`)
    if (activeChatHistory?.questionId === item.questionId) {
      setChatDrawerVisible(false)
      setActiveChatHistory(null)
    }
    await loadAll()
  }

  const handleDeleteDoc = async (docId: string, filename: string) => {
    if (!window.confirm(`确定删除资料「${filename}」吗？`)) return
    await api.deleteDocument(projectId, docId)
    invalidateCached('projects')
    await loadAll()
  }

  const handlePreviewDoc = async (docId: string) => {
    const res = await api.previewDocument(projectId, docId)
    setPreviewDoc({ filename: res.filename, markdownContent: res.markdownContent })
  }

  const handleStartQuiz = async (overrideMode?: 'diagnostic' | 'weak_focus' | 'practice') => {
    setGeneratingQuiz(true)
    setError('')
    try {
      const effectiveMode = !profile ? 'diagnostic' : (overrideMode ?? quizMode)
      const res = await api.createQuiz(projectId, {
        mode: effectiveMode,
        questionCount: quizCount,
        focusTopic: focusTopic.trim() || undefined,
      })
      invalidateCached(cacheKey)
      navigate(`/projects/${projectId}/quiz/${res.session.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 出题失败')
    } finally {
      setGeneratingQuiz(false)
    }
  }

  const handleGenerateCards = async () => {
    setGeneratingCards(true)
    setError('')
    try {
      const res = await api.generateCards(projectId, {
        preferWeak: true,
        cardTypes: ['basic', 'cloze'],
      })
      setCardJob(res.job)
      invalidateCached('projects')
      handleTabChange('cards')
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动制卡 Agent 失败')
    } finally {
      setGeneratingCards(false)
    }
  }

  const handleToggleSuspend = async (card: FlashcardItem) => {
    await api.updateCard(card.id, { suspended: !card.suspended })
    await loadAll()
  }

  const handleDeleteCard = async (cardId: string) => {
    await api.deleteCard(cardId)
    invalidateCached('projects')
    await loadAll()
  }

  const handleDeleteQuiz = async (e: React.MouseEvent, sessionId: string) => {
    e.stopPropagation()
    if (!window.confirm('确定放弃并删除这场进行中的测验吗？')) return
    await api.deleteQuiz(sessionId)
    invalidateCached(`quiz:${sessionId}`)
    invalidateCached(cacheKey)
    invalidateCached('projects')
    await loadAll()
  }

  const handleReevaluateCoverage = async () => {
    setEvaluatingCoverage(true)
    setError('')
    try {
      const res = await api.evaluateProjectCoverage(projectId)
      setProfile((prev) => {
        if (!prev) return prev
        const updated = {
          ...prev,
          diagnosticCoverage: res.diagnosticCoverage,
          coverageNote: res.coverageNote,
        }
        if (project) {
          setCached<ProjectDetailCache>(cacheKey, {
            project,
            documents,
            profile: updated,
            stats,
            cards,
            cardJob,
            chatHistories,
            quizzes,
          })
        }
        return updated
      })
      invalidateCached('projects')
    } catch (err) {
      setError(err instanceof Error ? err.message : '摸底覆盖率评估失败')
    } finally {
      setEvaluatingCoverage(false)
    }
  }

  if (loading) {
    return (
      <div className="space-y-5" aria-hidden="true">
        <div className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-8 w-52" />
        </div>
        <Skeleton className="h-11 w-full rounded-xl" />
        <Skeleton className="h-44 w-full rounded-xl" />
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }

  if (!project) {
    const activeAgentQuiz = quizzes.find((q) => q.status === 'generating' || q.status === 'grading')

  return (
      <div className="py-12 text-center space-y-3">
        <p className="text-muted-foreground">{error || '项目不存在'}</p>
        <Button variant="outline" onClick={() => navigate('/')}>
          返回项目列表
        </Button>
      </div>
    )
  }

  const activeAgentQuiz = quizzes.find((q) => q.status === 'generating' || q.status === 'grading')

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回项目库
          </button>
          <h1 className="text-2xl font-bold tracking-tight">{project.title}</h1>
          {project.description && <p className="text-sm text-muted-foreground">{project.description}</p>}
        </div>

        <div className="flex flex-wrap gap-2">
          {stats.dueCount > 0 ? (
            <Button onClick={() => navigate(`/review?projectId=${projectId}`)}>
              <Layers className="h-4 w-4" /> 复习到期卡片 ({stats.dueCount})
            </Button>
          ) : stats.cardCount > 0 ? (
            <Button onClick={() => navigate(`/review?projectId=${projectId}&scope=all`)}>
              <Layers className="h-4 w-4" /> 学习项目卡片 ({stats.cardCount})
            </Button>
          ) : null}
          {stats.dueCount > 0 && stats.cardCount > stats.dueCount && (
            <Button variant="outline" onClick={() => navigate(`/review?projectId=${projectId}&scope=all`)}>
              <Play className="h-4 w-4" /> 自由练习全部 ({stats.cardCount})
            </Button>
          )}
          {documents.length > 0 && (
            <Button variant="outline" onClick={() => handleTabChange('quiz')}>
              <BrainCircuit className="h-4 w-4" /> 做题测验
            </Button>
          )}
          {stats.cardCount > 0 && (
            <Button variant="outline" asChild>
              <a href={`/api/projects/${projectId}/cards/export.apkg`} download>
                <Download className="h-4 w-4" /> 导出 .apkg
              </a>
            </Button>
          )}
        </div>
      </div>

      {activeAgentQuiz && (
        <Card
          onClick={() => navigate(`/projects/${projectId}/quiz/${activeAgentQuiz.id}`)}
          className="border-primary/30 bg-primary/5 cursor-pointer hover:bg-primary/10 transition-colors"
        >
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm">
              <Sparkles className="h-4 w-4 text-primary animate-pulse shrink-0" />
              <div>
                <span className="font-semibold text-foreground">
                  {activeAgentQuiz.status === 'grading'
                    ? 'AI 批改 Agent 正在后台评判并更新记忆档案'
                    : 'AI 出题 Agent 正在后台运行中'}
                </span>
                <span className="text-primary ml-2 text-xs">点击查看实时过程 →</span>
              </div>
            </div>
            <Badge>{activeAgentQuiz.status === 'grading' ? '批改中' : '出题中'}</Badge>
          </CardContent>
        </Card>
      )}

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 text-red-800 px-4 py-3 text-sm flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <Tabs value={tab} onValueChange={handleTabChange}>
        <TabsList>
          <TabsTrigger value="profile">记忆档案</TabsTrigger>
          <TabsTrigger value="docs">资料库 ({documents.length})</TabsTrigger>
          <TabsTrigger value="quiz">做题模式</TabsTrigger>
          <TabsTrigger value="cards">Anki 卡 ({stats.cardCount})</TabsTrigger>
          <TabsTrigger value="chats">历史对话 ({chatHistories.length})</TabsTrigger>
        </TabsList>

        {/* Tab 1: Memory Profile & Cold Start */}
        <TabsContent value="profile" className="space-y-4">
          {documents.length === 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">第一步：上传你的学习资料</CardTitle>
                <CardDescription>
                  支持 .docx、.md、.pdf、.txt 以及含图片资料的 .zip 压缩包。上传后，AI 会为你生成首次摸底测试并建立专属「记忆档案」。
                </CardDescription>
              </CardHeader>
              <CardContent>
                <MaterialUploader
                  projectId={projectId}
                  compact
                  onUploaded={loadAll}
                  onError={setError}
                />
              </CardContent>
            </Card>
          ) : !profile ? (
            <Card className="border-primary/25 bg-gradient-to-br from-primary/5 to-card">
              <CardHeader>
                <Badge className="w-fit">冷启动 · 尚无记忆档案</Badge>
                <CardTitle className="text-xl mt-2">先做一轮摸底测试，再精准制卡</CardTitle>
                <CardDescription>
                  已就绪 {documents.length} 份资料。QCard 会先根据资料出 {quizCount} 道题了解你当前的掌握度，生成初版「记忆档案」，再据此重点生成 Anki 记忆卡。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <DiagnosticCoverageBar
                  coverage={0}
                  note={`已上传 ${documents.length} 份资料，尚未开始摸底测试；完成首次摸底后将由 AI Agent 自动评估知识点覆盖百分比。`}
                  compact
                />
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-muted-foreground">摸底题数：</span>
                    {[5, 8, 12].map((n) => (
                      <Button
                        key={n}
                        type="button"
                        size="sm"
                        variant={quizCount === n ? 'default' : 'outline'}
                        onClick={() => setQuizCount(n)}
                      >
                        {n} 题
                      </Button>
                    ))}
                  </div>
                  <Button
                    size="lg"
                    disabled={generatingQuiz}
                    onClick={() => void handleStartQuiz('diagnostic')}
                    className="sm:ml-auto"
                  >
                    <Sparkles className="h-4 w-4" />
                    {generatingQuiz ? 'AI 出题中...' : '开始 AI 摸底测验'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <BrainCircuit className="h-5 w-5 text-primary" />
                        <CardTitle>记忆档案 v{profile.version}</CardTitle>
                        <Badge variant="secondary" className="text-[11px]">
                          已评估 {profile.concepts.length} 个知识点
                        </Badge>
                      </div>
                      <CardDescription className="mt-1">{profile.summary}</CardDescription>
                    </div>
                    <div className="text-left sm:text-right shrink-0">
                      <div className="text-3xl font-bold text-primary">
                        {Math.round(profile.overallMastery)}%
                      </div>
                      <div className="text-xs text-muted-foreground">综合掌握度</div>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>综合掌握度</span>
                      <span className="font-medium text-foreground">{Math.round(profile.overallMastery)}%</span>
                    </div>
                    <Progress value={profile.overallMastery} />
                  </div>
                  <DiagnosticCoverageBar
                    coverage={profile.diagnosticCoverage ?? 0}
                    note={profile.coverageNote || `已评估 ${profile.concepts.length} 个知识点，点击「增量摸底」可继续覆盖未测内容。`}
                    evaluating={evaluatingCoverage}
                    onReevaluate={() => void handleReevaluateCoverage()}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={generatingCards || isCardJobGenerating}
                      onClick={() => void handleGenerateCards()}
                    >
                      <Sparkles className="h-4 w-4" />
                      {generatingCards || isCardJobGenerating
                        ? 'AI 规划并制卡中...'
                        : '按档案薄弱项智能规划生成 Anki 卡'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={generatingQuiz}
                      onClick={() => void handleStartQuiz('weak_focus')}
                    >
                      <Play className="h-4 w-4" /> 针对薄弱项做题校准
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={generatingQuiz}
                      onClick={() => void handleStartQuiz('diagnostic')}
                    >
                      <Play className="h-4 w-4" /> 增量摸底未测内容
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <div className="grid gap-3 sm:grid-cols-2">
                {profile.concepts.map((concept) => {
                  const st = statusLabels[concept.status] ?? statusLabels.unassessed!
                  const activeAgentQuiz = quizzes.find((q) => q.status === 'generating' || q.status === 'grading')

  return (
                    <Card key={concept.conceptId}>
                      <CardContent className="p-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-sm">{concept.name}</div>
                            {concept.description && (
                              <div className="text-xs text-muted-foreground mt-0.5 break-words">{concept.description}</div>
                            )}
                          </div>
                          <Badge variant={st.variant} className="whitespace-nowrap shrink-0">
                            {st.label}
                          </Badge>
                        </div>

                        <div className="space-y-1">
                          <div className="flex justify-between text-xs text-muted-foreground">
                            <span>
                              正确 {concept.correctCount} / {concept.attempts} 次
                            </span>
                            <span className="font-medium text-foreground">{Math.round(concept.mastery)}%</span>
                          </div>
                          <Progress
                            value={concept.mastery}
                            indicatorClassName={
                              concept.mastery < 55
                                ? 'bg-red-500'
                                : concept.mastery < 80
                                  ? 'bg-amber-500'
                                  : 'bg-emerald-500'
                            }
                          />
                        </div>

                        {concept.misconceptions.length > 0 && (
                          <div className="rounded-lg bg-red-50 px-2.5 py-2 text-xs text-red-700 space-y-0.5">
                            <div className="font-medium">AI 识别误区：</div>
                            {concept.misconceptions.map((m, idx) => (
                              <div key={idx}>• {m}</div>
                            ))}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  )
                })}
              </div>

              {profile.revisions && profile.revisions.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      <History className="h-4 w-4 text-slate-500" /> 记忆档案修正历史
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="divide-y">
                    {profile.revisions.map((rev) => (
                      <div key={rev.id} className="py-2.5 text-sm space-y-0.5">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold">v{rev.version}</span>
                          <span className="text-xs text-muted-foreground">
                            {new Date(rev.createdAt).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">{rev.deltaSummary}</p>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </TabsContent>

        {/* Tab 2: Materials */}
        <TabsContent value="docs" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">上传知识库资料</CardTitle>
              <CardDescription>
                支持 .docx、.md、.pdf、.txt 以及含配图的 .zip 压缩包（普通文件 15MB / 压缩包 30MB；Workers 下自动调用 Cloudflare AI toMarkdown）
              </CardDescription>
            </CardHeader>
            <CardContent>
              <MaterialUploader projectId={projectId} onUploaded={loadAll} onError={setError} />
            </CardContent>
          </Card>

          <div className="space-y-2.5">
            {documents.map((doc) => (
              <Card key={doc.id}>
                <CardContent className="p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                      <FileText className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium text-sm truncate">{doc.filename}</div>
                      <div className="text-xs text-muted-foreground">
                        {(doc.fileSize / 1024).toFixed(1)} KB · 提取 {doc.charCount.toLocaleString()} 字
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button size="sm" variant="ghost" onClick={() => void handlePreviewDoc(doc.id)}>
                      <Eye className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-600 hover:text-red-700"
                      onClick={() => void handleDeleteDoc(doc.id, doc.filename)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        {/* Tab 3: Quiz Mode */}
        <TabsContent value="quiz" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">进入做题模式</CardTitle>
              <CardDescription>
                {!profile
                  ? '当前尚无记忆档案，系统将先运行「摸底测验」以建立初始记忆档案。'
                  : '每次完成做题后，AI 将批改并动态修正你的记忆档案。'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {profile && (
                <div className="space-y-3">
                  <DiagnosticCoverageBar
                    coverage={profile.diagnosticCoverage ?? 0}
                    note={profile.coverageNote}
                    evaluating={evaluatingCoverage}
                    onReevaluate={() => void handleReevaluateCoverage()}
                    compact
                  />
                  <div className="flex flex-wrap gap-2">
                    {[
                      { id: 'weak_focus' as const, label: '薄弱项强化' },
                      { id: 'practice' as const, label: '综合巩固' },
                      { id: 'diagnostic' as const, label: '增量摸底（测未覆盖内容）' },
                    ].map((m) => (
                      <Button
                        key={m.id}
                        type="button"
                        size="sm"
                        variant={quizMode === m.id ? 'default' : 'outline'}
                        onClick={() => setQuizMode(m.id)}
                      >
                        {m.label}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {quizMode === 'diagnostic'
                      ? `增量摸底会保留当前档案中已评估的 ${profile.concepts.length} 个知识点，优先挑选尚未覆盖的章节与新概念出题，逐步补全知识图谱。`
                      : quizMode === 'weak_focus'
                        ? '针对记忆档案中掌握度偏低或存在误区的知识点专项出题强化。'
                        : '结合现有记忆档案，均衡覆盖项目核心知识点巩固练习。'}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">题量：</span>
                {[5, 8, 12, 15].map((n) => (
                  <Button
                    key={n}
                    type="button"
                    size="sm"
                    variant={quizCount === n ? 'default' : 'outline'}
                    onClick={() => setQuizCount(n)}
                  >
                    {n} 题
                  </Button>
                ))}
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium">指定考核主题（可选）</label>
                <Input
                  placeholder="留空则由 AI 自动覆盖核心或薄弱知识点"
                  value={focusTopic}
                  onChange={(e) => setFocusTopic(e.target.value)}
                />
              </div>

              <Button
                size="lg"
                className="w-full sm:w-auto"
                disabled={generatingQuiz || documents.length === 0}
                onClick={() => void handleStartQuiz()}
              >
                <Play className="h-4 w-4" />
                {generatingQuiz ? 'AI 正在出题...' : '开始做题'}
              </Button>
            </CardContent>
          </Card>

          {quizzes.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">历史做题记录</CardTitle>
              </CardHeader>
              <CardContent className="divide-y">
                {quizzes.map((q) => (
                  <div
                    key={q.id}
                    onClick={() => navigate(`/projects/${projectId}/quiz/${q.id}`)}
                    className="py-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-secondary/40 px-2 rounded-lg"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Badge variant="outline">
                          {q.mode === 'diagnostic' ? '摸底测验' : q.mode === 'weak_focus' ? '薄弱强化' : '综合做题'}
                        </Badge>
                        <span className="text-sm font-medium">{q.questionCount} 题</span>
                      </div>
                      <div className="text-xs text-muted-foreground truncate mt-1">
                        {q.aiFeedback || new Date(q.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge
                        className="whitespace-nowrap shrink-0"
                        variant={
                          q.status === 'completed'
                            ? 'success'
                            : q.status === 'failed'
                              ? 'destructive'
                              : q.status === 'generating' || q.status === 'grading'
                                ? 'default'
                                : 'warning'
                        }
                      >
                        {q.status === 'completed'
                          ? `${Math.round(q.score ?? 0)} 分`
                          : q.status === 'generating'
                            ? 'Agent 出题中...'
                            : q.status === 'grading'
                              ? 'Agent 批改中...'
                              : q.status === 'failed'
                                ? '出题失败'
                                : '进行中'}
                      </Badge>
                      {q.status !== 'completed' && (
                        <button
                          type="button"
                          onClick={(e) => void handleDeleteQuiz(e, q.id)}
                          title="删除测验"
                          aria-label="删除测验"
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Tab 4: Anki Cards */}
        <TabsContent value="cards" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border bg-secondary/60 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setCardsSubView('cards')}
                className={cn(
                  'px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5',
                  cardsSubView === 'cards'
                    ? 'bg-card text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Layers className="h-3.5 w-3.5" /> 卡片列表 ({cards.length})
              </button>
              <button
                type="button"
                onClick={() => setCardsSubView('history')}
                className={cn(
                  'px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5',
                  cardsSubView === 'history'
                    ? 'bg-card text-primary shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <History className="h-3.5 w-3.5" /> 复习历史
              </button>
            </div>

            {cards.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {stats.dueCount > 0 && (
                  <Button size="sm" onClick={() => navigate(`/review?projectId=${projectId}`)}>
                    <Play className="h-3.5 w-3.5" /> 开始复习到期 ({stats.dueCount})
                  </Button>
                )}
                <Button
                  size="sm"
                  variant={stats.dueCount > 0 ? 'outline' : 'default'}
                  onClick={() => navigate(`/review?projectId=${projectId}&scope=all`)}
                >
                  <Layers className="h-3.5 w-3.5" /> 自由练习全部 ({cards.length})
                </Button>
              </div>
            )}
          </div>

          {cardsSubView === 'history' ? (
            <AnkiReviewHistory projectId={projectId} />
          ) : (
            <>
              <Card>
            <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-sm font-medium">Agent 自主规划制卡</div>
                <p className="text-xs text-muted-foreground">
                  AI 将结合记忆档案薄弱点、错题与现有卡片分布，自主决定最合适的制卡数量（避免重复刷卡）。
                </p>
              </div>
              <div className="flex gap-2 flex-wrap shrink-0">
                <Button
                  disabled={generatingCards || isCardJobGenerating || !profile}
                  onClick={() => void handleGenerateCards()}
                >
                  <Sparkles className="h-4 w-4" />
                  {generatingCards || isCardJobGenerating
                    ? 'AI 规划并制卡中...'
                    : profile
                      ? 'AI 智能规划生成 Anki 卡'
                      : '请先完成摸底测验'}
                </Button>
                {cards.length > 0 && (
                  <Button variant="outline" asChild>
                    <a href={`/api/projects/${projectId}/cards/export.apkg`} download>
                      <Download className="h-4 w-4" /> 导出 .apkg
                    </a>
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          {cardJob && cardJob.status === 'generating' && (
            <Card className="border-primary/25 bg-gradient-to-b from-primary/5 to-card">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="h-9 w-9 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shrink-0">
                      <Bot className="h-5 w-5 animate-pulse" />
                    </div>
                    <div className="min-w-0">
                      <CardTitle className="text-base">AI 制卡 Agent 正在规划并制作 Anki 卡片</CardTitle>
                      <CardDescription className="text-xs">
                        任务在后台持久工作流执行，刷新或切换页签后可继续查看进度
                      </CardDescription>
                    </div>
                  </div>
                  <Badge variant="default" className="shrink-0">
                    进行中 · {cardElapsedSec}s
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>
                      Agent 执行进度
                      {cardJob.plannedCount > 0 ? `（已创建 ${cardJob.createdCount} / ${cardJob.plannedCount} 张）` : ''}
                    </span>
                    <span>
                      {cardJob.generationLogs.filter((l) => l.status === 'done').length} /{' '}
                      {cardJob.generationLogs.length || 4} 阶段
                    </span>
                  </div>
                  <Progress
                    value={Math.max(
                      12,
                      Math.round(
                        (cardJob.generationLogs.filter((l) => l.status === 'done').length /
                          Math.max(1, cardJob.generationLogs.length || 4)) *
                          100
                      )
                    )}
                  />
                </div>
                <AgentTimeline logs={cardJob.generationLogs} />
              </CardContent>
            </Card>
          )}

          {cardJob && cardJob.status === 'failed' && (
            <Card className="border-red-200 bg-red-50/30">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm text-red-700 flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4" />
                  Anki 制卡 Agent 执行失败：{cardJob.errorMessage || '请重试'}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {cardJob.generationLogs.length > 0 && <AgentTimeline logs={cardJob.generationLogs} />}
              </CardContent>
            </Card>
          )}

          {cardJob && cardJob.status === 'completed' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-900 space-y-1">
              <div className="font-medium">
                本次 AI 规划生成 {cardJob.plannedCount || cardJob.createdCount} 张，已新增 {cardJob.createdCount} 张 Anki 卡片
              </div>
              {cardJob.rationale && <div className="text-emerald-800/90 leading-relaxed">{cardJob.rationale}</div>}
            </div>
          )}

          {cards.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                暂无卡片。完成摸底测验建档后，点击上方「AI 智能规划生成 Anki 卡」。
              </CardContent>
            </Card>
          ) : (
            (() => {
              const conceptCounts = new Map<string, number>()
              for (const card of cards) {
                conceptCounts.set(card.conceptName, (conceptCounts.get(card.conceptName) ?? 0) + 1)
              }
              const concepts = Array.from(conceptCounts.entries())
              const activeConcept =
                cardConceptFilter === 'all' || conceptCounts.has(cardConceptFilter)
                  ? cardConceptFilter
                  : 'all'
              const visibleCards =
                activeConcept === 'all' ? cards : cards.filter((c) => c.conceptName === activeConcept)
              const nowIsoStr = new Date().toISOString()

              return (
                <div className="space-y-3">
                  {concepts.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setCardConceptFilter('all')}
                        className={cn(
                          'px-2.5 py-1 rounded-full border text-xs font-medium cursor-pointer transition-colors',
                          activeConcept === 'all'
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'bg-card text-muted-foreground hover:text-foreground'
                        )}
                      >
                        全部知识点 ({cards.length})
                      </button>
                      {concepts.map(([cName, cnt]) => (
                        <button
                          key={cName}
                          type="button"
                          onClick={() => setCardConceptFilter(cName)}
                          className={cn(
                            'px-2.5 py-1 rounded-full border text-xs font-medium cursor-pointer transition-colors',
                            activeConcept === cName
                              ? 'bg-primary text-primary-foreground border-primary'
                              : 'bg-card text-muted-foreground hover:text-foreground'
                          )}
                        >
                          {cName} ({cnt})
                        </button>
                      ))}
                    </div>
                  )}

                  {visibleCards.map((card) => {
                    const isDue = !card.suspended && card.dueAt <= nowIsoStr
                    return (
                      <Card key={card.id} className={card.suspended ? 'opacity-60' : ''}>
                        <CardContent className="p-4 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Badge variant="secondary">{card.cardType === 'cloze' ? 'Cloze 挖空' : '问答'}</Badge>
                              <Badge variant="outline">{card.conceptName}</Badge>
                              {isDue && <Badge variant="warning">待复习</Badge>}
                              {card.suspended && <Badge variant="warning">已暂停</Badge>}
                            </div>
                            <div className="flex items-center gap-1">
                              <Button size="sm" variant="ghost" onClick={() => void handleToggleSuspend(card)}>
                                {card.suspended ? '恢复' : '暂停'}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="text-red-600"
                                onClick={() => void handleDeleteCard(card.id)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                          <RichContent text={card.front} className="text-sm font-medium" imageClassName="max-h-44" />
                          <RichContent
                            text={card.back}
                            className="text-xs text-muted-foreground border-t pt-2"
                            imageClassName="max-h-44"
                          />
                        </CardContent>
                      </Card>
                    )
                  })}
                </div>
              )
            })()
          )}
            </>
          )}
        </TabsContent>

        {/* Tab 5: Chat Histories */}
        <TabsContent value="chats" className="space-y-4">
          {chatHistories.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-10 text-center text-sm text-muted-foreground space-y-1.5">
                <MessageSquare className="h-7 w-7 mx-auto text-muted-foreground/60 mb-2" />
                <div>暂无历史对话记录</div>
                <div className="text-xs">
                  在任意已批改测验的题目下方点击「追问 AI」或「错题追问 AI」，对话将自动保存并汇总于此。
                </div>
              </CardContent>
            </Card>
          ) : (
            (() => {
              const q = chatSearch.trim().toLowerCase()
              const filtered = q
                ? chatHistories.filter(
                    (item) =>
                      item.question.conceptName.toLowerCase().includes(q) ||
                      item.question.prompt.toLowerCase().includes(q) ||
                      item.lastUserPreview.toLowerCase().includes(q) ||
                      item.lastAssistantPreview.toLowerCase().includes(q)
                  )
                : chatHistories

              return (
                <div className="space-y-3">
                  <div className="relative">
                    <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      value={chatSearch}
                      onChange={(e) => setChatSearch(e.target.value)}
                      placeholder="按知识点、题干或对话关键词搜索..."
                      className="pl-9"
                    />
                  </div>

                  {filtered.length === 0 ? (
                    <Card className="border-dashed">
                      <CardContent className="py-8 text-center text-sm text-muted-foreground">
                        未找到匹配「{chatSearch}」的历史对话
                      </CardContent>
                    </Card>
                  ) : (
                    <div className="space-y-2.5">
                      {filtered.map((item) => (
                        <Card
                          key={item.questionId}
                          onClick={() => openChatHistory(item)}
                          className="cursor-pointer transition-colors hover:border-primary/40 hover:bg-secondary/20"
                        >
                          <CardContent className="p-4 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <Badge variant="outline" className="max-w-[220px] truncate">
                                  第 {item.question.orderIndex + 1} 题 · {item.question.conceptName}
                                </Badge>
                                <Badge variant="secondary" className="text-[11px]">
                                  {item.sessionMode === 'diagnostic'
                                    ? '摸底测验'
                                    : item.sessionMode === 'weak_focus'
                                      ? '薄弱强化'
                                      : '综合做题'}
                                </Badge>
                                {typeof item.question.isCorrect === 'boolean' && (
                                  <Badge
                                    variant={item.question.isCorrect ? 'success' : 'warning'}
                                    className="text-[11px]"
                                  >
                                    {item.question.isCorrect ? '原题正确' : '错题/待加强'}
                                  </Badge>
                                )}
                                <Badge variant="outline" className="text-[11px] gap-1">
                                  <MessageSquare className="h-3 w-3" /> {item.messageCount} 条消息
                                </Badge>
                                {item.hasGenerating && (
                                  <Badge variant="default" className="text-[11px]">
                                    后台思考中
                                  </Badge>
                                )}
                                {!item.hasGenerating && item.hasFailed && (
                                  <Badge variant="destructive" className="text-[11px]">
                                    含失败消息
                                  </Badge>
                                )}
                              </div>
                              <span className="text-xs text-muted-foreground shrink-0">
                                {new Date(item.lastMessageAt).toLocaleString()}
                              </span>
                            </div>

                            <div className="text-sm font-medium text-foreground line-clamp-2 leading-snug">
                              {item.question.prompt}
                            </div>

                            <div className="rounded-lg bg-secondary/50 px-3 py-2 space-y-1 text-xs">
                              {item.lastUserPreview && (
                                <div className="text-foreground/90 truncate">
                                  <span className="font-semibold text-primary mr-1">我：</span>
                                  {item.lastUserPreview}
                                </div>
                              )}
                              {item.lastAssistantPreview && (
                                <div className="text-muted-foreground truncate">
                                  <span className="font-semibold text-foreground/80 mr-1">助教：</span>
                                  {item.lastAssistantPreview}
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive gap-1"
                                onClick={(e) => void handleDeleteChatHistory(e, item)}
                              >
                                <Trash2 className="h-3.5 w-3.5" /> 清空
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 px-2.5 text-xs gap-1"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  navigate(`/projects/${projectId}/quiz/${item.sessionId}?questionId=${item.questionId}`)
                                }}
                              >
                                <ExternalLink className="h-3 w-3" /> 查看原卷
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="h-7 px-2.5 text-xs gap-1"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  openChatHistory(item)
                                }}
                              >
                                <MessageSquare className="h-3 w-3" /> 查看并继续追问
                              </Button>
                            </div>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  )}
                </div>
              )
            })()
          )}
        </TabsContent>
      </Tabs>

      {activeChatHistory && (
        <div
          className={cn(
            'fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-xs transition-opacity duration-200',
            chatDrawerVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          )}
          onClick={closeChatHistory}
        >
          <div
            className={cn(
              'w-full max-w-lg h-full bg-card shadow-2xl border-l overflow-hidden flex flex-col transition-transform duration-250 ease-out',
              chatDrawerVisible ? 'translate-x-0' : 'translate-x-full'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b bg-secondary/35 flex items-center justify-between gap-2 shrink-0">
              <div className="text-xs text-muted-foreground truncate">
                {new Date(activeChatHistory.sessionCreatedAt).toLocaleDateString()} 测验 · 原题第{' '}
                {activeChatHistory.question.orderIndex + 1} 题
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs gap-1 shrink-0"
                onClick={() =>
                  navigate(
                    `/projects/${projectId}/quiz/${activeChatHistory.sessionId}?questionId=${activeChatHistory.questionId}`
                  )
                }
              >
                <ExternalLink className="h-3 w-3" /> 跳转原卷
              </Button>
            </div>
            <div className="flex-1 min-h-0">
              <QuestionFollowUpChat
                projectId={projectId}
                question={activeChatHistory.question}
                questionIndex={activeChatHistory.question.orderIndex + 1}
                onClose={closeChatHistory}
              />
            </div>
          </div>
        </div>
      )}

      <Dialog open={Boolean(previewDoc)} onOpenChange={(open) => !open && setPreviewDoc(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{previewDoc?.filename}</DialogTitle>
          </DialogHeader>
          <div className="bg-secondary/50 p-4 rounded-xl max-h-[65vh] overflow-y-auto text-xs leading-relaxed">
            <RichContent text={previewDoc?.markdownContent ?? ''} preserveNewlines={false} />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
