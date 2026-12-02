import type { AgentStepLog, ChatCreatedCardSummary, MemoryProfileData, QuizMode } from '@qcard/shared'
import { and, asc, desc, eq, lte, ne } from 'drizzle-orm'
import type {
  CardGenJobParams,
  ChatJobParams,
  GradeJobParams,
  QuizJobParams,
  RuntimeContextDeps,
} from '../adapters/types.js'
import {
  cardChatMessages,
  cardGenerationJobs,
  chatMessages,
  chatThreads,
  documentChunks,
  documents,
  flashcards,
  memoryProfileRevisions,
  memoryProfiles,
  projects,
  questionChatMessages,
  quizQuestions,
  quizSessions,
} from '../db/schema.js'
import { resolveChatImagesToDataUris, resolveProjectImagesToDataUris } from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import {
  type AgentStepExecutor,
  type AiToolRunner,
  aiEvaluateAndReviseProfile,
  aiFollowUpCardChat,
  aiFollowUpQuestionChat,
  aiGeneralKnowledgeChat,
  aiGenerateFlashcards,
  computeCoverageSignature,
  resolveUserAiTarget,
  runQuizAgent,
} from '../services/ai.js'

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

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
      .select({ conceptName: quizQuestions.conceptName })
      .from(quizQuestions)
      .where(and(eq(quizQuestions.projectId, params.projectId), eq(quizQuestions.userId, params.userId)))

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

function extractSearchKeywords(input: string): string[] {
  const rawTokens = input
    .toLowerCase()
    .split(/[\s,，。、；;：:（）()【】[\]「」『』？?！!·/\\|+=]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
  return Array.from(new Set(rawTokens)).slice(0, 10)
}

async function loadProjectKnowledgeForChat(
  db: RuntimeContextDeps['db'],
  projectId: string,
  conceptName: string,
  latestUserText = ''
) {
  const [docRows, chunkRows] = await Promise.all([
    db
      .select({ id: documents.id, filename: documents.filename })
      .from(documents)
      .where(eq(documents.projectId, projectId)),
    db
      .select({
        chunkIndex: documentChunks.chunkIndex,
        documentId: documentChunks.documentId,
        heading: documentChunks.heading,
        content: documentChunks.content,
      })
      .from(documentChunks)
      .where(eq(documentChunks.projectId, projectId))
      .orderBy(asc(documentChunks.chunkIndex))
      .limit(300),
  ])

  const docNameMap = new Map(docRows.map((d) => [d.id, d.filename]))
  const knowledgeChunks = chunkRows.map((ch) => ({
    chunkIndex: ch.chunkIndex,
    heading: ch.heading,
    content: ch.content,
    filename: docNameMap.get(ch.documentId),
  }))

  const keywords = extractSearchKeywords(`${conceptName} ${latestUserText}`)
  const scored = knowledgeChunks.map((ch) => {
    const haystack = `${ch.heading} ${ch.content}`.toLowerCase()
    let score = 0
    if (conceptName && haystack.includes(conceptName.toLowerCase())) score += 5
    for (const kw of keywords) {
      if (haystack.includes(kw)) score += 1
    }
    return { ch, score }
  })
  const matched = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.ch.chunkIndex - b.ch.chunkIndex)
    .slice(0, 4)
    .map((item) => item.ch)

  const contextChunks = matched.length > 0 ? matched : knowledgeChunks.slice(0, 3)
  return { contextChunks, knowledgeChunks }
}

async function loadChatKnowledgeScope(
  db: RuntimeContextDeps['db'],
  userId: string,
  projectId: string | null,
  latestUserText = ''
) {
  const userProjects = await db
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(eq(projects.userId, userId))

  const projectTitleMap = new Map(userProjects.map((p) => [p.id, p.title]))
  const chunkRows = await db
    .select({
      chunkIndex: documentChunks.chunkIndex,
      documentId: documentChunks.documentId,
      projectId: documentChunks.projectId,
      heading: documentChunks.heading,
      content: documentChunks.content,
      filename: documents.filename,
    })
    .from(documentChunks)
    .leftJoin(documents, eq(documentChunks.documentId, documents.id))
    .where(
      projectId
        ? and(eq(documentChunks.userId, userId), eq(documentChunks.projectId, projectId))
        : eq(documentChunks.userId, userId)
    )
    .orderBy(asc(documentChunks.projectId), asc(documents.createdAt), asc(documentChunks.chunkIndex))
    .limit(300)

  const knowledgeChunks = chunkRows.map((ch, idx) => ({
    chunkIndex: idx,
    heading: ch.heading,
    content: ch.content,
    filename: ch.filename ?? undefined,
    projectId: ch.projectId,
    projectTitle: projectTitleMap.get(ch.projectId) ?? undefined,
  }))

  const keywords = extractSearchKeywords(latestUserText)
  const scored = knowledgeChunks.map((ch) => {
    const haystack = `${ch.projectTitle ?? ''} ${ch.filename ?? ''} ${ch.heading} ${ch.content}`.toLowerCase()
    let score = 0
    for (const kw of keywords) {
      if (haystack.includes(kw)) score += 1
    }
    return { ch, score }
  })
  const matched = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.ch.chunkIndex - b.ch.chunkIndex)
    .slice(0, 4)
    .map((item) => item.ch)

  const contextChunks = matched.length > 0 ? matched : knowledgeChunks.slice(0, 4)
  return { contextChunks, knowledgeChunks }
}

async function resolveTargetForChat(
  db: RuntimeContextDeps['db'],
  userId: string,
  ai: RuntimeContextDeps['ai'],
  aiToolRunner?: AiToolRunner
) {
  try {
    return await resolveUserAiTarget(db, userId, ai)
  } catch (err) {
    if (!aiToolRunner) throw err
    return {
      kind: 'openai_compatible' as const,
      model: 'mock',
      supportsVision: true,
      baseUrl: 'http://mock',
      apiKey: 'mock',
    }
  }
}

async function resolveChatHistory(
  completedHistory: Array<{ role: 'user' | 'assistant'; content: string; imagesJson: string }>,
  options: {
    db: RuntimeContextDeps['db']
    storage: RuntimeContextDeps['storage']
    userId: string
    projectId: string
    supportsVision: boolean
  }
) {
  return Promise.all(
    completedHistory.map(async (m) => {
      const urls = m.role === 'user' ? parseJsonStringArray(m.imagesJson) : []
      const resolved =
        options.supportsVision && urls.length > 0
          ? await resolveProjectImagesToDataUris({
              db: options.db,
              storage: options.storage,
              userId: options.userId,
              projectId: options.projectId,
              imageUrls: urls,
            })
          : []
      return {
        role: m.role,
        content: m.content,
        imageDataUris: resolved.map((r) => r.dataUri),
      }
    })
  )
}

function makeThrottledProgressFlusher(
  persistProgress: (reasoning: string, content: string) => Promise<void>
) {
  let lastFlushedAt = 0
  let lastReasoning = ''
  let lastContent = ''
  let flushChain = Promise.resolve()

  return {
    onProgress: (progress: { reasoning: string; content: string }) => {
      if (progress.reasoning === lastReasoning && progress.content === lastContent) return
      const now = Date.now()
      const isFirstReasoning = !lastReasoning && Boolean(progress.reasoning)
      const isFirstContent = !lastContent && Boolean(progress.content)
      if (!isFirstReasoning && !isFirstContent && now - lastFlushedAt < 600) return

      lastFlushedAt = now
      lastReasoning = progress.reasoning
      lastContent = progress.content
      flushChain = flushChain
        .then(() => persistProgress(progress.reasoning, progress.content))
        .catch(() => {
          // Best-effort live progress update; final result write below is authoritative
        })
    },
    drain: () => flushChain,
  }
}

export async function executeChatAgentJob(
  deps: Pick<RuntimeContextDeps, 'db' | 'ai' | 'storage'>,
  params: ChatJobParams,
  stepExecutor?: AgentStepExecutor,
  aiToolRunner?: AiToolRunner
): Promise<void> {
  const { db, ai, storage } = deps
  const stepExec: AgentStepExecutor = stepExecutor ?? {
    do: async (_name, fn) => fn(),
  }
  const isGlobalChat = params.targetType === 'global' || (!params.questionId && !params.cardId && Boolean(params.threadId))
  const isCardChat = !isGlobalChat && (params.targetType === 'card' || (!params.questionId && Boolean(params.cardId)))
  const chatTable = isGlobalChat ? chatMessages : isCardChat ? cardChatMessages : questionChatMessages

  try {
    if (isGlobalChat) {
      const threadId = params.threadId
      if (!threadId) throw new Error('缺少对话 ID')

      const [pendingMsg] = await db
        .select()
        .from(chatMessages)
        .where(and(eq(chatMessages.id, params.assistantMessageId), eq(chatMessages.userId, params.userId)))
        .limit(1)
      if (!pendingMsg || pendingMsg.status !== 'generating') return

      const [thread] = await db
        .select()
        .from(chatThreads)
        .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, params.userId)))
        .limit(1)
      if (!thread) throw new Error('对话不存在')

      const userProjects = await db
        .select({ id: projects.id, title: projects.title })
        .from(projects)
        .where(eq(projects.userId, params.userId))
        .orderBy(desc(projects.updatedAt))

      const [docRows, cardRows] = await Promise.all([
        db.select({ projectId: documents.projectId }).from(documents).where(eq(documents.userId, params.userId)),
        db.select({ id: flashcards.id, projectId: flashcards.projectId, front: flashcards.front }).from(flashcards).where(eq(flashcards.userId, params.userId)),
      ])
      const docCountByProject = new Map<string, number>()
      for (const d of docRows) docCountByProject.set(d.projectId, (docCountByProject.get(d.projectId) ?? 0) + 1)
      const cardCountByProject = new Map<string, number>()
      const existingFrontsByProject = new Map<string, Set<string>>()
      for (const c of cardRows) {
        cardCountByProject.set(c.projectId, (cardCountByProject.get(c.projectId) ?? 0) + 1)
        const set = existingFrontsByProject.get(c.projectId) ?? new Set<string>()
        set.add(c.front.trim().toLowerCase())
        existingFrontsByProject.set(c.projectId, set)
      }

      const effectiveProjectId = pendingMsg.projectId ?? thread.projectId ?? null
      const scopeProjectRow = effectiveProjectId
        ? userProjects.find((p) => p.id === effectiveProjectId) ?? null
        : null
      const scopeProject = scopeProjectRow ? { id: scopeProjectRow.id, title: scopeProjectRow.title } : null

      const historyRows = await db
        .select()
        .from(chatMessages)
        .where(
          and(
            eq(chatMessages.threadId, threadId),
            eq(chatMessages.userId, params.userId),
            lte(chatMessages.createdAt, pendingMsg.createdAt)
          )
        )
        .orderBy(asc(chatMessages.createdAt))

      const completedHistory = historyRows.filter(
        (m) => m.id !== pendingMsg.id && (m.role === 'user' || m.status === 'completed')
      )
      const latestUserQuery =
        [...completedHistory].reverse().find((m) => m.role === 'user')?.content ?? ''

      const { contextChunks, knowledgeChunks } = await loadChatKnowledgeScope(
        db,
        params.userId,
        scopeProject?.id ?? null,
        latestUserQuery
      )

      const target = await resolveTargetForChat(db, params.userId, ai, aiToolRunner)
      const resolvedHistory = await Promise.all(
        completedHistory.map(async (m) => {
          const urls = m.role === 'user' ? parseJsonStringArray(m.imagesJson) : []
          const resolved =
            target.supportsVision && urls.length > 0
              ? await resolveChatImagesToDataUris({
                  db,
                  storage,
                  userId: params.userId,
                  imageUrls: urls,
                })
              : []
          return {
            role: m.role,
            content: m.content,
            imageDataUris: resolved.map((r) => r.dataUri),
          }
        })
      )

      const createdCards: ChatCreatedCardSummary[] = []
      const result = await stepExec.do('global-chat-agent-turn', async () => {
        const flusher = makeThrottledProgressFlusher(async (reasoning, content) => {
          await db
            .update(chatMessages)
            .set({
              reasoning,
              content,
              createdCardsJson: JSON.stringify(createdCards),
              updatedAt: nowIso(),
            })
            .where(and(eq(chatMessages.id, pendingMsg.id), eq(chatMessages.status, 'generating')))
        })
        try {
          return await aiGeneralKnowledgeChat({
            target,
            cfAiBinding: ai.cfAiBinding,
            runner: aiToolRunner,
            scopeProject,
            projects: userProjects.map((p) => ({
              id: p.id,
              title: p.title,
              documentCount: docCountByProject.get(p.id) ?? 0,
              cardCount: cardCountByProject.get(p.id) ?? 0,
            })),
            contextChunks,
            knowledgeChunks,
            history: resolvedHistory,
            onCreateFlashcard: async (cardInput) => {
              if (userProjects.length === 0) {
                return {
                  ok: false,
                  resultText: JSON.stringify({ error: '当前账号还没有任何知识库项目，请先创建一个项目再制卡。' }),
                }
              }
              let resolvedProj = cardInput.projectId
                ? userProjects.find((p) => p.id === cardInput.projectId)
                : undefined
              if (!resolvedProj && cardInput.projectTitle) {
                const targetTitle = cardInput.projectTitle.trim().toLowerCase()
                resolvedProj = userProjects.find((p) => p.title.trim().toLowerCase() === targetTitle)
              }
              if (!resolvedProj && scopeProject) {
                resolvedProj = scopeProject
              }
              if (!resolvedProj && userProjects.length === 1) {
                resolvedProj = userProjects[0]
              }
              if (!resolvedProj) {
                const chunkProjects = Array.from(
                  new Set(knowledgeChunks.map((c) => c.projectId).filter((id): id is string => Boolean(id)))
                )
                if (chunkProjects.length === 1) {
                  resolvedProj = userProjects.find((p) => p.id === chunkProjects[0])
                }
              }
              if (!resolvedProj) {
                return {
                  ok: false,
                  resultText: JSON.stringify({
                    error: '全局知识库模式下存在多个项目，请明确指定要保存卡片的目标 projectId（或在聊天框选择器切换项目）。',
                    availableProjects: userProjects.map((p) => ({ id: p.id, title: p.title })),
                  }),
                }
              }

              const normalizedFront = cardInput.front.trim().toLowerCase()
              const frontSet = existingFrontsByProject.get(resolvedProj.id) ?? new Set<string>()
              if (frontSet.has(normalizedFront)) {
                return {
                  ok: true,
                  resultText: JSON.stringify({
                    skippedDuplicate: true,
                    message: `项目「${resolvedProj.title}」中已存在相同正面的卡片，跳过重复创建`,
                  }),
                }
              }

              const now = nowIso()
              const cardId = newId()
              await db.insert(flashcards).values({
                id: cardId,
                projectId: resolvedProj.id,
                userId: params.userId,
                conceptName: cardInput.conceptName.trim(),
                cardType: cardInput.cardType,
                front: cardInput.front.trim(),
                back: cardInput.back.trim(),
                tagsJson: JSON.stringify(cardInput.tags ?? []),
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
              frontSet.add(normalizedFront)
              existingFrontsByProject.set(resolvedProj.id, frontSet)

              const summary: ChatCreatedCardSummary = {
                id: cardId,
                projectId: resolvedProj.id,
                projectTitle: resolvedProj.title,
                conceptName: cardInput.conceptName.trim(),
                cardType: cardInput.cardType,
                front: cardInput.front.trim(),
                back: cardInput.back.trim(),
              }
              createdCards.push(summary)
              return {
                ok: true,
                resultText: JSON.stringify({ ok: true, card: summary }),
                logSummary: `制作 Anki 卡片「${summary.conceptName}」→ ${resolvedProj.title}`,
              }
            },
            onProgress: flusher.onProgress,
          })
        } finally {
          await flusher.drain()
        }
      })

      const finishedAt = nowIso()
      await db
        .update(chatMessages)
        .set({
          status: 'completed',
          content: result.reply,
          reasoning: result.reasoning ?? '',
          createdCardsJson: JSON.stringify(createdCards),
          errorMessage: '',
          updatedAt: finishedAt,
        })
        .where(eq(chatMessages.id, pendingMsg.id))

      const autoTitle =
        thread.title === '新对话' && latestUserQuery.trim()
          ? latestUserQuery.trim().replace(/\s+/g, ' ').slice(0, 28)
          : thread.title
      await db
        .update(chatThreads)
        .set({ title: autoTitle, updatedAt: finishedAt })
        .where(eq(chatThreads.id, threadId))
      return
    }

    if (isCardChat) {
      const cardId = params.cardId
      if (!cardId) throw new Error('缺少卡片 ID')

      const [pendingMsg] = await db
        .select()
        .from(cardChatMessages)
        .where(and(eq(cardChatMessages.id, params.assistantMessageId), eq(cardChatMessages.userId, params.userId)))
        .limit(1)
      if (!pendingMsg || pendingMsg.status !== 'generating') return

      const [card] = await db
        .select()
        .from(flashcards)
        .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, params.userId)))
        .limit(1)
      if (!card) throw new Error('卡片不存在')

      const [project] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.id, card.projectId), eq(projects.userId, params.userId)))
        .limit(1)

      const historyRows = await db
        .select()
        .from(cardChatMessages)
        .where(
          and(
            eq(cardChatMessages.cardId, cardId),
            eq(cardChatMessages.userId, params.userId),
            lte(cardChatMessages.createdAt, pendingMsg.createdAt)
          )
        )
        .orderBy(asc(cardChatMessages.createdAt))

      const completedHistory = historyRows.filter(
        (m) => m.id !== pendingMsg.id && (m.role === 'user' || m.status === 'completed')
      )
      const latestUserQuery =
        [...completedHistory].reverse().find((m) => m.role === 'user')?.content ?? ''
      const { contextChunks, knowledgeChunks } = await loadProjectKnowledgeForChat(
        db,
        card.projectId,
        card.conceptName,
        latestUserQuery
      )

      const target = await resolveTargetForChat(db, params.userId, ai, aiToolRunner)
      const resolvedHistory = await resolveChatHistory(completedHistory, {
        db,
        storage,
        userId: params.userId,
        projectId: card.projectId,
        supportsVision: target.supportsVision,
      })

      const result = await stepExec.do('card-chat-agent-turn', async () => {
        const flusher = makeThrottledProgressFlusher(async (reasoning, content) => {
          await db
            .update(cardChatMessages)
            .set({ reasoning, content, updatedAt: nowIso() })
            .where(and(eq(cardChatMessages.id, pendingMsg.id), eq(cardChatMessages.status, 'generating')))
        })
        try {
          return await aiFollowUpCardChat({
            target,
            cfAiBinding: ai.cfAiBinding,
            runner: aiToolRunner,
            projectTitle: project?.title ?? '学习项目',
            card: {
              conceptName: card.conceptName,
              cardType: card.cardType,
              front: card.front,
              back: card.back,
            },
            contextChunks,
            knowledgeChunks,
            history: resolvedHistory,
            onProgress: flusher.onProgress,
          })
        } finally {
          await flusher.drain()
        }
      })

      await db
        .update(cardChatMessages)
        .set({
          status: 'completed',
          content: result.reply,
          reasoning: result.reasoning ?? '',
          errorMessage: '',
          updatedAt: nowIso(),
        })
        .where(eq(cardChatMessages.id, pendingMsg.id))
      return
    }

    const questionId = params.questionId
    if (!questionId) throw new Error('缺少题目 ID')

    const [pendingMsg] = await db
      .select()
      .from(questionChatMessages)
      .where(and(eq(questionChatMessages.id, params.assistantMessageId), eq(questionChatMessages.userId, params.userId)))
      .limit(1)

    if (!pendingMsg || pendingMsg.status !== 'generating') return

    const [question] = await db
      .select()
      .from(quizQuestions)
      .where(and(eq(quizQuestions.id, questionId), eq(quizQuestions.userId, params.userId)))
      .limit(1)
    if (!question) throw new Error('题目不存在')

    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, question.projectId), eq(projects.userId, params.userId)))
      .limit(1)

    const historyRows = await db
      .select()
      .from(questionChatMessages)
      .where(
        and(
          eq(questionChatMessages.questionId, questionId),
          eq(questionChatMessages.userId, params.userId),
          lte(questionChatMessages.createdAt, pendingMsg.createdAt)
        )
      )
      .orderBy(asc(questionChatMessages.createdAt))

    const completedHistory = historyRows.filter(
      (m) => m.id !== pendingMsg.id && (m.role === 'user' || m.status === 'completed')
    )
    const latestUserQuery =
      [...completedHistory].reverse().find((m) => m.role === 'user')?.content ?? ''
    const { contextChunks, knowledgeChunks } = await loadProjectKnowledgeForChat(
      db,
      question.projectId,
      question.conceptName,
      latestUserQuery
    )

    const target = await resolveTargetForChat(db, params.userId, ai, aiToolRunner)
    const rawQuestionImages = parseJsonStringArray(question.userImagesJson)
    const questionAnswerImages =
      target.supportsVision && rawQuestionImages.length > 0
        ? await resolveProjectImagesToDataUris({
            db,
            storage,
            userId: params.userId,
            projectId: question.projectId,
            imageUrls: rawQuestionImages,
          })
        : []

    const resolvedHistory = await resolveChatHistory(completedHistory, {
      db,
      storage,
      userId: params.userId,
      projectId: question.projectId,
      supportsVision: target.supportsVision,
    })

    const result = await stepExec.do('chat-agent-turn', async () => {
      const flusher = makeThrottledProgressFlusher(async (reasoning, content) => {
        await db
          .update(questionChatMessages)
          .set({ reasoning, content, updatedAt: nowIso() })
          .where(and(eq(questionChatMessages.id, pendingMsg.id), eq(questionChatMessages.status, 'generating')))
      })
      try {
        return await aiFollowUpQuestionChat({
          target,
          cfAiBinding: ai.cfAiBinding,
          runner: aiToolRunner,
          projectTitle: project?.title ?? '学习项目',
          question: {
            conceptName: question.conceptName,
            questionType: question.questionType,
            prompt: question.prompt,
            options: JSON.parse(question.optionsJson || '[]') as string[],
            correctAnswer: question.correctAnswer,
            userAnswer: question.userAnswer ?? '',
            userImageDataUris: questionAnswerImages.map((r) => r.dataUri),
            isCorrect: Boolean(question.isCorrect),
            aiGradingNote: question.aiGradingNote ?? '',
            explanation: question.explanation ?? '',
          },
          contextChunks,
          knowledgeChunks,
          history: resolvedHistory,
          onProgress: flusher.onProgress,
        })
      } finally {
        await flusher.drain()
      }
    })

    await db
      .update(questionChatMessages)
      .set({
        status: 'completed',
        content: result.reply,
        reasoning: result.reasoning ?? '',
        errorMessage: '',
        updatedAt: nowIso(),
      })
      .where(eq(questionChatMessages.id, pendingMsg.id))
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI 回复生成失败'
    await db
      .update(chatTable)
      .set({
        status: 'failed',
        errorMessage: message,
        updatedAt: nowIso(),
      })
      .where(eq(chatTable.id, params.assistantMessageId))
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
      .select({ front: flashcards.front, conceptName: flashcards.conceptName })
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
