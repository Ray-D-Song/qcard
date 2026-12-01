import {
  CF_KNOWN_TEXT_ONLY_MODELS,
  CF_KNOWN_VISION_MODELS,
  detectCloudflareAiVision,
} from '@qcard/shared'
import { Eye, Sparkles } from 'lucide-react'
import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

export function useCfModelVision(model: string, active: boolean) {
  const normalized = model.trim().toLowerCase()
  const isKnownStatic = CF_KNOWN_VISION_MODELS.has(normalized) || CF_KNOWN_TEXT_ONLY_MODELS.has(normalized)

  const [state, setState] = React.useState<{
    supportsVision: boolean
    source: 'catalog' | 'heuristic'
    checking: boolean
  }>(() => ({
    supportsVision: detectCloudflareAiVision(model),
    source: isKnownStatic ? 'catalog' : 'heuristic',
    checking: false,
  }))

  React.useEffect(() => {
    const instant = detectCloudflareAiVision(model)
    if (!active || !normalized || isKnownStatic) {
      setState({
        supportsVision: instant,
        source: isKnownStatic ? 'catalog' : 'heuristic',
        checking: false,
      })
      return
    }

    setState({ supportsVision: instant, source: 'heuristic', checking: true })
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      api
        .cfModelVision(model.trim(), controller.signal)
        .then((res) => {
          setState({ supportsVision: res.supportsVision, source: res.source, checking: false })
        })
        .catch((err) => {
          if ((err as { name?: string })?.name === 'AbortError') return
          setState({ supportsVision: instant, source: 'heuristic', checking: false })
        })
    }, 250)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [model, normalized, active, isKnownStatic])

  return state
}

interface VisionCapabilityRowProps {
  mode: 'cloudflare_ai' | 'openai_compatible'
  cfModel?: string
  checked?: boolean
  onCheckedChange?: (next: boolean) => void
}

export function VisionCapabilityRow({
  mode,
  cfModel = '',
  checked = false,
  onCheckedChange,
}: VisionCapabilityRowProps) {
  const cfState = useCfModelVision(cfModel, mode === 'cloudflare_ai')
  const isCf = mode === 'cloudflare_ai'
  const effectiveChecked = isCf ? cfState.supportsVision : checked

  return (
    <div
      className={cn(
        'rounded-xl border p-3.5 flex items-center justify-between gap-4 transition-colors',
        effectiveChecked ? 'border-emerald-200 bg-emerald-50/40' : 'border-border bg-background/80'
      )}
    >
      <div className="space-y-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Eye className={cn('h-4 w-4 shrink-0', effectiveChecked ? 'text-emerald-600' : 'text-muted-foreground')} />
          <span className="text-sm font-medium">图片多模态支持（手写答题 / 对话传图）</span>
          {isCf && (
            <Badge variant="secondary" className="text-[11px] gap-1 font-normal">
              <Sparkles className="h-3 w-3 text-primary" /> CF AI 自动识别
            </Badge>
          )}
          <Badge variant={effectiveChecked ? 'success' : 'outline'} className="text-[11px]">
            {isCf && cfState.checking ? '识别中...' : effectiveChecked ? '支持图片输入' : '仅文本'}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {isCf
            ? `已根据 Cloudflare Workers AI 模型规格自动识别（${cfState.source === 'catalog' ? '目录能力匹配' : '模型名智能推断'}）。支持图片时，答题与追问对话将开放图片上传（Ctrl+V / 拖拽）。`
            : '如 GPT-4o、Claude、Gemini、Qwen-VL 等视觉模型请开启；开启后答题和追问对话支持 Ctrl+V 粘贴、拖拽或上传手写图片。'}
        </p>
      </div>
      <Switch
        checked={effectiveChecked}
        disabled={isCf}
        aria-label="图片多模态支持"
        onCheckedChange={onCheckedChange}
      />
    </div>
  )
}
