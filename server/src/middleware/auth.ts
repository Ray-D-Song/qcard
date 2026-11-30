import { eq } from 'drizzle-orm'
import { getCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { verify } from 'hono/jwt'
import type { AppVariables } from '../adapters/types.js'
import { users } from '../db/schema.js'

export const AUTH_COOKIE_NAME = 'qcard_token'

export const requireAuth = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const deps = c.get('deps')
  const authHeader = c.req.header('Authorization')
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined
  const token = bearerToken || getCookie(c, AUTH_COOKIE_NAME)

  if (!token) {
    return c.json({ error: '未登录或会话已失效' }, 401)
  }

  try {
    const payload = await verify(token, deps.jwtSecret, 'HS256')
    const userId = typeof payload.sub === 'string' ? payload.sub : ''
    if (!userId) {
      return c.json({ error: '无效的身份令牌' }, 401)
    }

    const [user] = await deps.db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)

    if (!user) {
      return c.json({ error: '用户不存在或已被移除' }, 401)
    }

    c.set('user', user)
    await next()
  } catch {
    return c.json({ error: '登录已过期，请重新登录' }, 401)
  }
})

export const requireAdmin = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const user = c.get('user')
  if (!user || user.role !== 'admin') {
    return c.json({ error: '仅管理员可执行此操作' }, 403)
  }
  await next()
})
