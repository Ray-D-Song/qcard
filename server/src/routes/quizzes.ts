import { zValidator } from '@hono/zod-validator'
import {
  type AgentStepLog,
  CreateQuizInputSchema,
  QuestionFollowUpInputSchema,
  type QuizMode,
  SubmitQuizInputSchema,
} from '@qcard/shared'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppVariables, QCardDb } from '../adapters/types.js'
import {
  documentChunks,
  documents,
  memoryProfiles,
  projects,
  questionChatMessages,
  quizQuestions,
  quizSessions,
} from '../db/schema.js'
import { normalizeProjectImageUrls, resolveProjectImagesToDataUris } from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  aiEvaluateDiagnosticCoverage,
  computeCoverageSignature,
  computeDeterministicChunkCoverage,
  resolveEffectiveUserCapabilities,
  resolveUserAiTarget,
} from '../services/ai.js'
import { aiGenerateQuestionSuggestions } from '../services/ai-chat.js'
import { executeChatAgentJob } from '../workflows/chat-workflow.js'
import { executeGradeAgentJob, executeQuizAgentJob } from '../workflows/quiz-workflow.js'

const STALE_TASK_MS = 10 * 60 * 1000

async function reconcileStaleSession(
  db: QCardDb,
  session: typeof quizSessions.$inferSelect
): Promise<{ session: typeof quizSessions.$inferSelect; logs: AgentStepLog[] }> {
  let logs = JSON.parse(session.generationLogJson || '[]') as AgentStepLog[]
  if (session.status !== 'generating' && session.status !== 'grading') {
    return { session, logs }
  }

  const latestUpdateMs = logs.reduce((max, step) => {
    const ms = Date.parse(step.updatedAt || session.createdAt)
    return Number.isFinite(ms) && ms > max ? ms : max
  }, Date.parse(session.createdAt))

  if (Date.now() - latestUpdateMs <= STALE_TASK_MS) {
    return { session, logs }
  }

  if (session.status === 'grading') {
    const timeoutMsg = '后台批改任务超时，已保留你的全部作答，请重新点击提交批改。'
    logs = logs.map((step) =>
      step.status === 'running'
        ? { ...step, status: 'error' as const, detail: timeoutMsg, updatedAt: nowIso() }
        : step
    )
    const updatedJson = JSON.stringify(logs)
    await db
      .update(quizSessions)
      .set({
        status: 'in_progress',
        aiFeedback: timeoutMsg,
        generationLogJson: updatedJson,
      })
      .where(eq(quizSessions.id, session.id))
    return {
      session: {
        ...session,
        status: 'in_progress',
        aiFeedback: timeoutMsg,
        generationLogJson: updatedJson,
      },
      logs,
    }
  }

  const timeoutMsg = '后台出题任务超过 10 分钟未有进展，已自动标记为失败，请重试。'
  logs = logs.map((step) =>
    step.status === 'running'
      ? { ...step, status: 'error' as const, detail: timeoutMsg, updatedAt: nowIso() }
      : step
  )
  const updatedJson = JSON.stringify(logs)
  await db
    .update(quizSessions)
    .set({
      status: 'failed',
      aiFeedback: timeoutMsg,
      generationLogJson: updatedJson,
    })
    .where(eq(quizSessions.id, session.id))

  return {
    session: {
      ...session,
      status: 'failed',
      aiFeedback: timeoutMsg,
      generationLogJson: updatedJson,
    },
    logs,
  }
}

export function createQuizRoutes(aiRunner?: AiToolRunner) {
  const routes = new Hono<{ Variables: AppVariables }>()
  routes.use('*', requireAuth)

  routes.get('/projects/:projectId/quizzes', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')

    const sessions = await db
      .select()
      .from(quizSessions)
      .where(and(eq(quizSessions.projectId, projectId), eq(quizSessions.userId, user.id)))
      .orderBy(desc(quizSessions.createdAt))

    const reconciled = await Promise.all(sessions.map((s) => reconcileStaleSession(db, s)))

    return c.json({
      quizzes: reconciled.map(({ session, logs }) => ({
        ...session,
        generationLogs: logs,
      })),
    })
  })

  routes.post('/projects/:projectId/quizzes', zValidator('json', CreateQuizInputSchema), async (c) => {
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

    const chunks = await db
      .select({ id: documentChunks.id })
      .from(documentChunks)
      .where(and(eq(documentChunks.projectId, projectId), eq(documentChunks.userId, user.id)))
      .limit(1)

    if (chunks.length === 0) {
      return c.json({ error: '请先上传学习资料，再开始生成题目' }, 400)
    }

    const [profileRow] = await db
      .select({ id: memoryProfiles.id })
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, projectId), eq(memoryProfiles.userId, user.id)))
      .limit(1)

    const effectiveMode: QuizMode = !profileRow ? 'diagnostic' : (body.mode ?? 'practice')

    try {
      await resolveUserAiTarget(db, user.id, ai)
    } catch (err) {
      if (!aiRunner) {
        return c.json({ error: err instanceof Error ? err.message : 'AI 未配置' }, 400)
      }
    }

    const requestedCount = body.questionCount
    const sessionId = newId()
    const now = nowIso()
    const initialLogs: AgentStepLog[] = [
      {
        step: 'agent_planning',
        title: '初始化出题 Agent 与策略',
        status: 'running',
        detail: requestedCount
          ? '正在调度持久工作流...'
          : '正在调度持久工作流（将由 Agent 根据知识总量智能决定题量）...',
        updatedAt: now,
      },
      {
        step: 'agent_exploring',
        title: 'Agent 自主检索与阅读资料',
        status: 'pending',
        detail: '等待检索知识库目录与历史习题...',
        updatedAt: now,
      },
      {
        step: 'agent_drafting',
        title: 'Agent 调用工具逐题生成题目',
        status: 'pending',
        detail: requestedCount ? `目标 ${requestedCount} 题` : '等待 Agent 智能规划目标题数...',
        updatedAt: now,
      },
      {
        step: 'agent_finalizing',
        title: '完成测验构建并就绪',
        status: 'pending',
        detail: '等待 Agent 完成...',
        updatedAt: now,
      },
    ]

    await db.insert(quizSessions).values({
      id: sessionId,
      projectId,
      userId: user.id,
      mode: effectiveMode,
      status: 'generating',
      questionCount: requestedCount ?? 0,
      generationLogJson: JSON.stringify(initialLogs),
      createdAt: now,
    })

    const jobParams = {
      sessionId,
      projectId,
      userId: user.id,
      mode: effectiveMode,
      ...(typeof requestedCount === 'number' ? { questionCount: requestedCount } : {}),
      focusTopic: body.focusTopic,
    }

    if (deps.dispatchQuizJob && !aiRunner) {
      await deps.dispatchQuizJob(jobParams)
    } else {
      const p = executeQuizAgentJob({ db, ai }, jobParams, undefined, aiRunner)
      if (deps.waitUntil) deps.waitUntil(p)
      else void p
    }

    return c.json(
      {
        session: {
          id: sessionId,
          projectId,
          mode: effectiveMode,
          status: 'generating' as const,
          questionCount: requestedCount ?? 0,
          generationLogs: initialLogs,
          createdAt: now,
        },
      },
      202
    )
  })

  routes.get('/quizzes/:sessionId', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const sessionId = c.req.param('sessionId')

    const [rawSession] = await db
      .select()
      .from(quizSessions)
      .where(and(eq(quizSessions.id, sessionId), eq(quizSessions.userId, user.id)))
      .limit(1)

    if (!rawSession) return c.json({ error: '测验不存在' }, 404)

    const { session, logs } = await reconcileStaleSession(db, rawSession)

    const questions =
      session.status === 'generating' || session.status === 'failed'
        ? []
        : await db
            .select()
            .from(quizQuestions)
            .where(and(eq(quizQuestions.sessionId, sessionId), eq(quizQuestions.userId, user.id)))
            .orderBy(asc(quizQuestions.orderIndex))

    const isDone = session.status === 'completed'
    const [profileRow] = isDone
      ? await db
          .select()
          .from(memoryProfiles)
          .where(and(eq(memoryProfiles.projectId, session.projectId), eq(memoryProfiles.userId, user.id)))
          .limit(1)
      : []

    const chatCountRows =
      isDone && questions.length > 0
        ? await db
            .select({
              questionId: questionChatMessages.questionId,
              count: sql<number>`count(*)`,
            })
            .from(questionChatMessages)
            .where(and(eq(questionChatMessages.sessionId, sessionId), eq(questionChatMessages.userId, user.id)))
            .groupBy(questionChatMessages.questionId)
        : []
    const chatCountMap = new Map(chatCountRows.map((r) => [r.questionId, Number(r.count ?? 0)]))

    return c.json({
      session: {
        ...session,
        generationLogs: logs,
      },
      memoryProfile: profileRow
        ? {
            id: profileRow.id,
            version: profileRow.version,
            overallMastery: profileRow.overallMastery,
            diagnosticCoverage: profileRow.diagnosticCoverage,
            coverageNote: profileRow.coverageNote,
            summary: profileRow.summary,
            concepts: JSON.parse(profileRow.conceptsJson),
            updatedAt: profileRow.updatedAt,
          }
        : null,
      questions: questions.map((q) => ({
        id: q.id,
        orderIndex: q.orderIndex,
        conceptName: q.conceptName,
        questionType: q.questionType,
        prompt: q.prompt,
        hint: q.hint,
        hintViewed: Boolean(q.hintViewed),
        options: JSON.parse(q.optionsJson),
        userAnswer: q.userAnswer,
        userImages: JSON.parse(q.userImagesJson || '[]') as string[],
        ...(isDone
          ? {
              correctAnswer: q.correctAnswer,
              explanation: q.explanation,
              isCorrect: q.isCorrect,
              aiGradingNote: q.aiGradingNote,
              chatMessageCount: chatCountMap.get(q.id) ?? 0,
            }
          : {}),
      })),
    })
  })

  routes.delete('/quizzes/:sessionId', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const sessionId = c.req.param('sessionId')

    const [session] = await db
      .select({ id: quizSessions.id })
      .from(quizSessions)
      .where(and(eq(quizSessions.id, sessionId), eq(quizSessions.userId, user.id)))
      .limit(1)

    if (!session) return c.json({ error: '测验不存在' }, 404)

    await db.delete(quizSessions).where(and(eq(quizSessions.id, sessionId), eq(quizSessions.userId, user.id)))
    return c.json({ ok: true })
  })

  routes.put('/quizzes/:sessionId/draft', zValidator('json', SubmitQuizInputSchema), async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const sessionId = c.req.param('sessionId')
    const body = c.req.valid('json')

    const [session] = await db
      .select({ id: quizSessions.id, projectId: quizSessions.projectId, status: quizSessions.status })
      .from(quizSessions)
      .where(and(eq(quizSessions.id, sessionId), eq(quizSessions.userId, user.id)))
      .limit(1)

    if (!session) return c.json({ error: '测验不存在' }, 404)
    if (session.status !== 'in_progress') {
      return c.json({ error: '仅作答中的测验支持保存草稿' }, 400)
    }

    const questions = await db
      .select({
        id: quizQuestions.id,
        hintViewed: quizQuestions.hintViewed,
        userImagesJson: quizQuestions.userImagesJson,
      })
      .from(quizQuestions)
      .where(and(eq(quizQuestions.sessionId, sessionId), eq(quizQuestions.userId, user.id)))

    const questionMap = new Map(questions.map((q) => [q.id, q]))
    let savedCount = 0

    for (const item of body.answers) {
      const existing = questionMap.get(item.questionId)
      if (!existing) continue
      const nextImagesJson = item.userImages
        ? JSON.stringify(normalizeProjectImageUrls(session.projectId, item.userImages))
        : existing.userImagesJson
      await db
        .update(quizQuestions)
        .set({
          userAnswer: item.userAnswer,
          userImagesJson: nextImagesJson,
          hintViewed: Boolean(existing.hintViewed || item.hintViewed),
        })
        .where(eq(quizQuestions.id, existing.id))
      savedCount++
    }

    return c.json({ ok: true, savedCount })
  })

  routes.post('/quizzes/:sessionId/submit', zValidator('json', SubmitQuizInputSchema), async (c) => {
    const deps = c.get('deps')
    const { db, ai, storage } = deps
    const user = c.get('user')
    const sessionId = c.req.param('sessionId')
    const body = c.req.valid('json')

    const [session] = await db
      .select()
      .from(quizSessions)
      .where(and(eq(quizSessions.id, sessionId), eq(quizSessions.userId, user.id)))
      .limit(1)

    if (!session) return c.json({ error: '测验不存在' }, 404)
    if (session.status === 'generating') {
      return c.json({ error: '题目仍在生成中，请稍候' }, 400)
    }
    if (session.status === 'grading') {
      return c.json({ error: '正在批改并更新记忆档案，请稍候' }, 400)
    }
    if (session.status === 'failed') {
      return c.json({ error: '该场测验出题失败，请重新发起出题' }, 400)
    }
    if (session.status === 'completed') {
      return c.json({ error: '该测验已完成提交' }, 400)
    }

    try {
      await resolveUserAiTarget(db, user.id, ai)
    } catch (err) {
      if (!aiRunner) {
        return c.json({ error: err instanceof Error ? err.message : 'AI 未配置' }, 400)
      }
    }

    const questions = await db
      .select({
        id: quizQuestions.id,
        hintViewed: quizQuestions.hintViewed,
        userImagesJson: quizQuestions.userImagesJson,
      })
      .from(quizQuestions)
      .where(and(eq(quizQuestions.sessionId, sessionId), eq(quizQuestions.userId, user.id)))

    // Persist user answers, images, and hintViewed flag immediately so refreshes never lose submitted answers
    const answerMap = new Map(body.answers.map((a) => [a.questionId, a]))
    for (const q of questions) {
      const submitted = answerMap.get(q.id)
      const nextImagesJson = submitted?.userImages
        ? JSON.stringify(normalizeProjectImageUrls(session.projectId, submitted.userImages))
        : q.userImagesJson
      await db
        .update(quizQuestions)
        .set({
          userAnswer: submitted?.userAnswer ?? '',
          userImagesJson: nextImagesJson,
          hintViewed: Boolean(q.hintViewed || submitted?.hintViewed),
        })
        .where(eq(quizQuestions.id, q.id))
    }

    const now = nowIso()
    const initialLogs: AgentStepLog[] = [
      {
        step: 'grade_init',
        title: '保存答卷并读取记忆档案',
        status: 'done',
        detail: `已保存 ${questions.length} 题作答，准备启动批改 Agent...`,
        updatedAt: now,
      },
      {
        step: 'grade_questions',
        title: 'AI 批改 Agent 逐题评判',
        status: 'running',
        detail: '正在调度持久批改工作流...',
        updatedAt: now,
      },
      {
        step: 'grade_concepts',
        title: '诊断薄弱知识点与常见误区',
        status: 'pending',
        detail: '等待逐题批改完成...',
        updatedAt: now,
      },
      {
        step: 'grade_commit',
        title: '更新记忆档案并记录版本演进',
        status: 'pending',
        detail: '等待知识点评估完成...',
        updatedAt: now,
      },
    ]

    await db
      .update(quizSessions)
      .set({
        status: 'grading',
        aiFeedback: '',
        generationLogJson: JSON.stringify(initialLogs),
      })
      .where(eq(quizSessions.id, sessionId))

    const gradeParams = {
      sessionId,
      projectId: session.projectId,
      userId: user.id,
    }

    if (deps.dispatchGradeJob && !aiRunner) {
      await deps.dispatchGradeJob(gradeParams)
    } else {
      const p = executeGradeAgentJob({ db, ai, storage }, gradeParams, undefined, aiRunner)
      if (deps.waitUntil) deps.waitUntil(p)
      else void p
    }

    return c.json(
      {
        session: {
          ...session,
          status: 'grading' as const,
          generationLogs: initialLogs,
        },
      },
      202
    )
  })

  routes.post('/quizzes/questions/:questionId/hint', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const questionId = c.req.param('questionId')

    const [question] = await db
      .select({ id: quizQuestions.id, hint: quizQuestions.hint, hintViewed: quizQuestions.hintViewed })
      .from(quizQuestions)
      .where(and(eq(quizQuestions.id, questionId), eq(quizQuestions.userId, user.id)))
      .limit(1)

    if (!question) return c.json({ error: '题目不存在' }, 404)

    if (!question.hintViewed) {
      await db
        .update(quizQuestions)
        .set({ hintViewed: true })
        .where(eq(quizQuestions.id, questionId))
    }

    return c.json({ hint: question.hint, hintViewed: true })
  })

  routes.get('/quizzes/questions/:questionId/messages', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const questionId = c.req.param('questionId')

    const [question] = await db
      .select({ id: quizQuestions.id })
      .from(quizQuestions)
      .where(and(eq(quizQuestions.id, questionId), eq(quizQuestions.userId, user.id)))
      .limit(1)
    if (!question) return c.json({ error: '题目不存在' }, 404)

    const rows = await db
      .select()
      .from(questionChatMessages)
      .where(and(eq(questionChatMessages.questionId, questionId), eq(questionChatMessages.userId, user.id)))
      .orderBy(asc(questionChatMessages.createdAt))

    const nowMs = Date.now()
    const normalized = await Promise.all(
      rows.map(async (row) => {
        if (row.status === 'generating') {
          const ts = Date.parse(row.updatedAt || row.createdAt)
          if (Number.isFinite(ts) && nowMs - ts > STALE_TASK_MS) {
            const timeoutMsg = '后台思考超时，请点击重试。'
            await db
              .update(questionChatMessages)
              .set({ status: 'failed', errorMessage: timeoutMsg, updatedAt: nowIso() })
              .where(eq(questionChatMessages.id, row.id))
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

  routes.delete('/quizzes/questions/:questionId/messages', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const questionId = c.req.param('questionId')

    const [question] = await db
      .select({ id: quizQuestions.id })
      .from(quizQuestions)
      .where(and(eq(quizQuestions.id, questionId), eq(quizQuestions.userId, user.id)))
      .limit(1)
    if (!question) return c.json({ error: '题目不存在' }, 404)

    await db
      .delete(questionChatMessages)
      .where(and(eq(questionChatMessages.questionId, questionId), eq(questionChatMessages.userId, user.id)))

    return c.json({ ok: true })
  })

  routes.post('/quizzes/questions/:questionId/messages/:messageId/retry', async (c) => {
    const deps = c.get('deps')
    const { db, ai, storage } = deps
    const user = c.get('user')
    const questionId = c.req.param('questionId')
    const messageId = c.req.param('messageId')

    const [msg] = await db
      .select()
      .from(questionChatMessages)
      .where(
        and(
          eq(questionChatMessages.id, messageId),
          eq(questionChatMessages.questionId, questionId),
          eq(questionChatMessages.userId, user.id)
        )
      )
      .limit(1)

    if (!msg || msg.role !== 'assistant') return c.json({ error: '回复记录不存在' }, 404)
    if (msg.status === 'generating') return c.json({ error: '正在思考生成中，请稍候' }, 400)

    const updatedAt = nowIso()
    await db
      .update(questionChatMessages)
      .set({
        status: 'generating',
        content: '',
        reasoning: '',
        errorMessage: '',
        updatedAt,
      })
      .where(eq(questionChatMessages.id, msg.id))

    const jobParams = { assistantMessageId: msg.id, questionId, userId: user.id }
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
    '/quizzes/questions/:questionId/chat',
    zValidator('json', QuestionFollowUpInputSchema),
    async (c) => {
      const deps = c.get('deps')
      const { db, ai, storage } = deps
      const user = c.get('user')
      const questionId = c.req.param('questionId')
      const body = c.req.valid('json')

      const [question] = await db
        .select()
        .from(quizQuestions)
        .where(and(eq(quizQuestions.id, questionId), eq(quizQuestions.userId, user.id)))
        .limit(1)

      if (!question) return c.json({ error: '题目不存在' }, 404)

      const [session] = await db
        .select()
        .from(quizSessions)
        .where(and(eq(quizSessions.id, question.sessionId), eq(quizSessions.userId, user.id)))
        .limit(1)

      if (!session) return c.json({ error: '测验不存在' }, 404)
      if (session.status !== 'completed') {
        return c.json({ error: '测验尚未批改完成，暂不可追问' }, 400)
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

      const hasChatImages = body.messages.some((m) => (m.images?.length ?? 0) > 0)
      if (hasChatImages && !target.supportsVision) {
        return c.json(
          { error: '当前激活模型未开启图片多模态支持，请在 AI 模型设置中切换或开启后再发送图片' },
          400
        )
      }

      const existingRows = await db
        .select({
          id: questionChatMessages.id,
          status: questionChatMessages.status,
          updatedAt: questionChatMessages.updatedAt,
          createdAt: questionChatMessages.createdAt,
        })
        .from(questionChatMessages)
        .where(and(eq(questionChatMessages.questionId, questionId), eq(questionChatMessages.userId, user.id)))

      const activeGenerating = existingRows.find((r) => {
        if (r.status !== 'generating') return false
        const ts = Date.parse(r.updatedAt || r.createdAt)
        return !Number.isFinite(ts) || Date.now() - ts <= STALE_TASK_MS
      })
      if (activeGenerating) {
        return c.json({ error: '上一条追问仍在思考生成中，请稍候' }, 409)
      }

      // If no server history yet and client passed multiple prior turns, seed prior completed turns cleanly
      const baseMs = Date.now()
      if (existingRows.length === 0 && body.messages.length > 1) {
        for (let i = 0; i < body.messages.length - 1; i++) {
          const item = body.messages[i]!
          const ts = new Date(baseMs - (body.messages.length - i) * 10).toISOString()
          const cleanedImages = normalizeProjectImageUrls(question.projectId, item.images)
          await db.insert(questionChatMessages).values({
            id: newId(),
            questionId,
            sessionId: question.sessionId,
            projectId: question.projectId,
            userId: user.id,
            role: item.role,
            status: 'completed',
            content: item.content,
            reasoning: '',
            imagesJson: JSON.stringify(cleanedImages),
            errorMessage: '',
            createdAt: ts,
            updatedAt: ts,
          })
        }
      }

      const lastMsg = body.messages[body.messages.length - 1]!
      const userImages = normalizeProjectImageUrls(question.projectId, lastMsg.images)
      const userIdMsg = newId()
      const assistantIdMsg = newId()
      const userTs = new Date(baseMs).toISOString()
      const assistantTs = new Date(baseMs + 1).toISOString()

      await db.insert(questionChatMessages).values({
        id: userIdMsg,
        questionId,
        sessionId: question.sessionId,
        projectId: question.projectId,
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

      await db.insert(questionChatMessages).values({
        id: assistantIdMsg,
        questionId,
        sessionId: question.sessionId,
        projectId: question.projectId,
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

      const jobParams = { assistantMessageId: assistantIdMsg, questionId, userId: user.id }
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

  routes.get('/quizzes/questions/:questionId/suggestions', async (c) => {
    const { db, ai } = c.get('deps')
    const user = c.get('user')
    const questionId = c.req.param('questionId')

    const [question] = await db
      .select()
      .from(quizQuestions)
      .where(and(eq(quizQuestions.id, questionId), eq(quizQuestions.userId, user.id)))
      .limit(1)

    if (!question) return c.json({ error: '题目不存在' }, 404)

    const [session] = await db
      .select()
      .from(quizSessions)
      .where(and(eq(quizSessions.id, question.sessionId), eq(quizSessions.userId, user.id)))
      .limit(1)

    if (!session) return c.json({ error: '测验不存在' }, 404)
    if (session.status !== 'completed') {
      return c.json({ error: '测验尚未批改完成' }, 400)
    }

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

    const { suggestions } = await aiGenerateQuestionSuggestions({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiRunner,
      question: {
        conceptName: question.conceptName,
        prompt: question.prompt,
        correctAnswer: question.correctAnswer,
        userAnswer: question.userAnswer ?? '',
        isCorrect: Boolean(question.isCorrect),
        aiGradingNote: question.aiGradingNote ?? '',
      },
    })

    return c.json({ suggestions, model: target.model })
  })

  routes.post('/projects/:projectId/coverage', async (c) => {
    const { db, ai } = c.get('deps')
    const user = c.get('user')
    const projectId = c.req.param('projectId')

    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
      .limit(1)
    if (!project) return c.json({ error: '项目不存在' }, 404)

    const chunkRows = await db
      .select({
        id: documentChunks.id,
        chunkIndex: documentChunks.chunkIndex,
        heading: documentChunks.heading,
        content: documentChunks.content,
        filename: documents.filename,
      })
      .from(documentChunks)
      .leftJoin(documents, eq(documentChunks.documentId, documents.id))
      .where(and(eq(documentChunks.projectId, projectId), eq(documentChunks.userId, user.id)))
      .orderBy(asc(documents.createdAt), asc(documentChunks.chunkIndex))

    const mappedChunks = chunkRows.map((ch, idx) => ({
      id: ch.id,
      chunkIndex: idx,
      heading: ch.heading,
      content: ch.content,
      filename: ch.filename ?? undefined,
    }))

    const [profileRow] = await db
      .select()
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, projectId), eq(memoryProfiles.userId, user.id)))
      .limit(1)

    const testedRows = await db
      .select({
        id: quizQuestions.id,
        conceptName: quizQuestions.conceptName,
        prompt: quizQuestions.prompt,
        sourceChunkIdsJson: quizQuestions.sourceChunkIdsJson,
      })
      .from(quizQuestions)
      .innerJoin(quizSessions, eq(quizQuestions.sessionId, quizSessions.id))
      .where(
        and(
          eq(quizQuestions.projectId, projectId),
          eq(quizQuestions.userId, user.id),
          eq(quizSessions.status, 'completed')
        )
      )
      .orderBy(desc(quizSessions.createdAt), asc(quizQuestions.orderIndex))

    const parseJsonStringArray = (raw: string | null | undefined): string[] => {
      if (!raw) return []
      try {
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
      } catch {
        return []
      }
    }

    const currentSignature = computeCoverageSignature(
      mappedChunks.map((ch) => ch.id),
      testedRows.map((r) => r.id)
    )
    const previousCoveredIds = parseJsonStringArray(profileRow?.coveredChunkIdsJson)

    // If documents and completed quiz questions have not changed since the last ledger audit,
    // compute deterministically from the persisted chunk ledger so repeated clicks have 0% variance.
    if (profileRow && profileRow.coverageSignature === currentSignature && currentSignature) {
      const det = computeDeterministicChunkCoverage(mappedChunks, previousCoveredIds)
      if (
        det.percentage !== Math.round(profileRow.diagnosticCoverage) ||
        det.coverageNote !== profileRow.coverageNote
      ) {
        await db
          .update(memoryProfiles)
          .set({
            diagnosticCoverage: det.percentage,
            coverageNote: det.coverageNote,
            updatedAt: nowIso(),
          })
          .where(eq(memoryProfiles.id, profileRow.id))
      }
      return c.json({
        diagnosticCoverage: det.percentage,
        coverageNote: det.coverageNote,
        coveredChunkCount: det.matchedCount,
        totalChunkCount: det.totalCount,
      })
    }

    let assessedConcepts: Array<{ name: string; attempts: number; mastery: number }> = []
    if (profileRow?.conceptsJson) {
      try {
        assessedConcepts = JSON.parse(profileRow.conceptsJson) as Array<{
          name: string
          attempts: number
          mastery: number
        }>
      } catch {
        assessedConcepts = []
      }
    }

    let hasNewDocsSinceProfile = false
    if (profileRow) {
      const [latestDoc] = await db
        .select({ createdAt: documents.createdAt })
        .from(documents)
        .where(and(eq(documents.projectId, projectId), eq(documents.userId, user.id)))
        .orderBy(desc(documents.createdAt))
        .limit(1)
      if (latestDoc && latestDoc.createdAt > profileRow.updatedAt) {
        hasNewDocsSinceProfile = true
      }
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
        supportsVision: false,
        baseUrl: 'http://mock',
        apiKey: 'mock',
      }
    }

    const result = await aiEvaluateDiagnosticCoverage({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiRunner,
      projectTitle: project.title,
      chunks: mappedChunks,
      assessedConcepts,
      testedQuestionsCount: testedRows.length,
      testedQuestions: testedRows.map((r) => ({
        conceptName: r.conceptName,
        prompt: r.prompt,
        sourceChunkIds: parseJsonStringArray(r.sourceChunkIdsJson),
      })),
      previousCoveredChunkIds: previousCoveredIds,
      hasNewDocsSinceProfile,
    })

    if (profileRow) {
      await db
        .update(memoryProfiles)
        .set({
          diagnosticCoverage: result.diagnosticCoverage,
          coverageNote: result.coverageNote,
          coveredChunkIdsJson: JSON.stringify(result.coveredChunkIds),
          coverageSignature: currentSignature,
          updatedAt: nowIso(),
        })
        .where(eq(memoryProfiles.id, profileRow.id))
    }

    return c.json({
      diagnosticCoverage: result.diagnosticCoverage,
      coverageNote: result.coverageNote,
      coveredChunkCount: result.coveredChunkCount,
      totalChunkCount: result.totalChunkCount,
    })
  })

  return routes
}
