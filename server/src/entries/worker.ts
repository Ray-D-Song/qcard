import type { ExecutionContext } from '@cloudflare/workers-types'
import { type WorkerBindings, createCloudflareDeps } from '../adapters/cloudflare.js'
import { createApp } from '../app.js'

const app = createApp((c) => {
  const ctxObj = c as unknown as { env: WorkerBindings; executionCtx?: ExecutionContext }
  const waitUntil = ctxObj.executionCtx
    ? (p: Promise<unknown>) => ctxObj.executionCtx!.waitUntil(p)
    : undefined
  return createCloudflareDeps(ctxObj.env, c.req.url, waitUntil)
})

export default {
  async fetch(request: Request, env: WorkerBindings, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx as never)
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request)
    }
    return app.fetch(request, env, ctx as never)
  },
}
