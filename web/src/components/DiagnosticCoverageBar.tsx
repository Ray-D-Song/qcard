import { Compass, RefreshCw, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'

interface DiagnosticCoverageBarProps {
  coverage: number
  note?: string
  evaluating?: boolean
  onReevaluate?: () => void
  compact?: boolean
  className?: string
}

export function DiagnosticCoverageBar({
  coverage,
  note,
  evaluating = false,
  onReevaluate,
  compact = false,
  className,
}: DiagnosticCoverageBarProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(coverage || 0)))

  return (
    <div
      className={cn(
        'rounded-xl border border-indigo-200/70 bg-indigo-50/45 p-3 space-y-2',
        compact && 'p-2.5 space-y-1.5',
        className
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Compass className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
          <span className="text-xs font-medium text-foreground">摸底进度</span>
          <Badge variant="secondary" className="text-[10px] gap-1 px-1.5 py-0 font-normal bg-white/80">
            <Sparkles className="h-2.5 w-2.5 text-indigo-600" /> Agent 评估
          </Badge>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs font-semibold text-indigo-700">{clamped}%</span>
          {onReevaluate && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={evaluating}
              onClick={onReevaluate}
              className="h-6 px-2 text-[11px] text-indigo-700 hover:text-indigo-900 hover:bg-indigo-100/70"
              title="让 AI Agent 根据最新资料与做题记录重新评估覆盖率"
            >
              <RefreshCw className={cn('h-3 w-3', evaluating && 'animate-spin')} />
              {evaluating ? '评估中...' : '重新评估'}
            </Button>
          )}
        </div>
      </div>

      <Progress value={clamped} className="bg-indigo-100/80" indicatorClassName="bg-indigo-600" />

      {note && <p className="text-[11px] text-muted-foreground leading-relaxed">{note}</p>}
    </div>
  )
}
