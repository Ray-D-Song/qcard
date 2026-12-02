import { mkdirSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import initSqlJs, { type SqlJsStatic } from 'sql.js'
import * as schema from '../db/schema.js'
import { ensureSqliteSchema } from '../db/migrate.js'
import { executeChatAgentJob } from '../workflows/chat-workflow.js'
import {
  executeCardGenAgentJob,
  executeGradeAgentJob,
  executeQuizAgentJob,
} from '../workflows/quiz-workflow.js'
import type { QCardDb, RuntimeContextDeps, StorageAdapter } from './types.js'

const require = createRequire(import.meta.url)

export class FsStorageAdapter implements StorageAdapter {
  readonly isPersistent = true
  constructor(private readonly rootDir: string) {}

  private resolvePath(key: string): string {
    const safeKey = key.replace(/\.\./g, '_').replace(/^\/+/, '')
    return resolve(this.rootDir, safeKey)
  }

  async put(key: string, data: ArrayBuffer | Uint8Array): Promise<void> {
    const fullPath = this.resolvePath(key)
    await mkdir(dirname(fullPath), { recursive: true })
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
    await writeFile(fullPath, bytes)
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const buf = await readFile(this.resolvePath(key))
      return new Uint8Array(buf)
    } catch {
      return null
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.resolvePath(key))
    } catch {
      // Ignore missing files
    }
  }
}

export class MemoryStorageAdapter implements StorageAdapter {
  readonly isPersistent = true
  private readonly store = new Map<string, Uint8Array>()

  async put(key: string, data: ArrayBuffer | Uint8Array): Promise<void> {
    this.store.set(key, data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data))
  }

  async get(key: string): Promise<Uint8Array | null> {
    return this.store.get(key) ?? null
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key)
  }
}

let cachedSqlJs: Promise<SqlJsStatic> | null = null

export function getNodeSqlJs(): Promise<SqlJsStatic> {
  if (!cachedSqlJs) {
    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm')
    cachedSqlJs = initSqlJs({
      locateFile: () => wasmPath,
    })
  }
  return cachedSqlJs
}

function normalizeSqlParams(params: unknown[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null
    if (typeof p === 'boolean') return p ? 1 : 0
    return p as SQLInputValue
  })
}

export function createNodeDeps(options?: {
  dbPath?: string
  uploadsDir?: string
  jwtSecret?: string
  inMemory?: boolean
}): RuntimeContextDeps {
  const dataDir = resolve(process.cwd(), 'data')
  const dbPath = options?.inMemory
    ? ':memory:'
    : (options?.dbPath ?? process.env.DATABASE_PATH ?? join(dataDir, 'qcard.db'))

  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true })
  }

  const sqlite = new DatabaseSync(dbPath)
  sqlite.exec('PRAGMA journal_mode = WAL;')
  ensureSqliteSchema(sqlite)

  const db = drizzle(
    async (sqlStr, params, method) => {
      const stmt = sqlite.prepare(sqlStr)
      const bound = normalizeSqlParams(params)
      if (method === 'run') {
        stmt.run(...bound)
        return { rows: [] }
      }
      stmt.setReturnArrays(true)
      if (method === 'get') {
        const row = stmt.get(...bound) as unknown as unknown[] | undefined
        return { rows: row as unknown[] }
      }
      const rows = stmt.all(...bound) as unknown as unknown[][]
      return { rows }
    },
    { schema }
  ) as unknown as QCardDb

  const storage = options?.inMemory
    ? new MemoryStorageAdapter()
    : new FsStorageAdapter(options?.uploadsDir ?? process.env.UPLOADS_DIR ?? join(dataDir, 'uploads'))

  const aiConfig = {
    aiBaseUrl: process.env.AI_BASE_URL,
    aiApiKey: process.env.AI_API_KEY,
    aiModel: process.env.AI_MODEL,
    aiAuxModel: process.env.AI_AUX_MODEL,
    aiSupportsVision: process.env.AI_SUPPORTS_VISION === 'true',
    cfAccountId: process.env.CF_ACCOUNT_ID,
    cfApiToken: process.env.CF_API_TOKEN,
  }

  return {
    runtime: 'node',
    db,
    storage,
    jwtSecret: options?.jwtSecret ?? process.env.JWT_SECRET ?? 'qcard-dev-secret-change-me-in-production',
    ai: aiConfig,
    getSqlJs: getNodeSqlJs,
    isSecureCookie: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false',
    waitUntil: (promise) => {
      promise.catch((err) => {
        console.error('[QCard Background Task Error]', err)
      })
    },
    dispatchQuizJob: async (params) => {
      executeQuizAgentJob({ db, ai: aiConfig }, params).catch((err) => {
        console.error('[QCard Node Quiz Job Error]', err)
      })
    },
    dispatchGradeJob: async (params) => {
      executeGradeAgentJob({ db, ai: aiConfig, storage }, params).catch((err) => {
        console.error('[QCard Node Grade Job Error]', err)
      })
    },
    dispatchChatJob: async (params) => {
      executeChatAgentJob({ db, ai: aiConfig, storage }, params).catch((err) => {
        console.error('[QCard Node Chat Job Error]', err)
      })
    },
    dispatchCardGenJob: async (params) => {
      executeCardGenAgentJob({ db, ai: aiConfig }, params).catch((err) => {
        console.error('[QCard Node CardGen Job Error]', err)
      })
    },
  }
}
