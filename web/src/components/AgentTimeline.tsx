import type { AgentStepLog } from '@qcard/shared'
import { CheckCircle2, Circle, Loader2, XCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export function AgentTimeline({ logs }: { logs: AgentStepLog[] }) {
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
