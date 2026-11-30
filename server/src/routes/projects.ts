import { zValidator } from '@hono/zod-validator'
import { CreateProjectInputSchema, SUPPORTED_UPLOAD_EXTENSIONS } from '@qcard/shared'
import { and, desc, eq, lte, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppVariables } from '../adapters/types.js'
import {
  documentChunks,
  documents,
  flashcards,
  memoryProfileRevisions,
  memoryProfiles,
  projects,
} from '../db/schema.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import { parseDocumentToMarkdown } from '../services/document-parser.js'

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024 // 15 MB

function hasSupportedExtension(filename: string): boolean {
  const lower = filename.toLowerCase()
  return SUPPORTED_UPLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

export const projectRoutes = new Hono<{ Variables: AppVariables }>()

projectRoutes.use('*', requireAuth)

projectRoutes.get('/', async (c) => {
  const { db } = c.get('deps')
  const user = c.get('user')
  const now = nowIso()

  const list = await db
    .select()
    .from(projects)
    .where(eq(projects.userId, user.id))
    .orderBy(desc(projects.updatedAt))

  const enriched = await Promise.all(
    list.map(async (project) => {
      const [docRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(documents)
        .where(and(eq(documents.projectId, project.id), eq(documents.userId, user.id)))

      const [cardRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(flashcards)
        .where(and(eq(flashcards.projectId, project.id), eq(flashcards.userId, user.id)))

      const [dueRow] = await db
        .select({ count: sql<number>`count(*)` })
        .from(flashcards)
        .where(
          and(
            eq(flashcards.projectId, project.id),
            eq(flashcards.userId, user.id),
            eq(flashcards.suspended, false),
            lte(flashcards.dueAt, now)
          )
        )

      const [profile] = await db
        .select({
          version: memoryProfiles.version,
          overallMastery: memoryProfiles.overallMastery,
        })
        .from(memoryProfiles)
        .where(and(eq(memoryProfiles.projectId, project.id), eq(memoryProfiles.userId, user.id)))
        .limit(1)

      return {
        ...project,
        documentCount: Number(docRow?.count ?? 0),
        cardCount: Number(cardRow?.count ?? 0),
        dueCount: Number(dueRow?.count ?? 0),
        memoryProfile: profile ?? null,
      }
    })
  )

  return c.json({ projects: enriched })
})

projectRoutes.post('/', zValidator('json', CreateProjectInputSchema), async (c) => {
  const { db } = c.get('deps')
  const user = c.get('user')
  const body = c.req.valid('json')
  const now = nowIso()
  const id = newId()

  await db.insert(projects).values({
    id,
    userId: user.id,
    title: body.title.trim(),
    description: body.description.trim(),
    createdAt: now,
    updatedAt: now,
  })

  const [created] = await db.select().from(projects).where(eq(projects.id, id)).limit(1)
  return c.json({ project: created }, 201)
})

projectRoutes.get('/:projectId', async (c) => {
  const { db } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')

  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
    .limit(1)

  if (!project) {
    return c.json({ error: '项目不存在' }, 404)
  }

  const docs = await db
    .select({
      id: documents.id,
      filename: documents.filename,
      mimeType: documents.mimeType,
      fileSize: documents.fileSize,
      parseStatus: documents.parseStatus,
      charCount: documents.charCount,
      createdAt: documents.createdAt,
    })
    .from(documents)
    .where(and(eq(documents.projectId, projectId), eq(documents.userId, user.id)))
    .orderBy(desc(documents.createdAt))

  const [profile] = await db
    .select()
    .from(memoryProfiles)
    .where(and(eq(memoryProfiles.projectId, projectId), eq(memoryProfiles.userId, user.id)))
    .limit(1)

  const revisions = profile
    ? await db
        .select({
          id: memoryProfileRevisions.id,
          version: memoryProfileRevisions.version,
          quizSessionId: memoryProfileRevisions.quizSessionId,
          deltaSummary: memoryProfileRevisions.deltaSummary,
          createdAt: memoryProfileRevisions.createdAt,
        })
        .from(memoryProfileRevisions)
        .where(and(eq(memoryProfileRevisions.profileId, profile.id), eq(memoryProfileRevisions.userId, user.id)))
        .orderBy(desc(memoryProfileRevisions.version))
    : []

  const [cardRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(flashcards)
    .where(and(eq(flashcards.projectId, projectId), eq(flashcards.userId, user.id)))

  const [dueRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(flashcards)
    .where(
      and(
        eq(flashcards.projectId, projectId),
        eq(flashcards.userId, user.id),
        eq(flashcards.suspended, false),
        lte(flashcards.dueAt, nowIso())
      )
    )

  return c.json({
    project,
    documents: docs,
    memoryProfile: profile
      ? {
          id: profile.id,
          version: profile.version,
          overallMastery: profile.overallMastery,
          summary: profile.summary,
          concepts: JSON.parse(profile.conceptsJson),
          updatedAt: profile.updatedAt,
          revisions,
        }
      : null,
    stats: {
      cardCount: Number(cardRow?.count ?? 0),
      dueCount: Number(dueRow?.count ?? 0),
    },
  })
})

projectRoutes.delete('/:projectId', async (c) => {
  const { db, storage } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')

  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
    .limit(1)

  if (!project) return c.json({ error: '项目不存在' }, 404)

  const docs = await db
    .select({ storageKey: documents.storageKey })
    .from(documents)
    .where(and(eq(documents.projectId, projectId), eq(documents.userId, user.id)))

  for (const doc of docs) {
    await storage.delete(doc.storageKey)
  }

  await db.delete(projects).where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
  return c.json({ ok: true })
})

projectRoutes.post('/:projectId/documents', async (c) => {
  const { db, storage, ai } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')

  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
    .limit(1)

  if (!project) return c.json({ error: '项目不存在' }, 404)

  const formData = await c.req.formData()
  const files = formData.getAll('files').filter((item): item is File => item instanceof File)
  const singleFile = formData.get('file')
  if (singleFile instanceof File) {
    files.push(singleFile)
  }

  if (files.length === 0) {
    return c.json({ error: '请选择至少一个文档文件' }, 400)
  }

  const createdDocs: Array<{
    id: string
    filename: string
    charCount: number
    chunkCount: number
  }> = []

  for (const file of files) {
    if (!hasSupportedExtension(file.name)) {
      return c.json({ error: `不支持的文件类型：${file.name}（仅支持 .md / .txt / .docx / .pdf）` }, 400)
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return c.json({ error: `文件过大：${file.name}（最大 15MB）` }, 400)
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    const docId = newId()
    const storageKey = `${user.id}/${projectId}/${docId}-${file.name}`
    await storage.put(storageKey, bytes, file.type)

    let parsed: { markdown: string; chunks: Array<{ chunkIndex: number; heading: string; content: string; tokenEstimate: number }> }
    try {
      parsed = await parseDocumentToMarkdown({
        filename: file.name,
        mimeType: file.type,
        bytes,
        aiConfig: ai,
      })
    } catch (err) {
      await storage.delete(storageKey)
      const message = err instanceof Error ? err.message : '文档解析失败'
      return c.json({ error: `${file.name} 解析失败：${message}` }, 400)
    }

    const now = nowIso()
    await db.insert(documents).values({
      id: docId,
      projectId,
      userId: user.id,
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
      storageKey,
      parseStatus: 'ready',
      markdownContent: parsed.markdown,
      charCount: parsed.markdown.length,
      createdAt: now,
    })

    for (const chunk of parsed.chunks) {
      await db.insert(documentChunks).values({
        id: newId(),
        documentId: docId,
        projectId,
        userId: user.id,
        chunkIndex: chunk.chunkIndex,
        heading: chunk.heading,
        content: chunk.content,
        tokenEstimate: chunk.tokenEstimate,
      })
    }

    createdDocs.push({
      id: docId,
      filename: file.name,
      charCount: parsed.markdown.length,
      chunkCount: parsed.chunks.length,
    })
  }

  await db.update(projects).set({ updatedAt: nowIso() }).where(eq(projects.id, projectId))

  return c.json({ documents: createdDocs }, 201)
})

projectRoutes.get('/:projectId/documents/:docId/preview', async (c) => {
  const { db } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')
  const docId = c.req.param('docId')

  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, docId), eq(documents.projectId, projectId), eq(documents.userId, user.id)))
    .limit(1)

  if (!doc) return c.json({ error: '文档不存在' }, 404)

  return c.json({
    id: doc.id,
    filename: doc.filename,
    markdownContent: doc.markdownContent,
    charCount: doc.charCount,
    createdAt: doc.createdAt,
  })
})

projectRoutes.delete('/:projectId/documents/:docId', async (c) => {
  const { db, storage } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')
  const docId = c.req.param('docId')

  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, docId), eq(documents.projectId, projectId), eq(documents.userId, user.id)))
    .limit(1)

  if (!doc) return c.json({ error: '文档不存在' }, 404)

  await storage.delete(doc.storageKey)
  await db.delete(documents).where(and(eq(documents.id, docId), eq(documents.userId, user.id)))
  return c.json({ ok: true })
})
