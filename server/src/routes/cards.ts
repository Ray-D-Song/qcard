import { zValidator } from '@hono/zod-validator'
import {
  GenerateCardsInputSchema,
  type MemoryProfileData,
  ReviewCardInputSchema,
} from '@qcard/shared'
import { and, asc, desc, eq, lte } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppVariables } from '../adapters/types.js'
import {
  documentChunks,
  flashcards,
  memoryProfiles,
  projectAssets,
  projects,
  quizQuestions,
  quizSessions,
  reviewLogs,
} from '../db/schema.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  aiGenerateFlashcards,
  resolveUserAiTarget,
} from '../services/ai.js'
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

  routes.post(
    '/projects/:projectId/cards/generate',
    zValidator('json', GenerateCardsInputSchema),
    async (c) => {
      const { db, ai } = c.get('deps')
      const user = c.get('user')
      const projectId = c.req.param('projectId')
      const body = c.req.valid('json')

      const [project] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
        .limit(1)

      if (!project) return c.json({ error: '项目不存在' }, 404)

      const chunks = await db
        .select({
          id: documentChunks.id,
          chunkIndex: documentChunks.chunkIndex,
          heading: documentChunks.heading,
          content: documentChunks.content,
        })
        .from(documentChunks)
        .where(and(eq(documentChunks.projectId, projectId), eq(documentChunks.userId, user.id)))
        .orderBy(asc(documentChunks.chunkIndex))

      if (chunks.length === 0) {
        return c.json({ error: '请先上传学习资料' }, 400)
      }

      const [profileRow] = await db
        .select()
        .from(memoryProfiles)
        .where(and(eq(memoryProfiles.projectId, projectId), eq(memoryProfiles.userId, user.id)))
        .limit(1)

      if (!profileRow) {
        return c.json({ error: '请先完成摸底测验以建立记忆档案，再生成个性化 Anki 卡片' }, 400)
      }

      const profile: MemoryProfileData = {
        overallMastery: profileRow.overallMastery,
        summary: profileRow.summary,
        concepts: JSON.parse(profileRow.conceptsJson),
      }

      const existing = await db
        .select({ front: flashcards.front, conceptName: flashcards.conceptName })
        .from(flashcards)
        .where(and(eq(flashcards.projectId, projectId), eq(flashcards.userId, user.id)))

      const existingConceptCounts: Record<string, number> = {}
      for (const item of existing) {
        const key = item.conceptName.trim()
        if (key) existingConceptCounts[key] = (existingConceptCounts[key] ?? 0) + 1
      }

      const wrongRows = await db
        .select({
          conceptName: quizQuestions.conceptName,
          prompt: quizQuestions.prompt,
          aiGradingNote: quizQuestions.aiGradingNote,
        })
        .from(quizQuestions)
        .innerJoin(quizSessions, eq(quizQuestions.sessionId, quizSessions.id))
        .where(
          and(
            eq(quizQuestions.projectId, projectId),
            eq(quizQuestions.userId, user.id),
            eq(quizSessions.status, 'completed'),
            eq(quizQuestions.isCorrect, false)
          )
        )
        .orderBy(desc(quizSessions.createdAt), asc(quizQuestions.orderIndex))
        .limit(12)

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
          supportsVision: false,
          baseUrl: 'http://mock',
          apiKey: 'mock',
        }
      }

      const generated = await aiGenerateFlashcards({
        target,
        cfAiBinding: ai.cfAiBinding,
        runner: aiRunner,
        projectTitle: project.title,
        count: body.count,
        preferWeak: body.preferWeak,
        cardTypes: body.cardTypes,
        chunks,
        profile,
        existingFronts: existing.map((e) => e.front),
        existingConceptCounts,
        wrongQuestions: wrongRows.map((w) => ({
          conceptName: w.conceptName,
          prompt: w.prompt,
          gradingNote: w.aiGradingNote ?? '',
        })),
      })

      const now = nowIso()
      const inserted = []

      for (const card of generated.cards) {
        const id = newId()
        const row = {
          id,
          projectId,
          userId: user.id,
          conceptName: card.conceptName,
          cardType: card.cardType,
          front: card.front,
          back: card.back,
          tagsJson: JSON.stringify(card.tags),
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
        }
        await db.insert(flashcards).values(row)
        inserted.push(serializeCard(row))
      }

      return c.json(
        {
          cards: inserted,
          plannedCount: generated.plannedCount,
          rationale: generated.rationale,
        },
        201
      )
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
