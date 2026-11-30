import type { AgentStepLog, QuizStatus } from '@qcard/shared'
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  BrainCircuit,
  CheckCircle2,
  Circle,
  Loader2,
  MessageSquare,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react'
import * as React from 'react'
import { QuestionFollowUpChat } from '@/components/QuestionFollowUpChat'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { type MemoryProfileDetail, type QuizQuestionItem, api } from '@/lib/api'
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
                    <Badge key={idx} variant="secondary" className="text-[11px] font-normal">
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

export function QuizRunnerPage({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const { navigate } = useRouter()
  const [session, setSession] = React.useState<{
    id: string
    mode: string
    status: QuizStatus
    questionCount: number
    score: number | null
    aiFeedback: string
    generationLogs: AgentStepLog[]
    createdAt: string
  } | null>(null)
  const [questions, setQuestions] = React.useState<QuizQuestionItem[]>([])
  const [answers, setAnswers] = React.useState<Record<string, string>>({})
  const [updatedProfile, setUpdatedProfile] = React.useState<MemoryProfileDetail | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [submitting, setSubmitting] = React.useState(false)
  const [generatingCards, setGeneratingCards] = React.useState(false)
  const [elapsedSec, setElapsedSec] = React.useState(0)
  const [phaseStartedAt, setPhaseStartedAt] = React.useState<number>(() => Date.now())
  const [activeChatQuestionId, setActiveChatQuestionId] = React.useState<string | null>(null)
  const [error, setError] = React.useState('')

  const fetchQuiz = React.useCallback(async () => {
    const res = await api.getQuiz(sessionId)
    setSession(res.session)
    setQuestions(res.questions)
    if (res.memoryProfile) {
      setUpdatedProfile(res.memoryProfile)
    }
    setAnswers((prev) => {
      if (Object.keys(prev).length > 0) return prev
      const init: Record<string, string> = {}
      for (const q of res.questions) {
        if (q.userAnswer) init[q.id] = q.userAnswer
      }
      return init
    })
    return res
  }, [sessionId])

  React.useEffect(() => {
    setLoading(true)
    fetchQuiz()
      .then((res) => {
        const logs = res.session.generationLogs ?? []
        const firstTs = logs[0]?.updatedAt ? Date.parse(logs[0].updatedAt) : Date.parse(res.session.createdAt)
        setPhaseStartedAt(Number.isFinite(firstTs) ? firstTs : Date.now())
      })
      .catch((err) => setError(err instanceof Error ? err.message : '加载测验失败'))
      .finally(() => setLoading(false))
  }, [fetchQuiz])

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

  const answeredCount = questions.filter((q) => (answers[q.id] ?? '').trim().length > 0).length

  const handleSubmit = async () => {
    setSubmitting(true)
    setError('')
    try {
      const payload = questions.map((q) => ({
        questionId: q.id,
        userAnswer: answers[q.id] ?? '',
      }))
      const res = await api.submitQuiz(sessionId, payload)
      setPhaseStartedAt(Date.now())
      setSession((prev) =>
        prev
          ? {
              ...prev,
              status: res.session.status,
              aiFeedback: '',
              generationLogs: res.session.generationLogs,
            }
          : null
      )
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
      navigate(`/projects/${projectId}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '制卡失败')
    } finally {
      setGeneratingCards(false)
    }
  }

  const handleDeleteFailed = async () => {
    await api.deleteQuiz(sessionId)
    navigate(`/projects/${projectId}`)
  }

  if (loading) return <div className="py-12 text-center text-muted-foreground">正在连接测验状态...</div>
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
                <Button variant="outline" className="text-red-600" onClick={() => void handleDeleteFailed()}>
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

  return (
    <div className={cn('mx-auto', activeChatQuestion ? 'max-w-6xl lg:flex lg:items-start lg:gap-6' : 'max-w-2xl')}>
      <div className="flex-1 min-w-0 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate(`/projects/${projectId}`)}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" /> 返回项目
        </button>
        <Badge variant={session.mode === 'diagnostic' ? 'default' : 'secondary'}>
          {session.mode === 'diagnostic'
            ? '摸底建档测验'
            : session.mode === 'weak_focus'
              ? '薄弱项强化'
              : '综合做题模式'}
        </Badge>
      </div>

      {!isCompleted && (
        <Card className="sticky top-14 md:top-3 z-20 bg-card/95 backdrop-blur-md shadow-xs border-border">
          <CardContent className="p-3.5 sm:p-4 space-y-2">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span className="font-medium text-foreground">答题进度</span>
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
          <CardContent className="flex flex-wrap gap-2">
            <Button disabled={generatingCards} onClick={() => void handleGenerateCards()}>
              <Sparkles className="h-4 w-4" />
              {generatingCards ? 'AI 正在制卡...' : '按最新档案生成 Anki 记忆卡'}
            </Button>
            <Button variant="outline" onClick={() => navigate(`/projects/${projectId}`)}>
              查看完整记忆档案
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="space-y-4">
        {questions.map((q, idx) => {
          const isChatSelected = activeChatQuestion?.id === q.id
          return (
          <Card
            key={q.id}
            className={cn(isChatSelected && 'border-primary ring-2 ring-primary/20')}
          >
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <Badge variant="outline" className="min-w-0 max-w-full truncate">
                  第 {idx + 1} 题 · {q.conceptName}
                </Badge>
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
              <CardTitle className="text-base leading-relaxed mt-2 font-medium">
                <RichContent text={q.prompt} />
              </CardTitle>
            </CardHeader>

            <CardContent className="space-y-3">
              {q.questionType === 'short_answer' ? (
                <Textarea
                  disabled={isCompleted}
                  placeholder="输入你的理解或关键要点..."
                  value={answers[q.id] ?? ''}
                  onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                />
              ) : (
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
                        onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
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
                      {isChatSelected ? '收起对话框' : q.isCorrect ? '追问 AI' : '错题追问 AI'}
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

      {activeChatQuestion && (
        <>
          {/* Desktop Right Docked Chat Panel */}
          <aside className="hidden lg:block lg:w-[420px] xl:w-[460px] shrink-0 lg:sticky lg:top-6 lg:h-[calc(100dvh-3.5rem)] rounded-xl border bg-card shadow-md overflow-hidden">
            <QuestionFollowUpChat
              question={activeChatQuestion}
              questionIndex={activeChatIdx + 1}
              onClose={() => setActiveChatQuestionId(null)}
            />
          </aside>

          {/* Mobile / Tablet Slide-over Right Drawer */}
          <div
            className="fixed inset-0 z-50 lg:hidden flex justify-end bg-black/45 backdrop-blur-xs"
            onClick={() => setActiveChatQuestionId(null)}
          >
            <div
              className="w-full max-w-md h-full bg-card shadow-2xl border-l overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <QuestionFollowUpChat
                question={activeChatQuestion}
                questionIndex={activeChatIdx + 1}
                onClose={() => setActiveChatQuestionId(null)}
              />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
