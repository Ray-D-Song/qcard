import * as React from 'react'
import { AppShell } from '@/components/layout/AppShell'
import { Skeleton } from '@/components/ui/skeleton'
import { AuthProvider, useAuth } from '@/contexts/AuthContext'
import { api } from '@/lib/api'
import { getCached, setCached } from '@/lib/cache'
import { RouterProvider, useRouter } from '@/lib/router'
import { AdminPage } from '@/pages/AdminPage'
import { AuthPage } from '@/pages/AuthPage'
import { ProjectDetailPage } from '@/pages/ProjectDetailPage'
import { ProjectsPage } from '@/pages/ProjectsPage'
import { QuizRunnerPage } from '@/pages/QuizRunnerPage'
import { ReviewPage } from '@/pages/ReviewPage'
import { SettingsPage } from '@/pages/SettingsPage'

function AppContent() {
  const { user, loading } = useAuth()
  const { path } = useRouter()
  const [dueCount, setDueCount] = React.useState<number>(() => getCached<number>('dueCount') ?? 0)

  const userId = user?.id
  const refreshDueCount = React.useCallback(() => {
    if (!userId) return
    api
      .listAllDueCards()
      .then((res) => {
        setDueCount(res.cards.length)
        setCached('dueCount', res.cards.length)
      })
      .catch(() => {})
  }, [userId])

  React.useEffect(() => {
    refreshDueCount()
  }, [refreshDueCount])

  if (loading) {
    let sidebarCollapsed = false
    try {
      sidebarCollapsed = window.localStorage.getItem('qcard_sidebar_collapsed') === '1'
    } catch {
      // Ignore storage errors
    }
    return (
      <div className="min-h-dvh flex flex-col md:flex-row bg-background" aria-hidden="true">
        <aside
          className={`hidden md:flex md:flex-col md:fixed md:inset-y-0 border-r border-sidebar-border bg-sidebar p-4 space-y-6 ${
            sidebarCollapsed ? 'md:w-16 items-center px-2' : 'md:w-64'
          }`}
        >
          <div className="flex items-center gap-2.5 h-10">
            <Skeleton className="h-9 w-9 rounded-[10px] shrink-0" />
            {!sidebarCollapsed && (
              <div className="space-y-1.5 flex-1">
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-3 w-24" />
              </div>
            )}
          </div>
          <div className="space-y-2 w-full">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-10 w-full rounded-lg" />
            ))}
          </div>
        </aside>
        <main className={`flex-1 p-5 md:p-8 ${sidebarCollapsed ? 'md:pl-16' : 'md:pl-64'}`}>
          <div className="max-w-7xl mx-auto space-y-6">
            <div className="space-y-2">
              <Skeleton className="h-7 w-40" />
              <Skeleton className="h-4 w-72 max-w-full" />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-44 rounded-xl" />
              <Skeleton className="h-44 rounded-xl" />
            </div>
          </div>
        </main>
      </div>
    )
  }

  if (!user) {
    return <AuthPage />
  }

  const quizMatch = path.match(/^\/projects\/([^/]+)\/quiz\/([^/]+)$/)
  const projectMatch = path.match(/^\/projects\/([^/]+)$/)

  let page: React.ReactNode
  if (quizMatch) {
    page = <QuizRunnerPage projectId={quizMatch[1]!} sessionId={quizMatch[2]!} />
  } else if (projectMatch) {
    page = <ProjectDetailPage projectId={projectMatch[1]!} onDueCountChange={refreshDueCount} />
  } else if (path === '/review') {
    page = <ReviewPage onDueCountChange={refreshDueCount} />
  } else if (path === '/settings') {
    page = <SettingsPage />
  } else if (path === '/admin' && user.role === 'admin') {
    page = <AdminPage />
  } else {
    page = <ProjectsPage onDueCountChange={refreshDueCount} />
  }

  return <AppShell dueCount={dueCount}>{page}</AppShell>
}

export function App() {
  return (
    <RouterProvider>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </RouterProvider>
  )
}
