import {
  CLOUDFLARE_AI_PRESETS,
  CLOUDFLARE_AUX_AI_PRESETS,
  DEFAULT_CF_AI_MODEL,
  DEFAULT_CF_AUX_MODEL,
} from '@qcard/shared'
import { CheckCircle2, Cpu, Eye, LogOut, User } from 'lucide-react'
import * as React from 'react'
import { OpenAiCompatibleFields } from '@/components/OpenAiCompatibleFields'
import { VisionCapabilityRow, useCfModelVision } from '@/components/VisionCapabilityRow'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/contexts/AuthContext'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

export function SettingsPage() {
  const { user, capabilities, refresh, logout } = useAuth()
  const [loggingOut, setLoggingOut] = React.useState(false)
  const [mode, setMode] = React.useState<'system' | 'cloudflare_ai' | 'openai_compatible'>(
    user?.aiConfig?.mode ?? 'system'
  )
  const [baseUrl, setBaseUrl] = React.useState(user?.aiConfig?.baseUrl ?? '')
  const [apiKey, setApiKey] = React.useState(user?.aiConfig?.apiKey ?? '')
  const [model, setModel] = React.useState(user?.aiConfig?.model ?? DEFAULT_CF_AI_MODEL)
  const [auxModel, setAuxModel] = React.useState(user?.aiConfig?.auxModel ?? DEFAULT_CF_AUX_MODEL)
  const [supportsVision, setSupportsVision] = React.useState(Boolean(user?.aiConfig?.supportsVision))
  const [saving, setSaving] = React.useState(false)
  const [savedMsg, setSavedMsg] = React.useState('')
  const [error, setError] = React.useState('')
  const cfVisionState = useCfModelVision(model, mode === 'cloudflare_ai')

  React.useEffect(() => {
    if (user?.aiConfig) {
      setMode(user.aiConfig.mode)
      setBaseUrl(user.aiConfig.baseUrl)
      setApiKey(user.aiConfig.apiKey)
      setModel(user.aiConfig.model || DEFAULT_CF_AI_MODEL)
      setAuxModel(user.aiConfig.auxModel || DEFAULT_CF_AUX_MODEL)
      setSupportsVision(Boolean(user.aiConfig.supportsVision))
    }
  }, [user])

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    setSavedMsg('')
    try {
      await api.updateMyAiConfig({
        mode,
        baseUrl: mode === 'openai_compatible' ? baseUrl : '',
        apiKey: mode === 'openai_compatible' ? apiKey : '',
        model,
        auxModel,
        supportsVision:
          mode === 'cloudflare_ai'
            ? cfVisionState.supportsVision
            : mode === 'openai_compatible'
              ? supportsVision
              : false,
      })
      await refresh()
      setSavedMsg('个人 AI 模型设置已保存')
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">设置</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          管理当前登录账号与个人 AI 模型配置
        </p>
      </div>

      {/* Account Card */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <User className="h-4 w-4 text-primary" /> 账号信息
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm truncate">{user?.name}</span>
              <Badge variant={user?.role === 'admin' ? 'default' : 'secondary'} className="text-[11px]">
                {user?.role === 'admin' ? '管理员' : '成员'}
              </Badge>
            </div>
            <div className="text-xs text-muted-foreground truncate">{user?.email}</div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loggingOut}
            onClick={() => {
              setLoggingOut(true)
              void logout().finally(() => setLoggingOut(false))
            }}
            className="text-destructive border-destructive/30 hover:bg-destructive/10 hover:text-destructive shrink-0"
          >
            <LogOut className="h-4 w-4" />
            {loggingOut ? '正在退出...' : '退出登录'}
          </Button>
        </CardContent>
      </Card>

      {/* AI Model Settings Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Cpu className="h-4 w-4 text-primary" /> AI 模型设置
          </CardTitle>
          <CardDescription>
            默认继承系统全局配置；你也可以随时切换为自选 Cloudflare AI 模型或填写自己的 OpenAI 兼容 API Key（仅对当前账号生效）。
          </CardDescription>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSave} className="space-y-5">
            <div className="grid gap-2.5">
              {[
                {
                  id: 'system' as const,
                  title: '跟随系统默认配置（推荐）',
                  desc: capabilities.hasCloudflareAiBinding
                    ? '当前部署于 Cloudflare Workers，系统默认使用 Workers AI'
                    : '由管理员或环境变量统一配置默认模型',
                },
                {
                  id: 'cloudflare_ai' as const,
                  title: '指定 Cloudflare Workers AI 模型',
                  desc: '在 Worker 部署环境下自由切换 Llama / Qwen / DeepSeek 模型',
                },
                {
                  id: 'openai_compatible' as const,
                  title: '自定义 OpenAI 兼容接口（BYOK）',
                  desc: '支持 OpenAI、DeepSeek、OpenRouter、Gemini 兼容端点或本地 Ollama',
                },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMode(opt.id)}
                  className={cn(
                    'text-left rounded-xl border p-4 transition-all cursor-pointer',
                    mode === opt.id ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-secondary/60'
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-sm">{opt.title}</span>
                    {mode === opt.id && <Badge>已选中</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">{opt.desc}</p>
                </button>
              ))}
            </div>

            {mode === 'system' && (
              <div className="rounded-xl border bg-secondary/35 p-3.5 flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-sm font-medium flex items-center gap-2">
                    <Eye className="h-4 w-4 text-primary" />
                    <span>图片多模态能力（继承自系统全局配置）</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {capabilities.systemSupportsVision
                      ? '当前全局模型支持图片输入，答题与追问对话可使用 Ctrl+V / 拖拽上传手写图片。'
                      : '当前全局模型未开启图片多模态；如你手头有视觉模型，可切换到上方「Workers AI」或「OpenAI 兼容接口」使用。'}
                  </p>
                </div>
                <Badge variant={capabilities.systemSupportsVision ? 'success' : 'outline'} className="shrink-0">
                  {capabilities.systemSupportsVision ? '已支持图片' : '仅文本'}
                </Badge>
              </div>
            )}

            {mode === 'cloudflare_ai' && (
              <div className="space-y-4 rounded-xl bg-secondary/50 p-4">
                <div className="space-y-2.5">
                  <div>
                    <label className="text-sm font-medium block">主模型（Workers AI）</label>
                    <span className="text-xs text-muted-foreground">用于出题、批改、记忆档案与错题追问</span>
                  </div>
                  <div className="grid gap-2">
                    {CLOUDFLARE_AI_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setModel(preset.id)}
                        className={cn(
                          'text-left rounded-lg border bg-card p-3 transition-colors cursor-pointer',
                          model === preset.id ? 'border-primary ring-1 ring-primary' : 'hover:bg-secondary'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-sm">{preset.label}</span>
                          <Badge variant={preset.supportsVision ? 'success' : 'outline'} className="text-[10px] shrink-0">
                            {preset.supportsVision ? '支持图片多模态' : '仅文本'}
                          </Badge>
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5">{preset.description}</div>
                        <div className="text-[11px] font-mono text-slate-500 mt-1">{preset.id}</div>
                      </button>
                    ))}
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">或手动输入其它主模型 ID</label>
                    <Input value={model} onChange={(e) => setModel(e.target.value)} />
                  </div>
                </div>

                <VisionCapabilityRow mode="cloudflare_ai" cfModel={model} />

                <div className="space-y-2.5 pt-3 border-t border-border/70">
                  <div>
                    <label className="text-sm font-medium block">辅助模型（轻量快模型）</label>
                    <span className="text-xs text-muted-foreground">用于生成快速提问选项等轻量低延迟任务</span>
                  </div>
                  <div className="grid gap-2">
                    {CLOUDFLARE_AUX_AI_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setAuxModel(preset.id)}
                        className={cn(
                          'text-left rounded-lg border bg-card p-3 transition-colors cursor-pointer',
                          auxModel === preset.id ? 'border-primary ring-1 ring-primary' : 'hover:bg-secondary'
                        )}
                      >
                        <div className="font-medium text-sm">{preset.label}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">{preset.description}</div>
                        <div className="text-[11px] font-mono text-slate-500 mt-1">{preset.id}</div>
                      </button>
                    ))}
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-muted-foreground">或手动输入其它辅助模型 ID</label>
                    <Input value={auxModel} onChange={(e) => setAuxModel(e.target.value)} />
                  </div>
                </div>
              </div>
            )}

            {mode === 'openai_compatible' && (
              <div className="rounded-xl bg-secondary/50 p-4">
                <OpenAiCompatibleFields
                  baseUrl={baseUrl}
                  onBaseUrlChange={setBaseUrl}
                  apiKey={apiKey}
                  onApiKeyChange={setApiKey}
                  model={model}
                  onModelChange={setModel}
                  auxModel={auxModel}
                  onAuxModelChange={setAuxModel}
                  supportsVision={supportsVision}
                  onSupportsVisionChange={setSupportsVision}
                  onTestConfig={api.testMyAiConfig}
                  requireFields
                />
              </div>
            )}

            {error && <div className="rounded-lg bg-red-50 text-red-700 px-3 py-2 text-sm">{error}</div>}
            {savedMsg && (
              <div className="rounded-lg bg-emerald-50 text-emerald-700 px-3 py-2 text-sm flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" /> {savedMsg}
              </div>
            )}

            <Button type="submit" disabled={saving} className="w-full sm:w-auto">
              {saving ? '保存中...' : '保存配置'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
