import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SERVER_DIR = resolve(import.meta.dirname, '..')
const WRANGLER_TOML = resolve(SERVER_DIR, 'wrangler.toml')
const DEPLOY_TOML = resolve(SERVER_DIR, '.wrangler.deploy.toml')
const DB_NAME = 'qcard-db'
const BUCKET_NAME = 'qcard-uploads'

function runWrangler(args) {
  const res = spawnSync('pnpm', ['exec', 'wrangler', ...args], {
    cwd: SERVER_DIR,
    encoding: 'utf-8',
    env: process.env,
  })
  return {
    ok: res.status === 0,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  }
}

function ensureD1DatabaseId() {
  const listRes = runWrangler(['d1', 'list', '--json'])
  if (listRes.ok) {
    try {
      const list = JSON.parse(listRes.stdout)
      const found = Array.isArray(list) ? list.find((item) => item.name === DB_NAME) : null
      if (found?.uuid) {
        console.log(`[deploy:cf] Using existing D1 database "${DB_NAME}" (${found.uuid})`)
        return found.uuid
      }
    } catch {
      // Continue to create
    }
  }

  console.log(`[deploy:cf] Creating D1 database "${DB_NAME}"...`)
  const createRes = runWrangler(['d1', 'create', DB_NAME])
  const combined = `${createRes.stdout}\n${createRes.stderr}`
  const uuidMatch =
    combined.match(/database_id\s*=\s*"([0-9a-f-]+)"/i) ??
    combined.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
  if (uuidMatch?.[1]) {
    console.log(`[deploy:cf] Created D1 database "${DB_NAME}" (${uuidMatch[1]})`)
    return uuidMatch[1]
  }

  console.warn('[deploy:cf] Could not resolve D1 database_id automatically; delegating to wrangler deploy:', combined)
  return null
}

function ensureR2Bucket() {
  const infoRes = runWrangler(['r2', 'bucket', 'info', BUCKET_NAME])
  if (infoRes.ok) {
    console.log(`[deploy:cf] Using existing R2 bucket "${BUCKET_NAME}"`)
    return true
  }

  console.log(`[deploy:cf] Creating R2 bucket "${BUCKET_NAME}"...`)
  const createRes = runWrangler(['r2', 'bucket', 'create', BUCKET_NAME])
  if (createRes.ok) {
    console.log(`[deploy:cf] Created R2 bucket "${BUCKET_NAME}"`)
    return true
  }

  const output = `${createRes.stdout}\n${createRes.stderr}`
  if (output.toLowerCase().includes('already exists')) {
    return true
  }

  console.warn(
    `[deploy:cf] R2 bucket "${BUCKET_NAME}" unavailable (R2 may not be enabled on this account). Deploying without R2 raw file backup (Markdown & chunks are still persisted in D1).`
  )
  return false
}

function buildDeployToml(databaseId, useR2) {
  let content = readFileSync(WRANGLER_TOML, 'utf-8')

  if (databaseId) {
    content = content.replace(
      /(\[\[d1_databases\]\]\s*\nbinding\s*=\s*"DB"\s*\ndatabase_name\s*=\s*"[^"]+")/,
      `$1\ndatabase_id = "${databaseId}"`
    )
  }

  if (!useR2) {
    content = content.replace(/\[\[r2_buckets\]\]\s*\nbinding\s*=\s*"BUCKET"\s*\nbucket_name\s*=\s*"[^"]+"\s*\n?/, '')
  }

  return content
}

const databaseId = ensureD1DatabaseId()
const useR2 = ensureR2Bucket()
const deployConfig = buildDeployToml(databaseId, useR2)

writeFileSync(DEPLOY_TOML, deployConfig, 'utf-8')

try {
  execFileSync('pnpm', ['exec', 'wrangler', 'deploy', '--config', DEPLOY_TOML], {
    cwd: SERVER_DIR,
    stdio: 'inherit',
    env: process.env,
  })
} finally {
  if (existsSync(DEPLOY_TOML)) {
    rmSync(DEPLOY_TOML, { force: true })
  }
}
