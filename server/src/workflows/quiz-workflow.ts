import type { AgentStepLog, MemoryProfileData, QuizMode } from '@qcard/shared'
import { and, asc, desc, eq, ne } from 'drizzle-orm'
import type {
  CardGenJobParams,
  GradeJobParams,
  QuizJobParams,
  RuntimeContextDeps,
} from '../adapters/types.js'
import {
  cardGenerationJobs,
  documentChunks,
  documents,
  flashcards,
  memoryProfileRevisions,
  memoryProfiles,
  projects,
  quizQuestions,
  quizSessions,
} from '../db/schema.js'
import { resolveProjectImagesToDataUris } from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { parseJsonStringArray } from '../lib/json.js'
import {
  type AgentStepExecutor,
  type AiToolRunner,
  aiEvaluateAndReviseProfile,
  aiGenerateFlashcards,
  computeCoverageSignature,
  resolveUserAiTarget,
  runQuizAgent,
} from '../services/ai.js'

async function loadProjectKnowledgeChunks(db: RuntimeContextDeps['db'], projectId: string, userId: string) {
  const rows = await db
    .select({
      id: documentChunks.id,
      chunkIndex: documentChunks.chunkIndex,
      heading: documentChunks.heading,
      content: documentChunks.content,
      filename: documents.filename,
    })
    .from(documentChunks)
    .leftJoin(documents, eq(documentChunks.documentId, documents.id))
    .where(and(eq(documentChunks.projectId, projectId), eq(documentChunks.userId, userId)))
    .orderBy(asc(documents.createdAt), asc(documentChunks.chunkIndex))

  return rows.map((c, idx) => ({
    id: c.id,
    chunkIndex: idx,
    heading: c.heading,
    content: c.content,
    filename: c.filename ?? undefined,
  }))
}

export async function executeQuizAgentJob(
  deps: Pick<RuntimeContextDeps, 'db' | 'ai'>,
  params: QuizJobParams,
  stepExecutor?: AgentStepExecutor,
  aiToolRunner?: AiToolRunner
): Promise<void> {
  const { db, ai } = deps
  let latestLogs: AgentStepLog[] = []

  try {
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, params.projectId), eq(projects.userId, params.userId)))
      .limit(1)

    if (!project) {
      throw new Error('项目不存在')
    }

    const chunks = await loadProjectKnowledgeChunks(db, params.projectId, params.userId)
    if (chunks.length === 0) {
      throw new Error('项目暂无可解析知识分块')
    }

    const [profileRow] = await db
      .select()
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, params.projectId), eq(memoryProfiles.userId, params.userId)))
      .limit(1)

    const currentProfile: MemoryProfileData | null = profileRow
      ? {
          overallMastery: profileRow.overallMastery,
          summary: profileRow.summary,
          diagnosticCoverage: profileRow.diagnosticCoverage,
          coverageNote: profileRow.coverageNote,
          concepts: JSON.parse(profileRow.conceptsJson),
        }
      : null

    const previousQuestionRows = await db
      .select({
        id: quizQuestions.id,
        sessionId: quizQuestions.sessionId,
        conceptName: quizQuestions.conceptName,
        questionType: quizQuestions.questionType,
        prompt: quizQuestions.prompt,
        correctAnswer: quizQuestions.correctAnswer,
        userAnswer: quizQuestions.userAnswer,
        isCorrect: quizQuestions.isCorrect,
        sessionMode: quizSessions.mode,
        sessionStatus: quizSessions.status,
        createdAt: quizSessions.createdAt,
      })
      .from(quizQuestions)
      .leftJoin(quizSessions, eq(quizQuestions.sessionId, quizSessions.id))
      .where(
        and(
          eq(quizQuestions.projectId, params.projectId),
          eq(quizQuestions.userId, params.userId),
          ne(quizQuestions.sessionId, params.sessionId),
          ne(quizSessions.status, 'failed')
        )
      )
      .orderBy(desc(quizSessions.createdAt), asc(quizQuestions.orderIndex))

    const existingQuestions = previousQuestionRows.map((r) => ({
      id: r.id,
      sessionId: r.sessionId,
      conceptName: r.conceptName,
      questionType: r.questionType,
      prompt: r.prompt,
      correctAnswer: r.correctAnswer,
      userAnswer: r.userAnswer,
      isCorrect: r.isCorrect,
      sessionMode: r.sessionMode ?? undefined,
      sessionStatus: r.sessionStatus ?? undefined,
      createdAt: r.createdAt ?? undefined,
    }))
    const previousConcepts = Array.from(new Set(previousQuestionRows.map((r) => r.conceptName).filter(Boolean)))
    const previousCoveredChunkIds = parseJsonStringArray(profileRow?.coveredChunkIdsJson)

    let target
    try {
      target = await resolveUserAiTarget(db, params.userId, ai)
    } catch (err) {
      if (!aiToolRunner) throw err
      target = {
        kind: 'openai_compatible' as const,
        model: 'mock',
        supportsVision: true,
        baseUrl: 'http://mock',
        apiKey: 'mock',
      }
    }

    const result = await runQuizAgent({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiToolRunner,
      stepExecutor,
      projectTitle: project.title,
      mode: params.mode as QuizMode,
      questionCount: params.questionCount,
      focusTopic: params.focusTopic,
      chunks,
      currentProfile,
      previousConcepts,
      previousCoveredChunkIds,
      existingQuestions,
      onPlanDecided: async (plannedCount) => {
        await db
          .update(quizSessions)
          .set({ questionCount: plannedCount })
          .where(eq(quizSessions.id, params.sessionId))
      },
      onQuestionAdded: async (q, orderIndex) => {
        await db.insert(quizQuestions).values({
          id: newId(),
          sessionId: params.sessionId,
          projectId: params.projectId,
          userId: params.userId,
          orderIndex,
          conceptName: q.conceptName,
          questionType: q.questionType,
          prompt: q.prompt,
          optionsJson: JSON.stringify(q.options),
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          hint: q.hint,
          sourceChunkIdsJson: JSON.stringify(q.sourceChunkIds),
        })
      },
      onLogUpdate: async (logs) => {
        latestLogs = logs
        await db
          .update(quizSessions)
          .set({ generationLogJson: JSON.stringify(logs) })
          .where(eq(quizSessions.id, params.sessionId))
      },
    })

    await db
      .update(quizSessions)
      .set({
        status: 'in_progress',
        questionCount: result.questions.length,
        generationLogJson: JSON.stringify(latestLogs),
      })
      .where(eq(quizSessions.id, params.sessionId))
  } catch (err) {
    const message = err instanceof Error ? err.message : '出题任务执行失败'
    const failedLogs =
      latestLogs.length > 0
        ? latestLogs.map((step) =>
            step.status === 'running'
              ? { ...step, status: 'error' as const, detail: message, updatedAt: nowIso() }
              : step
          )
        : [
            {
              step: 'agent_error',
              title: '出题 Agent 执行异常',
              status: 'error' as const,
              detail: message,
              updatedAt: nowIso(),
            },
          ]

    await db
      .update(quizSessions)
      .set({
        status: 'failed',
        aiFeedback: message,
        generationLogJson: JSON.stringify(failedLogs),
      })
      .where(eq(quizSessions.id, params.sessionId))
  }
}

export async function executeGradeAgentJob(
  deps: Pick<RuntimeContextDeps, 'db' | 'ai' | 'storage'>,
  params: GradeJobParams,
  stepExecutor?: AgentStepExecutor,
  aiToolRunner?: AiToolRunner
): Promise<void> {
  const { db, ai, storage } = deps
  let latestLogs: AgentStepLog[] = []

  try {
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, params.projectId), eq(projects.userId, params.userId)))
      .limit(1)

    if (!project) throw new Error('项目不存在')

    const questions = await db
      .select()
      .from(quizQuestions)
      .where(and(eq(quizQuestions.sessionId, params.sessionId), eq(quizQuestions.userId, params.userId)))
      .orderBy(asc(quizQuestions.orderIndex))

    const [profileRow] = await db
      .select()
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, project.id), eq(memoryProfiles.userId, params.userId)))
      .limit(1)

    const currentProfile: MemoryProfileData | null = profileRow
      ? {
          overallMastery: profileRow.overallMastery,
          summary: profileRow.summary,
          diagnosticCoverage: profileRow.diagnosticCoverage,
          coverageNote: profileRow.coverageNote,
          concepts: JSON.parse(profileRow.conceptsJson),
        }
      : null

    const knowledgeChunks = await loadProjectKnowledgeChunks(db, project.id, params.userId)

    const historicalQuestionRows = await db
      .select({
        id: quizQuestions.id,
        conceptName: quizQuestions.conceptName,
        prompt: quizQuestions.prompt,
        isCorrect: quizQuestions.isCorrect,
        sourceChunkIdsJson: quizQuestions.sourceChunkIdsJson,
      })
      .from(quizQuestions)
      .innerJoin(quizSessions, eq(quizQuestions.sessionId, quizSessions.id))
      .where(
        and(
          eq(quizQuestions.projectId, project.id),
          eq(quizQuestions.userId, params.userId),
          eq(quizSessions.status, 'completed'),
          ne(quizQuestions.sessionId, params.sessionId)
        )
      )
      .orderBy(desc(quizSessions.createdAt), asc(quizQuestions.orderIndex))
      .limit(120)

    const previousCoveredChunkIds = parseJsonStringArray(profileRow?.coveredChunkIdsJson)

    let hasNewDocsSinceProfile = false
    if (profileRow) {
      const [latestDoc] = await db
        .select({ createdAt: documents.createdAt })
        .from(documents)
        .where(and(eq(documents.projectId, project.id), eq(documents.userId, params.userId)))
        .orderBy(desc(documents.createdAt))
        .limit(1)
      if (latestDoc && latestDoc.createdAt > profileRow.updatedAt) {
        hasNewDocsSinceProfile = true
      }
    }

    let target
    try {
      target = await resolveUserAiTarget(db, params.userId, ai)
    } catch (err) {
      if (!aiToolRunner) throw err
      target = {
        kind: 'openai_compatible' as const,
        model: 'mock',
        supportsVision: true,
        baseUrl: 'http://mock',
        apiKey: 'mock',
      }
    }

    const questionsWithImages = await Promise.all(
      questions.map(async (q) => {
        let rawImages: string[] = []
        try {
          const parsed = JSON.parse(q.userImagesJson || '[]')
          if (Array.isArray(parsed)) rawImages = parsed.filter((u): u is string => typeof u === 'string')
        } catch {
          rawImages = []
        }
        const resolved =
          target.supportsVision && rawImages.length > 0
            ? await resolveProjectImagesToDataUris({
                db,
                storage,
                userId: params.userId,
                projectId: project.id,
                imageUrls: rawImages,
              })
            : []
        return {
          id: q.id,
          conceptName: q.conceptName,
          questionType: q.questionType,
          prompt: q.prompt,
          correctAnswer: q.correctAnswer,
          userAnswer: q.userAnswer ?? '',
          userImageDataUris: resolved.map((r) => r.dataUri),
          explanation: q.explanation,
          hintViewed: Boolean(q.hintViewed),
          sourceChunkIds: parseJsonStringArray(q.sourceChunkIdsJson),
        }
      })
    )

    const evaluation = await aiEvaluateAndReviseProfile({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiToolRunner,
      stepExecutor,
      projectTitle: project.title,
      currentProfile,
      knowledgeChunks,
      previousCoveredChunkIds,
      historicalQuestions: historicalQuestionRows.map((hq) => ({
        conceptName: hq.conceptName,
        prompt: hq.prompt,
        isCorrect: hq.isCorrect,
        sourceChunkIds: parseJsonStringArray(hq.sourceChunkIdsJson),
      })),
      hasNewDocsSinceProfile,
      questionsWithAnswers: questionsWithImages,
      onLogUpdate: async (logs) => {
        latestLogs = logs
        await db
          .update(quizSessions)
          .set({ generationLogJson: JSON.stringify(logs) })
          .where(eq(quizSessions.id, params.sessionId))
      },
    })

    const gradeMap = new Map(evaluation.grades.map((g) => [g.questionId, g]))
    const now = nowIso()

    for (const q of questions) {
      const grade = gradeMap.get(q.id)
      await db
        .update(quizQuestions)
        .set({
          isCorrect: grade?.isCorrect ?? false,
          aiGradingNote: grade?.gradingNote ?? '',
        })
        .where(eq(quizQuestions.id, q.id))
    }

    const nextCoverageSignature = computeCoverageSignature(
      knowledgeChunks.map((c) => c.id ?? String(c.chunkIndex)),
      [...historicalQuestionRows.map((r) => r.id), ...questions.map((q) => q.id)]
    )
    const coveredChunkIdsJson = JSON.stringify(evaluation.coveredChunkIds)

    let profileId: string
    let nextVersion: number

    if (!profileRow) {
      profileId = newId()
      nextVersion = 1
      await db.insert(memoryProfiles).values({
        id: profileId,
        projectId: project.id,
        userId: params.userId,
        version: nextVersion,
        overallMastery: evaluation.newProfile.overallMastery,
        summary: evaluation.newProfile.summary,
        diagnosticCoverage: evaluation.newProfile.diagnosticCoverage ?? 0,
        coverageNote: evaluation.newProfile.coverageNote ?? '',
        coveredChunkIdsJson,
        coverageSignature: nextCoverageSignature,
        conceptsJson: JSON.stringify(evaluation.newProfile.concepts),
        createdAt: now,
        updatedAt: now,
      })
    } else {
      profileId = profileRow.id
      nextVersion = profileRow.version + 1
      await db
        .update(memoryProfiles)
        .set({
          version: nextVersion,
          overallMastery: evaluation.newProfile.overallMastery,
          summary: evaluation.newProfile.summary,
          diagnosticCoverage: evaluation.newProfile.diagnosticCoverage ?? profileRow.diagnosticCoverage,
          coverageNote: evaluation.newProfile.coverageNote ?? profileRow.coverageNote,
          coveredChunkIdsJson,
          coverageSignature: nextCoverageSignature,
          conceptsJson: JSON.stringify(evaluation.newProfile.concepts),
          updatedAt: now,
        })
        .where(eq(memoryProfiles.id, profileId))
    }

    await db.insert(memoryProfileRevisions).values({
      id: newId(),
      profileId,
      projectId: project.id,
      userId: params.userId,
      version: nextVersion,
      quizSessionId: params.sessionId,
      deltaSummary: evaluation.deltaSummary,
      snapshotJson: JSON.stringify(evaluation.newProfile),
      createdAt: now,
    })

    await db
      .update(quizSessions)
      .set({
        status: 'completed',
        score: evaluation.score,
        aiFeedback: evaluation.deltaSummary,
        generationLogJson: JSON.stringify(latestLogs),
        completedAt: now,
      })
      .where(eq(quizSessions.id, params.sessionId))
  } catch (err) {
    const message = err instanceof Error ? err.message : '批改任务执行失败'
    const revertedLogs = latestLogs.map((step) =>
      step.status === 'running'
        ? { ...step, status: 'error' as const, detail: message, updatedAt: nowIso() }
        : step
    )
    // Revert to in_progress keeping user's saved answers so they can retry without losing progress
    await db
      .update(quizSessions)
      .set({
        status: 'in_progress',
        aiFeedback: `批改异常（答卷已保留，可重新提交）：${message}`,
        generationLogJson: JSON.stringify(revertedLogs),
      })
      .where(eq(quizSessions.id, params.sessionId))
  }
}

export async function executeCardGenAgentJob(
  deps: Pick<RuntimeContextDeps, 'db' | 'ai'>,
  params: CardGenJobParams,
  stepExecutor?: AgentStepExecutor,
  aiToolRunner?: AiToolRunner
): Promise<void> {
  const { db, ai } = deps
  let latestLogs: AgentStepLog[] = []

  try {
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, params.projectId), eq(projects.userId, params.userId)))
      .limit(1)

    if (!project) throw new Error('项目不存在')

    const chunks = await loadProjectKnowledgeChunks(db, params.projectId, params.userId)
    if (chunks.length === 0) throw new Error('请先上传学习资料')

    const [profileRow] = await db
      .select()
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, params.projectId), eq(memoryProfiles.userId, params.userId)))
      .limit(1)

    if (!profileRow) {
      throw new Error('请先完成摸底测验以建立记忆档案，再生成个性化 Anki 卡片')
    }

    const profile: MemoryProfileData = {
      overallMastery: profileRow.overallMastery,
      summary: profileRow.summary,
      concepts: JSON.parse(profileRow.conceptsJson),
    }

    const existing = await db
      .select({
        id: flashcards.id,
        conceptName: flashcards.conceptName,
        cardType: flashcards.cardType,
        front: flashcards.front,
        back: flashcards.back,
        tagsJson: flashcards.tagsJson,
      })
      .from(flashcards)
      .where(and(eq(flashcards.projectId, params.projectId), eq(flashcards.userId, params.userId)))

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
          eq(quizQuestions.projectId, params.projectId),
          eq(quizQuestions.userId, params.userId),
          eq(quizSessions.status, 'completed'),
          eq(quizQuestions.isCorrect, false)
        )
      )
      .orderBy(desc(quizSessions.createdAt), asc(quizQuestions.orderIndex))
      .limit(12)

    let target
    try {
      target = await resolveUserAiTarget(db, params.userId, ai)
    } catch (err) {
      if (!aiToolRunner) throw err
      target = {
        kind: 'openai_compatible' as const,
        model: 'mock',
        supportsVision: false,
        baseUrl: 'http://mock',
        apiKey: 'mock',
      }
    }

    let createdCount = 0
    const generated = await aiGenerateFlashcards({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiToolRunner,
      stepExecutor,
      projectTitle: project.title,
      count: params.count,
      preferWeak: params.preferWeak,
      cardTypes: params.cardTypes,
      chunks,
      profile,
      existingFronts: existing.map((e) => e.front),
      existingCards: existing.map((e) => ({
        id: e.id,
        projectId: params.projectId,
        projectTitle: project.title,
        conceptName: e.conceptName,
        cardType: e.cardType,
        front: e.front,
        back: e.back,
        tags: JSON.parse(e.tagsJson || '[]') as string[],
      })),
      existingConceptCounts,
      wrongQuestions: wrongRows.map((w) => ({
        conceptName: w.conceptName,
        prompt: w.prompt,
        gradingNote: w.aiGradingNote ?? '',
      })),
      onPlanDecided: async (plannedCount, rationale) => {
        await db
          .update(cardGenerationJobs)
          .set({ plannedCount, rationale })
          .where(eq(cardGenerationJobs.id, params.jobId))
      },
      onCardCreated: async (card) => {
        const now = nowIso()
        await db.insert(flashcards).values({
          id: newId(),
          projectId: params.projectId,
          userId: params.userId,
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
        })
        createdCount += 1
        await db
          .update(cardGenerationJobs)
          .set({ createdCount })
          .where(eq(cardGenerationJobs.id, params.jobId))
      },
      onLogUpdate: async (logs) => {
        latestLogs = logs
        await db
          .update(cardGenerationJobs)
          .set({ generationLogJson: JSON.stringify(logs) })
          .where(eq(cardGenerationJobs.id, params.jobId))
      },
    })

    await db
      .update(cardGenerationJobs)
      .set({
        status: 'completed',
        plannedCount: generated.plannedCount,
        createdCount: generated.cards.length,
        rationale: generated.rationale,
        generationLogJson: JSON.stringify(latestLogs),
        completedAt: nowIso(),
      })
      .where(eq(cardGenerationJobs.id, params.jobId))
  } catch (err) {
    const message = err instanceof Error ? err.message : '制卡任务执行失败'
    const failedLogs =
      latestLogs.length > 0
        ? latestLogs.map((step) =>
            step.status === 'running'
              ? { ...step, status: 'error' as const, detail: message, updatedAt: nowIso() }
              : step
          )
        : [
            {
              step: 'card_error',
              title: 'Anki 制卡 Agent 执行异常',
              status: 'error' as const,
              detail: message,
              updatedAt: nowIso(),
            },
          ]

    await db
      .update(cardGenerationJobs)
      .set({
        status: 'failed',
        errorMessage: message,
        generationLogJson: JSON.stringify(failedLogs),
        completedAt: nowIso(),
      })
      .where(eq(cardGenerationJobs.id, params.jobId))
  }
}
