import type { D1Database, R2Bucket, Workflow } from '@cloudflare/workers-types'
import { drizzle } from 'drizzle-orm/d1'
import initSqlJs, { type SqlJsStatic } from 'sql.js'
import sqlWasmModule from 'sql.js/dist/sql-wasm.wasm'
import { SCHEMA_STATEMENTS } from '../db/migrate.js'
import * as schema from '../db/schema.js'
import { executeChatAgentJob } from '../workflows/chat-workflow.js'
import {
  executeCardGenAgentJob,
  executeGradeAgentJob,
  executeQuizAgentJob,
} from '../workflows/quiz-workflow.js'
import type {
  CardGenJobParams,
  ChatJobParams,
  CloudflareAiBinding,
  GradeJobParams,
  QCardDb,
  QuizJobParams,
  RuntimeContextDeps,
  StorageAdapter,
} from './types.js'

export interface WorkerBindings {
  DB: D1Database
  BUCKET?: R2Bucket
  AI?: CloudflareAiBinding
  QUIZ_WORKFLOW?: Workflow<QuizJobParams>
  QUIZ_GRADE_WORKFLOW?: Workflow<GradeJobParams>
  CHAT_WORKFLOW?: Workflow<ChatJobParams>
  CARD_GEN_WORKFLOW?: Workflow<CardGenJobParams>
  ASSETS?: { fetch(request: Request): Promise<Response> }
  JWT_SECRET?: string
  AI_BASE_URL?: string
  AI_API_KEY?: string
  AI_MODEL?: string
  AI_AUX_MODEL?: string
  AI_SUPPORTS_VISION?: string
  CF_ACCOUNT_ID?: string
  CF_API_TOKEN?: string
}

export class R2StorageAdapter implements StorageAdapter {
  readonly isPersistent = true
  constructor(private readonly bucket: R2Bucket) {}

  async put(key: string, data: ArrayBuffer | Uint8Array, contentType?: string): Promise<void> {
    const body = data instanceof Uint8Array ? data : new Uint8Array(data)
    await this.bucket.put(key, body, contentType ? { httpMetadata: { contentType } } : undefined)
  }

  async get(key: string): Promise<Uint8Array | null> {
    const obj = await this.bucket.get(key)
    if (!obj) return null
    const buf = await obj.arrayBuffer()
    return new Uint8Array(buf)
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key)
  }
}

export class NoopStorageAdapter implements StorageAdapter {
  readonly isPersistent = false
  async put(): Promise<void> {}
  async get(): Promise<Uint8Array | null> {
    return null
  }
  async delete(): Promise<void> {}
}

let cachedWorkerSqlJs: Promise<SqlJsStatic> | null = null
let cachedSchemaInit: Promise<void> | null = null
let cachedJwtSecret: string | null = null

async function ensureD1Ready(d1: D1Database, envJwtSecret?: string): Promise<string> {
  if (!cachedSchemaInit) {
    cachedSchemaInit = (async () => {
      const { results } = await d1
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users', 'project_assets', 'question_chat_messages', 'card_generation_jobs', 'card_chat_messages', 'chat_threads', 'chat_messages', 'chat_assets')"
        )
        .all<{ name: string }>()
      if ((results?.length ?? 0) < 8) {
        await d1.batch(SCHEMA_STATEMENTS.map((stmt) => d1.prepare(stmt)))
      }
      const cols = await d1.prepare('PRAGMA table_info(quiz_sessions)').all<{ name: string }>()
      if (!cols.results?.some((c) => c.name === 'generation_log_json')) {
        await d1
          .prepare("ALTER TABLE quiz_sessions ADD COLUMN generation_log_json TEXT NOT NULL DEFAULT '[]'")
          .run()
      }
      const qCols = await d1.prepare('PRAGMA table_info(quiz_questions)').all<{ name: string }>()
      if (!qCols.results?.some((c) => c.name === 'hint')) {
        await d1.prepare("ALTER TABLE quiz_questions ADD COLUMN hint TEXT NOT NULL DEFAULT ''").run()
      }
      if (!qCols.results?.some((c) => c.name === 'hint_viewed')) {
        await d1.prepare('ALTER TABLE quiz_questions ADD COLUMN hint_viewed INTEGER NOT NULL DEFAULT 0').run()
      }
      if (!qCols.results?.some((c) => c.name === 'user_images_json')) {
        await d1.prepare("ALTER TABLE quiz_questions ADD COLUMN user_images_json TEXT NOT NULL DEFAULT '[]'").run()
      }
      if (!qCols.results?.some((c) => c.name === 'source_chunk_ids_json')) {
        await d1.prepare("ALTER TABLE quiz_questions ADD COLUMN source_chunk_ids_json TEXT NOT NULL DEFAULT '[]'").run()
      }
      const mpCols = await d1.prepare('PRAGMA table_info(memory_profiles)').all<{ name: string }>()
      if (!mpCols.results?.some((c) => c.name === 'diagnostic_coverage')) {
        await d1.prepare('ALTER TABLE memory_profiles ADD COLUMN diagnostic_coverage REAL NOT NULL DEFAULT 0').run()
      }
      if (!mpCols.results?.some((c) => c.name === 'coverage_note')) {
        await d1.prepare("ALTER TABLE memory_profiles ADD COLUMN coverage_note TEXT NOT NULL DEFAULT ''").run()
      }
      if (!mpCols.results?.some((c) => c.name === 'covered_chunk_ids_json')) {
        await d1.prepare("ALTER TABLE memory_profiles ADD COLUMN covered_chunk_ids_json TEXT NOT NULL DEFAULT '[]'").run()
      }
      if (!mpCols.results?.some((c) => c.name === 'coverage_signature')) {
        await d1.prepare("ALTER TABLE memory_profiles ADD COLUMN coverage_signature TEXT NOT NULL DEFAULT ''").run()
      }
      const rlCols = await d1.prepare('PRAGMA table_info(review_logs)').all<{ name: string }>()
      if (!rlCols.results?.some((c) => c.name === 'review_mode')) {
        await d1.prepare("ALTER TABLE review_logs ADD COLUMN review_mode TEXT NOT NULL DEFAULT 'recite'").run()
      }
      if (!rlCols.results?.some((c) => c.name === 'user_answer')) {
        await d1.prepare("ALTER TABLE review_logs ADD COLUMN user_answer TEXT NOT NULL DEFAULT ''").run()
      }
      if (!rlCols.results?.some((c) => c.name === 'ai_accuracy_score')) {
        await d1.prepare('ALTER TABLE review_logs ADD COLUMN ai_accuracy_score INTEGER').run()
      }
      if (!rlCols.results?.some((c) => c.name === 'ai_feedback')) {
        await d1.prepare("ALTER TABLE review_logs ADD COLUMN ai_feedback TEXT NOT NULL DEFAULT ''").run()
      }
    })().catch((err) => {
      cachedSchemaInit = null
      throw err
    })
  }
  await cachedSchemaInit

  if (envJwtSecret) {
    return envJwtSecret
  }
  if (cachedJwtSecret) {
    return cachedJwtSecret
  }

  const existing = await d1
    .prepare("SELECT value FROM system_settings WHERE key = 'jwt_secret'")
    .first<{ value: string }>()
  if (existing?.value) {
    cachedJwtSecret = existing.value
    return existing.value
  }

  const generated = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
  const now = new Date().toISOString()

  await d1
    .prepare("INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES ('jwt_secret', ?, ?)")
    .bind(generated, now)
    .run()

  const resolved = await d1
    .prepare("SELECT value FROM system_settings WHERE key = 'jwt_secret'")
    .first<{ value: string }>()
  cachedJwtSecret = resolved?.value ?? generated
  return cachedJwtSecret
}

function getWorkerSqlJs(): Promise<SqlJsStatic> {
  if (!cachedWorkerSqlJs) {
    cachedWorkerSqlJs = initSqlJs({
      instantiateWasm: (imports, successCallback) => {
        WebAssembly.instantiate(sqlWasmModule as unknown as WebAssembly.Module, imports).then((instance) => {
          successCallback(instance)
        })
        return {}
      },
    })
  }
  return cachedWorkerSqlJs
}

export async function createCloudflareDeps(
  env: WorkerBindings,
  requestUrl: string,
  waitUntil?: (promise: Promise<unknown>) => void
): Promise<RuntimeContextDeps> {
  const jwtSecret = await ensureD1Ready(env.DB, env.JWT_SECRET)
  const db = drizzle(env.DB, { schema }) as unknown as QCardDb
  const storage = env.BUCKET ? new R2StorageAdapter(env.BUCKET) : new NoopStorageAdapter()
  const isHttps = requestUrl.startsWith('https://')

  const aiConfig = {
    aiBaseUrl: env.AI_BASE_URL,
    aiApiKey: env.AI_API_KEY,
    aiModel: env.AI_MODEL,
    aiAuxModel: env.AI_AUX_MODEL,
    aiSupportsVision: env.AI_SUPPORTS_VISION === 'true',
    cfAiBinding: env.AI,
    cfAccountId: env.CF_ACCOUNT_ID,
    cfApiToken: env.CF_API_TOKEN,
  }

  return {
    runtime: 'cloudflare',
    db,
    storage,
    jwtSecret,
    ai: aiConfig,
    getSqlJs: getWorkerSqlJs,
    isSecureCookie: isHttps,
    waitUntil,
    dispatchQuizJob: async (params) => {
      if (env.QUIZ_WORKFLOW) {
        await env.QUIZ_WORKFLOW.create({ id: params.sessionId, params })
        return
      }
      const p = executeQuizAgentJob({ db, ai: aiConfig }, params)
      if (waitUntil) waitUntil(p)
      else void p
    },
    dispatchGradeJob: async (params) => {
      if (env.QUIZ_GRADE_WORKFLOW) {
        await env.QUIZ_GRADE_WORKFLOW.create({
          id: `${params.sessionId}-g-${Date.now()}`,
          params,
        })
        return
      }
      const p = executeGradeAgentJob({ db, ai: aiConfig, storage }, params)
      if (waitUntil) waitUntil(p)
      else void p
    },
    dispatchChatJob: async (params) => {
      if (env.CHAT_WORKFLOW) {
        await env.CHAT_WORKFLOW.create({
          id: `${params.assistantMessageId}-${Date.now()}`,
          params,
        })
        return
      }
      const p = executeChatAgentJob({ db, ai: aiConfig, storage }, params)
      if (waitUntil) waitUntil(p)
      else void p
    },
    dispatchCardGenJob: async (params) => {
      if (env.CARD_GEN_WORKFLOW) {
        await env.CARD_GEN_WORKFLOW.create({
          id: params.jobId,
          params,
        })
        return
      }
      const p = executeCardGenAgentJob({ db, ai: aiConfig }, params)
      if (waitUntil) waitUntil(p)
      else void p
    },
  }
}
