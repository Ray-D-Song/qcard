import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { AppVariables, RuntimeContextDeps } from './adapters/types.js'
import { adminRoutes } from './routes/admin.js'
import { authRoutes } from './routes/auth.js'
import { createCardRoutes } from './routes/cards.js'
import { projectRoutes } from './routes/projects.js'
import { createQuizRoutes } from './routes/quizzes.js'
import type { AiCompletionRunner } from './services/ai.js'

export function createApp(
  depsProvider:
    | RuntimeContextDeps
    | ((c: { req: { url: string }; env?: unknown }) => RuntimeContextDeps | Promise<RuntimeContextDeps>),
  options?: { aiRunner?: AiCompletionRunner }
) {
  const app = new Hono<{ Variables: AppVariables }>()

  app.use('/api/*', cors({ origin: (origin) => origin || '*', credentials: true }))

  app.use('/api/*', async (c, next) => {
    const deps = typeof depsProvider === 'function' ? await depsProvider(c) : depsProvider
    c.set('deps', deps)
    await next()
  })

  app.get('/api/health', (c) => {
    const deps = c.get('deps')
    return c.json({ ok: true, runtime: deps.runtime })
  })

  app.route('/api/auth', authRoutes)
  app.route('/api/admin', adminRoutes)
  app.route('/api/projects', projectRoutes)
  app.route('/api', createQuizRoutes(options?.aiRunner))
  app.route('/api', createCardRoutes(options?.aiRunner))

  app.onError((err, c) => {
    console.error('[QCard Error]', err)
    return c.json({ error: err.message || '服务器内部错误' }, 500)
  })

  return app
}
