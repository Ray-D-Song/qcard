import { zValidator } from '@hono/zod-validator'
import {
  type AgentStepLog,
  CreateQuizInputSchema,
  type MemoryProfileData,
  type QuizMode,
  SubmitQuizInputSchema,
} from '@qcard/shared'
import { and, asc, desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppVariables, QCardDb } from '../adapters/types.js'
import {
  documentChunks,
  memoryProfileRevisions,
  memoryProfiles,
  projects,
  quizQuestions,
  quizSessions,
} from '../db/schema.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import {
  type AiToolRunner,
  aiEvaluateAndReviseProfile,
  resolveUserAiTarget,
} from '../services/ai.js'
import { executeQuizAgentJob } from '../workflows/quiz-workflow.js'

// Workflows steps can run for minutes; only mark truly abandoned jobs after 10 minutes of inactivity
const STALE_GENERATING_MS = 10 * 60 * 1000

async function reconcileStaleSession(
  db: QCardDb,
  session: typeof quizSessions.$inferSelect
): Promise<{ session: typeof quizSessions.$inferSelect; logs: AgentStepLog[] }> {
  let logs = JSON.parse(session.generationLogJson || '[]') as AgentStepLog[]
  if (session.status !== 'generating') {
    return { session, logs }
  }

  const latestUpdateMs = logs.reduce((max, step) => {
    const ms = Date.parse(step.updatedAt || session.createdAt)
    return Number.isFinite(ms) && ms > max ? ms : max
  }, Date.parse(session.createdAt))

  if (Date.now() - latestUpdateMs <= STALE_GENERATING_MS) {
    return { session, logs }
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

    return c.json({
      session: {
        ...session,
        generationLogs: logs,
      },
      questions: questions.map((q) => ({
        id: q.id,
        orderIndex: q.orderIndex,
        conceptName: q.conceptName,
        questionType: q.questionType,
        prompt: q.prompt,
        options: JSON.parse(q.optionsJson),
        userAnswer: q.userAnswer,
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

  routes.post('/quizzes/:sessionId/submit', zValidator('json', SubmitQuizInputSchema), async (c) => {
    const { db, ai } = c.get('deps')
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
    if (session.status === 'failed') {
      return c.json({ error: '该场测验出题失败，请重新发起出题' }, 400)
    }
    if (session.status === 'completed') {
      return c.json({ error: '该测验已完成提交' }, 400)
    }

    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, session.projectId), eq(projects.userId, user.id)))
      .limit(1)

    if (!project) return c.json({ error: '项目不存在' }, 404)

    const questions = await db
      .select()
      .from(quizQuestions)
      .where(and(eq(quizQuestions.sessionId, sessionId), eq(quizQuestions.userId, user.id)))
      .orderBy(asc(quizQuestions.orderIndex))

    const answerMap = new Map(body.answers.map((a) => [a.questionId, a.userAnswer]))

    const [profileRow] = await db
      .select()
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, project.id), eq(memoryProfiles.userId, user.id)))
      .limit(1)

    const currentProfile: MemoryProfileData | null = profileRow
      ? {
          overallMastery: profileRow.overallMastery,
          summary: profileRow.summary,
          concepts: JSON.parse(profileRow.conceptsJson),
        }
      : null

    let target
    try {
      target = await resolveUserAiTarget(db, user.id, ai)
    } catch (err) {
      if (!aiRunner) {
        return c.json({ error: err instanceof Error ? err.message : 'AI 未配置' }, 400)
      }
      target = { kind: 'openai_compatible' as const, model: 'mock', baseUrl: 'http://mock', apiKey: 'mock' }
    }

    const evaluation = await aiEvaluateAndReviseProfile({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiRunner,
      projectTitle: project.title,
      currentProfile,
      questionsWithAnswers: questions.map((q) => ({
        id: q.id,
        conceptName: q.conceptName,
        questionType: q.questionType,
        prompt: q.prompt,
        correctAnswer: q.correctAnswer,
        userAnswer: answerMap.get(q.id) ?? '',
        explanation: q.explanation,
      })),
    })

    const gradeMap = new Map(evaluation.grades.map((g) => [g.questionId, g]))
    const now = nowIso()

    for (const q of questions) {
      const userAnswer = answerMap.get(q.id) ?? ''
      const grade = gradeMap.get(q.id)
      await db
        .update(quizQuestions)
        .set({
          userAnswer,
          isCorrect: grade?.isCorrect ?? false,
          aiGradingNote: grade?.gradingNote ?? '',
        })
        .where(eq(quizQuestions.id, q.id))
    }

    await db
      .update(quizSessions)
      .set({
        status: 'completed',
        score: evaluation.score,
        aiFeedback: evaluation.deltaSummary,
        completedAt: now,
      })
      .where(eq(quizSessions.id, sessionId))

    let profileId: string
    let nextVersion: number

    if (!profileRow) {
      profileId = newId()
      nextVersion = 1
      await db.insert(memoryProfiles).values({
        id: profileId,
        projectId: project.id,
        userId: user.id,
        version: nextVersion,
        overallMastery: evaluation.newProfile.overallMastery,
        summary: evaluation.newProfile.summary,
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
          conceptsJson: JSON.stringify(evaluation.newProfile.concepts),
          updatedAt: now,
        })
        .where(eq(memoryProfiles.id, profileId))
    }

    await db.insert(memoryProfileRevisions).values({
      id: newId(),
      profileId,
      projectId: project.id,
      userId: user.id,
      version: nextVersion,
      quizSessionId: sessionId,
      deltaSummary: evaluation.deltaSummary,
      snapshotJson: JSON.stringify(evaluation.newProfile),
      createdAt: now,
    })

    return c.json({
      score: evaluation.score,
      deltaSummary: evaluation.deltaSummary,
      memoryProfile: {
        id: profileId,
        version: nextVersion,
        ...evaluation.newProfile,
      },
      questions: questions.map((q) => {
        const grade = gradeMap.get(q.id)
        return {
          id: q.id,
          conceptName: q.conceptName,
          questionType: q.questionType,
          prompt: q.prompt,
          options: JSON.parse(q.optionsJson),
          userAnswer: answerMap.get(q.id) ?? '',
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          isCorrect: grade?.isCorrect ?? false,
          aiGradingNote: grade?.gradingNote ?? '',
        }
      }),
    })
  })

  return routes
}
