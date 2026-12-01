import type { OpenAiConfigTestResult, OpenAiTestInput, OpenAiTestProbeResult } from '@qcard/shared'
import { CheckCircle2, Eye, KeyRound, Loader2, PlugZap, XCircle } from 'lucide-react'
import * as React from 'react'
import { VisionCapabilityRow } from '@/components/VisionCapabilityRow'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

interface OpenAiCompatibleFieldsProps {
  baseUrl: string
  onBaseUrlChange: (value: string) => void
  apiKey: string
  onApiKeyChange: (value: string) => void
  model: string
  onModelChange: (value: string) => void
  auxModel: string
  onAuxModelChange: (value: string) => void
  supportsVision: boolean
  onSupportsVisionChange: (next: boolean) => void
  onTestConfig: (input: OpenAiTestInput) => Promise<OpenAiConfigTestResult>
  requireFields?: boolean
  modelPlaceholder?: string
  auxModelPlaceholder?: string
}

function ProbeResultRow({
  label,
  probe,
  extraBadge,
}: {
  label: string
  probe: OpenAiTestProbeResult
  extraBadge?: string
}) {
  return (
    <div
      className={cn(
        'rounded-lg border px-3 py-2 text-xs space-y-1',
        probe.ok ? 'border-emerald-200 bg-emerald-50/60 text-emerald-950' : 'border-red-200 bg-red-50/70 text-red-950'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium">
          {probe.ok ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
          ) : (
            <XCircle className="h-3.5 w-3.5 text-red-600 shrink-0" />
          )}
          <span>{label}</span>
          <span className="font-mono text-[11px] opacity-75">({probe.model})</span>
        </div>
        <div className="flex items-center gap-1.5">
          {extraBadge && (
            <Badge variant={probe.ok ? 'success' : 'outline'} className="text-[10px]">
              {extraBadge}
            </Badge>
          )}
          <span className="text-[11px] opacity-75">{probe.latencyMs} ms</span>
        </div>
      </div>
      {probe.replyPreview && (
        <div className="text-[11px] opacity-85 truncate">模型回复：{probe.replyPreview}</div>
      )}
      {probe.error && <div className="text-[11px] text-red-700 break-words">{probe.error}</div>}
    </div>
  )
}

export function OpenAiCompatibleFields({
  baseUrl,
  onBaseUrlChange,
  apiKey,
  onApiKeyChange,
  model,
  onModelChange,
  auxModel,
  onAuxModelChange,
  supportsVision,
  onSupportsVisionChange,
  onTestConfig,
  requireFields = false,
  modelPlaceholder = 'gpt-4o / deepseek-chat / gemini-2.5-flash',
  auxModelPlaceholder = 'gpt-4o-mini / qwen-turbo（留空则回退主模型）',
}: OpenAiCompatibleFieldsProps) {
  const [testingMode, setTestingMode] = React.useState<'connection' | 'vision' | null>(null)
  const [testResult, setTestResult] = React.useState<OpenAiConfigTestResult | null>(null)
  const [testError, setTestError] = React.useState('')

  React.useEffect(() => {
    setTestResult(null)
    setTestError('')
  }, [baseUrl, apiKey, model, auxModel])

  const handleTest = async (testVision: boolean) => {
    const trimmedUrl = baseUrl.trim()
    const trimmedModel = model.trim()
    if (!trimmedUrl) {
      setTestError('请先填写 API Base URL')
      setTestResult(null)
      return
    }
    if (!trimmedModel) {
      setTestError('请先填写主模型名称')
      setTestResult(null)
      return
    }
    if (!apiKey.trim()) {
      setTestError('请先填写 API Key')
      setTestResult(null)
      return
    }

    setTestingMode(testVision ? 'vision' : 'connection')
    setTestError('')
    setTestResult(null)

    try {
      const res = await onTestConfig({
        baseUrl: trimmedUrl,
        apiKey,
        model: trimmedModel,
        auxModel: auxModel.trim(),
        testVision,
      })
      setTestResult(res)
      if (res.vision) {
        onSupportsVisionChange(res.vision.ok)
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : '测试请求失败')
    } finally {
      setTestingMode(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-sm font-medium">API Base URL</label>
        <Input
          required={requireFields}
          placeholder="https://api.openai.com/v1"
          value={baseUrl}
          onChange={(e) => onBaseUrlChange(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <label className="text-sm font-medium flex items-center gap-1.5">
          <KeyRound className="h-3.5 w-3.5" /> API Key
        </label>
        <Input
          type="password"
          placeholder="sk-..."
          value={apiKey}
          onChange={(e) => onApiKeyChange(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <label className="text-sm font-medium">主模型名称（出题 / 批改 / 追问）</label>
        <Input
          required={requireFields}
          placeholder={modelPlaceholder}
          value={model}
          onChange={(e) => onModelChange(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <label className="text-sm font-medium">辅助模型名称（快速提问选项等，选填）</label>
        <Input
          placeholder={auxModelPlaceholder}
          value={auxModel}
          onChange={(e) => onAuxModelChange(e.target.value)}
        />
      </div>

      <VisionCapabilityRow
        mode="openai_compatible"
        checked={supportsVision}
        onCheckedChange={onSupportsVisionChange}
      />

      <div className="rounded-xl border border-border/80 bg-card/80 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            保存前可实时检测端点连通性、辅助模型与图片多模态识图能力
          </span>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={testingMode !== null}
              onClick={() => void handleTest(false)}
              className="gap-1.5"
            >
              {testingMode === 'connection' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlugZap className="h-3.5 w-3.5" />
              )}
              {testingMode === 'connection' ? '测试连接中...' : '测试连接'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={testingMode !== null}
              onClick={() => void handleTest(true)}
              className="gap-1.5"
            >
              {testingMode === 'vision' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Eye className="h-3.5 w-3.5" />
              )}
              {testingMode === 'vision' ? '测试连接与识图中...' : '测试连接与多模态'}
            </Button>
          </div>
        </div>

        {testError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 flex items-center gap-1.5">
            <XCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{testError}</span>
          </div>
        )}

        {testResult && (
          <div className="space-y-1.5">
            <ProbeResultRow label="主模型连接" probe={testResult.connection} />
            {testResult.auxConnection && (
              <ProbeResultRow label="辅助模型连接" probe={testResult.auxConnection} />
            )}
            {testResult.vision && (
              <ProbeResultRow
                label="图片多模态识图"
                probe={testResult.vision}
                extraBadge={testResult.vision.ok ? '已自动开启识图开关' : '已自动关闭识图开关'}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
