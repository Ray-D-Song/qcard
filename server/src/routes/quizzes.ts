import { zValidator } from '@hono/zod-validator'
import {
  type AgentStepLog,
  CreateQuizInputSchema,
  QuestionFollowUpInputSchema,
  type QuizMode,
  SubmitQuizInputSchema,
} from '@qcard/shared'
import { and, asc, desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppVariables, QCardDb } from '../adapters/types.js'
import {
  documentChunks,
  documents,
  memoryProfiles,
  projects,
  quizQuestions,
  quizSessions,
} from '../db/schema.js'
import { resolveProjectImagesToDataUris } from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  aiEvaluateDiagnosticCoverage,
  aiFollowUpQuestionChat,
  aiGenerateQuestionSuggestions,
  resolveUserAiTarget,
} from '../services/ai.js'
import { executeGradeAgentJob, executeQuizAgentJob } from '../workflows/quiz-workflow.js'

function normalizeProjectImageUrls(projectId: string, urls?: string[]): string[] {
  if (!Array.isArray(urls)) return []
  const prefix = `/api/projects/${projectId}/assets/`
  return Array.from(
    new Set(urls.filter((u): u is string => typeof u === 'string' && u.startsWith(prefix)))
  ).slice(0, 6)
}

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

    const sessionId = newId()
    const now = nowIso()
    const initialLogs: AgentStepLog[] = [
      {
        step: 'agent_planning',
        title: '初始化出题 Agent 与策略',
        status: 'running',
        detail: '正在调度持久工作流...',
        updatedAt: now,
      },
      {
        step: 'agent_exploring',
        title: 'Agent 自主检索与阅读资料',
        status: 'pending',
        detail: '等待检索知识库目录...',
        updatedAt: now,
      },
      {
        step: 'agent_drafting',
        title: 'Agent 调用工具逐题生成题目',
        status: 'pending',
        detail: `目标 ${body.questionCount} 题`,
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
      questionCount: body.questionCount,
      generationLogJson: JSON.stringify(initialLogs),
      createdAt: now,
    })

    const jobParams = {
      sessionId,
      projectId,
      userId: user.id,
      mode: effectiveMode,
      questionCount: body.questionCount,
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
          questionCount: body.questionCount,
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

  routes.post(
    '/quizzes/questions/:questionId/chat',
    zValidator('json', QuestionFollowUpInputSchema),
    async (c) => {
      const { db, ai, storage } = c.get('deps')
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

      const [project] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.id, question.projectId), eq(projects.userId, user.id)))
        .limit(1)

      const allChunks = await db
        .select({
          chunkIndex: documentChunks.chunkIndex,
          heading: documentChunks.heading,
          content: documentChunks.content,
        })
        .from(documentChunks)
        .where(eq(documentChunks.projectId, question.projectId))
        .orderBy(asc(documentChunks.chunkIndex))
        .limit(60)

      const conceptLower = question.conceptName.toLowerCase()
      const matched = allChunks.filter(
        (ch) =>
          ch.heading.toLowerCase().includes(conceptLower) ||
          ch.content.toLowerCase().includes(conceptLower)
      )
      const contextChunks = matched.length > 0 ? matched.slice(0, 4) : allChunks.slice(0, 3)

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

      let rawQuestionImages: string[] = []
      try {
        const parsed = JSON.parse(question.userImagesJson || '[]')
        if (Array.isArray(parsed)) rawQuestionImages = parsed.filter((u): u is string => typeof u === 'string')
      } catch {
        rawQuestionImages = []
      }

      const questionAnswerImages =
        target.supportsVision && rawQuestionImages.length > 0
          ? await resolveProjectImagesToDataUris({
              db,
              storage,
              userId: user.id,
              projectId: question.projectId,
              imageUrls: rawQuestionImages,
            })
          : []

      const resolvedHistory = await Promise.all(
        body.messages.map(async (m) => {
          const urls = m.role === 'user' && m.images?.length ? m.images : []
          const resolved =
            target.supportsVision && urls.length > 0
              ? await resolveProjectImagesToDataUris({
                  db,
                  storage,
                  userId: user.id,
                  projectId: question.projectId,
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

      const { reply, reasoning } = await aiFollowUpQuestionChat({
        target,
        cfAiBinding: ai.cfAiBinding,
        runner: aiRunner,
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
        history: resolvedHistory,
      })

      return c.json({ reply, ...(reasoning ? { reasoning } : {}) })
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
        chunkIndex: documentChunks.chunkIndex,
        heading: documentChunks.heading,
        content: documentChunks.content,
        filename: documents.filename,
      })
      .from(documentChunks)
      .leftJoin(documents, eq(documentChunks.documentId, documents.id))
      .where(and(eq(documentChunks.projectId, projectId), eq(documentChunks.userId, user.id)))
      .orderBy(asc(documents.createdAt), asc(documentChunks.chunkIndex))

    const [profileRow] = await db
      .select()
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, projectId), eq(memoryProfiles.userId, user.id)))
      .limit(1)

    const testedRows = await db
      .select({ id: quizQuestions.id, conceptName: quizQuestions.conceptName })
      .from(quizQuestions)
      .where(and(eq(quizQuestions.projectId, projectId), eq(quizQuestions.userId, user.id)))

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
      chunks: chunkRows.map((ch, idx) => ({
        chunkIndex: idx,
        heading: ch.heading,
        content: ch.content,
        filename: ch.filename ?? undefined,
      })),
      assessedConcepts,
      testedQuestionsCount: testedRows.length,
    })

    if (profileRow) {
      await db
        .update(memoryProfiles)
        .set({
          diagnosticCoverage: result.diagnosticCoverage,
          coverageNote: result.coverageNote,
          updatedAt: nowIso(),
        })
        .where(eq(memoryProfiles.id, profileRow.id))
    }

    return c.json(result)
  })

  return routes
}
