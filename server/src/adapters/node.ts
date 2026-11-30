import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import initSqlJs, { type SqlJsStatic } from 'sql.js'
import * as schema from '../db/schema.js'
import { ensureSqliteSchema } from '../db/migrate.js'
import type { QCardDb, RuntimeContextDeps, StorageAdapter } from './types.js'

const require = createRequire(import.meta.url)

export class FsStorageAdapter implements StorageAdapter {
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

export function createNodeDeps(options?: {
  dbPath?: string
  uploadsDir?: string
  jwtSecret?: string
  inMemory?: boolean
}): RuntimeContextDeps {
  const dataDir = resolve(process.cwd(), 'data')
  const dbPath = options?.inMemory ? ':memory:' : (options?.dbPath ?? process.env.DATABASE_PATH ?? join(dataDir, 'qcard.db'))

  if (dbPath !== ':memory:') {
    // Ensure parent directory synchronously via better-sqlite3 after mkdir
    const fs = require('node:fs') as typeof import('node:fs')
    fs.mkdirSync(dirname(dbPath), { recursive: true })
  }

  const sqlite = new Database(dbPath)
  sqlite.pragma('journal_mode = WAL')
  ensureSqliteSchema(sqlite)
  const db = drizzle(sqlite, { schema }) as unknown as QCardDb

  const storage = options?.inMemory
    ? new MemoryStorageAdapter()
    : new FsStorageAdapter(options?.uploadsDir ?? process.env.UPLOADS_DIR ?? join(dataDir, 'uploads'))

  return {
    runtime: 'node',
    db,
    storage,
    jwtSecret: options?.jwtSecret ?? process.env.JWT_SECRET ?? 'qcard-dev-secret-change-me-in-production',
    ai: {
      aiBaseUrl: process.env.AI_BASE_URL,
      aiApiKey: process.env.AI_API_KEY,
      aiModel: process.env.AI_MODEL,
      cfAccountId: process.env.CF_ACCOUNT_ID,
      cfApiToken: process.env.CF_API_TOKEN,
    },
    getSqlJs: getNodeSqlJs,
    isSecureCookie: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false',
  }
}
