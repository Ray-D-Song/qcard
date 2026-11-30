import type { D1Database, R2Bucket } from '@cloudflare/workers-types'
import { drizzle } from 'drizzle-orm/d1'
import initSqlJs, { type SqlJsStatic } from 'sql.js'
import sqlWasmModule from 'sql.js/dist/sql-wasm.wasm'
import * as schema from '../db/schema.js'
import type { CloudflareAiBinding, QCardDb, RuntimeContextDeps, StorageAdapter } from './types.js'

export interface WorkerBindings {
  DB: D1Database
  BUCKET: R2Bucket
  AI?: CloudflareAiBinding
  ASSETS?: { fetch(request: Request): Promise<Response> }
  JWT_SECRET?: string
  AI_BASE_URL?: string
  AI_API_KEY?: string
  AI_MODEL?: string
  CF_ACCOUNT_ID?: string
  CF_API_TOKEN?: string
}

export class R2StorageAdapter implements StorageAdapter {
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

let cachedWorkerSqlJs: Promise<SqlJsStatic> | null = null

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

export function createCloudflareDeps(env: WorkerBindings, requestUrl: string): RuntimeContextDeps {
  const db = drizzle(env.DB, { schema }) as unknown as QCardDb
  const storage = new R2StorageAdapter(env.BUCKET)
  const isHttps = requestUrl.startsWith('https://')

  return {
    runtime: 'cloudflare',
    db,
    storage,
    jwtSecret: env.JWT_SECRET ?? 'qcard-worker-fallback-secret-set-jwt-secret',
    ai: {
      aiBaseUrl: env.AI_BASE_URL,
      aiApiKey: env.AI_API_KEY,
      aiModel: env.AI_MODEL,
      cfAiBinding: env.AI,
      cfAccountId: env.CF_ACCOUNT_ID,
      cfApiToken: env.CF_API_TOKEN,
    },
    getSqlJs: getWorkerSqlJs,
    isSecureCookie: isHttps,
  }
}
