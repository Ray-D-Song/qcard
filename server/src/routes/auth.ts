import { zValidator } from '@hono/zod-validator'
import { LoginInputSchema, RegisterInputSchema, UserAiConfigSchema } from '@qcard/shared'
import { eq, sql } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { deleteCookie, setCookie } from 'hono/cookie'
import { sign } from 'hono/jwt'
import type { AppVariables } from '../adapters/types.js'
import { systemSettings, users } from '../db/schema.js'
import { hashPassword, newId, nowIso, verifyPassword } from '../lib/crypto.js'
import { AUTH_COOKIE_NAME, requireAuth } from '../middleware/auth.js'

const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 14 // 14 days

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

  await issueAuthCookie(c, created.id)
  return c.json({
    user: {
      id: created.id,
      email: created.email,
      name: created.name,
      role: created.role,
      aiConfig: null,
      createdAt: created.createdAt,
    },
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

  await issueAuthCookie(c, user.id)

  let aiConfig = null
  if (user.aiConfigJson) {
    try {
      const parsed = JSON.parse(user.aiConfigJson)
      aiConfig = {
        ...parsed,
        apiKey: parsed.apiKey ? '••••••••' : '',
        hasApiKey: Boolean(parsed.apiKey),
      }
    } catch {
      aiConfig = null
    }
  }

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      aiConfig,
      createdAt: user.createdAt,
    },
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

  let aiConfig = null
  if (full.aiConfigJson) {
    try {
      const parsed = JSON.parse(full.aiConfigJson)
      aiConfig = {
        mode: parsed.mode ?? 'system',
        baseUrl: parsed.baseUrl ?? '',
        model: parsed.model ?? '',
        auxModel: parsed.auxModel ?? '',
        hasApiKey: Boolean(parsed.apiKey),
        apiKey: parsed.apiKey ? '••••••••' : '',
      }
    } catch {
      aiConfig = null
    }
  }

  return c.json({
    user: {
      id: full.id,
      email: full.email,
      name: full.name,
      role: full.role,
      aiConfig,
      createdAt: full.createdAt,
    },
    capabilities: {
      hasCloudflareAiBinding: Boolean(ai.cfAiBinding),
      hasSystemOpenAi: Boolean(ai.aiBaseUrl && ai.aiApiKey),
    },
  })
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
  if (existing?.aiConfigJson) {
    try {
      previousApiKey = JSON.parse(existing.aiConfigJson).apiKey ?? ''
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
  }

  await db
    .update(users)
    .set({
      aiConfigJson: JSON.stringify(stored),
      updatedAt: nowIso(),
    })
    .where(eq(users.id, authUser.id))

  return c.json({
    aiConfig: {
      mode: stored.mode,
      baseUrl: stored.baseUrl,
      model: stored.model,
      auxModel: stored.auxModel,
      hasApiKey: Boolean(stored.apiKey),
      apiKey: stored.apiKey ? '••••••••' : '',
    },
  })
})
