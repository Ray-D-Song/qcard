import { zValidator } from '@hono/zod-validator'
import {
  type AgentStepLog,
  EvaluateCardAnswerInputSchema,
  GenerateCardsInputSchema,
  ReviewCardInputSchema,
} from '@qcard/shared'
import { and, asc, desc, eq, lte } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppVariables, QCardDb } from '../adapters/types.js'
import {
  cardGenerationJobs,
  documentChunks,
  flashcards,
  memoryProfiles,
  projectAssets,
  projects,
  reviewLogs,
} from '../db/schema.js'
import { resolveProjectImagesToDataUris } from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  aiEvaluateFlashcardAnswer,
  resolveUserAiTarget,
} from '../services/ai.js'
import { executeCardGenAgentJob } from '../workflows/quiz-workflow.js'
import { buildApkgBinary } from '../services/apkg.js'
import { previewIntervals, scheduleReview } from '../services/fsrs.js'

const UpdateCardSchema = z.object({
  front: z.string().min(1).optional(),
  back: z.string().min(1).optional(),
  conceptName: z.string().min(1).optional(),
  suspended: z.boolean().optional(),
})

function serializeCard(row: typeof flashcards.$inferSelect) {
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
  }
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

    const rows = await db
      .select()
      .from(flashcards)
      .where(and(eq(flashcards.userId, user.id), eq(flashcards.suspended, false), lte(flashcards.dueAt, now)))
      .orderBy(asc(flashcards.dueAt))
      .limit(100)

    return c.json({ cards: rows.map(serializeCard) })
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

    return c.json({ cards: rows.map(serializeCard) })
  })

  routes.get('/projects/:projectId/cards/due', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')
    const now = nowIso()

    const rows = await db
      .select()
      .from(flashcards)
      .where(
        and(
          eq(flashcards.projectId, projectId),
          eq(flashcards.userId, user.id),
          eq(flashcards.suspended, false),
          lte(flashcards.dueAt, now)
        )
      )
      .orderBy(asc(flashcards.dueAt))
      .limit(100)

    return c.json({ cards: rows.map(serializeCard) })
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

      const imagePrefix = `/api/projects/${card.projectId}/assets/`
      const cleanedImages = Array.from(
        new Set(
          (body.userImages ?? []).filter(
            (u): u is string => typeof u === 'string' && u.startsWith(imagePrefix)
          )
        )
      ).slice(0, 4)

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
    })

    const [updated] = await db.select().from(flashcards).where(eq(flashcards.id, cardId)).limit(1)
    return c.json({ card: serializeCard(updated!) })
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
