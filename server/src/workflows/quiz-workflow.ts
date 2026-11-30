import type { AgentStepLog, MemoryProfileData, QuizMode } from '@qcard/shared'
import { and, asc, eq } from 'drizzle-orm'
import type { QuizJobParams, RuntimeContextDeps } from '../adapters/types.js'
import {
  documentChunks,
  documents,
  memoryProfiles,
  projects,
  quizQuestions,
  quizSessions,
} from '../db/schema.js'
import { newId, nowIso } from '../lib/crypto.js'
import {
  type AgentStepExecutor,
  type AiToolRunner,
  resolveUserAiTarget,
  runQuizAgent,
} from '../services/ai.js'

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

    const chunkRows = await db
      .select({
        chunkIndex: documentChunks.chunkIndex,
        heading: documentChunks.heading,
        content: documentChunks.content,
        filename: documents.filename,
      })
      .from(documentChunks)
      .leftJoin(documents, eq(documentChunks.documentId, documents.id))
      .where(and(eq(documentChunks.projectId, params.projectId), eq(documentChunks.userId, params.userId)))
      .orderBy(asc(documents.createdAt), asc(documentChunks.chunkIndex))

    if (chunkRows.length === 0) {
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
          concepts: JSON.parse(profileRow.conceptsJson),
        }
      : null

    let target
    try {
      target = await resolveUserAiTarget(db, params.userId, ai)
    } catch (err) {
      if (!aiToolRunner) throw err
      target = { kind: 'openai_compatible' as const, model: 'mock', baseUrl: 'http://mock', apiKey: 'mock' }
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
      chunks: chunkRows.map((c, idx) => ({
        chunkIndex: idx,
        heading: c.heading,
        content: c.content,
        filename: c.filename ?? undefined,
      })),
      currentProfile,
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
