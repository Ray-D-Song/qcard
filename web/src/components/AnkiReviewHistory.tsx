import type { ReviewHistoryLogItem, ReviewHistorySummary, ReviewRating } from '@qcard/shared'
import { ChevronDown, ChevronUp, Clock, Eye, History, RotateCcw, Search, Sparkles } from 'lucide-react'
import * as React from 'react'
import { RichContent } from '@/components/RichContent'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { getCached, setCached } from '@/lib/cache'
import { cn } from '@/lib/utils'

const RATING_META: Record<
  ReviewRating,
  { label: string; badgeVariant: 'destructive' | 'warning' | 'secondary' | 'success'; chipClass: string }
> = {
  1: { label: '重来', badgeVariant: 'destructive', chipClass: 'border-red-200 bg-red-50 text-red-700' },
  2: { label: '困难', badgeVariant: 'warning', chipClass: 'border-amber-200 bg-amber-50 text-amber-800' },
  3: { label: '良好', badgeVariant: 'secondary', chipClass: 'border-sky-200 bg-sky-50 text-sky-800' },
  4: { label: '简单', badgeVariant: 'success', chipClass: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
}

const FSRS_STATE_LABELS: Record<number, string> = {
  0: '新卡',
  1: '学习中',
  2: '复习巩固',
  3: '重学中',
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000))
  if (sec < 60) return `${sec} 秒`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分钟`
}

function formatDateTime(iso: string): string {
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return iso
  return dt.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatNextDue(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const diffHours = Math.round((ms - Date.now()) / (3600 * 1000))
  if (diffHours <= 0) return '已到期'
  if (diffHours < 24) return `${diffHours} 小时后`
  const diffDays = Math.round(diffHours / 24)
  return `${diffDays} 天后`
}

interface ReviewHistoryCachePayload {
  logs: ReviewHistoryLogItem[]
  summary: ReviewHistorySummary
}

export function AnkiReviewHistory({
  projectId,
  refreshSignal,
  onNavigateProject,
}: {
  projectId?: string | null
  refreshSignal?: number
  onNavigateProject?: (pid: string) => void
}) {
  const cacheKey = `reviewHistory:${projectId ?? 'all'}`
  const cached = getCached<ReviewHistoryCachePayload>(cacheKey)

  const [logs, setLogs] = React.useState<ReviewHistoryLogItem[]>(() => cached?.logs ?? [])
  const [summary, setSummary] = React.useState<ReviewHistorySummary>(
    () =>
      cached?.summary ?? {
        totalReviews: 0,
        todayReviews: 0,
        passRate: 0,
        avgDurationMs: 0,
        ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0 },
      }
  )
  const [loading, setLoading] = React.useState(() => !cached)
  const [ratingFilter, setRatingFilter] = React.useState<ReviewRating | 'all'>('all')
  const [search, setSearch] = React.useState('')
  const [expandedIds, setExpandedIds] = React.useState<Record<string, boolean>>({})

  const loadHistory = React.useCallback(async () => {
    try {
      const res = await api.listCardReviewHistory({
        ...(projectId ? { projectId } : {}),
        limit: 150,
      })
      setLogs(res.logs)
      setSummary(res.summary)
      setCached(cacheKey, res)
    } finally {
      setLoading(false)
    }
  }, [projectId, cacheKey])

  React.useEffect(() => {
    void loadHistory()
  }, [loadHistory, refreshSignal])

  const localTodayCount = React.useMemo(() => {
    const todayStr = new Date().toDateString()
    return logs.filter((l) => {
      const dt = new Date(l.reviewedAt)
      return !Number.isNaN(dt.getTime()) && dt.toDateString() === todayStr
    }).length
  }, [logs])

  const filteredLogs = React.useMemo(() => {
    const kw = search.trim().toLowerCase()
    return logs.filter((item) => {
      if (ratingFilter !== 'all' && item.rating !== ratingFilter) return false
      if (!kw) return true
      return (
        item.conceptName.toLowerCase().includes(kw) ||
        item.projectTitle.toLowerCase().includes(kw) ||
        item.front.toLowerCase().includes(kw) ||
        item.back.toLowerCase().includes(kw) ||
        item.userAnswer.toLowerCase().includes(kw)
      )
    })
  }, [logs, ratingFilter, search])

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  if (loading) {
    return (
      <div className="space-y-3" aria-hidden="true">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Stats Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <Card>
          <CardContent className="p-3.5 space-y-1">
            <div className="text-[11px] text-muted-foreground">累计复习次数</div>
            <div className="text-xl font-bold tracking-tight">{summary.totalReviews} 次</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 space-y-1">
            <div className="text-[11px] text-muted-foreground">今日已复习</div>
            <div className="text-xl font-bold tracking-tight text-primary">
              {Math.max(localTodayCount, summary.todayReviews)} 次
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 space-y-1">
            <div className="text-[11px] text-muted-foreground">巩固通过率（良好+简单）</div>
            <div className="text-xl font-bold tracking-tight text-emerald-600">{summary.passRate}%</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3.5 space-y-1">
            <div className="text-[11px] text-muted-foreground">平均单卡用时</div>
            <div className="text-xl font-bold tracking-tight">{formatDuration(summary.avgDurationMs)}</div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setRatingFilter('all')}
            className={cn(
              'px-2.5 py-1 rounded-full border text-xs font-medium cursor-pointer transition-colors',
              ratingFilter === 'all'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-card text-muted-foreground hover:text-foreground'
            )}
          >
            全部 ({summary.totalReviews})
          </button>
          {([1, 2, 3, 4] as ReviewRating[]).map((r) => {
            const meta = RATING_META[r]
            const active = ratingFilter === r
            return (
              <button
                key={r}
                type="button"
                onClick={() => setRatingFilter(r)}
                className={cn(
                  'px-2.5 py-1 rounded-full border text-xs font-medium cursor-pointer transition-colors',
                  active ? meta.chipClass : 'bg-card text-muted-foreground hover:text-foreground'
                )}
              >
                {meta.label} ({summary.ratingCounts[r]})
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-56">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索知识点或卡片内容..."
              className="pl-8 h-8 text-xs"
            />
          </div>
          <Button type="button" size="sm" variant="outline" className="h-8 px-2.5" onClick={() => void loadHistory()}>
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {filteredLogs.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-10 text-center space-y-2 text-muted-foreground">
            <History className="h-8 w-8 mx-auto opacity-45" />
            <div className="text-sm font-medium text-foreground">
              {summary.totalReviews === 0 ? '暂无 Anki 复习历史记录' : '没有符合筛选条件的复习记录'}
            </div>
            <p className="text-xs">
              {summary.totalReviews === 0
                ? '完成任意一张卡片的 FSRS 评分后，这里会记录复习评分、用时、作答表现与下次调度时间。'
                : '可以切换上方评分筛选或清空搜索关键词查看全部记录。'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2.5">
          {filteredLogs.map((log) => {
            const meta = RATING_META[log.rating]
            const expanded = Boolean(expandedIds[log.id])
            const nextDue = formatNextDue(log.dueAt)
            return (
              <Card key={log.id} className="overflow-hidden">
                <CardContent className="p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <Badge variant={meta.badgeVariant}>{meta.label}</Badge>
                      <Badge variant="outline" className="text-[11px]">
                        {log.conceptName}
                      </Badge>
                      <Badge variant="secondary" className="text-[11px] gap-1">
                        {log.reviewMode === 'ai_eval' ? (
                          <>
                            <Sparkles className="h-3 w-3 text-primary" />
                            AI 评估
                            {log.aiAccuracyScore !== null ? ` · ${log.aiAccuracyScore}%` : ''}
                          </>
                        ) : (
                          <>
                            <Eye className="h-3 w-3" /> 直接背诵
                          </>
                        )}
                      </Badge>
                      {!projectId && log.projectTitle && (
                        <button
                          type="button"
                          onClick={() => onNavigateProject?.(log.projectId)}
                          className="text-[11px] text-primary hover:underline cursor-pointer truncate max-w-[160px]"
                        >
                          {log.projectTitle}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground shrink-0">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" /> {formatDuration(log.durationMs)}
                      </span>
                      <span>{FSRS_STATE_LABELS[log.state] ?? '复习'}</span>
                      {nextDue && <span>下次 {nextDue}</span>}
                      <span>{formatDateTime(log.reviewedAt)}</span>
                    </div>
                  </div>

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 text-sm font-medium text-foreground">
                      <RichContent
                        text={log.front}
                        clozeMode={log.cardType === 'cloze' ? 'revealed' : 'none'}
                        imageClassName="max-h-36"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleExpand(log.id)}
                      className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 shrink-0 pt-0.5 cursor-pointer"
                    >
                      {expanded ? (
                        <>
                          收起 <ChevronUp className="h-3.5 w-3.5" />
                        </>
                      ) : (
                        <>
                          答案与记录 <ChevronDown className="h-3.5 w-3.5" />
                        </>
                      )}
                    </button>
                  </div>

                  {expanded && (
                    <div className="border-t pt-2.5 space-y-2.5 text-xs">
                      <div className="rounded-lg bg-secondary/45 px-3 py-2 text-slate-700">
                        <div className="text-[11px] font-medium text-muted-foreground mb-1">卡片背面 / 参考答案</div>
                        <RichContent text={log.back} imageClassName="max-h-40" />
                      </div>

                      {log.reviewMode === 'ai_eval' && (log.userAnswer || log.aiFeedback) && (
                        <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 space-y-1.5">
                          {log.userAnswer && (
                            <div>
                              <span className="font-medium text-foreground">当时作答：</span>
                              <span className="text-muted-foreground">{log.userAnswer}</span>
                            </div>
                          )}
                          {log.aiFeedback && (
                            <div className="text-slate-700">
                              <span className="font-medium text-foreground">AI 点评：</span>
                              <RichContent text={log.aiFeedback} inline />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
