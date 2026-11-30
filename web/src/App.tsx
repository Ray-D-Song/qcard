import * as React from 'react'
import { AppShell } from '@/components/layout/AppShell'
import { AuthProvider, useAuth } from '@/contexts/AuthContext'
import { api } from '@/lib/api'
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
  const [dueCount, setDueCount] = React.useState(0)

  const refreshDueCount = React.useCallback(() => {
    if (!user) return
    api
      .listAllDueCards()
      .then((res) => setDueCount(res.cards.length))
      .catch(() => {})
  }, [user])

  React.useEffect(() => {
    refreshDueCount()
  }, [refreshDueCount])

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-background text-muted-foreground">
        正在初始化 QCard...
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
