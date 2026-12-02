import { zValidator } from '@hono/zod-validator'
import {
  type AgentStepLog,
  EvaluateCardAnswerInputSchema,
  GenerateCardsInputSchema,
  QuestionFollowUpInputSchema,
  ReviewCardInputSchema,
  type ReviewHistoryLogItem,
  type ReviewHistorySummary,
  type ReviewRating,
} from '@qcard/shared'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppVariables, QCardDb } from '../adapters/types.js'
import {
  cardChatMessages,
  cardGenerationJobs,
  documentChunks,
  flashcards,
  memoryProfiles,
  projectAssets,
  projects,
  reviewLogs,
} from '../db/schema.js'
import { normalizeProjectImageUrls, resolveProjectImagesToDataUris } from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  resolveEffectiveUserCapabilities,
  resolveUserAiTarget,
} from '../services/ai.js'
import { aiEvaluateFlashcardAnswer, aiGenerateCardSuggestions } from '../services/ai-chat.js'
import { executeChatAgentJob } from '../workflows/chat-workflow.js'
import { executeCardGenAgentJob } from '../workflows/quiz-workflow.js'
import { buildApkgBinary } from '../services/apkg.js'
import { buildDueFlashcardCondition, previewIntervals, scheduleReview } from '../services/fsrs.js'

const UpdateCardSchema = z.object({
  front: z.string().min(1).optional(),
  back: z.string().min(1).optional(),
  conceptName: z.string().min(1).optional(),
  suspended: z.boolean().optional(),
})

function serializeCard(row: typeof flashcards.$inferSelect, chatMessageCount = 0) {
  const intervals = previewIntervals({
    dueAt: row.dueAt,
    stability: row.stability,
    difficulty: row.difficulty,
    elapsedDays: row.elapsedDays,
    scheduledDays: row.scheduledDays,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    lastReviewAt: row.lastReviewAt,
  })
  return {
    id: row.id,
    projectId: row.projectId,
    conceptName: row.conceptName,
    cardType: row.cardType,
    front: row.front,
    back: row.back,
    tags: JSON.parse(row.tagsJson) as string[],
    dueAt: row.dueAt,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    suspended: row.suspended,
    createdAt: row.createdAt,
    intervals,
    chatMessageCount,
  }
}

async function serializeCardsWithChatCounts(
  db: QCardDb,
  userId: string,
  rows: Array<typeof flashcards.$inferSelect>
) {
  if (rows.length === 0) return []
  const cardIds = rows.map((r) => r.id)
  const countRows = await db
    .select({
      cardId: cardChatMessages.cardId,
      cnt: sql<number>`count(*)`,
    })
    .from(cardChatMessages)
    .where(and(eq(cardChatMessages.userId, userId), inArray(cardChatMessages.cardId, cardIds)))
    .groupBy(cardChatMessages.cardId)

  const countMap = new Map(countRows.map((r) => [r.cardId, Number(r.cnt ?? 0)]))
  return rows.map((row) => serializeCard(row, countMap.get(row.id) ?? 0))
}

async function queryReviewHistory(
  db: QCardDb,
  userId: string,
  options: { projectId?: string; rating?: ReviewRating; limit?: number }
): Promise<{ logs: ReviewHistoryLogItem[]; summary: ReviewHistorySummary }> {
  const baseCond = options.projectId
    ? and(eq(reviewLogs.userId, userId), eq(reviewLogs.projectId, options.projectId))
    : eq(reviewLogs.userId, userId)

  const summaryRows = await db
    .select({
      rating: reviewLogs.rating,
      reviewedAt: reviewLogs.reviewedAt,
      durationMs: reviewLogs.durationMs,
    })
    .from(reviewLogs)
    .where(baseCond)

  const todayPrefix = nowIso().slice(0, 10)
  const ratingCounts: Record<ReviewRating, number> = { 1: 0, 2: 0, 3: 0, 4: 0 }
  let totalDuration = 0
  let todayReviews = 0
  let passCount = 0

  for (const r of summaryRows) {
    if (r.rating === 1 || r.rating === 2 || r.rating === 3 || r.rating === 4) {
      ratingCounts[r.rating] += 1
    }
    if (r.rating >= 3) passCount += 1
    if (r.reviewedAt.startsWith(todayPrefix)) todayReviews += 1
    totalDuration += Number(r.durationMs || 0)
  }

  const totalReviews = summaryRows.length
  const summary: ReviewHistorySummary = {
    totalReviews,
    todayReviews,
    passRate: totalReviews > 0 ? Math.round((passCount / totalReviews) * 100) : 0,
    avgDurationMs: totalReviews > 0 ? Math.round(totalDuration / totalReviews) : 0,
    ratingCounts,
  }

  const limit = Math.max(1, Math.min(300, options.limit ?? 100))
  const logCond = options.rating ? and(baseCond, eq(reviewLogs.rating, options.rating)) : baseCond

  const joined = await db
    .select({
      id: reviewLogs.id,
      cardId: reviewLogs.cardId,
      projectId: reviewLogs.projectId,
      projectTitle: projects.title,
      conceptName: flashcards.conceptName,
      cardType: flashcards.cardType,
      front: flashcards.front,
      back: flashcards.back,
      rating: reviewLogs.rating,
      state: reviewLogs.state,
      dueAt: reviewLogs.dueAt,
      reviewedAt: reviewLogs.reviewedAt,
      durationMs: reviewLogs.durationMs,
      reviewMode: reviewLogs.reviewMode,
      userAnswer: reviewLogs.userAnswer,
      aiAccuracyScore: reviewLogs.aiAccuracyScore,
      aiFeedback: reviewLogs.aiFeedback,
    })
    .from(reviewLogs)
    .innerJoin(flashcards, eq(reviewLogs.cardId, flashcards.id))
    .innerJoin(projects, eq(reviewLogs.projectId, projects.id))
    .where(logCond)
    .orderBy(desc(reviewLogs.reviewedAt))
    .limit(limit)

  const logs: ReviewHistoryLogItem[] = joined.map((r) => ({
    id: r.id,
    cardId: r.cardId,
    projectId: r.projectId,
    projectTitle: r.projectTitle,
    conceptName: r.conceptName,
    cardType: r.cardType,
    front: r.front,
    back: r.back,
    rating: (r.rating >= 1 && r.rating <= 4 ? r.rating : 3) as ReviewRating,
    state: r.state,
    dueAt: r.dueAt,
    reviewedAt: r.reviewedAt,
    durationMs: r.durationMs,
    reviewMode: r.reviewMode === 'ai_eval' ? 'ai_eval' : 'recite',
    userAnswer: r.userAnswer ?? '',
    aiAccuracyScore: r.aiAccuracyScore ?? null,
    aiFeedback: r.aiFeedback ?? '',
  }))

  return { logs, summary }
}

const STALE_CARD_JOB_MS = 10 * 60 * 1000

async function reconcileStaleCardJob(
  db: QCardDb,
  row: typeof cardGenerationJobs.$inferSelect
) {
  let logs: AgentStepLog[] = []
  try {
    logs = JSON.parse(row.generationLogJson || '[]') as AgentStepLog[]
  } catch {
    logs = []
  }

  if (row.status === 'generating') {
    const lastTs = logs.reduce((latest, l) => {
      const ts = Date.parse(l.updatedAt || '')
      return Number.isFinite(ts) && ts > latest ? ts : latest
    }, Date.parse(row.createdAt) || 0)

    if (lastTs > 0 && Date.now() - lastTs > STALE_CARD_JOB_MS) {
      const timeoutMsg = '后台制卡超时，请重试。'
      const nextLogs = logs.map((step) =>
        step.status === 'running'
          ? { ...step, status: 'error' as const, detail: timeoutMsg, updatedAt: nowIso() }
          : step
      )
      await db
        .update(cardGenerationJobs)
        .set({
          status: 'failed',
          errorMessage: timeoutMsg,
          generationLogJson: JSON.stringify(nextLogs),
          completedAt: nowIso(),
        })
        .where(eq(cardGenerationJobs.id, row.id))
      return {
        id: row.id,
        projectId: row.projectId,
        status: 'failed' as const,
        plannedCount: row.plannedCount,
        createdCount: row.createdCount,
        rationale: row.rationale,
        errorMessage: timeoutMsg,
        generationLogs: nextLogs,
        createdAt: row.createdAt,
        completedAt: nowIso(),
      }
    }
  }

  return {
    id: row.id,
    projectId: row.projectId,
    status: row.status,
    plannedCount: row.plannedCount,
    createdCount: row.createdCount,
    rationale: row.rationale,
    errorMessage: row.errorMessage,
    generationLogs: logs,
    createdAt: row.createdAt,
    completedAt: row.completedAt ?? null,
  }
}

export function createCardRoutes(aiRunner?: AiToolRunner) {
  const routes = new Hono<{ Variables: AppVariables }>()
  routes.use('*', requireAuth)

  routes.get('/cards/due', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const now = nowIso()
    const includeAll = c.req.query('scope') === 'all'

    const cond = includeAll
      ? and(eq(flashcards.userId, user.id), eq(flashcards.suspended, false))
      : and(
          eq(flashcards.userId, user.id),
          eq(flashcards.suspended, false),
          buildDueFlashcardCondition(now)
        )

    const rows = await db
      .select()
      .from(flashcards)
      .where(cond)
      .orderBy(asc(flashcards.dueAt))
      .limit(100)

    return c.json({ cards: await serializeCardsWithChatCounts(db, user.id, rows) })
  })

  routes.get('/projects/:projectId/cards', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')

    const rows = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.projectId, projectId), eq(flashcards.userId, user.id)))
      .orderBy(desc(flashcards.createdAt))

    return c.json({ cards: await serializeCardsWithChatCounts(db, user.id, rows) })
  })

  routes.get('/projects/:projectId/cards/due', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')
    const now = nowIso()
    const includeAll = c.req.query('scope') === 'all'

    const cond = includeAll
      ? and(eq(flashcards.projectId, projectId), eq(flashcards.userId, user.id), eq(flashcards.suspended, false))
      : and(
          eq(flashcards.projectId, projectId),
          eq(flashcards.userId, user.id),
          eq(flashcards.suspended, false),
          buildDueFlashcardCondition(now)
        )

    const rows = await db
      .select()
      .from(flashcards)
      .where(cond)
      .orderBy(asc(flashcards.dueAt))
      .limit(100)

    return c.json({ cards: await serializeCardsWithChatCounts(db, user.id, rows) })
  })

  routes.get('/projects/:projectId/cards/jobs', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')

    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
      .limit(1)
    if (!project) return c.json({ error: '项目不存在' }, 404)

    const [latest] = await db
      .select()
      .from(cardGenerationJobs)
      .where(and(eq(cardGenerationJobs.projectId, projectId), eq(cardGenerationJobs.userId, user.id)))
      .orderBy(desc(cardGenerationJobs.createdAt))
      .limit(1)

    if (!latest) return c.json({ job: null })

    const reconciled = await reconcileStaleCardJob(db, latest)
    return c.json({ job: reconciled })
  })

  routes.post(
    '/projects/:projectId/cards/generate',
    zValidator('json', GenerateCardsInputSchema),
    async (c) => {
      const deps = c.get('deps')
      const { db, ai } = deps
      const user = c.get('user')
      const projectId = c.req.param('projectId')
      const body = c.req.valid('json')

      const [project] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
        .limit(1)

      if (!project) return c.json({ error: '项目不存在' }, 404)

      const [chunkRow] = await db
        .select({ id: documentChunks.id })
        .from(documentChunks)
        .where(and(eq(documentChunks.projectId, projectId), eq(documentChunks.userId, user.id)))
        .limit(1)

      if (!chunkRow) {
        return c.json({ error: '请先上传学习资料' }, 400)
      }

      const [profileRow] = await db
        .select({ id: memoryProfiles.id })
        .from(memoryProfiles)
        .where(and(eq(memoryProfiles.projectId, projectId), eq(memoryProfiles.userId, user.id)))
        .limit(1)

      if (!profileRow) {
        return c.json({ error: '请先完成摸底测验以建立记忆档案，再生成个性化 Anki 卡片' }, 400)
      }

      const [existingLatest] = await db
        .select()
        .from(cardGenerationJobs)
        .where(and(eq(cardGenerationJobs.projectId, projectId), eq(cardGenerationJobs.userId, user.id)))
        .orderBy(desc(cardGenerationJobs.createdAt))
        .limit(1)

      if (existingLatest?.status === 'generating') {
        const reconciled = await reconcileStaleCardJob(db, existingLatest)
        if (reconciled.status === 'generating') {
          return c.json({ error: '已有后台制卡任务正在执行中，请稍候', job: reconciled }, 409)
        }
      }

      const jobId = newId()
      const now = nowIso()
      const initialLogs: AgentStepLog[] = [
        {
          step: 'card_exploring',
          title: '检索薄弱知识点与资料原文',
          status: 'running',
          detail: '等待 Agent 扫描知识库与记忆档案...',
          updatedAt: now,
        },
        {
          step: 'card_planning',
          title: 'Agent 自主规划制卡数量与重点',
          status: 'pending',
          detail: '等待检索分析完成...',
          updatedAt: now,
        },
        {
          step: 'card_drafting',
          title: '逐张生成原子化 Anki 记忆卡',
          status: 'pending',
          detail: '等待制卡规划...',
          updatedAt: now,
        },
        {
          step: 'card_finalizing',
          title: '完成去重入库并同步复习队列',
          status: 'pending',
          detail: '等待制卡完成...',
          updatedAt: now,
        },
      ]

      await db.insert(cardGenerationJobs).values({
        id: jobId,
        projectId,
        userId: user.id,
        status: 'generating',
        plannedCount: body.count ?? 0,
        createdCount: 0,
        rationale: '',
        errorMessage: '',
        generationLogJson: JSON.stringify(initialLogs),
        createdAt: now,
      })

      const jobParams = {
        jobId,
        projectId,
        userId: user.id,
        count: body.count,
        preferWeak: body.preferWeak,
        cardTypes: body.cardTypes,
      }

      if (deps.dispatchCardGenJob && !aiRunner) {
        await deps.dispatchCardGenJob(jobParams)
      } else {
        const p = executeCardGenAgentJob({ db, ai }, jobParams, undefined, aiRunner)
        if (deps.waitUntil) deps.waitUntil(p)
        else void p
      }

      return c.json(
        {
          job: {
            id: jobId,
            projectId,
            status: 'generating' as const,
            plannedCount: body.count ?? 0,
            createdCount: 0,
            rationale: '',
            errorMessage: '',
            generationLogs: initialLogs,
            createdAt: now,
            completedAt: null,
          },
        },
        202
      )
    }
  )

  routes.post(
    '/cards/:cardId/evaluate',
    zValidator('json', EvaluateCardAnswerInputSchema),
    async (c) => {
      const { db, ai, storage } = c.get('deps')
      const user = c.get('user')
      const cardId = c.req.param('cardId')
      const body = c.req.valid('json')

      const [card] = await db
        .select()
        .from(flashcards)
        .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
        .limit(1)

      if (!card) return c.json({ error: '卡片不存在' }, 404)

      const [project] = await db
        .select({ title: projects.title })
        .from(projects)
        .where(and(eq(projects.id, card.projectId), eq(projects.userId, user.id)))
        .limit(1)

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

      const cleanedImages = normalizeProjectImageUrls(card.projectId, body.userImages, 4)

      if (cleanedImages.length > 0 && !target.supportsVision) {
        return c.json(
          { error: '当前激活模型未开启图片多模态支持，请在 AI 模型设置中开启后再上传手写答案' },
          400
        )
      }

      const resolvedImages =
        target.supportsVision && cleanedImages.length > 0
          ? await resolveProjectImagesToDataUris({
              db,
              storage,
              userId: user.id,
              projectId: card.projectId,
              imageUrls: cleanedImages,
            })
          : []

      const evaluation = await aiEvaluateFlashcardAnswer({
        target,
        cfAiBinding: ai.cfAiBinding,
        runner: aiRunner,
        projectTitle: project?.title ?? '学习项目',
        card: {
          conceptName: card.conceptName,
          cardType: card.cardType,
          front: card.front,
          back: card.back,
        },
        userAnswer: body.userAnswer,
        userImageDataUris: resolvedImages.map((r) => r.dataUri),
      })

      return c.json(evaluation)
    }
  )

  routes.get('/cards/:cardId/messages', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const cardId = c.req.param('cardId')

    const [card] = await db
      .select({ id: flashcards.id })
      .from(flashcards)
      .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
      .limit(1)
    if (!card) return c.json({ error: '卡片不存在' }, 404)

    const rows = await db
      .select()
      .from(cardChatMessages)
      .where(and(eq(cardChatMessages.cardId, cardId), eq(cardChatMessages.userId, user.id)))
      .orderBy(asc(cardChatMessages.createdAt))

    const nowMs = Date.now()
    const normalized = await Promise.all(
      rows.map(async (row) => {
        if (row.status === 'generating') {
          const ts = Date.parse(row.updatedAt || row.createdAt)
          if (Number.isFinite(ts) && nowMs - ts > STALE_CARD_JOB_MS) {
            const timeoutMsg = '后台思考超时，请点击重试。'
            await db
              .update(cardChatMessages)
              .set({ status: 'failed', errorMessage: timeoutMsg, updatedAt: nowIso() })
              .where(eq(cardChatMessages.id, row.id))
            return { ...row, status: 'failed' as const, errorMessage: timeoutMsg }
          }
        }
        return row
      })
    )

    return c.json({
      messages: normalized.map((m) => ({
        id: m.id,
        role: m.role,
        status: m.status,
        content: m.content,
        reasoning: m.reasoning,
        images: JSON.parse(m.imagesJson || '[]') as string[],
        errorMessage: m.errorMessage,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      })),
    })
  })

  routes.delete('/cards/:cardId/messages', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const cardId = c.req.param('cardId')

    const [card] = await db
      .select({ id: flashcards.id })
      .from(flashcards)
      .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
      .limit(1)
    if (!card) return c.json({ error: '卡片不存在' }, 404)

    await db
      .delete(cardChatMessages)
      .where(and(eq(cardChatMessages.cardId, cardId), eq(cardChatMessages.userId, user.id)))

    return c.json({ ok: true })
  })

  routes.post('/cards/:cardId/messages/:messageId/retry', async (c) => {
    const deps = c.get('deps')
    const { db, ai, storage } = deps
    const user = c.get('user')
    const cardId = c.req.param('cardId')
    const messageId = c.req.param('messageId')

    const [msg] = await db
      .select()
      .from(cardChatMessages)
      .where(
        and(
          eq(cardChatMessages.id, messageId),
          eq(cardChatMessages.cardId, cardId),
          eq(cardChatMessages.userId, user.id)
        )
      )
      .limit(1)

    if (!msg || msg.role !== 'assistant') return c.json({ error: '回复记录不存在' }, 404)
    if (msg.status === 'generating') return c.json({ error: '正在思考生成中，请稍候' }, 400)

    const updatedAt = nowIso()
    await db
      .update(cardChatMessages)
      .set({
        status: 'generating',
        content: '',
        reasoning: '',
        errorMessage: '',
        updatedAt,
      })
      .where(eq(cardChatMessages.id, msg.id))

    const jobParams = { targetType: 'card' as const, assistantMessageId: msg.id, cardId, userId: user.id }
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
          role: 'assistant' as const,
          status: 'generating' as const,
          content: '',
          reasoning: '',
          images: [],
          errorMessage: '',
          createdAt: msg.createdAt,
          updatedAt,
        },
      },
      202
    )
  })

  routes.post(
    '/cards/:cardId/chat',
    zValidator('json', QuestionFollowUpInputSchema),
    async (c) => {
      const deps = c.get('deps')
      const { db, ai, storage } = deps
      const user = c.get('user')
      const cardId = c.req.param('cardId')
      const body = c.req.valid('json')

      const [card] = await db
        .select()
        .from(flashcards)
        .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
        .limit(1)

      if (!card) return c.json({ error: '卡片不存在' }, 404)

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

      const hasChatImages = body.messages.some((m) => (m.images?.length ?? 0) > 0)
      if (hasChatImages && !target.supportsVision) {
        return c.json(
          { error: '当前激活模型未开启图片多模态支持，请在 AI 模型设置中切换或开启后再发送图片' },
          400
        )
      }

      const existingRows = await db
        .select({
          id: cardChatMessages.id,
          status: cardChatMessages.status,
          updatedAt: cardChatMessages.updatedAt,
          createdAt: cardChatMessages.createdAt,
        })
        .from(cardChatMessages)
        .where(and(eq(cardChatMessages.cardId, cardId), eq(cardChatMessages.userId, user.id)))

      const activeGenerating = existingRows.find((r) => {
        if (r.status !== 'generating') return false
        const ts = Date.parse(r.updatedAt || r.createdAt)
        return !Number.isFinite(ts) || Date.now() - ts <= STALE_CARD_JOB_MS
      })
      if (activeGenerating) {
        return c.json({ error: '上一条追问仍在思考生成中，请稍候' }, 409)
      }

      const baseMs = Date.now()
      const lastMsg = body.messages[body.messages.length - 1]!
      const userImages = normalizeProjectImageUrls(card.projectId, lastMsg.images)
      const userIdMsg = newId()
      const assistantIdMsg = newId()
      const userTs = new Date(baseMs).toISOString()
      const assistantTs = new Date(baseMs + 1).toISOString()

      await db.insert(cardChatMessages).values({
        id: userIdMsg,
        cardId,
        projectId: card.projectId,
        userId: user.id,
        role: 'user',
        status: 'completed',
        content: lastMsg.content,
        reasoning: '',
        imagesJson: JSON.stringify(userImages),
        errorMessage: '',
        createdAt: userTs,
        updatedAt: userTs,
      })

      await db.insert(cardChatMessages).values({
        id: assistantIdMsg,
        cardId,
        projectId: card.projectId,
        userId: user.id,
        role: 'assistant',
        status: 'generating',
        content: '',
        reasoning: '',
        imagesJson: '[]',
        errorMessage: '',
        createdAt: assistantTs,
        updatedAt: assistantTs,
      })

      const jobParams = { targetType: 'card' as const, assistantMessageId: assistantIdMsg, cardId, userId: user.id }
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
            role: 'user' as const,
            status: 'completed' as const,
            content: lastMsg.content,
            reasoning: '',
            images: userImages,
            errorMessage: '',
            createdAt: userTs,
            updatedAt: userTs,
          },
          assistantMessage: {
            id: assistantIdMsg,
            role: 'assistant' as const,
            status: 'generating' as const,
            content: '',
            reasoning: '',
            images: [],
            errorMessage: '',
            createdAt: assistantTs,
            updatedAt: assistantTs,
          },
        },
        202
      )
    }
  )

  routes.get('/cards/:cardId/suggestions', async (c) => {
    const { db, ai } = c.get('deps')
    const user = c.get('user')
    const cardId = c.req.param('cardId')

    const [card] = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
      .limit(1)

    if (!card) return c.json({ error: '卡片不存在' }, 404)

    const capabilities = await resolveEffectiveUserCapabilities(db, user.id, ai)
    if (!capabilities.followUpSuggestionsEnabled) {
      return c.json({ suggestions: [], model: '', disabled: true })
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

    const { suggestions } = await aiGenerateCardSuggestions({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiRunner,
      card: {
        conceptName: card.conceptName,
        front: card.front,
        back: card.back,
      },
    })

    return c.json({ suggestions, model: target.model })
  })

  routes.patch('/cards/:cardId', zValidator('json', UpdateCardSchema), async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const cardId = c.req.param('cardId')
    const body = c.req.valid('json')

    const [existing] = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
      .limit(1)

    if (!existing) return c.json({ error: '卡片不存在' }, 404)

    await db
      .update(flashcards)
      .set({
        front: body.front ?? existing.front,
        back: body.back ?? existing.back,
        conceptName: body.conceptName ?? existing.conceptName,
        suspended: body.suspended ?? existing.suspended,
        updatedAt: nowIso(),
      })
      .where(eq(flashcards.id, cardId))

    const [updated] = await db.select().from(flashcards).where(eq(flashcards.id, cardId)).limit(1)
    return c.json({ card: serializeCard(updated!) })
  })

  routes.delete('/cards/:cardId', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const cardId = c.req.param('cardId')

    const [existing] = await db
      .select({ id: flashcards.id })
      .from(flashcards)
      .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
      .limit(1)

    if (!existing) return c.json({ error: '卡片不存在' }, 404)

    await db.delete(flashcards).where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
    return c.json({ ok: true })
  })

  routes.post('/cards/:cardId/review', zValidator('json', ReviewCardInputSchema), async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const cardId = c.req.param('cardId')
    const body = c.req.valid('json')

    const [card] = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, user.id)))
      .limit(1)

    if (!card) return c.json({ error: '卡片不存在' }, 404)

    const now = new Date()
    const next = scheduleReview(
      {
        dueAt: card.dueAt,
        stability: card.stability,
        difficulty: card.difficulty,
        elapsedDays: card.elapsedDays,
        scheduledDays: card.scheduledDays,
        reps: card.reps,
        lapses: card.lapses,
        state: card.state,
        lastReviewAt: card.lastReviewAt,
      },
      body.rating,
      now
    )

    await db
      .update(flashcards)
      .set({
        ...next,
        updatedAt: now.toISOString(),
      })
      .where(eq(flashcards.id, cardId))

    await db.insert(reviewLogs).values({
      id: newId(),
      cardId,
      projectId: card.projectId,
      userId: user.id,
      rating: body.rating,
      state: next.state,
      dueAt: next.dueAt,
      reviewedAt: now.toISOString(),
      durationMs: body.durationMs,
      reviewMode: body.reviewMode,
      userAnswer: body.userAnswer,
      aiAccuracyScore: body.aiAccuracyScore ?? null,
      aiFeedback: body.aiFeedback,
    })

    const [updated] = await db.select().from(flashcards).where(eq(flashcards.id, cardId)).limit(1)
    return c.json({ card: serializeCard(updated!) })
  })

  routes.get('/cards/reviews', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const ratingParam = Number(c.req.query('rating') || '')
    const rating =
      ratingParam === 1 || ratingParam === 2 || ratingParam === 3 || ratingParam === 4
        ? (ratingParam as ReviewRating)
        : undefined
    const limitParam = Number(c.req.query('limit') || 100)
    const result = await queryReviewHistory(db, user.id, {
      rating,
      limit: Number.isFinite(limitParam) ? limitParam : 100,
    })
    return c.json(result)
  })

  routes.get('/projects/:projectId/cards/reviews', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')

    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
      .limit(1)
    if (!project) return c.json({ error: '项目不存在' }, 404)

    const ratingParam = Number(c.req.query('rating') || '')
    const rating =
      ratingParam === 1 || ratingParam === 2 || ratingParam === 3 || ratingParam === 4
        ? (ratingParam as ReviewRating)
        : undefined
    const limitParam = Number(c.req.query('limit') || 100)
    const result = await queryReviewHistory(db, user.id, {
      projectId,
      rating,
      limit: Number.isFinite(limitParam) ? limitParam : 100,
    })
    return c.json(result)
  })

  routes.get('/projects/:projectId/cards/export.apkg', async (c) => {
    const { db, storage, getSqlJs } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')

    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
      .limit(1)

    if (!project) return c.json({ error: '项目不存在' }, 404)

    const rows = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.projectId, projectId), eq(flashcards.userId, user.id)))
      .orderBy(asc(flashcards.createdAt))

    if (rows.length === 0) {
      return c.json({ error: '当前项目尚无卡片可导出' }, 400)
    }

    const assetPattern = new RegExp(`/api/projects/${projectId}/assets/([a-zA-Z0-9-]+)`, 'g')
    const referencedAssetIds = new Set<string>()
    for (const r of rows) {
      for (const text of [r.front, r.back]) {
        for (const m of text.matchAll(assetPattern)) {
          if (m[1]) referencedAssetIds.add(m[1])
        }
      }
    }

    const mediaFiles: Array<{ filename: string; bytes: Uint8Array }> = []
    const assetFilenameMap = new Map<string, string>()

    if (referencedAssetIds.size > 0) {
      const assets = await db
        .select()
        .from(projectAssets)
        .where(and(eq(projectAssets.projectId, projectId), eq(projectAssets.userId, user.id)))

      for (const asset of assets) {
        if (!referencedAssetIds.has(asset.id)) continue
        let bytes = await storage.get(asset.storageKey)
        if (!bytes && asset.dataBase64) {
          const bin = atob(asset.dataBase64)
          bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        }
        if (!bytes) continue
        const ext = asset.assetPath.split('.').pop()?.toLowerCase() || 'png'
        const ankiFilename = `qcard_${asset.id}.${ext}`
        assetFilenameMap.set(`/api/projects/${projectId}/assets/${asset.id}`, ankiFilename)
        mediaFiles.push({ filename: ankiFilename, bytes })
      }
    }

    const rewriteForAnki = (text: string): string => {
      let out = text
      for (const [apiUrl, ankiFilename] of assetFilenameMap.entries()) {
        out = out.split(apiUrl).join(ankiFilename)
      }
      return out
    }

    const sqlJs = await getSqlJs()
    const apkgBytes = await buildApkgBinary({
      sqlJs,
      deckName: `QCard::${project.title}`,
      cards: rows.map((r) => ({
        id: r.id,
        cardType: r.cardType,
        front: rewriteForAnki(r.front),
        back: rewriteForAnki(r.back),
        tags: [r.conceptName, ...(JSON.parse(r.tagsJson) as string[])],
      })),
      mediaFiles,
    })

    const safeName = encodeURIComponent(`${project.title.replace(/\s+/g, '_')}.apkg`)
    return new Response(apkgBytes as unknown as BodyInit, {
      headers: {
        'Content-Type': 'application/apkg',
        'Content-Disposition': `attachment; filename="qcard-deck.apkg"; filename*=UTF-8''${safeName}`,
      },
    })
  })

  return routes
}
