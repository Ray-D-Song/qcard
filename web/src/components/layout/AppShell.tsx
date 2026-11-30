import { BookOpen, Layers, LogOut, Settings, ShieldCheck, Sparkles } from 'lucide-react'
import type * as React from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { useRouter } from '@/lib/router'
import { cn } from '@/lib/utils'

interface AppShellProps {
  dueCount?: number
  children: React.ReactNode
}

export function AppShell({ dueCount = 0, children }: AppShellProps) {
  const { user, logout } = useAuth()
  const { path, navigate } = useRouter()

  const navItems = [
    { label: '项目库', href: '/', icon: BookOpen, active: path === '/' || path.startsWith('/projects') },
    { label: '今日复习', href: '/review', icon: Layers, active: path === '/review', badge: dueCount },
    { label: 'AI 设置', href: '/settings', icon: Settings, active: path === '/settings' },
    ...(user?.role === 'admin'
      ? [{ label: '系统管理', href: '/admin', icon: ShieldCheck, active: path === '/admin' }]
      : []),
  ]

  return (
    <div className="min-h-dvh flex flex-col md:flex-row bg-background">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 border-r bg-card">
        <div className="flex items-center gap-2.5 px-5 h-16 border-b">
          <div className="h-9 w-9 rounded-xl bg-slate-900 text-sky-400 flex items-center justify-center shadow-xs">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <div className="font-bold text-base tracking-tight">QCard</div>
            <div className="text-[11px] text-muted-foreground">AI 知识库 · Anki</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.href}
                type="button"
                onClick={() => navigate(item.href)}
                className={cn(
                  'w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer',
                  item.active
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-secondary hover:text-slate-900'
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {typeof item.badge === 'number' && item.badge > 0 && (
                  <span
                    className={cn(
                      'px-2 py-0.5 text-xs rounded-full font-semibold',
                      item.active ? 'bg-sky-400 text-slate-950' : 'bg-sky-100 text-sky-700'
                    )}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        <div className="p-4 border-t flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-medium truncate">{user?.name}</div>
            <div className="text-xs text-muted-foreground truncate">
              {user?.role === 'admin' ? '管理员' : '成员'} · {user?.email}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            title="退出登录"
            className="p-2 rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="md:hidden sticky top-0 z-30 bg-card/90 backdrop-blur-md border-b safe-pt">
        <div className="flex items-center justify-between px-4 h-14">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2 cursor-pointer"
          >
            <div className="h-8 w-8 rounded-lg bg-slate-900 text-sky-400 flex items-center justify-center">
              <Sparkles className="h-4 w-4" />
            </div>
            <span className="font-bold text-base">QCard</span>
          </button>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground max-w-[140px] truncate">{user?.name}</span>
            <button
              type="button"
              onClick={() => void logout()}
              aria-label="退出登录"
              className="p-2 rounded-lg text-muted-foreground hover:bg-secondary"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 md:pl-64 pb-24 md:pb-10">
        <div className="max-w-5xl mx-auto px-4 py-5 md:px-8 md:py-7">{children}</div>
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-card/95 backdrop-blur-md border-t safe-pb">
        <div className={cn('grid h-16 px-2', navItems.length === 4 ? 'grid-cols-4' : 'grid-cols-3')}>
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.href}
                type="button"
                onClick={() => navigate(item.href)}
                className={cn(
                  'relative flex flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium transition-colors',
                  item.active ? 'text-sky-600' : 'text-slate-500'
                )}
              >
                <div className="relative">
                  <Icon className="h-5 w-5" />
                  {typeof item.badge === 'number' && item.badge > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[18px] h-[18px] px-1 rounded-full bg-sky-600 text-white text-[10px] font-bold flex items-center justify-center">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </div>
                <span>{item.label}</span>
              </button>
            )
          })}
        </div>
      </nav>
    </div>
  )
}
