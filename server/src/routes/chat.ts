import { zValidator } from '@hono/zod-validator'
import {
  type ChatCreatedCardSummary,
  CreateChatThreadInputSchema,
  SendGlobalChatInputSchema,
  UpdateChatThreadInputSchema,
} from '@qcard/shared'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppVariables, QCardDb } from '../adapters/types.js'
import { chatAssets, chatMessages, chatThreads, documentChunks, flashcards, projects } from '../db/schema.js'
import {
  MAX_IMAGE_ASSET_BYTES,
  base64ToBytes,
  inferImageMimeType,
  normalizeChatImageUrls,
  saveChatImageAsset,
} from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { safeParseJsonArray } from '../lib/json.js'
import { requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  resolveEffectiveUserCapabilities,
  resolveUserAiTarget,
} from '../services/ai.js'
import { aiGenerateChatSuggestions } from '../services/ai-chat.js'
import { listQuestionChatHistories } from '../services/question-chat-histories.js'
import { executeChatAgentJob } from '../workflows/chat-workflow.js'

const STALE_CHAT_JOB_MS = 3 * 60 * 1000

async function reconcileStaleGlobalChatMessages(
  db: QCardDb,
  rows: Array<typeof chatMessages.$inferSelect>,
  projectTitleMap: Map<string, string>
) {
  const now = Date.now()
  const staleIds: string[] = []

  const mapped = rows.map((r) => {
    let status = r.status
    let errorMessage = r.errorMessage
    if (status === 'generating') {
      const updatedMs = Date.parse(r.updatedAt || r.createdAt)
      if (Number.isFinite(updatedMs) && now - updatedMs > STALE_CHAT_JOB_MS) {
        status = 'failed'
        errorMessage = '思考生成超时，请点击重新生成或再试一次。'
        staleIds.push(r.id)
      }
    }
    return {
      id: r.id,
      threadId: r.threadId,
      projectId: r.projectId ?? null,
      projectTitle: r.projectId ? (projectTitleMap.get(r.projectId) ?? null) : null,
      role: r.role,
      status,
      content: r.content,
      reasoning: r.reasoning,
      images: safeParseJsonArray<string>(r.imagesJson),
      createdCards: safeParseJsonArray<ChatCreatedCardSummary>(r.createdCardsJson),
      errorMessage,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }
  })

  if (staleIds.length > 0) {
    await db
      .update(chatMessages)
      .set({
        status: 'failed',
        errorMessage: '思考生成超时，请点击重新生成或再试一次。',
        updatedAt: nowIso(),
      })
      .where(inArray(chatMessages.id, staleIds))
  }

  return mapped
}

export function createChatRoutes(aiRunner?: AiToolRunner) {
  const routes = new Hono<{ Variables: AppVariables }>()
  routes.use('*', requireAuth)

  routes.get('/question-histories', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const histories = await listQuestionChatHistories({ db, userId: user.id })
    return c.json({ histories })
  })

  routes.get('/threads', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')

    const [threadRows, userProjects, msgRows] = await Promise.all([
      db
        .select()
        .from(chatThreads)
        .where(eq(chatThreads.userId, user.id))
        .orderBy(desc(chatThreads.updatedAt)),
      db
        .select({ id: projects.id, title: projects.title })
        .from(projects)
        .where(eq(projects.userId, user.id)),
      db
        .select({
          threadId: chatMessages.threadId,
          content: chatMessages.content,
          status: chatMessages.status,
          createdAt: chatMessages.createdAt,
        })
        .from(chatMessages)
        .where(eq(chatMessages.userId, user.id))
        .orderBy(desc(chatMessages.createdAt)),
    ])

    const projTitleMap = new Map(userProjects.map((p) => [p.id, p.title]))
    const countMap = new Map<string, number>()
    const lastPreviewMap = new Map<string, string>()
    for (const m of msgRows) {
      countMap.set(m.threadId, (countMap.get(m.threadId) ?? 0) + 1)
      if (!lastPreviewMap.has(m.threadId) && m.content.trim()) {
        lastPreviewMap.set(m.threadId, m.content.trim().replace(/\s+/g, ' ').slice(0, 72))
      }
    }

    return c.json({
      threads: threadRows.map((t) => ({
        id: t.id,
        title: t.title,
        projectId: t.projectId ?? null,
        projectTitle: t.projectId ? (projTitleMap.get(t.projectId) ?? null) : null,
        messageCount: countMap.get(t.id) ?? 0,
        lastMessagePreview: lastPreviewMap.get(t.id) ?? '',
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      })),
    })
  })

  routes.post('/threads', zValidator('json', CreateChatThreadInputSchema), async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const body = c.req.valid('json')

    let projectTitle: string | null = null
    if (body.projectId) {
      const [proj] = await db
        .select({ id: projects.id, title: projects.title })
        .from(projects)
        .where(and(eq(projects.id, body.projectId), eq(projects.userId, user.id)))
        .limit(1)
      if (!proj) return c.json({ error: '知识库项目不存在' }, 404)
      projectTitle = proj.title
    }

    const now = nowIso()
    const id = newId()
    const title = body.title?.trim() || '新对话'
    await db.insert(chatThreads).values({
      id,
      userId: user.id,
      projectId: body.projectId ?? null,
      title,
      createdAt: now,
      updatedAt: now,
    })

    return c.json(
      {
        thread: {
          id,
          title,
          projectId: body.projectId ?? null,
          projectTitle,
          messageCount: 0,
          lastMessagePreview: '',
          createdAt: now,
          updatedAt: now,
        },
      },
      201
    )
  })

  routes.patch('/threads/:threadId', zValidator('json', UpdateChatThreadInputSchema), async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const threadId = c.req.param('threadId')
    const body = c.req.valid('json')

    const [existing] = await db
      .select()
      .from(chatThreads)
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, user.id)))
      .limit(1)
    if (!existing) return c.json({ error: '对话不存在' }, 404)

    let nextProjectId = existing.projectId
    if (body.projectId !== undefined) {
      if (body.projectId === null) {
        nextProjectId = null
      } else {
        const [proj] = await db
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.id, body.projectId), eq(projects.userId, user.id)))
          .limit(1)
        if (!proj) return c.json({ error: '知识库项目不存在' }, 404)
        nextProjectId = proj.id
      }
    }

    const nextTitle = body.title?.trim() || existing.title
    const now = nowIso()
    await db
      .update(chatThreads)
      .set({
        projectId: nextProjectId,
        title: nextTitle,
        updatedAt: now,
      })
      .where(eq(chatThreads.id, threadId))

    let projectTitle: string | null = null
    if (nextProjectId) {
      const [proj] = await db
        .select({ title: projects.title })
        .from(projects)
        .where(eq(projects.id, nextProjectId))
        .limit(1)
      projectTitle = proj?.title ?? null
    }

    return c.json({
      thread: {
        id: existing.id,
        title: nextTitle,
        projectId: nextProjectId ?? null,
        projectTitle,
        createdAt: existing.createdAt,
        updatedAt: now,
      },
    })
  })

  routes.delete('/threads/:threadId', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const threadId = c.req.param('threadId')

    const [existing] = await db
      .select({ id: chatThreads.id })
      .from(chatThreads)
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, user.id)))
      .limit(1)
    if (!existing) return c.json({ error: '对话不存在' }, 404)

    await db.delete(chatThreads).where(eq(chatThreads.id, threadId))
    return c.json({ ok: true })
  })

  routes.get('/threads/:threadId/messages', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const threadId = c.req.param('threadId')

    const [thread] = await db
      .select()
      .from(chatThreads)
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, user.id)))
      .limit(1)
    if (!thread) return c.json({ error: '对话不存在' }, 404)

    const [rows, userProjects] = await Promise.all([
      db
        .select()
        .from(chatMessages)
        .where(and(eq(chatMessages.threadId, threadId), eq(chatMessages.userId, user.id)))
        .orderBy(asc(chatMessages.createdAt)),
      db
        .select({ id: projects.id, title: projects.title })
        .from(projects)
        .where(eq(projects.userId, user.id)),
    ])
    const projectTitleMap = new Map(userProjects.map((p) => [p.id, p.title]))
    const messages = await reconcileStaleGlobalChatMessages(db, rows, projectTitleMap)

    return c.json({
      thread: {
        id: thread.id,
        title: thread.title,
        projectId: thread.projectId ?? null,
        projectTitle: thread.projectId ? (projectTitleMap.get(thread.projectId) ?? null) : null,
      },
      messages,
    })
  })

  routes.post(
    '/threads/:threadId/messages',
    zValidator('json', SendGlobalChatInputSchema),
    async (c) => {
      const deps = c.get('deps')
      const { db, ai, storage } = deps
      const user = c.get('user')
      const threadId = c.req.param('threadId')
      const body = c.req.valid('json')

      const [thread] = await db
        .select()
        .from(chatThreads)
        .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, user.id)))
        .limit(1)
      if (!thread) return c.json({ error: '对话不存在' }, 404)

      let effectiveProjectId = thread.projectId ?? null
      let effectiveProjectTitle: string | null = null
      if (body.projectId !== undefined) {
        if (body.projectId === null) {
          effectiveProjectId = null
        } else {
          const [proj] = await db
            .select({ id: projects.id, title: projects.title })
            .from(projects)
            .where(and(eq(projects.id, body.projectId), eq(projects.userId, user.id)))
            .limit(1)
          if (!proj) return c.json({ error: '知识库项目不存在' }, 404)
          effectiveProjectId = proj.id
          effectiveProjectTitle = proj.title
        }
        await db
          .update(chatThreads)
          .set({ projectId: effectiveProjectId, updatedAt: nowIso() })
          .where(eq(chatThreads.id, threadId))
      } else if (effectiveProjectId) {
        const [proj] = await db
          .select({ title: projects.title })
          .from(projects)
          .where(eq(projects.id, effectiveProjectId))
          .limit(1)
        effectiveProjectTitle = proj?.title ?? null
      }

      let target
      try {
        target = await resolveUserAiTarget(db, user.id, ai)
      } catch (err) {
        if (!aiRunner) {
          return c.json({ error: err instanceof Error ? err.message : 'AI 未配置' }, 400)
        }
        target = {
          kind: 'openai_compatible' as const,
          model: 'mock',
          supportsVision: true,
          baseUrl: 'http://mock',
          apiKey: 'mock',
        }
      }

      const hasUploadedChatImages = body.messages.some((m) =>
        (m.images ?? []).some((url) => url.startsWith('/api/chat/assets/'))
      )
      if (hasUploadedChatImages && !target.supportsVision) {
        return c.json(
          { error: '当前激活模型未开启图片多模态支持，请在 AI 模型设置中切换或开启后再发送图片' },
          400
        )
      }

      const existingRows = await db
        .select({
          id: chatMessages.id,
          status: chatMessages.status,
          updatedAt: chatMessages.updatedAt,
          createdAt: chatMessages.createdAt,
        })
        .from(chatMessages)
        .where(and(eq(chatMessages.threadId, threadId), eq(chatMessages.userId, user.id)))

      const activeGenerating = existingRows.find((r) => {
        if (r.status !== 'generating') return false
        const ts = Date.parse(r.updatedAt || r.createdAt)
        return !Number.isFinite(ts) || Date.now() - ts <= STALE_CHAT_JOB_MS
      })
      if (activeGenerating) {
        return c.json({ error: '上一条消息仍在思考生成中，请稍候' }, 409)
      }

      const baseMs = Date.now()
      const lastMsg = body.messages[body.messages.length - 1]!
      const userImages = normalizeChatImageUrls(lastMsg.images)
      const userIdMsg = newId()
      const assistantIdMsg = newId()
      const userTs = new Date(baseMs).toISOString()
      const assistantTs = new Date(baseMs + 1).toISOString()

      await db.insert(chatMessages).values({
        id: userIdMsg,
        threadId,
        userId: user.id,
        projectId: effectiveProjectId,
        role: 'user',
        status: 'completed',
        content: lastMsg.content,
        reasoning: '',
        imagesJson: JSON.stringify(userImages),
        createdCardsJson: '[]',
        errorMessage: '',
        createdAt: userTs,
        updatedAt: userTs,
      })

      await db.insert(chatMessages).values({
        id: assistantIdMsg,
        threadId,
        userId: user.id,
        projectId: effectiveProjectId,
        role: 'assistant',
        status: 'generating',
        content: '',
        reasoning: '',
        imagesJson: '[]',
        createdCardsJson: '[]',
        errorMessage: '',
        createdAt: assistantTs,
        updatedAt: assistantTs,
      })

      await db
        .update(chatThreads)
        .set({ updatedAt: assistantTs })
        .where(eq(chatThreads.id, threadId))

      const jobParams = {
        targetType: 'global' as const,
        assistantMessageId: assistantIdMsg,
        threadId,
        userId: user.id,
      }
      if (deps.dispatchChatJob && !aiRunner) {
        await deps.dispatchChatJob(jobParams)
      } else {
        const p = executeChatAgentJob({ db, ai, storage }, jobParams, undefined, aiRunner)
        if (deps.waitUntil) deps.waitUntil(p)
        else void p
      }

      return c.json(
        {
          userMessage: {
            id: userIdMsg,
            threadId,
            projectId: effectiveProjectId,
            projectTitle: effectiveProjectTitle,
            role: 'user' as const,
            status: 'completed' as const,
            content: lastMsg.content,
            reasoning: '',
            images: userImages,
            createdCards: [],
            errorMessage: '',
            createdAt: userTs,
            updatedAt: userTs,
          },
          assistantMessage: {
            id: assistantIdMsg,
            threadId,
            projectId: effectiveProjectId,
            projectTitle: effectiveProjectTitle,
            role: 'assistant' as const,
            status: 'generating' as const,
            content: '',
            reasoning: '',
            images: [],
            createdCards: [],
            errorMessage: '',
            createdAt: assistantTs,
            updatedAt: assistantTs,
          },
        },
        202
      )
    }
  )

  routes.post('/threads/:threadId/messages/:messageId/retry', async (c) => {
    const deps = c.get('deps')
    const { db, ai, storage } = deps
    const user = c.get('user')
    const threadId = c.req.param('threadId')
    const messageId = c.req.param('messageId')

    const [thread] = await db
      .select()
      .from(chatThreads)
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, user.id)))
      .limit(1)
    if (!thread) return c.json({ error: '对话不存在' }, 404)

    const [msg] = await db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.id, messageId),
          eq(chatMessages.threadId, threadId),
          eq(chatMessages.userId, user.id)
        )
      )
      .limit(1)
    if (!msg || msg.role !== 'assistant') return c.json({ error: '消息不存在' }, 404)
    if (msg.status === 'generating') return c.json({ error: '正在思考生成中，请稍候' }, 400)

    const now = nowIso()
    await db
      .update(chatMessages)
      .set({
        projectId: thread.projectId ?? null,
        status: 'generating',
        content: '',
        reasoning: '',
        createdCardsJson: '[]',
        errorMessage: '',
        updatedAt: now,
      })
      .where(eq(chatMessages.id, messageId))

    const jobParams = {
      targetType: 'global' as const,
      assistantMessageId: messageId,
      threadId,
      userId: user.id,
    }
    if (deps.dispatchChatJob && !aiRunner) {
      await deps.dispatchChatJob(jobParams)
    } else {
      const p = executeChatAgentJob({ db, ai, storage }, jobParams, undefined, aiRunner)
      if (deps.waitUntil) deps.waitUntil(p)
      else void p
    }

    return c.json(
      {
        message: {
          id: msg.id,
          threadId,
          projectId: thread.projectId ?? null,
          projectTitle: null,
          role: 'assistant' as const,
          status: 'generating' as const,
          content: '',
          reasoning: '',
          images: [],
          createdCards: [],
          errorMessage: '',
          createdAt: msg.createdAt,
          updatedAt: now,
        },
      },
      202
    )
  })

  routes.post('/threads/:threadId/messages/:messageId/cards/:cardId/confirm', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const threadId = c.req.param('threadId')
    const messageId = c.req.param('messageId')
    const cardId = c.req.param('cardId')

    const [thread] = await db
      .select({ id: chatThreads.id })
      .from(chatThreads)
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, user.id)))
      .limit(1)
    if (!thread) return c.json({ error: '对话不存在' }, 404)

    const [msg] = await db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.id, messageId),
          eq(chatMessages.threadId, threadId),
          eq(chatMessages.userId, user.id)
        )
      )
      .limit(1)
    if (!msg || msg.role !== 'assistant') return c.json({ error: '消息不存在' }, 404)

    const msgCards = safeParseJsonArray<ChatCreatedCardSummary>(msg.createdCardsJson)
    const targetCard = msgCards.find((item) => item.id === cardId)
    if (!targetCard) return c.json({ error: '待确认卡片不存在' }, 404)

    const [proj] = await db
      .select({ id: projects.id, title: projects.title })
      .from(projects)
      .where(and(eq(projects.id, targetCard.projectId), eq(projects.userId, user.id)))
      .limit(1)
    if (!proj) return c.json({ error: '目标知识库项目不存在' }, 404)

    const [existingCard] = await db
      .select({ id: flashcards.id })
      .from(flashcards)
      .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
      .limit(1)

    const now = nowIso()
    let alreadyAdded = Boolean(existingCard)
    if (!existingCard) {
      await db.insert(flashcards).values({
        id: cardId,
        projectId: proj.id,
        userId: user.id,
        conceptName: targetCard.conceptName.trim(),
        cardType: targetCard.cardType,
        front: targetCard.front.trim(),
        back: targetCard.back.trim(),
        tagsJson: JSON.stringify(targetCard.tags ?? []),
        dueAt: now,
        stability: 0,
        difficulty: 0,
        elapsedDays: 0,
        scheduledDays: 0,
        reps: 0,
        lapses: 0,
        state: 0,
        lastReviewAt: null,
        suspended: false,
        createdAt: now,
        updatedAt: now,
      })
    } else if (targetCard.status !== 'pending') {
      alreadyAdded = true
    }

    const threadMsgs = await db
      .select({ id: chatMessages.id, createdCardsJson: chatMessages.createdCardsJson })
      .from(chatMessages)
      .where(and(eq(chatMessages.threadId, threadId), eq(chatMessages.userId, user.id)))

    for (const row of threadMsgs) {
      if (!row.createdCardsJson || !row.createdCardsJson.includes(cardId)) continue
      const cardsList = safeParseJsonArray<ChatCreatedCardSummary>(row.createdCardsJson)
      let mutated = false
      const nextCards = cardsList.map((item) => {
        if (item.id === cardId && item.status !== 'added') {
          mutated = true
          return { ...item, status: 'added' as const }
        }
        return item
      })
      if (mutated) {
        await db
          .update(chatMessages)
          .set({ createdCardsJson: JSON.stringify(nextCards), updatedAt: now })
          .where(eq(chatMessages.id, row.id))
      }
    }

    return c.json(
      {
        ok: true,
        alreadyAdded,
        card: {
          ...targetCard,
          projectTitle: proj.title,
          status: 'added' as const,
        },
      },
      alreadyAdded ? 200 : 201
    )
  })

  routes.get('/suggestions', async (c) => {
    const { db, ai } = c.get('deps')
    const user = c.get('user')
    const rawProjectId = c.req.query('projectId')?.trim() || ''

    const capabilities = await resolveEffectiveUserCapabilities(db, user.id, ai)
    if (!capabilities.followUpSuggestionsEnabled) {
      return c.json({ suggestions: [], model: '', disabled: true })
    }

    let scopeLabel = '全局知识库（全部项目）'
    let topicsSummary = ''

    if (rawProjectId) {
      const [proj] = await db
        .select({ id: projects.id, title: projects.title })
        .from(projects)
        .where(and(eq(projects.id, rawProjectId), eq(projects.userId, user.id)))
        .limit(1)
      if (!proj) return c.json({ error: '知识库项目不存在' }, 404)
      scopeLabel = `项目「${proj.title}」`
      const headings = await db
        .select({ heading: documentChunks.heading })
        .from(documentChunks)
        .where(and(eq(documentChunks.projectId, proj.id), eq(documentChunks.userId, user.id)))
        .limit(15)
      topicsSummary = Array.from(new Set(headings.map((h) => h.heading).filter(Boolean))).join('、')
    } else {
      const userProjects = await db
        .select({ title: projects.title })
        .from(projects)
        .where(eq(projects.userId, user.id))
        .orderBy(desc(projects.updatedAt))
        .limit(12)
      topicsSummary = userProjects.map((p) => p.title).join('、')
    }

    let target
    try {
      target = await resolveUserAiTarget(db, user.id, ai, 'auxiliary')
    } catch (err) {
      if (!aiRunner) {
        return c.json({ error: err instanceof Error ? err.message : 'AI 未配置' }, 400)
      }
      target = {
        kind: 'openai_compatible' as const,
        model: 'mock-aux',
        supportsVision: false,
        baseUrl: 'http://mock',
        apiKey: 'mock',
      }
    }

    const { suggestions } = await aiGenerateChatSuggestions({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiRunner,
      scopeLabel,
      topicsSummary,
    })
    return c.json({ suggestions, model: target.model })
  })

  routes.post('/assets', async (c) => {
    const { db, storage } = c.get('deps')
    const user = c.get('user')

    const formData = await c.req.formData()
    const rawEntries = [...formData.getAll('file'), ...formData.getAll('files')]
    const files = rawEntries.filter((entry): entry is File => entry instanceof File)
    if (files.length === 0) {
      return c.json({ error: '请选择要上传的图片文件' }, 400)
    }

    const file = files[0]!
    const mimeType = inferImageMimeType(file.name, file.type)
    if (!mimeType) {
      return c.json({ error: '仅支持 PNG、JPEG、WebP 或 GIF 图片' }, 400)
    }
    if (file.size > MAX_IMAGE_ASSET_BYTES) {
      return c.json({ error: '单张图片大小不能超过 8 MB' }, 400)
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    try {
      const asset = await saveChatImageAsset({
        db,
        storage,
        userId: user.id,
        filename: file.name,
        mimeType,
        bytes,
      })
      return c.json({ asset }, 201)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '图片保存失败' }, 400)
    }
  })

  routes.get('/assets/:assetId', async (c) => {
    const { db, storage } = c.get('deps')
    const user = c.get('user')
    const assetId = c.req.param('assetId')

    const [asset] = await db
      .select()
      .from(chatAssets)
      .where(and(eq(chatAssets.id, assetId), eq(chatAssets.userId, user.id)))
      .limit(1)
    if (!asset) return c.json({ error: '资源不存在' }, 404)

    let bytes = await storage.get(asset.storageKey)
    if (!bytes && asset.dataBase64) {
      bytes = base64ToBytes(asset.dataBase64)
    }
    if (!bytes) return c.json({ error: '资源内容不可用' }, 404)

    return new Response(bytes as unknown as BodyInit, {
      headers: {
        'Content-Type': asset.mimeType,
        'Cache-Control': 'private, max-age=86400',
      },
    })
  })

  return routes
}
