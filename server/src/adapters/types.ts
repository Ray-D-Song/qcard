import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core'
import type { SqlJsStatic } from 'sql.js'
import type * as schema from '../db/schema.js'

export type QCardDb = BaseSQLiteDatabase<'sync' | 'async', unknown, typeof schema>

export interface StorageAdapter {
  readonly isPersistent?: boolean
  put(key: string, data: ArrayBuffer | Uint8Array, contentType?: string): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
}

export interface CloudflareAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>
  models?(params?: { search?: string; per_page?: number }): Promise<
    Array<{
      id?: string
      name?: string
      description?: string
      task?: { id?: string; name?: string; description?: string }
      tags?: string[]
      properties?: Array<{ property_id?: string; value?: string }>
    }>
  >
  toMarkdown(
    files: Array<{ name: string; blob: Blob }>
  ): Promise<Array<{ name: string; mimeType: string; format: string; tokens: number; data: string }>>
}

export interface SystemAiConfig {
  aiBaseUrl?: string
  aiApiKey?: string
  aiModel?: string
  aiAuxModel?: string
  aiSupportsVision?: boolean
  cfAiBinding?: CloudflareAiBinding
  cfAccountId?: string
  cfApiToken?: string
}

export interface QuizJobParams {
  sessionId: string
  projectId: string
  userId: string
  mode: 'diagnostic' | 'practice' | 'weak_focus'
  questionCount?: number
  focusTopic?: string
}

export interface GradeJobParams {
  sessionId: string
  projectId: string
  userId: string
}

export interface ChatJobParams {
  targetType?: 'question' | 'card' | 'global'
  assistantMessageId: string
  questionId?: string
  cardId?: string
  threadId?: string
  userId: string
}

export interface CardGenJobParams {
  jobId: string
  projectId: string
  userId: string
  count?: number
  preferWeak: boolean
  cardTypes: Array<'basic' | 'cloze'>
}

export interface RuntimeContextDeps {
  runtime: 'node' | 'cloudflare'
  db: QCardDb
  storage: StorageAdapter
  jwtSecret: string
  ai: SystemAiConfig
  getSqlJs: () => Promise<SqlJsStatic>
  isSecureCookie: boolean
  waitUntil?: (promise: Promise<unknown>) => void
  dispatchQuizJob?: (params: QuizJobParams) => Promise<void>
  dispatchGradeJob?: (params: GradeJobParams) => Promise<void>
  dispatchChatJob?: (params: ChatJobParams) => Promise<void>
  dispatchCardGenJob?: (params: CardGenJobParams) => Promise<void>
}

export type AppVariables = {
  deps: RuntimeContextDeps
  user: {
    id: string
    email: string
    name: string
    role: 'admin' | 'user'
  }
}
