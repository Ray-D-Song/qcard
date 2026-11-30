import { zValidator } from '@hono/zod-validator'
import {
  CreateQuizInputSchema,
  type MemoryProfileData,
  type QuizMode,
  SubmitQuizInputSchema,
} from '@qcard/shared'
import { and, asc, desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppVariables } from '../adapters/types.js'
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
  type AiCompletionRunner,
  aiEvaluateAndReviseProfile,
  aiGenerateQuiz,
  resolveUserAiTarget,
} from '../services/ai.js'

export function createQuizRoutes(aiRunner?: AiCompletionRunner) {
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

    return c.json({ quizzes: sessions })
  })

  routes.post('/projects/:projectId/quizzes', zValidator('json', CreateQuizInputSchema), async (c) => {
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
      .select({ heading: documentChunks.heading, content: documentChunks.content })
      .from(documentChunks)
      .where(and(eq(documentChunks.projectId, projectId), eq(documentChunks.userId, user.id)))
      .orderBy(asc(documentChunks.chunkIndex))

    if (chunks.length === 0) {
      return c.json({ error: '请先上传学习资料，再开始生成题目' }, 400)
    }

    const [profileRow] = await db
      .select()
      .from(memoryProfiles)
      .where(and(eq(memoryProfiles.projectId, projectId), eq(memoryProfiles.userId, user.id)))
      .limit(1)

    const currentProfile: MemoryProfileData | null = profileRow
      ? {
          overallMastery: profileRow.overallMastery,
          summary: profileRow.summary,
          concepts: JSON.parse(profileRow.conceptsJson),
        }
      : null

    // Force diagnostic mode on cold start when there is no memory profile yet
    const effectiveMode: QuizMode = !currentProfile ? 'diagnostic' : (body.mode ?? 'practice')

    let target
    try {
      target = await resolveUserAiTarget(db, user.id, ai)
    } catch (err) {
      if (!aiRunner) {
        return c.json({ error: err instanceof Error ? err.message : 'AI 未配置' }, 400)
      }
      target = { kind: 'openai_compatible' as const, model: 'mock', baseUrl: 'http://mock', apiKey: 'mock' }
    }

    const generated = await aiGenerateQuiz({
      target,
      cfAiBinding: ai.cfAiBinding,
      runner: aiRunner,
      projectTitle: project.title,
      mode: effectiveMode,
      questionCount: body.questionCount,
      focusTopic: body.focusTopic,
      chunks,
      currentProfile,
    })

    const sessionId = newId()
    const now = nowIso()

    await db.insert(quizSessions).values({
      id: sessionId,
      projectId,
      userId: user.id,
      mode: effectiveMode,
      status: 'in_progress',
      questionCount: generated.questions.length,
      createdAt: now,
    })

    const savedQuestions = []
    for (let i = 0; i < generated.questions.length; i++) {
      const q = generated.questions[i]!
      const qId = newId()
      await db.insert(quizQuestions).values({
        id: qId,
        sessionId,
        projectId,
        userId: user.id,
        orderIndex: i,
        conceptName: q.conceptName,
        questionType: q.questionType,
        prompt: q.prompt,
        optionsJson: JSON.stringify(q.options),
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
      })
      savedQuestions.push({
        id: qId,
        orderIndex: i,
        conceptName: q.conceptName,
        questionType: q.questionType,
        prompt: q.prompt,
        options: q.options,
      })
    }

    return c.json(
      {
        session: {
          id: sessionId,
          projectId,
          mode: effectiveMode,
          status: 'in_progress',
          questionCount: savedQuestions.length,
          createdAt: now,
        },
        questions: savedQuestions,
      },
      201
    )
  })

  routes.get('/quizzes/:sessionId', async (c) => {
    const { db } = c.get('deps')
    const user = c.get('user')
    const sessionId = c.req.param('sessionId')

    const [session] = await db
      .select()
      .from(quizSessions)
      .where(and(eq(quizSessions.id, sessionId), eq(quizSessions.userId, user.id)))
      .limit(1)

    if (!session) return c.json({ error: '测验不存在' }, 404)

    const questions = await db
      .select()
      .from(quizQuestions)
      .where(and(eq(quizQuestions.sessionId, sessionId), eq(quizQuestions.userId, user.id)))
      .orderBy(asc(quizQuestions.orderIndex))

    const isDone = session.status === 'completed'

    return c.json({
      session,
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
