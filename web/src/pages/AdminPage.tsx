import {
  CLOUDFLARE_AI_PRESETS,
  CLOUDFLARE_AUX_AI_PRESETS,
  DEFAULT_CF_AI_MODEL,
  DEFAULT_CF_AUX_MODEL,
} from '@qcard/shared'
import { CheckCircle2, ShieldCheck, Users } from 'lucide-react'
import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { VisionCapabilityRow, useCfModelVision } from '@/components/VisionCapabilityRow'
import { useAuth } from '@/contexts/AuthContext'
import { api } from '@/lib/api'
import { getCached, setCached } from '@/lib/cache'

interface AdminDashboardCache {
  registrationEnabled: boolean
  systemAi: {
    mode: 'system' | 'cloudflare_ai' | 'openai_compatible'
    baseUrl: string
    apiKey: string
    model: string
    auxModel: string
    supportsVision: boolean
    hasCfBinding: boolean
  }
  stats: { usersCount: number; projectsCount: number }
  users: Array<{ id: string; email: string; name: string; role: 'admin' | 'user'; createdAt: string }>
}

export function AdminPage() {
  const { refresh: refreshAuth } = useAuth()
  const cached = getCached<AdminDashboardCache>('admin:dashboard')
  const [registrationEnabled, setRegistrationEnabled] = React.useState(cached?.registrationEnabled ?? true)
  const [systemAiMode, setSystemAiMode] = React.useState<'system' | 'cloudflare_ai' | 'openai_compatible'>(
    cached?.systemAi.mode ?? 'cloudflare_ai'
  )
  const [systemAiBaseUrl, setSystemAiBaseUrl] = React.useState(cached?.systemAi.baseUrl ?? '')
  const [systemAiApiKey, setSystemAiApiKey] = React.useState(cached?.systemAi.apiKey ?? '')
  const [systemAiModel, setSystemAiModel] = React.useState(cached?.systemAi.model || DEFAULT_CF_AI_MODEL)
  const [systemAiAuxModel, setSystemAiAuxModel] = React.useState(cached?.systemAi.auxModel || DEFAULT_CF_AUX_MODEL)
  const [systemAiSupportsVision, setSystemAiSupportsVision] = React.useState(cached?.systemAi.supportsVision ?? false)
  const [hasCfBinding, setHasCfBinding] = React.useState(cached?.systemAi.hasCfBinding ?? false)
  const cfVisionState = useCfModelVision(systemAiModel, systemAiMode === 'cloudflare_ai')
  const [stats, setStats] = React.useState(cached?.stats ?? { usersCount: 0, projectsCount: 0 })
  const [users, setUsers] = React.useState<AdminDashboardCache['users']>(cached?.users ?? [])
  const [loading, setLoading] = React.useState(!cached)
  const [saving, setSaving] = React.useState(false)
  const [msg, setMsg] = React.useState('')

  const load = React.useCallback(async () => {
    try {
      const [settingsRes, usersRes] = await Promise.all([api.adminSettings(), api.adminUsers()])
      const next: AdminDashboardCache = {
        registrationEnabled: settingsRes.registrationEnabled,
        systemAi: {
          mode: settingsRes.systemAi.mode,
          baseUrl: settingsRes.systemAi.baseUrl,
          apiKey: settingsRes.systemAi.apiKey,
          model: settingsRes.systemAi.model || DEFAULT_CF_AI_MODEL,
          auxModel: settingsRes.systemAi.auxModel || DEFAULT_CF_AUX_MODEL,
          supportsVision: Boolean(settingsRes.systemAi.supportsVision),
          hasCfBinding: settingsRes.systemAi.hasCfBinding,
        },
        stats: settingsRes.stats,
        users: usersRes.users,
      }
      setRegistrationEnabled(next.registrationEnabled)
      setSystemAiMode(next.systemAi.mode)
      setSystemAiBaseUrl(next.systemAi.baseUrl)
      setSystemAiApiKey(next.systemAi.apiKey)
      setSystemAiModel(next.systemAi.model)
      setSystemAiAuxModel(next.systemAi.auxModel)
      setSystemAiSupportsVision(next.systemAi.supportsVision)
      setHasCfBinding(next.systemAi.hasCfBinding)
      setStats(next.stats)
      setUsers(next.users)
      setCached('admin:dashboard', next)
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void load()
  }, [load])

  const handleToggleRegistration = async (checked: boolean) => {
    setRegistrationEnabled(checked)
    await api.updateAdminSettings({ registrationEnabled: checked })
    void load()
    setMsg(checked ? '已开启新用户注册' : '已关闭新用户注册')
  }

  const handleSaveSystemAi = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setMsg('')
    try {
      await api.updateAdminSettings({
        systemAiMode,
        systemAiBaseUrl,
        systemAiApiKey,
        systemAiModel,
        systemAiAuxModel,
        systemAiSupportsVision:
          systemAiMode === 'cloudflare_ai' ? cfVisionState.supportsVision : systemAiSupportsVision,
      })
      void load()
      void refreshAuth()
      setMsg('系统默认 AI 配置已更新')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="space-y-6 max-w-3xl" aria-hidden="true">
        <div className="space-y-2">
          <Skeleton className="h-7 w-44" />
          <Skeleton className="h-4 w-72" />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
    )
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-primary" /> 系统管理控制台
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">控制多租户注册策略、系统默认 AI 模型与成员概览</p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>注册用户数</CardDescription>
            <CardTitle className="text-3xl">{stats.usersCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>知识库项目总数</CardDescription>
            <CardTitle className="text-3xl">{stats.projectsCount}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle className="text-base">开放新用户注册</CardTitle>
              <CardDescription className="mt-1">
                关闭后，任何未注册访客将无法创建新租户账号，仅现有用户可登录。
              </CardDescription>
            </div>
            <Switch checked={registrationEnabled} onCheckedChange={(v) => void handleToggleRegistration(v)} />
          </div>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">系统全局默认 AI 配置</CardTitle>
          <CardDescription>
            未单独配置个人 Key 的用户将默认使用此处配置（{hasCfBinding ? '已检测到 Workers AI 绑定' : 'Node / REST 模式'}）
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveSystemAi} className="space-y-4">
            <div className="flex gap-2 flex-wrap">
              <Button
                type="button"
                size="sm"
                variant={systemAiMode === 'cloudflare_ai' ? 'default' : 'outline'}
                onClick={() => setSystemAiMode('cloudflare_ai')}
              >
                Cloudflare Workers AI
              </Button>
              <Button
                type="button"
                size="sm"
                variant={systemAiMode === 'openai_compatible' ? 'default' : 'outline'}
                onClick={() => setSystemAiMode('openai_compatible')}
              >
                OpenAI 兼容端点
              </Button>
            </div>

            {systemAiMode === 'cloudflare_ai' ? (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div>
                    <label className="text-sm font-medium block">主模型（Workers AI）</label>
                    <span className="text-xs text-muted-foreground">用于出题、批改、记忆档案与追问解答</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {CLOUDFLARE_AI_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSystemAiModel(p.id)}
                        className={`text-xs px-3 py-1.5 rounded-lg border cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                          systemAiModel === p.id
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'bg-card hover:bg-secondary'
                        }`}
                      >
                        <span>{p.label}</span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded ${
                            systemAiModel === p.id
                              ? 'bg-white/20 text-white'
                              : p.supportsVision
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {p.supportsVision ? '识图' : '纯文本'}
                        </span>
                      </button>
                    ))}
                  </div>
                  <Input value={systemAiModel} onChange={(e) => setSystemAiModel(e.target.value)} />
                </div>

                <VisionCapabilityRow mode="cloudflare_ai" cfModel={systemAiModel} />

                <div className="space-y-2 pt-2 border-t">
                  <div>
                    <label className="text-sm font-medium block">辅助模型（Workers AI 轻量快模型）</label>
                    <span className="text-xs text-muted-foreground">用于快速提问选项生成等低延迟轻量任务</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {CLOUDFLARE_AUX_AI_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSystemAiAuxModel(p.id)}
                        className={`text-xs px-3 py-1.5 rounded-lg border cursor-pointer transition-colors ${
                          systemAiAuxModel === p.id
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'bg-card hover:bg-secondary'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <Input value={systemAiAuxModel} onChange={(e) => setSystemAiAuxModel(e.target.value)} />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-sm font-medium">Base URL</label>
                  <Input
                    placeholder="https://api.openai.com/v1"
                    value={systemAiBaseUrl}
                    onChange={(e) => setSystemAiBaseUrl(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium">API Key</label>
                  <Input
                    type="password"
                    placeholder="sk-..."
                    value={systemAiApiKey}
                    onChange={(e) => setSystemAiApiKey(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium">主模型名</label>
                  <Input
                    placeholder="gpt-4o / deepseek-chat / qwen-plus"
                    value={systemAiModel}
                    onChange={(e) => setSystemAiModel(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium">辅助模型名（快速提问推荐等，选填）</label>
                  <Input
                    placeholder="gpt-4o-mini / qwen-turbo（留空则回退主模型）"
                    value={systemAiAuxModel}
                    onChange={(e) => setSystemAiAuxModel(e.target.value)}
                  />
                </div>
                <VisionCapabilityRow
                  mode="openai_compatible"
                  checked={systemAiSupportsVision}
                  onCheckedChange={setSystemAiSupportsVision}
                />
              </div>
            )}

            {msg && (
              <div className="rounded-lg bg-emerald-50 text-emerald-700 px-3 py-2 text-sm flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" /> {msg}
              </div>
            )}

            <Button type="submit" disabled={saving}>
              {saving ? '保存中...' : '保存全局 AI 配置'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Users className="h-4 w-4" /> 租户成员列表
          </CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          {users.map((u) => (
            <div key={u.id} className="py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-sm truncate">{u.name}</div>
                <div className="text-xs text-muted-foreground truncate">{u.email}</div>
              </div>
              <Badge variant={u.role === 'admin' ? 'default' : 'secondary'}>
                {u.role === 'admin' ? 'Admin' : 'User'}
              </Badge>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  )
}
