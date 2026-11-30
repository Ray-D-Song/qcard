import type { ReviewRating } from '@qcard/shared'
import { CheckCircle2, Eye, Layers, RotateCcw } from 'lucide-react'
import * as React from 'react'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { type FlashcardItem, api } from '@/lib/api'
import { getCached, invalidateCached, setCached } from '@/lib/cache'
import { useRouter } from '@/lib/router'

export function ReviewPage({ onDueCountChange }: { onDueCountChange?: () => void }) {
  const { navigate } = useRouter()
  const searchParams = new URLSearchParams(window.location.search)
  const projectId = searchParams.get('projectId')
  const cacheKey = `review:${projectId ?? 'all'}`
  const cachedQueue = getCached<FlashcardItem[]>(cacheKey)

  const [queue, setQueue] = React.useState<FlashcardItem[]>(() => cachedQueue ?? [])
  const [totalInitial, setTotalInitial] = React.useState(() => cachedQueue?.length ?? 0)
  const [flipped, setFlipped] = React.useState(false)
  const [cardShownAt, setCardShownAt] = React.useState(() => Date.now())
  const [loading, setLoading] = React.useState(() => cachedQueue === undefined)
  const [submitting, setSubmitting] = React.useState(false)

  const loadQueue = React.useCallback(async () => {
    try {
      const res = projectId ? await api.listProjectDueCards(projectId) : await api.listAllDueCards()
      setQueue(res.cards)
      setTotalInitial(res.cards.length)
      setCached(cacheKey, res.cards)
      setFlipped(false)
      setCardShownAt(Date.now())
      onDueCountChange?.()
    } finally {
      setLoading(false)
    }
  }, [projectId, cacheKey, onDueCountChange])

  React.useEffect(() => {
    const existing = getCached<FlashcardItem[]>(cacheKey)
    if (existing) {
      setQueue(existing)
      setTotalInitial(existing.length)
      setLoading(false)
    } else {
      setLoading(true)
    }
    void loadQueue()
  }, [cacheKey, loadQueue])

  const current = queue[0]
  const doneCount = Math.max(0, totalInitial - queue.length)

  const handleRate = async (rating: ReviewRating) => {
    if (!current || submitting) return
    setSubmitting(true)
    try {
      const durationMs = Math.max(0, Date.now() - cardShownAt)
      await api.reviewCard(current.id, rating, durationMs)
      setQueue((prev) => {
        const next = prev.slice(1)
        setCached(cacheKey, next)
        return next
      })
      invalidateCached('projects')
      if (projectId) invalidateCached(`project:${projectId}`)
      setFlipped(false)
      setCardShownAt(Date.now())
      onDueCountChange?.()
    } finally {
      setSubmitting(false)
    }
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
          <Layers className="h-4 w-4 text-primary" /> Anki 间隔复习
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
