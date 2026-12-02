import { zValidator } from '@hono/zod-validator'
import { CreateProjectInputSchema, SUPPORTED_UPLOAD_EXTENSIONS } from '@qcard/shared'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AppVariables, QCardDb, StorageAdapter, SystemAiConfig } from '../adapters/types.js'
import { buildDueFlashcardCondition } from '../services/fsrs.js'
import {
  documentChunks,
  documents,
  flashcards,
  memoryProfileRevisions,
  memoryProfiles,
  projectAssets,
  projects,
  questionChatMessages,
  quizQuestions,
  quizSessions,
} from '../db/schema.js'
import {
  MAX_IMAGE_ASSET_BYTES,
  MAX_INLINE_ASSET_BYTES,
  base64ToBytes,
  bytesToBase64,
  inferImageMimeType,
  saveProjectImageAsset,
} from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { requireAuth } from '../middleware/auth.js'
import {
  extractZipBundle,
  parseDocumentToMarkdown,
  rewriteMarkdownImageLinks,
} from '../services/document-parser.js'

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024 // 15 MB per regular file
const MAX_ZIP_UPLOAD_BYTES = 30 * 1024 * 1024 // 30 MB per zip archive

function hasSupportedExtension(filename: string): boolean {
  const lower = filename.toLowerCase()
  return SUPPORTED_UPLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

async function ingestSingleDocument(options: {
  db: QCardDb
  storage: StorageAdapter
  ai: SystemAiConfig
  userId: string
  projectId: string
  docId?: string
  filename: string
  mimeType: string
  bytes: Uint8Array
  transformMarkdown?: (md: string) => string
}): Promise<{ id: string; filename: string; charCount: number; chunkCount: number }> {
  const docId = options.docId ?? newId()
  const storageKey = `${options.userId}/${options.projectId}/${docId}-${options.filename}`
  await options.storage.put(storageKey, options.bytes, options.mimeType)

  let parsed
  try {
    parsed = await parseDocumentToMarkdown({
      filename: options.filename,
      mimeType: options.mimeType,
      bytes: options.bytes,
      aiConfig: options.ai,
      transformMarkdown: options.transformMarkdown,
    })
  } catch (err) {
    await options.storage.delete(storageKey)
    throw err
  }

  const now = nowIso()
  await options.db.insert(documents).values({
    id: docId,
    projectId: options.projectId,
    userId: options.userId,
    filename: options.filename,
    mimeType: options.mimeType || 'application/octet-stream',
    fileSize: options.bytes.byteLength,
    storageKey,
    parseStatus: 'ready',
    markdownContent: parsed.markdown,
    charCount: parsed.markdown.length,
    createdAt: now,
  })

  for (const chunk of parsed.chunks) {
    await options.db.insert(documentChunks).values({
      id: newId(),
      documentId: docId,
      projectId: options.projectId,
      userId: options.userId,
      chunkIndex: chunk.chunkIndex,
      heading: chunk.heading,
      content: chunk.content,
      tokenEstimate: chunk.tokenEstimate,
    })
  }

  return {
    id: docId,
    filename: options.filename,
    charCount: parsed.markdown.length,
    chunkCount: parsed.chunks.length,
  }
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
            buildDueFlashcardCondition(now)
          )
        )

      const [profile] = await db
        .select({
          version: memoryProfiles.version,
          overallMastery: memoryProfiles.overallMastery,
          diagnosticCoverage: memoryProfiles.diagnosticCoverage,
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
        buildDueFlashcardCondition(nowIso())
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
          diagnosticCoverage: profile.diagnosticCoverage,
          coverageNote: profile.coverageNote,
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

  const assets = await db
    .select({ storageKey: projectAssets.storageKey })
    .from(projectAssets)
    .where(and(eq(projectAssets.projectId, projectId), eq(projectAssets.userId, user.id)))

  for (const item of [...docs, ...assets]) {
    await storage.delete(item.storageKey)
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
  let importedAssetsCount = 0

  for (const file of files) {
    if (!hasSupportedExtension(file.name)) {
      return c.json(
        { error: `不支持的文件类型：${file.name}（仅支持 .md / .txt / .docx / .pdf / .zip）` },
        400
      )
    }

    const isZip = file.name.toLowerCase().endsWith('.zip')
    const sizeLimit = isZip ? MAX_ZIP_UPLOAD_BYTES : MAX_UPLOAD_BYTES
    if (file.size > sizeLimit) {
      return c.json(
        { error: `文件过大：${file.name}（最大 ${Math.round(sizeLimit / 1024 / 1024)}MB）` },
        400
      )
    }

    const bytes = new Uint8Array(await file.arrayBuffer())

    if (isZip) {
      let bundle
      try {
        bundle = extractZipBundle(bytes)
      } catch (err) {
        return c.json({ error: `${file.name} 解压失败：${err instanceof Error ? err.message : '无效压缩包'}` }, 400)
      }

      if (bundle.documents.length === 0) {
        return c.json({ error: `${file.name} 中未找到可解析文档（.md / .txt / .docx / .pdf）` }, 400)
      }

      // Persist all extracted images first so document markdown links can reference their asset URLs
      const assetUrlByPath = new Map<string, string>()
      const createdAssetIds: string[] = []
      const now = nowIso()

      for (const asset of bundle.assets) {
        const assetId = newId()
        const storageKey = `${user.id}/${projectId}/assets/${assetId}-${asset.path.split('/').pop() ?? 'image'}`
        await storage.put(storageKey, asset.bytes, asset.mimeType)

        const dataBase64 =
          storage.isPersistent === false && asset.bytes.byteLength <= MAX_INLINE_ASSET_BYTES
            ? bytesToBase64(asset.bytes)
            : null

        await db.insert(projectAssets).values({
          id: assetId,
          projectId,
          userId: user.id,
          documentId: null,
          assetPath: asset.path,
          mimeType: asset.mimeType,
          byteSize: asset.bytes.byteLength,
          storageKey,
          dataBase64,
          createdAt: now,
        })

        assetUrlByPath.set(asset.path, `/api/projects/${projectId}/assets/${assetId}`)
        createdAssetIds.push(assetId)
        importedAssetsCount += 1
      }

      let primaryDocId: string | null = null
      for (const entry of bundle.documents) {
        try {
          const doc = await ingestSingleDocument({
            db,
            storage,
            ai,
            userId: user.id,
            projectId,
            filename: entry.filename,
            mimeType: entry.mimeType,
            bytes: entry.bytes,
            transformMarkdown: (md) => rewriteMarkdownImageLinks(md, entry.path, assetUrlByPath),
          })
          if (!primaryDocId) primaryDocId = doc.id
          createdDocs.push(doc)
        } catch (err) {
          const message = err instanceof Error ? err.message : '文档解析失败'
          return c.json({ error: `${file.name} -> ${entry.path} 解析失败：${message}` }, 400)
        }
      }

      if (primaryDocId && createdAssetIds.length > 0) {
        for (const assetId of createdAssetIds) {
          await db
            .update(projectAssets)
            .set({ documentId: primaryDocId })
            .where(eq(projectAssets.id, assetId))
        }
      }
      continue
    }

    try {
      const doc = await ingestSingleDocument({
        db,
        storage,
        ai,
        userId: user.id,
        projectId,
        filename: file.name,
        mimeType: file.type,
        bytes,
      })
      createdDocs.push(doc)
    } catch (err) {
      const message = err instanceof Error ? err.message : '文档解析失败'
      return c.json({ error: `${file.name} 解析失败：${message}` }, 400)
    }
  }

  await db.update(projects).set({ updatedAt: nowIso() }).where(eq(projects.id, projectId))

  return c.json({ documents: createdDocs, assetsCount: importedAssetsCount }, 201)
})

projectRoutes.post('/:projectId/assets', async (c) => {
  const { db, storage } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')

  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
    .limit(1)

  if (!project) return c.json({ error: '项目不存在' }, 404)

  const formData = await c.req.formData()
  const rawEntries = [...formData.getAll('file'), ...formData.getAll('files')]
  const files = rawEntries.filter((entry): entry is File => entry instanceof File)
  if (files.length === 0) {
    return c.json({ error: '请选择要上传的图片文件' }, 400)
  }

  const file = files[0]!
  const mimeType = inferImageMimeType(file.name, file.type)
  if (!mimeType) {
    return c.json({ error: '仅支持 PNG、JPEG、WebP 或 GIF 图片' }, 400)
  }

  if (file.size > MAX_IMAGE_ASSET_BYTES) {
    return c.json({ error: '单张图片大小不能超过 8 MB' }, 400)
  }

  const bytes = new Uint8Array(await file.arrayBuffer())
  try {
    const asset = await saveProjectImageAsset({
      db,
      storage,
      userId: user.id,
      projectId,
      filename: file.name,
      mimeType,
      bytes,
    })
    return c.json({ asset }, 201)
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : '图片保存失败' }, 400)
  }
})

projectRoutes.get('/:projectId/assets/:assetId', async (c) => {
  const { db, storage } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')
  const assetId = c.req.param('assetId')

  const [asset] = await db
    .select()
    .from(projectAssets)
    .where(and(eq(projectAssets.id, assetId), eq(projectAssets.projectId, projectId), eq(projectAssets.userId, user.id)))
    .limit(1)

  if (!asset) return c.json({ error: '资源不存在' }, 404)

  let bytes = await storage.get(asset.storageKey)
  if (!bytes && asset.dataBase64) {
    bytes = base64ToBytes(asset.dataBase64)
  }
  if (!bytes) return c.json({ error: '资源内容不可用' }, 404)

  return new Response(bytes as unknown as BodyInit, {
    headers: {
      'Content-Type': asset.mimeType,
      'Cache-Control': 'private, max-age=86400',
    },
  })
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

  const linkedAssets = await db
    .select({ id: projectAssets.id, storageKey: projectAssets.storageKey })
    .from(projectAssets)
    .where(and(eq(projectAssets.documentId, docId), eq(projectAssets.userId, user.id)))

  for (const asset of linkedAssets) {
    await storage.delete(asset.storageKey)
    await db.delete(projectAssets).where(eq(projectAssets.id, asset.id))
  }

  await storage.delete(doc.storageKey)
  await db.delete(documents).where(and(eq(documents.id, docId), eq(documents.userId, user.id)))
  return c.json({ ok: true })
})

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

projectRoutes.get('/:projectId/chat-histories', async (c) => {
  const { db } = c.get('deps')
  const user = c.get('user')
  const projectId = c.req.param('projectId')

  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
    .limit(1)
  if (!project) return c.json({ error: '项目不存在' }, 404)

  const msgRows = await db
    .select({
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
    .where(and(eq(questionChatMessages.projectId, projectId), eq(questionChatMessages.userId, user.id)))
    .orderBy(desc(questionChatMessages.createdAt))

  if (msgRows.length === 0) {
    return c.json({ histories: [] })
  }

  interface GroupedThread {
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
      const imgs = safeParseStringArray(row.imagesJson)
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

  const questionRows = await db
    .select()
    .from(quizQuestions)
    .where(and(eq(quizQuestions.userId, user.id), inArray(quizQuestions.id, questionIds)))
  const sessionRows = await db
    .select({
      id: quizSessions.id,
      mode: quizSessions.mode,
      createdAt: quizSessions.createdAt,
    })
    .from(quizSessions)
    .where(and(eq(quizSessions.userId, user.id), inArray(quizSessions.id, sessionIds)))

  const questionMap = new Map(questionRows.map((q) => [q.id, q]))
  const sessionMap = new Map(sessionRows.map((s) => [s.id, s]))

  const histories = Array.from(grouped.values())
    .map((g) => {
      const q = questionMap.get(g.questionId)
      if (!q) return null
      const s = sessionMap.get(g.sessionId)
      return {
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
          options: safeParseStringArray(q.optionsJson),
          userAnswer: q.userAnswer,
          userImages: safeParseStringArray(q.userImagesJson),
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          isCorrect: q.isCorrect,
          aiGradingNote: q.aiGradingNote,
          chatMessageCount: g.messageCount,
        },
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  return c.json({ histories })
})
