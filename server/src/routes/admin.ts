import { zValidator } from '@hono/zod-validator'
import { AiProviderModeSchema, OpenAiTestInputSchema } from '@qcard/shared'
import { desc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppVariables } from '../adapters/types.js'
import { projects, systemSettings, users } from '../db/schema.js'
import { nowIso } from '../lib/crypto.js'
import { requireAdmin, requireAuth } from '../middleware/auth.js'
import { type AiToolRunner, readSystemDefaultAiConfig, testOpenAiCompatibleConfig } from '../services/ai.js'

const UpdateAdminSettingsSchema = z.object({
  registrationEnabled: z.boolean().optional(),
  followUpSuggestionsEnabled: z.boolean().optional(),
  systemAiMode: AiProviderModeSchema.optional(),
  systemAiBaseUrl: z.string().optional(),
  systemAiApiKey: z.string().optional(),
  systemAiModel: z.string().optional(),
  systemAiAuxModel: z.string().optional(),
  systemAiSupportsVision: z.boolean().optional(),
})

async function upsertSetting(db: AppVariables['deps']['db'], key: string, value: string): Promise<void> {
  const now = nowIso()
  await db.run(sql`
    INSERT INTO system_settings (key, value, updated_at)
    VALUES (${key}, ${value}, ${now})
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `)
}

export const adminRoutes = new Hono<{ Variables: AppVariables }>()

adminRoutes.use('*', requireAuth, requireAdmin)

adminRoutes.get('/settings', async (c) => {
  const { db, ai } = c.get('deps')
  const rows = await db.select().from(systemSettings)
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const resolvedSystemAi = await readSystemDefaultAiConfig(db, ai)

  const [userCountRow] = await db.select({ count: sql<number>`count(*)` }).from(users)
  const [projectCountRow] = await db.select({ count: sql<number>`count(*)` }).from(projects)

  const storedApiKey = map.get('system_ai_api_key') ?? ''

  return c.json({
    registrationEnabled: map.get('registration_enabled') !== 'false',
    followUpSuggestionsEnabled: map.get('follow_up_suggestions_enabled') !== 'false',
    systemAi: {
      mode: resolvedSystemAi.mode,
      baseUrl: resolvedSystemAi.baseUrl,
      model: resolvedSystemAi.model,
      auxModel: resolvedSystemAi.auxModel,
      supportsVision: resolvedSystemAi.supportsVision,
      hasApiKey: resolvedSystemAi.hasApiKey,
      apiKey: storedApiKey ? '••••••••' : '',
      hasCfBinding: resolvedSystemAi.hasCfBinding,
    },
    stats: {
      usersCount: Number(userCountRow?.count ?? 0),
      projectsCount: Number(projectCountRow?.count ?? 0),
    },
  })
})

adminRoutes.patch('/settings', zValidator('json', UpdateAdminSettingsSchema), async (c) => {
  const { db } = c.get('deps')
  const body = c.req.valid('json')

  if (typeof body.registrationEnabled === 'boolean') {
    await upsertSetting(db, 'registration_enabled', body.registrationEnabled ? 'true' : 'false')
  }
  if (typeof body.followUpSuggestionsEnabled === 'boolean') {
    await upsertSetting(
      db,
      'follow_up_suggestions_enabled',
      body.followUpSuggestionsEnabled ? 'true' : 'false'
    )
  }
  if (body.systemAiMode) {
    await upsertSetting(db, 'system_ai_mode', body.systemAiMode)
  }
  if (typeof body.systemAiBaseUrl === 'string') {
    await upsertSetting(db, 'system_ai_base_url', body.systemAiBaseUrl.trim())
  }
  if (typeof body.systemAiModel === 'string') {
    await upsertSetting(db, 'system_ai_model', body.systemAiModel.trim())
  }
  if (typeof body.systemAiAuxModel === 'string') {
    await upsertSetting(db, 'system_ai_aux_model', body.systemAiAuxModel.trim())
  }
  if (typeof body.systemAiSupportsVision === 'boolean') {
    await upsertSetting(db, 'system_ai_supports_vision', body.systemAiSupportsVision ? 'true' : 'false')
  }
  if (typeof body.systemAiApiKey === 'string' && body.systemAiApiKey !== '••••••••') {
    await upsertSetting(db, 'system_ai_api_key', body.systemAiApiKey.trim())
  }

  return c.json({ ok: true })
})

adminRoutes.get('/users', async (c) => {
  const { db } = c.get('deps')
  const list = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.createdAt))

  return c.json({ users: list })
})

export function createAdminRoutes(aiRunner?: AiToolRunner) {
  const routes = new Hono<{ Variables: AppVariables }>()
  routes.use('*', requireAuth, requireAdmin)

  routes.post('/settings/test-ai', zValidator('json', OpenAiTestInputSchema), async (c) => {
    const { db, ai } = c.get('deps')
    const input = c.req.valid('json')

    let effectiveApiKey = input.apiKey.trim()
    if (effectiveApiKey === '••••••••') {
      const [row] = await db
        .select({ value: systemSettings.value })
        .from(systemSettings)
        .where(eq(systemSettings.key, 'system_ai_api_key'))
        .limit(1)
      effectiveApiKey = (row?.value ?? ai.aiApiKey ?? '').trim()
    }

    if (!effectiveApiKey) {
      return c.json({ error: '请填写 API Key 后再测试' }, 400)
    }

    const result = await testOpenAiCompatibleConfig({
      baseUrl: input.baseUrl,
      apiKey: effectiveApiKey,
      model: input.model,
      auxModel: input.auxModel,
      testVision: input.testVision,
      runner: aiRunner,
    })

    return c.json(result)
  })

  routes.route('/', adminRoutes)
  return routes
}
