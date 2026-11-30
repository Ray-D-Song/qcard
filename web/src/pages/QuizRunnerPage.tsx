import { ArrowLeft, BrainCircuit, CheckCircle2, Sparkles, XCircle } from 'lucide-react'
import * as React from 'react'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { type MemoryProfileDetail, type QuizQuestionItem, api } from '@/lib/api'
import { useRouter } from '@/lib/router'
import { cn } from '@/lib/utils'

export function QuizRunnerPage({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const { navigate } = useRouter()
  const [session, setSession] = React.useState<{
    id: string
    mode: string
    status: 'in_progress' | 'completed'
    score: number | null
    aiFeedback: string
  } | null>(null)
  const [questions, setQuestions] = React.useState<QuizQuestionItem[]>([])
  const [answers, setAnswers] = React.useState<Record<string, string>>({})
  const [updatedProfile, setUpdatedProfile] = React.useState<MemoryProfileDetail | null>(null)
  const [deltaSummary, setDeltaSummary] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const [submitting, setSubmitting] = React.useState(false)
  const [generatingCards, setGeneratingCards] = React.useState(false)
  const [error, setError] = React.useState('')

  React.useEffect(() => {
    api
      .getQuiz(sessionId)
      .then((res) => {
        setSession(res.session)
        setQuestions(res.questions)
        const init: Record<string, string> = {}
        for (const q of res.questions) {
          if (q.userAnswer) init[q.id] = q.userAnswer
        }
        setAnswers(init)
      })
      .catch((err) => setError(err instanceof Error ? err.message : '加载测验失败'))
      .finally(() => setLoading(false))
  }, [sessionId])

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
      setSession((prev) =>
        prev
          ? {
              ...prev,
              status: 'completed',
              score: res.score,
              aiFeedback: res.deltaSummary,
            }
          : null
      )
      setQuestions(res.questions)
      setUpdatedProfile(res.memoryProfile)
      setDeltaSummary(res.deltaSummary)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (err) {
      setError(err instanceof Error ? err.message : '批改失败')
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

  if (loading) return <div className="py-12 text-center text-muted-foreground">正在加载题目...</div>
  if (!session) return <div className="py-12 text-center text-red-600">{error || '测验不存在'}</div>

  const isCompleted = session.status === 'completed'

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
        <Badge variant={session.mode === 'diagnostic' ? 'default' : 'secondary'}>
          {session.mode === 'diagnostic'
            ? '摸底建档测验'
            : session.mode === 'weak_focus'
              ? '薄弱项强化'
              : '综合做题模式'}
        </Badge>
      </div>

      {!isCompleted && (
        <Card>
          <CardContent className="p-4 space-y-2">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>答题进度</span>
              <span>
                {answeredCount} / {questions.length} 题
              </span>
            </div>
            <Progress value={(answeredCount / Math.max(1, questions.length)) * 100} />
          </CardContent>
        </Card>
      )}

      {isCompleted && (
        <Card className="border-sky-200 bg-gradient-to-br from-sky-50 to-white">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BrainCircuit className="h-5 w-5 text-sky-600" />
                <CardTitle>
                  {updatedProfile ? `记忆档案已更新至 v${updatedProfile.version}` : '测验已完成'}
                </CardTitle>
              </div>
              <div className="text-2xl font-bold text-sky-600">{Math.round(session.score ?? 0)} 分</div>
            </div>
            <CardDescription className="text-slate-700 mt-2">
              {deltaSummary || session.aiFeedback}
            </CardDescription>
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
        {questions.map((q, idx) => (
          <Card key={q.id}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <Badge variant="outline">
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
                          !isCompleted && selected && 'border-sky-600 bg-sky-50 text-sky-900 font-medium ring-1 ring-sky-600',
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
                <div className="rounded-xl bg-secondary/60 p-3 text-xs space-y-1">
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
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {error && <div className="rounded-lg bg-red-50 text-red-700 px-3 py-2 text-sm">{error}</div>}

      {!isCompleted && (
        <Button size="lg" className="w-full" disabled={submitting} onClick={() => void handleSubmit()}>
          {submitting ? 'AI 正在批改并更新记忆档案...' : '提交答卷并生成/修正记忆档案'}
        </Button>
      )}
    </div>
  )
}
