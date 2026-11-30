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
  type AiCompletionRunner,
  aiEvaluateAndReviseProfile,
  aiGenerateQuiz,
  resolveUserAiTarget,
  selectContextWithMeta,
} from '../services/ai.js'

function createInitialLogs(mode: QuizMode, questionCount: number): AgentStepLog[] {
  const ts = nowIso()
  const modeName =
    mode === 'diagnostic' ? '摸底诊断' : mode === 'weak_focus' ? '薄弱点强化' : '综合巩固'
  return [
    {
      step: 'analyzing_profile',
      title: '分析记忆档案与出题策略',
      status: 'running',
      detail: `确定出题模式：${modeName}（目标 ${questionCount} 题）`,
      updatedAt: ts,
    },
    {
      step: 'selecting_context',
      title: '检索知识库相关章节',
      status: 'pending',
      detail: '等待检索资料分块...',
      updatedAt: ts,
    },
    {
      step: 'drafting_questions',
      title: 'AI Agent 构思并生成题目',
      status: 'pending',
      detail: '等待调用模型命题...',
      updatedAt: ts,
    },
    {
      step: 'saving_questions',
      title: '校验题目结构并入库',
      status: 'pending',
      detail: '等待题目生成完毕...',
      updatedAt: ts,
    },
  ]
}

async function saveGenerationLogs(db: QCardDb, sessionId: string, logs: AgentStepLog[]) {
  await db
    .update(quizSessions)
    .set({ generationLogJson: JSON.stringify(logs) })
    .where(eq(quizSessions.id, sessionId))
}

function updateLogStep(
  logs: AgentStepLog[],
  step: string,
  patch: Partial<AgentStepLog>
): AgentStepLog[] {
  const ts = nowIso()
  return logs.map((item) => (item.step === step ? { ...item, ...patch, updatedAt: ts } : item))
}

const STALE_GENERATING_MS = 50_000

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

  const timeoutMsg =
    '后台出题超时（超过 Cloudflare Workers 单次后台执行限制）。建议减少单次题量，或切换为响应更快的 @cf/meta/llama-3.3-70b-instruct-fp8-fast 后重试。'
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

    const sessionId = newId()
    const now = nowIso()
    let logs = createInitialLogs(effectiveMode, body.questionCount)

    await db.insert(quizSessions).values({
      id: sessionId,
      projectId,
      userId: user.id,
      mode: effectiveMode,
      status: 'generating',
      questionCount: body.questionCount,
      generationLogJson: JSON.stringify(logs),
      createdAt: now,
    })

    const runAgentJob = async () => {
      try {
        // Step 1: Analyze memory profile & select focus keywords
        const weakConcepts =
          currentProfile?.concepts
            .filter((item) => item.status === 'weak' || item.status === 'unassessed' || item.status === 'learning')
            .sort((a, b) => a.mastery - b.mastery) ?? []

        const priorityKeywords = [
          ...(body.focusTopic ? [body.focusTopic] : []),
          ...weakConcepts.slice(0, 5).map((item) => item.name),
        ]

        logs = updateLogStep(logs, 'analyzing_profile', {
          status: 'done',
          detail: currentProfile
            ? `已读取记忆档案 v${profileRow!.version}（综合掌握度 ${Math.round(currentProfile.overallMastery)}%）`
            : '无历史记忆档案，启用冷启动摸底诊断策略',
          items: priorityKeywords.length > 0 ? priorityKeywords.map((k) => `关注点：${k}`) : undefined,
        })
        logs = updateLogStep(logs, 'selecting_context', {
          status: 'running',
          detail: `正在从 ${chunks.length} 个知识分块中匹配核心段落...`,
        })
        await saveGenerationLogs(db, sessionId, logs)

        // Step 2: Select knowledge chunks & report headings
        const ctxMeta = selectContextWithMeta(chunks, priorityKeywords)
        logs = updateLogStep(logs, 'selecting_context', {
          status: 'done',
          detail: `已选取 ${ctxMeta.chunkCount} 个核心分块（共 ${ctxMeta.totalChars.toLocaleString()} 字）`,
          items: ctxMeta.headings.slice(0, 8),
        })
        logs = updateLogStep(logs, 'drafting_questions', {
          status: 'running',
          detail: `正在调用模型 ${target.model} 生成 ${body.questionCount} 道题目...`,
        })
        await saveGenerationLogs(db, sessionId, logs)

        // Step 3: Call AI model (streaming concept detection when supported)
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
          precomputedContext: ctxMeta.context,
          onProgress: async (info) => {
            const conceptItems = info.detectedConcepts.map((name, i) => `第 ${i + 1} 题 · ${name}`)
            logs = updateLogStep(logs, 'drafting_questions', {
              status: 'running',
              detail:
                conceptItems.length > 0
                  ? `模型 ${target.model} 已构思 ${conceptItems.length}/${body.questionCount} 题（已接收 ${info.receivedChars} 字符）...`
                  : `模型 ${target.model} 正在输出题目（已接收 ${info.receivedChars} 字符）...`,
              items: conceptItems.length > 0 ? conceptItems : undefined,
            })
            await saveGenerationLogs(db, sessionId, logs)
          },
        })

        logs = updateLogStep(logs, 'drafting_questions', {
          status: 'done',
          detail: `模型 ${target.model} 已生成 ${generated.questions.length} 道题目`,
          items: generated.questions.map((q, i) => `第 ${i + 1} 题 · ${q.conceptName}`),
        })
        logs = updateLogStep(logs, 'saving_questions', {
          status: 'running',
          detail: '正在校验选项并写入测验题库...',
        })
        await saveGenerationLogs(db, sessionId, logs)

        // Step 4: Save questions & flip session status to in_progress
        for (let i = 0; i < generated.questions.length; i++) {
          const q = generated.questions[i]!
          await db.insert(quizQuestions).values({
            id: newId(),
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
        }

        logs = updateLogStep(logs, 'saving_questions', {
          status: 'done',
          detail: `共 ${generated.questions.length} 道题目已就绪，可以开始作答`,
        })

        await db
          .update(quizSessions)
          .set({
            status: 'in_progress',
            questionCount: generated.questions.length,
            generationLogJson: JSON.stringify(logs),
          })
          .where(eq(quizSessions.id, sessionId))
      } catch (err) {
        const message = err instanceof Error ? err.message : '出题任务执行失败'
        logs = logs.map((step) =>
          step.status === 'running'
            ? { ...step, status: 'error' as const, detail: message, updatedAt: nowIso() }
            : step
        )
        await db
          .update(quizSessions)
          .set({
            status: 'failed',
            aiFeedback: message,
            generationLogJson: JSON.stringify(logs),
          })
          .where(eq(quizSessions.id, sessionId))
      }
    }

    const jobPromise = runAgentJob()
    if (deps.waitUntil) {
      deps.waitUntil(jobPromise)
    } else {
      void jobPromise
    }

    return c.json(
      {
        session: {
          id: sessionId,
          projectId,
          mode: effectiveMode,
          status: 'generating' as const,
          questionCount: body.questionCount,
          generationLogs: logs,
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
