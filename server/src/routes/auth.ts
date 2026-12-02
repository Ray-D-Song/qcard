import { zValidator } from '@hono/zod-validator'
import {
  FollowUpSuggestionsModeSchema,
  LoginInputSchema,
  OpenAiTestInputSchema,
  RegisterInputSchema,
  UserAiConfigSchema,
} from '@qcard/shared'
import { eq, sql } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { deleteCookie, setCookie } from 'hono/cookie'
import { sign } from 'hono/jwt'
import type { AppVariables } from '../adapters/types.js'
import { systemSettings, users } from '../db/schema.js'
import { hashPassword, newId, nowIso, verifyPassword } from '../lib/crypto.js'
import { AUTH_COOKIE_NAME, requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  detectCloudflareAiVisionWithCatalog,
  resolveEffectiveUserCapabilities,
  testOpenAiCompatibleConfig,
} from '../services/ai.js'

const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 14 // 14 days

function formatPublicAiConfig(rawJson: string | null | undefined) {
  if (!rawJson) return null
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>
    return {
      mode: (parsed.mode as 'system' | 'cloudflare_ai' | 'openai_compatible') ?? 'system',
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      auxModel: typeof parsed.auxModel === 'string' ? parsed.auxModel : '',
      supportsVision: Boolean(parsed.supportsVision),
      followUpSuggestions:
        parsed.followUpSuggestions === 'enabled' || parsed.followUpSuggestions === 'disabled'
          ? parsed.followUpSuggestions
          : ('system' as const),
      hasApiKey: Boolean(parsed.apiKey),
      apiKey: parsed.apiKey ? '••••••••' : '',
    }
  } catch {
    return null
  }
}

async function isRegistrationEnabled(c: Context<{ Variables: AppVariables }>): Promise<boolean> {
  const { db } = c.get('deps')
  const [setting] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, 'registration_enabled'))
    .limit(1)
  return setting ? setting.value !== 'false' : true
}

async function issueAuthCookie(
  c: Context<{ Variables: AppVariables }>,
  userId: string
): Promise<string> {
  const deps = c.get('deps')
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS
  const token = await sign({ sub: userId, exp }, deps.jwtSecret, 'HS256')
  setCookie(c, AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: deps.isSecureCookie,
    path: '/',
    maxAge: TOKEN_TTL_SECONDS,
  })
  return token
}

export const authRoutes = new Hono<{ Variables: AppVariables }>()

authRoutes.get('/status', async (c) => {
  const { db, ai } = c.get('deps')
  const [countRow] = await db.select({ count: sql<number>`count(*)` }).from(users)
  const userCount = Number(countRow?.count ?? 0)
  const registrationEnabled = await isRegistrationEnabled(c)
  return c.json({
    hasUsers: userCount > 0,
    registrationEnabled: userCount === 0 ? true : registrationEnabled,
    supportsCloudflareAi: Boolean(ai.cfAiBinding || (ai.cfAccountId && ai.cfApiToken)),
  })
})

authRoutes.post('/register', zValidator('json', RegisterInputSchema), async (c) => {
  const { db } = c.get('deps')
  const body = c.req.valid('json')
  const email = body.email.trim().toLowerCase()

  const [countRow] = await db.select({ count: sql<number>`count(*)` }).from(users)
  const currentCount = Number(countRow?.count ?? 0)
  const registrationEnabled = await isRegistrationEnabled(c)

  if (currentCount > 0 && !registrationEnabled) {
    return c.json({ error: '管理员已关闭新用户注册' }, 403)
  }

  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  if (existing) {
    return c.json({ error: '该邮箱已被注册' }, 409)
  }

  const id = newId()
  const passwordHash = await hashPassword(body.password)
  const now = nowIso()

  // Atomic SQL expression assigns 'admin' strictly when users table is empty at insert time
  await db.run(sql`
    INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
    VALUES (
      ${id},
      ${email},
      ${body.name.trim()},
      ${passwordHash},
      CASE WHEN (SELECT COUNT(*) FROM users) = 0 THEN 'admin' ELSE 'user' END,
      ${now},
      ${now}
    )
  `)

  const [created] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      aiConfigJson: users.aiConfigJson,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1)

  if (!created) {
    return c.json({ error: '注册失败，请重试' }, 500)
  }

  const token = await issueAuthCookie(c, created.id)
  return c.json({
    user: {
      id: created.id,
      email: created.email,
      name: created.name,
      role: created.role,
      aiConfig: null,
      createdAt: created.createdAt,
    },
    token,
  }, 201)
})

authRoutes.post('/login', zValidator('json', LoginInputSchema), async (c) => {
  const { db } = c.get('deps')
  const body = c.req.valid('json')
  const email = body.email.trim().toLowerCase()

  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1)
  if (!user) {
    return c.json({ error: '邮箱或密码错误' }, 401)
  }

  const ok = await verifyPassword(body.password, user.passwordHash)
  if (!ok) {
    return c.json({ error: '邮箱或密码错误' }, 401)
  }

  const token = await issueAuthCookie(c, user.id)

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      aiConfig: formatPublicAiConfig(user.aiConfigJson),
      createdAt: user.createdAt,
    },
    token,
  })
})

authRoutes.post('/logout', (c) => {
  const deps = c.get('deps')
  deleteCookie(c, AUTH_COOKIE_NAME, {
    path: '/',
    secure: deps.isSecureCookie,
  })
  return c.json({ ok: true })
})

authRoutes.get('/me', requireAuth, async (c) => {
  const { db, ai } = c.get('deps')
  const authUser = c.get('user')
  const [full] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      aiConfigJson: users.aiConfigJson,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, authUser.id))
    .limit(1)

  if (!full) return c.json({ error: '用户不存在' }, 404)

  const capabilities = await resolveEffectiveUserCapabilities(db, authUser.id, ai)

  return c.json({
    user: {
      id: full.id,
      email: full.email,
      name: full.name,
      role: full.role,
      aiConfig: formatPublicAiConfig(full.aiConfigJson),
      createdAt: full.createdAt,
    },
    capabilities,
  })
})

authRoutes.get('/cf-model-vision', requireAuth, async (c) => {
  const { ai } = c.get('deps')
  const model = (c.req.query('model') ?? '').trim()
  if (!model) {
    return c.json({ model: '', supportsVision: false, source: 'heuristic' as const })
  }
  const result = await detectCloudflareAiVisionWithCatalog(model, ai)
  return c.json({ model, ...result })
})

authRoutes.put('/me/ai-config', requireAuth, zValidator('json', UserAiConfigSchema), async (c) => {
  const { db } = c.get('deps')
  const authUser = c.get('user')
  const input = c.req.valid('json')

  const [existing] = await db
    .select({ aiConfigJson: users.aiConfigJson })
    .from(users)
    .where(eq(users.id, authUser.id))
    .limit(1)

  let previousApiKey = ''
  let previousFollowUpSuggestions: 'system' | 'enabled' | 'disabled' = 'system'
  if (existing?.aiConfigJson) {
    try {
      const prevParsed = JSON.parse(existing.aiConfigJson) as Record<string, unknown>
      previousApiKey = typeof prevParsed.apiKey === 'string' ? prevParsed.apiKey : ''
      if (prevParsed.followUpSuggestions === 'enabled' || prevParsed.followUpSuggestions === 'disabled') {
        previousFollowUpSuggestions = prevParsed.followUpSuggestions
      }
    } catch {
      previousApiKey = ''
    }
  }

  // Keep previous apiKey if masked placeholder or empty when keeping existing key
  const nextApiKey =
    input.apiKey && input.apiKey !== '••••••••' ? input.apiKey.trim() : input.apiKey === '' ? '' : previousApiKey

  const stored = {
    mode: input.mode,
    baseUrl: input.baseUrl?.trim() ?? '',
    apiKey: nextApiKey,
    model: input.model?.trim() ?? '',
    auxModel: input.auxModel?.trim() ?? '',
    supportsVision: Boolean(input.supportsVision),
    followUpSuggestions: input.followUpSuggestions ?? previousFollowUpSuggestions,
  }

  await db
    .update(users)
    .set({
      aiConfigJson: JSON.stringify(stored),
      updatedAt: nowIso(),
    })
    .where(eq(users.id, authUser.id))

  return c.json({
    aiConfig: formatPublicAiConfig(JSON.stringify(stored)),
  })
})

const UpdatePreferencesSchema = z.object({
  followUpSuggestions: FollowUpSuggestionsModeSchema,
})

authRoutes.patch('/me/preferences', requireAuth, zValidator('json', UpdatePreferencesSchema), async (c) => {
  const { db, ai } = c.get('deps')
  const authUser = c.get('user')
  const body = c.req.valid('json')

  const [existing] = await db
    .select({ aiConfigJson: users.aiConfigJson })
    .from(users)
    .where(eq(users.id, authUser.id))
    .limit(1)

  let prev: Record<string, unknown> = {
    mode: 'system',
    baseUrl: '',
    apiKey: '',
    model: '',
    auxModel: '',
    supportsVision: false,
  }
  if (existing?.aiConfigJson) {
    try {
      prev = { ...prev, ...(JSON.parse(existing.aiConfigJson) as Record<string, unknown>) }
    } catch {
      // keep defaults
    }
  }
  const nextJson = JSON.stringify({
    ...prev,
    followUpSuggestions: body.followUpSuggestions,
  })

  await db
    .update(users)
    .set({
      aiConfigJson: nextJson,
      updatedAt: nowIso(),
    })
    .where(eq(users.id, authUser.id))

  const capabilities = await resolveEffectiveUserCapabilities(db, authUser.id, ai)
  return c.json({
    aiConfig: formatPublicAiConfig(nextJson),
    capabilities,
  })
})

export function createAuthRoutes(aiRunner?: AiToolRunner) {
  const routes = new Hono<{ Variables: AppVariables }>()

  routes.post(
    '/me/ai-config/test',
    requireAuth,
    zValidator('json', OpenAiTestInputSchema),
    async (c) => {
      const { db } = c.get('deps')
      const authUser = c.get('user')
      const input = c.req.valid('json')

      let effectiveApiKey = input.apiKey.trim()
      if (effectiveApiKey === '••••••••') {
        const [existing] = await db
          .select({ aiConfigJson: users.aiConfigJson })
          .from(users)
          .where(eq(users.id, authUser.id))
          .limit(1)
        if (existing?.aiConfigJson) {
          try {
            effectiveApiKey = String(JSON.parse(existing.aiConfigJson).apiKey ?? '').trim()
          } catch {
            effectiveApiKey = ''
          }
        }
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
    }
  )

  routes.route('/', authRoutes)
  return routes
}
