import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createNodeDeps } from '../adapters/node.js'
import { createApp } from '../app.js'

if (existsSync('.env') && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env')
  } catch {
    // Ignore optional .env parse errors
  }
}

const deps = createNodeDeps()
const app = createApp(deps)

const currentDir = dirname(fileURLToPath(import.meta.url))
const webDistDir = resolve(currentDir, '../../../app/dist/web')

if (existsSync(webDistDir)) {
  app.use('/*', serveStatic({ root: webDistDir }))
  app.get('*', async (c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'Not found' }, 404)
    }
    const html = await readFile(join(webDistDir, 'index.html'), 'utf-8')
    return c.html(html)
  })
} else {
  app.get('/', (c) => c.text('QCard API Server (Node.js) is running'))
}

const port = Number(process.env.PORT ?? 3000)

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`QCard Node server running at http://localhost:${info.port}`)
})
