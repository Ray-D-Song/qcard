import { and, desc, eq, inArray } from 'drizzle-orm'
import type { QCardDb } from '../adapters/types.js'
import { projects, questionChatMessages, quizQuestions, quizSessions } from '../db/schema.js'
import { parseJsonStringArray } from '../lib/json.js'

export interface QuestionChatHistoryItem {
  projectId: string
  projectTitle: string
  questionId: string
  sessionId: string
  sessionMode: string
  sessionCreatedAt: string
  messageCount: number
  lastMessageAt: string
  lastUserPreview: string
  lastAssistantPreview: string
  hasGenerating: boolean
  hasFailed: boolean
  question: {
    id: string
    orderIndex: number
    conceptName: string
    questionType: string
    prompt: string
    hint: string
    hintViewed: boolean
    options: string[]
    userAnswer: string | null
    userImages: string[]
    correctAnswer: string
    explanation: string
    isCorrect: boolean | null
    aiGradingNote: string | null
    chatMessageCount: number
  }
}

/**
 * Lists grouped question follow-up chat threads for a user, optionally scoped to one project.
 */
export async function listQuestionChatHistories(options: {
  db: QCardDb
  userId: string
  projectId?: string
}): Promise<QuestionChatHistoryItem[]> {
  const { db, userId, projectId } = options

  const msgRows = await db
    .select({
      projectId: questionChatMessages.projectId,
      questionId: questionChatMessages.questionId,
      sessionId: questionChatMessages.sessionId,
      role: questionChatMessages.role,
      status: questionChatMessages.status,
      content: questionChatMessages.content,
      imagesJson: questionChatMessages.imagesJson,
      errorMessage: questionChatMessages.errorMessage,
      createdAt: questionChatMessages.createdAt,
    })
    .from(questionChatMessages)
    .where(
      projectId
        ? and(eq(questionChatMessages.projectId, projectId), eq(questionChatMessages.userId, userId))
        : eq(questionChatMessages.userId, userId)
    )
    .orderBy(desc(questionChatMessages.createdAt))

  if (msgRows.length === 0) return []

  interface GroupedThread {
    projectId: string
    questionId: string
    sessionId: string
    messageCount: number
    lastMessageAt: string
    lastUserPreview: string
    lastAssistantPreview: string
    hasGenerating: boolean
    hasFailed: boolean
  }

  const grouped = new Map<string, GroupedThread>()
  for (const row of msgRows) {
    let entry = grouped.get(row.questionId)
    if (!entry) {
      entry = {
        projectId: row.projectId,
        questionId: row.questionId,
        sessionId: row.sessionId,
        messageCount: 0,
        lastMessageAt: row.createdAt,
        lastUserPreview: '',
        lastAssistantPreview: '',
        hasGenerating: false,
        hasFailed: false,
      }
      grouped.set(row.questionId, entry)
    }
    entry.messageCount += 1
    if (row.status === 'generating') entry.hasGenerating = true
    if (row.status === 'failed') entry.hasFailed = true

    if (row.role === 'user' && !entry.lastUserPreview) {
      const imgs = parseJsonStringArray(row.imagesJson)
      const trimmed = row.content.trim().replace(/\s+/g, ' ')
      entry.lastUserPreview = trimmed
        ? trimmed.slice(0, 140)
        : imgs.length > 0
          ? `[图片追问 · ${imgs.length} 张]`
          : ''
    } else if (row.role === 'assistant' && !entry.lastAssistantPreview) {
      if (row.status === 'completed' && row.content.trim()) {
        entry.lastAssistantPreview = row.content.trim().replace(/\s+/g, ' ').slice(0, 160)
      } else if (row.status === 'generating') {
        entry.lastAssistantPreview = 'AI 助教正在后台思考中...'
      } else if (row.status === 'failed') {
        entry.lastAssistantPreview = row.errorMessage || '回复生成失败'
      }
    }
  }

  const questionIds = Array.from(grouped.keys())
  const sessionIds = Array.from(new Set(Array.from(grouped.values()).map((g) => g.sessionId)))
  const projectIds = Array.from(new Set(Array.from(grouped.values()).map((g) => g.projectId)))

  const [questionRows, sessionRows, projectRows] = await Promise.all([
    db
      .select()
      .from(quizQuestions)
      .where(and(eq(quizQuestions.userId, userId), inArray(quizQuestions.id, questionIds))),
    db
      .select({
        id: quizSessions.id,
        mode: quizSessions.mode,
        createdAt: quizSessions.createdAt,
      })
      .from(quizSessions)
      .where(and(eq(quizSessions.userId, userId), inArray(quizSessions.id, sessionIds))),
    db
      .select({ id: projects.id, title: projects.title })
      .from(projects)
      .where(and(eq(projects.userId, userId), inArray(projects.id, projectIds))),
  ])

  const questionMap = new Map(questionRows.map((q) => [q.id, q]))
  const sessionMap = new Map(sessionRows.map((s) => [s.id, s]))
  const projectMap = new Map(projectRows.map((p) => [p.id, p.title]))

  return Array.from(grouped.values())
    .map((g): QuestionChatHistoryItem | null => {
      const q = questionMap.get(g.questionId)
      if (!q) return null
      const s = sessionMap.get(g.sessionId)
      return {
        projectId: g.projectId,
        projectTitle: projectMap.get(g.projectId) ?? '学习项目',
        questionId: g.questionId,
        sessionId: g.sessionId,
        sessionMode: s?.mode ?? 'practice',
        sessionCreatedAt: s?.createdAt ?? g.lastMessageAt,
        messageCount: g.messageCount,
        lastMessageAt: g.lastMessageAt,
        lastUserPreview: g.lastUserPreview,
        lastAssistantPreview: g.lastAssistantPreview,
        hasGenerating: g.hasGenerating,
        hasFailed: g.hasFailed,
        question: {
          id: q.id,
          orderIndex: q.orderIndex,
          conceptName: q.conceptName,
          questionType: q.questionType,
          prompt: q.prompt,
          hint: q.hint,
          hintViewed: Boolean(q.hintViewed),
          options: parseJsonStringArray(q.optionsJson),
          userAnswer: q.userAnswer,
          userImages: parseJsonStringArray(q.userImagesJson),
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          isCorrect: q.isCorrect,
          aiGradingNote: q.aiGradingNote,
          chatMessageCount: g.messageCount,
        },
      }
    })
    .filter((item): item is QuestionChatHistoryItem => item !== null)
}
