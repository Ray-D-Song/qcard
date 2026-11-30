import type { ReviewRating } from '@qcard/shared'
import { CheckCircle2, Eye, Layers, RotateCcw } from 'lucide-react'
import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { type FlashcardItem, api } from '@/lib/api'
import { useRouter } from '@/lib/router'

function renderClozeText(text: string, reveal: boolean) {
  const parts = text.split(/(\{\{c\d+::[^}]+\}\})/g)
  return parts.map((part, idx) => {
    const match = part.match(/^\{\{c\d+::([^}:]+)(?:::([^}]+))?\}\}$/)
    if (!match) return <span key={idx}>{part}</span>
    const answer = match[1]!
    const hint = match[2]
    if (!reveal) {
      return (
        <span
          key={idx}
          className="inline-block px-2 py-0.5 mx-0.5 rounded-md bg-sky-100 text-sky-700 font-semibold border border-sky-200"
        >
          [{hint || '...'}]
        </span>
      )
    }
    return (
      <span
        key={idx}
        className="inline-block px-2 py-0.5 mx-0.5 rounded-md bg-emerald-100 text-emerald-800 font-semibold border border-emerald-300"
      >
        {answer}
      </span>
    )
  })
}

export function ReviewPage({ onDueCountChange }: { onDueCountChange?: () => void }) {
  const { navigate } = useRouter()
  const searchParams = new URLSearchParams(window.location.search)
  const projectId = searchParams.get('projectId')

  const [queue, setQueue] = React.useState<FlashcardItem[]>([])
  const [totalInitial, setTotalInitial] = React.useState(0)
  const [flipped, setFlipped] = React.useState(false)
  const [cardShownAt, setCardShownAt] = React.useState(() => Date.now())
  const [loading, setLoading] = React.useState(true)
  const [submitting, setSubmitting] = React.useState(false)

  const loadQueue = React.useCallback(async () => {
    setLoading(true)
    try {
      const res = projectId ? await api.listProjectDueCards(projectId) : await api.listAllDueCards()
      setQueue(res.cards)
      setTotalInitial(res.cards.length)
      setFlipped(false)
      setCardShownAt(Date.now())
      onDueCountChange?.()
    } finally {
      setLoading(false)
    }
  }, [projectId, onDueCountChange])

  React.useEffect(() => {
    void loadQueue()
  }, [loadQueue])

  const current = queue[0]
  const doneCount = Math.max(0, totalInitial - queue.length)

  const handleRate = async (rating: ReviewRating) => {
    if (!current || submitting) return
    setSubmitting(true)
    try {
      const durationMs = Math.max(0, Date.now() - cardShownAt)
      await api.reviewCard(current.id, rating, durationMs)
      setQueue((prev) => prev.slice(1))
      setFlipped(false)
      setCardShownAt(Date.now())
      onDueCountChange?.()
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return <div className="py-16 text-center text-muted-foreground">正在准备 FSRS 复习队列...</div>
  }

  if (!current) {
    return (
      <Card className="max-w-lg mx-auto mt-6">
        <CardContent className="py-12 text-center space-y-4">
          <div className="mx-auto h-14 w-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <div className="text-xl font-bold">今日待复习卡片已全部完成！</div>
          <p className="text-sm text-muted-foreground">
            FSRS 调度器已根据你的记忆表现自动安排下次复习时间。你也可以进入做题模式巩固薄弱知识点。
          </p>
          <div className="flex justify-center gap-2">
            <Button variant="outline" onClick={() => void loadQueue()}>
              <RotateCcw className="h-4 w-4" /> 刷新队列
            </Button>
            <Button onClick={() => navigate(projectId ? `/projects/${projectId}` : '/')}>
              返回项目库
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

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium flex items-center gap-1.5">
          <Layers className="h-4 w-4 text-sky-600" /> Anki 间隔复习
        </span>
        <span className="text-muted-foreground">
          剩余 {queue.length} / {totalInitial} 张
        </span>
      </div>
      <Progress value={(doneCount / Math.max(1, totalInitial)) * 100} />

      <Card
        onClick={() => !flipped && setFlipped(true)}
        className="min-h-[320px] sm:min-h-[360px] flex flex-col justify-between cursor-pointer active:scale-[0.995] transition-transform"
      >
        <CardContent className="p-6 flex-1 flex flex-col justify-between space-y-6">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="outline">{current.conceptName}</Badge>
            <Badge variant="secondary">{current.cardType === 'cloze' ? 'Cloze' : '问答'}</Badge>
          </div>

          <div className="my-auto text-center space-y-5">
            <div className="text-lg sm:text-xl font-medium leading-relaxed">
              {current.cardType === 'cloze' ? renderClozeText(current.front, flipped) : current.front}
            </div>

            {flipped && (
              <div className="border-t pt-5 text-base text-slate-700 leading-relaxed whitespace-pre-wrap">
                {current.back}
              </div>
            )}
          </div>

          {!flipped && (
            <div className="text-center text-xs text-muted-foreground flex items-center justify-center gap-1">
              <Eye className="h-3.5 w-3.5" /> 点击卡片显示答案
            </div>
          )}
        </CardContent>
      </Card>

      {!flipped ? (
        <Button size="lg" className="w-full h-14 text-base" onClick={() => setFlipped(true)}>
          显示答案
        </Button>
      ) : (
        <div className="grid grid-cols-4 gap-2">
          {ratings.map((item) => (
            <button
              key={item.rating}
              type="button"
              disabled={submitting}
              onClick={() => void handleRate(item.rating)}
              className={`rounded-xl border py-3 px-1 flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer min-h-[64px] ${item.color}`}
            >
              <span className="font-semibold text-sm">{item.label}</span>
              <span className="text-[11px] opacity-80">{current.intervals[item.rating]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
