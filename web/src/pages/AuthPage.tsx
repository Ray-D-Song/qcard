import { Lock, Sparkles, UserPlus } from 'lucide-react'
import * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/contexts/AuthContext'
import { api } from '@/lib/api'

export function AuthPage() {
  const { refresh } = useAuth()
  const [mode, setMode] = React.useState<'login' | 'register'>('login')
  const [status, setStatus] = React.useState<{
    hasUsers: boolean
    registrationEnabled: boolean
    supportsCloudflareAi: boolean
  } | null>(null)
  const [email, setEmail] = React.useState('')
  const [name, setName] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [error, setError] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)

  React.useEffect(() => {
    api
      .authStatus()
      .then((res) => {
        setStatus(res)
        if (!res.hasUsers) {
          setMode('register')
        }
      })
      .catch(() => {})
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      if (mode === 'register') {
        await api.register({ email, name, password })
      } else {
        await api.login({ email, password })
      }
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败')
    } finally {
      setSubmitting(false)
    }
  }

  const registrationClosed = status && status.hasUsers && !status.registrationEnabled

  return (
    <div className="min-h-dvh flex items-center justify-center p-4 bg-gradient-to-b from-slate-900 via-slate-900 to-slate-800">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center text-white space-y-2">
          <div className="mx-auto h-14 w-14 rounded-2xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-400">
            <Sparkles className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">QCard</h1>
          <p className="text-sm text-slate-300">AI 知识库 · 智能摸底建档 · Anki 记忆卡</p>
        </div>

        <Card className="border-slate-800 shadow-2xl">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>{mode === 'login' ? '登录账号' : '注册账号'}</CardTitle>
              {status && !status.hasUsers && (
                <Badge variant="success" className="gap-1">
                  <UserPlus className="h-3 w-3" /> 首位用户将成为 Admin
                </Badge>
              )}
            </div>
            <CardDescription>
              {mode === 'register' && !status?.hasUsers
                ? '系统尚未初始化，第一个注册的账号将自动拥有管理员权限。'
                : '多租户隔离工作空间，随时跨设备同步学习进度。'}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {registrationClosed && mode === 'register' ? (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900 space-y-2">
                <div className="font-semibold flex items-center gap-1.5">
                  <Lock className="h-4 w-4" /> 当前已关闭新用户注册
                </div>
                <p>管理员已关闭公开注册功能，请使用已有账号登录。</p>
                <Button variant="outline" size="sm" onClick={() => setMode('login')}>
                  返回登录
                </Button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-3.5">
                {mode === 'register' && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">昵称</label>
                    <Input
                      required
                      placeholder="例如：Alex"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">邮箱</label>
                  <Input
                    type="email"
                    required
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-sm font-medium">密码</label>
                  <Input
                    type="password"
                    required
                    minLength={6}
                    placeholder="至少 6 位"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>

                {error && <div className="rounded-lg bg-red-50 text-red-700 px-3 py-2 text-sm">{error}</div>}

                <Button type="submit" className="w-full" size="lg" disabled={submitting}>
                  {submitting ? '处理中...' : mode === 'login' ? '登录' : '创建账号并进入'}
                </Button>
              </form>
            )}

            <div className="pt-2 border-t text-center text-sm text-muted-foreground">
              {mode === 'login' ? (
                registrationClosed ? (
                  <span>如需账号请联系系统管理员开启注册</span>
                ) : (
                  <button
                    type="button"
                    className="text-sky-600 font-medium hover:underline cursor-pointer"
                    onClick={() => {
                      setError('')
                      setMode('register')
                    }}
                  >
                    没有账号？立即注册
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="text-sky-600 font-medium hover:underline cursor-pointer"
                  onClick={() => {
                    setError('')
                    setMode('login')
                  }}
                >
                  已有账号？直接登录
                </button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
