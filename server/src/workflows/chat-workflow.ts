import type { ChatCreatedCardSummary } from '@qcard/shared'
import { and, asc, desc, eq, lte } from 'drizzle-orm'
import type { ChatJobParams, RuntimeContextDeps } from '../adapters/types.js'
import {
  cardChatMessages,
  chatMessages,
  chatThreads,
  documentChunks,
  documents,
  flashcards,
  projects,
  questionChatMessages,
  quizQuestions,
} from '../db/schema.js'
import {
  materializeCardAssetReferences,
  resolveChatImagesToDataUris,
  resolveProjectImagesToDataUris,
} from '../lib/assets.js'
import { newId, nowIso } from '../lib/crypto.js'
import { parseJsonStringArray } from '../lib/json.js'
import { type AgentStepExecutor, type AiToolRunner, type ExistingFlashcardItem, resolveUserAiTarget } from '../services/ai.js'
import {
  aiFollowUpCardChat,
  aiFollowUpQuestionChat,
  aiGeneralKnowledgeChat,
} from '../services/ai-chat.js'

function extractSearchKeywords(input: string): string[] {
  const rawTokens = input
    .toLowerCase()
    .split(/[\s,，。、；;：:（）()【】[\]「」『』？?！!·/\\|+=]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
  return Array.from(new Set(rawTokens)).slice(0, 10)
}

async function loadProjectKnowledgeForChat(
  db: RuntimeContextDeps['db'],
  projectId: string,
  conceptName: string,
  latestUserText = ''
) {
  const [docRows, chunkRows] = await Promise.all([
    db
      .select({ id: documents.id, filename: documents.filename })
      .from(documents)
      .where(eq(documents.projectId, projectId)),
    db
      .select({
        chunkIndex: documentChunks.chunkIndex,
        documentId: documentChunks.documentId,
        heading: documentChunks.heading,
        content: documentChunks.content,
      })
      .from(documentChunks)
      .where(eq(documentChunks.projectId, projectId))
      .orderBy(asc(documentChunks.chunkIndex))
      .limit(300),
  ])

  const docNameMap = new Map(docRows.map((d) => [d.id, d.filename]))
  const knowledgeChunks = chunkRows.map((ch) => ({
    chunkIndex: ch.chunkIndex,
    heading: ch.heading,
    content: ch.content,
    filename: docNameMap.get(ch.documentId),
  }))

  const keywords = extractSearchKeywords(`${conceptName} ${latestUserText}`)
  const scored = knowledgeChunks.map((ch) => {
    const haystack = `${ch.heading} ${ch.content}`.toLowerCase()
    let score = 0
    if (conceptName && haystack.includes(conceptName.toLowerCase())) score += 5
    for (const kw of keywords) {
      if (haystack.includes(kw)) score += 1
    }
    return { ch, score }
  })
  const matched = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.ch.chunkIndex - b.ch.chunkIndex)
    .slice(0, 4)
    .map((item) => item.ch)

  const contextChunks = matched.length > 0 ? matched : knowledgeChunks.slice(0, 3)
  return { contextChunks, knowledgeChunks }
}

async function loadChatKnowledgeScope(
  db: RuntimeContextDeps['db'],
  userId: string,
  projectId: string | null,
  latestUserText = ''
) {
  const userProjects = await db
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(eq(projects.userId, userId))

  const projectTitleMap = new Map(userProjects.map((p) => [p.id, p.title]))
  const chunkRows = await db
    .select({
      chunkIndex: documentChunks.chunkIndex,
      documentId: documentChunks.documentId,
      projectId: documentChunks.projectId,
      heading: documentChunks.heading,
      content: documentChunks.content,
      filename: documents.filename,
    })
    .from(documentChunks)
    .leftJoin(documents, eq(documentChunks.documentId, documents.id))
    .where(
      projectId
        ? and(eq(documentChunks.userId, userId), eq(documentChunks.projectId, projectId))
        : eq(documentChunks.userId, userId)
    )
    .orderBy(asc(documentChunks.projectId), asc(documents.createdAt), asc(documentChunks.chunkIndex))
    .limit(300)

  const knowledgeChunks = chunkRows.map((ch, idx) => ({
    chunkIndex: idx,
    heading: ch.heading,
    content: ch.content,
    filename: ch.filename ?? undefined,
    projectId: ch.projectId,
    projectTitle: projectTitleMap.get(ch.projectId) ?? undefined,
  }))

  const keywords = extractSearchKeywords(latestUserText)
  const scored = knowledgeChunks.map((ch) => {
    const haystack = `${ch.projectTitle ?? ''} ${ch.filename ?? ''} ${ch.heading} ${ch.content}`.toLowerCase()
    let score = 0
    for (const kw of keywords) {
      if (haystack.includes(kw)) score += 1
    }
    return { ch, score }
  })
  const matched = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.ch.chunkIndex - b.ch.chunkIndex)
    .slice(0, 4)
    .map((item) => item.ch)

  const contextChunks = matched.length > 0 ? matched : knowledgeChunks.slice(0, 4)
  return { contextChunks, knowledgeChunks }
}

async function resolveTargetForChat(
  db: RuntimeContextDeps['db'],
  userId: string,
  ai: RuntimeContextDeps['ai'],
  aiToolRunner?: AiToolRunner
) {
  try {
    return await resolveUserAiTarget(db, userId, ai)
  } catch (err) {
    if (!aiToolRunner) throw err
    return {
      kind: 'openai_compatible' as const,
      model: 'mock',
      supportsVision: true,
      baseUrl: 'http://mock',
      apiKey: 'mock',
    }
  }
}

async function resolveChatHistory(
  completedHistory: Array<{ role: 'user' | 'assistant'; content: string; imagesJson: string }>,
  options: {
    db: RuntimeContextDeps['db']
    storage: RuntimeContextDeps['storage']
    userId: string
    projectId: string
    supportsVision: boolean
  }
) {
  return Promise.all(
    completedHistory.map(async (m) => {
      const urls = m.role === 'user' ? parseJsonStringArray(m.imagesJson) : []
      const resolved =
        options.supportsVision && urls.length > 0
          ? await resolveProjectImagesToDataUris({
              db: options.db,
              storage: options.storage,
              userId: options.userId,
              projectId: options.projectId,
              imageUrls: urls,
            })
          : []
      return {
        role: m.role,
        content: m.content,
        imageDataUris: resolved.map((r) => r.dataUri),
      }
    })
  )
}

function makeThrottledProgressFlusher(
  persistProgress: (reasoning: string, content: string) => Promise<void>
) {
  let lastFlushedAt = 0
  let lastReasoning = ''
  let lastContent = ''
  let flushChain = Promise.resolve()

  return {
    onProgress: (progress: { reasoning: string; content: string }) => {
      if (progress.reasoning === lastReasoning && progress.content === lastContent) return
      const now = Date.now()
      const isFirstReasoning = !lastReasoning && Boolean(progress.reasoning)
      const isFirstContent = !lastContent && Boolean(progress.content)
      if (!isFirstReasoning && !isFirstContent && now - lastFlushedAt < 600) return

      lastFlushedAt = now
      lastReasoning = progress.reasoning
      lastContent = progress.content
      flushChain = flushChain
        .then(() => persistProgress(progress.reasoning, progress.content))
        .catch(() => {
          // Best-effort live progress update; final result write below is authoritative
        })
    },
    drain: () => flushChain,
  }
}

export async function executeChatAgentJob(
  deps: Pick<RuntimeContextDeps, 'db' | 'ai' | 'storage'>,
  params: ChatJobParams,
  stepExecutor?: AgentStepExecutor,
  aiToolRunner?: AiToolRunner
): Promise<void> {
  const { db, ai, storage } = deps
  const stepExec: AgentStepExecutor = stepExecutor ?? {
    do: async (_name, fn) => fn(),
  }
  const isGlobalChat =
    params.targetType === 'global' || (!params.questionId && !params.cardId && Boolean(params.threadId))
  const isCardChat = !isGlobalChat && (params.targetType === 'card' || (!params.questionId && Boolean(params.cardId)))
  const chatTable = isGlobalChat ? chatMessages : isCardChat ? cardChatMessages : questionChatMessages

  try {
    if (isGlobalChat) {
      const threadId = params.threadId
      if (!threadId) throw new Error('缺少对话 ID')

      const [pendingMsg] = await db
        .select()
        .from(chatMessages)
        .where(and(eq(chatMessages.id, params.assistantMessageId), eq(chatMessages.userId, params.userId)))
        .limit(1)
      if (!pendingMsg || pendingMsg.status !== 'generating') return

      const [thread] = await db
        .select()
        .from(chatThreads)
        .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, params.userId)))
        .limit(1)
      if (!thread) throw new Error('对话不存在')

      const userProjects = await db
        .select({ id: projects.id, title: projects.title })
        .from(projects)
        .where(eq(projects.userId, params.userId))
        .orderBy(desc(projects.updatedAt))

      const [docRows, cardRows] = await Promise.all([
        db.select({ projectId: documents.projectId }).from(documents).where(eq(documents.userId, params.userId)),
        db
          .select({
            id: flashcards.id,
            projectId: flashcards.projectId,
            conceptName: flashcards.conceptName,
            cardType: flashcards.cardType,
            front: flashcards.front,
            back: flashcards.back,
            tagsJson: flashcards.tagsJson,
          })
          .from(flashcards)
          .where(eq(flashcards.userId, params.userId)),
      ])
      const projectTitleMap = new Map(userProjects.map((p) => [p.id, p.title]))
      const docCountByProject = new Map<string, number>()
      for (const d of docRows) docCountByProject.set(d.projectId, (docCountByProject.get(d.projectId) ?? 0) + 1)
      const cardCountByProject = new Map<string, number>()
      const existingFrontsByProject = new Map<string, Set<string>>()
      for (const c of cardRows) {
        cardCountByProject.set(c.projectId, (cardCountByProject.get(c.projectId) ?? 0) + 1)
        const set = existingFrontsByProject.get(c.projectId) ?? new Set<string>()
        set.add(c.front.trim().toLowerCase())
        existingFrontsByProject.set(c.projectId, set)
      }

      const effectiveProjectId = pendingMsg.projectId ?? thread.projectId ?? null
      const scopeProjectRow = effectiveProjectId
        ? userProjects.find((p) => p.id === effectiveProjectId) ?? null
        : null
      const scopeProject = scopeProjectRow ? { id: scopeProjectRow.id, title: scopeProjectRow.title } : null

      const searchableCards: ExistingFlashcardItem[] = cardRows
        .filter((c) => !scopeProject || c.projectId === scopeProject.id)
        .map((c) => ({
          id: c.id,
          projectId: c.projectId,
          projectTitle: projectTitleMap.get(c.projectId),
          conceptName: c.conceptName,
          cardType: c.cardType,
          front: c.front,
          back: c.back,
          tags: parseJsonStringArray(c.tagsJson),
          status: 'added' as const,
        }))

      const historyRows = await db
        .select()
        .from(chatMessages)
        .where(
          and(
            eq(chatMessages.threadId, threadId),
            eq(chatMessages.userId, params.userId),
            lte(chatMessages.createdAt, pendingMsg.createdAt)
          )
        )
        .orderBy(asc(chatMessages.createdAt))

      const completedHistory = historyRows.filter(
        (m) => m.id !== pendingMsg.id && (m.role === 'user' || m.status === 'completed')
      )
      const latestUserQuery =
        [...completedHistory].reverse().find((m) => m.role === 'user')?.content ?? ''

      const { contextChunks, knowledgeChunks } = await loadChatKnowledgeScope(
        db,
        params.userId,
        scopeProject?.id ?? null,
        latestUserQuery
      )

      const target = await resolveTargetForChat(db, params.userId, ai, aiToolRunner)
      const resolvedPerMsg = await Promise.all(
        completedHistory.map(async (m) => {
          const urls = m.role === 'user' ? parseJsonStringArray(m.imagesJson) : []
          if (urls.length === 0) return []
          return resolveChatImagesToDataUris({
            db,
            storage,
            userId: params.userId,
            imageUrls: urls,
            includeDataUri: target.supportsVision,
          })
        })
      )

      const imageRefToSourceUrl = new Map<string, string>()
      const sourceUrlToImageRef = new Map<string, string>()
      const pendingDraftsById = new Map<string, ChatCreatedCardSummary>()
      let nextImageRefNum = 1

      const resolvedHistory = completedHistory.map((m, msgIdx) => {
        const resolved = resolvedPerMsg[msgIdx] ?? []
        const imageRefs = resolved.map((item) => {
          let ref = sourceUrlToImageRef.get(item.url)
          if (!ref) {
            ref = `qcard-img://${nextImageRefNum++}`
            sourceUrlToImageRef.set(item.url, ref)
            imageRefToSourceUrl.set(ref, item.url)
          }
          return {
            ref,
            ...(item.dataUri ? { dataUri: item.dataUri } : {}),
          }
        })

        let contentText = m.content
        if (m.role === 'assistant' && m.createdCardsJson) {
          try {
            const prevCards = JSON.parse(m.createdCardsJson) as ChatCreatedCardSummary[]
            if (Array.isArray(prevCards) && prevCards.length > 0) {
              for (const c of prevCards) {
                if (c.status === 'pending') {
                  pendingDraftsById.set(c.id, c)
                  const set = existingFrontsByProject.get(c.projectId) ?? new Set<string>()
                  set.add(c.front.trim().toLowerCase())
                  existingFrontsByProject.set(c.projectId, set)
                  if ((!scopeProject || c.projectId === scopeProject.id) && !searchableCards.some((s) => s.id === c.id)) {
                    searchableCards.push({
                      id: c.id,
                      projectId: c.projectId,
                      projectTitle: c.projectTitle,
                      conceptName: c.conceptName,
                      cardType: c.cardType,
                      front: c.front,
                      back: c.back,
                      tags: c.tags ?? [],
                      status: 'pending',
                    })
                  }
                }
              }
              const cardsBlock = prevCards
                .map(
                  (c) =>
                    `- cardId="${c.id}" | projectId="${c.projectId}" | 知识点="${c.conceptName}" | 类型=${c.cardType} | 状态=${c.status === 'pending' ? '待确认' : '已入库'}\n  front: ${JSON.stringify(c.front)}\n  back: ${JSON.stringify(c.back)}`
                )
                .join('\n')
              contentText = `${contentText}\n\n[本轮已制作/更新的 Anki 卡片记录（用户追问修改时请直接传 cardId 调用 update_flashcard）：\n${cardsBlock}]`
            }
          } catch {
            // ignore malformed json
          }
        }
        return {
          role: m.role,
          content: contentText,
          imageDataUris: resolved.map((r) => r.dataUri).filter(Boolean),
          ...(imageRefs.length > 0 ? { imageRefs } : {}),
        }
      })

      const transferredAssetCache = new Map<string, string>()
      const createdCards: ChatCreatedCardSummary[] = []
      const result = await stepExec.do('global-chat-agent-turn', async () => {
        const flusher = makeThrottledProgressFlusher(async (reasoning, content) => {
          await db
            .update(chatMessages)
            .set({
              reasoning,
              content,
              createdCardsJson: JSON.stringify(createdCards),
              updatedAt: nowIso(),
            })
            .where(and(eq(chatMessages.id, pendingMsg.id), eq(chatMessages.status, 'generating')))
        })
        try {
          return await aiGeneralKnowledgeChat({
            target,
            cfAiBinding: ai.cfAiBinding,
            runner: aiToolRunner,
            scopeProject,
            projects: userProjects.map((p) => ({
              id: p.id,
              title: p.title,
              documentCount: docCountByProject.get(p.id) ?? 0,
              cardCount: cardCountByProject.get(p.id) ?? 0,
            })),
            contextChunks,
            knowledgeChunks,
            existingCards: searchableCards,
            history: resolvedHistory,
            onCreateFlashcard: async (cardInput) => {
              if (userProjects.length === 0) {
                return {
                  ok: false,
                  resultText: JSON.stringify({ error: '当前账号还没有任何知识库项目，请先创建一个项目再制卡。' }),
                }
              }
              let resolvedProj = cardInput.projectId
                ? userProjects.find((p) => p.id === cardInput.projectId)
                : undefined
              if (!resolvedProj && cardInput.projectTitle) {
                const targetTitle = cardInput.projectTitle.trim().toLowerCase()
                resolvedProj = userProjects.find((p) => p.title.trim().toLowerCase() === targetTitle)
              }
              if (!resolvedProj && scopeProject) {
                resolvedProj = scopeProject
              }
              if (!resolvedProj && userProjects.length === 1) {
                resolvedProj = userProjects[0]
              }
              if (!resolvedProj) {
                const chunkProjects = Array.from(
                  new Set(knowledgeChunks.map((c) => c.projectId).filter((id): id is string => Boolean(id)))
                )
                if (chunkProjects.length === 1) {
                  resolvedProj = userProjects.find((p) => p.id === chunkProjects[0])
                }
              }
              if (!resolvedProj) {
                return {
                  ok: false,
                  resultText: JSON.stringify({
                    error: '全局知识库模式下存在多个项目，请明确指定要保存卡片的目标 projectId（或在聊天框选择器切换项目）。',
                    availableProjects: userProjects.map((p) => ({ id: p.id, title: p.title })),
                  }),
                }
              }

              const [materializedFront, materializedBack] = await Promise.all([
                materializeCardAssetReferences({
                  db,
                  storage,
                  userId: params.userId,
                  targetProjectId: resolvedProj.id,
                  content: cardInput.front,
                  refToSourceUrl: imageRefToSourceUrl,
                  transferredCache: transferredAssetCache,
                }),
                materializeCardAssetReferences({
                  db,
                  storage,
                  userId: params.userId,
                  targetProjectId: resolvedProj.id,
                  content: cardInput.back,
                  refToSourceUrl: imageRefToSourceUrl,
                  transferredCache: transferredAssetCache,
                }),
              ])

              const normalizedFront = materializedFront.trim().toLowerCase()
              const frontSet = existingFrontsByProject.get(resolvedProj.id) ?? new Set<string>()
              if (frontSet.has(normalizedFront)) {
                return {
                  ok: true,
                  resultText: JSON.stringify({
                    skippedDuplicate: true,
                    message: `项目「${resolvedProj.title}」中已存在相同正面的卡片，跳过重复创建`,
                  }),
                }
              }

              const cardId = newId()
              frontSet.add(normalizedFront)
              existingFrontsByProject.set(resolvedProj.id, frontSet)

              const summary: ChatCreatedCardSummary = {
                id: cardId,
                projectId: resolvedProj.id,
                projectTitle: resolvedProj.title,
                conceptName: cardInput.conceptName.trim(),
                cardType: cardInput.cardType,
                front: materializedFront,
                back: materializedBack,
                tags: cardInput.tags ?? [],
                action: 'created',
                status: 'pending',
              }
              pendingDraftsById.set(cardId, summary)
              searchableCards.push({
                id: cardId,
                projectId: resolvedProj.id,
                projectTitle: resolvedProj.title,
                conceptName: summary.conceptName,
                cardType: summary.cardType,
                front: summary.front,
                back: summary.back,
                tags: summary.tags ?? [],
                status: 'pending',
              })
              createdCards.push(summary)
              return {
                ok: true,
                resultText: JSON.stringify({
                  ok: true,
                  pendingConfirmation: true,
                  card: summary,
                }),
                logSummary: `草拟待确认 Anki 卡片「${summary.conceptName}」→ ${resolvedProj.title}`,
              }
            },
            onUpdateFlashcard: async (cardInput) => {
              const [existing] = await db
                .select()
                .from(flashcards)
                .where(and(eq(flashcards.id, cardInput.cardId), eq(flashcards.userId, params.userId)))
                .limit(1)
              const existingDraft = !existing ? pendingDraftsById.get(cardInput.cardId) : undefined
              if (!existing && !existingDraft) {
                return {
                  ok: false,
                  resultText: JSON.stringify({
                    error: '未找到对应的卡片 cardId，无法修改；请确认 cardId 是否正确或改用 create_flashcard 新建。',
                  }),
                }
              }

              const targetProjectId = existing?.projectId ?? existingDraft!.projectId
              const nextConcept =
                cardInput.conceptName?.trim() ||
                (existing?.conceptName ?? existingDraft!.conceptName)
              const nextCardType =
                cardInput.cardType ?? (existing?.cardType ?? existingDraft!.cardType)
              const rawFront = cardInput.front?.trim()
              const rawBack = cardInput.back?.trim()
              const nextFront = rawFront
                ? await materializeCardAssetReferences({
                    db,
                    storage,
                    userId: params.userId,
                    targetProjectId,
                    content: rawFront,
                    refToSourceUrl: imageRefToSourceUrl,
                    transferredCache: transferredAssetCache,
                  })
                : (existing?.front ?? existingDraft!.front)
              const nextBack = rawBack
                ? await materializeCardAssetReferences({
                    db,
                    storage,
                    userId: params.userId,
                    targetProjectId,
                    content: rawBack,
                    refToSourceUrl: imageRefToSourceUrl,
                    transferredCache: transferredAssetCache,
                  })
                : (existing?.back ?? existingDraft!.back)
              const prevTags = existing
                ? parseJsonStringArray(existing.tagsJson)
                : (existingDraft!.tags ?? [])
              const nextTags = cardInput.tags !== undefined ? cardInput.tags : prevTags
              const prevFront = existing?.front ?? existingDraft!.front

              if (existing) {
                const now = nowIso()
                await db
                  .update(flashcards)
                  .set({
                    conceptName: nextConcept,
                    cardType: nextCardType,
                    front: nextFront,
                    back: nextBack,
                    tagsJson: JSON.stringify(nextTags),
                    updatedAt: now,
                  })
                  .where(and(eq(flashcards.id, existing.id), eq(flashcards.userId, params.userId)))
              }

              const frontSet = existingFrontsByProject.get(targetProjectId) ?? new Set<string>()
              frontSet.delete(prevFront.trim().toLowerCase())
              frontSet.add(nextFront.trim().toLowerCase())
              existingFrontsByProject.set(targetProjectId, frontSet)

              const projTitle =
                userProjects.find((p) => p.id === targetProjectId)?.title ??
                existingDraft?.projectTitle ??
                scopeProject?.title ??
                '知识库项目'
              const summary: ChatCreatedCardSummary = {
                id: existing?.id ?? existingDraft!.id,
                projectId: targetProjectId,
                projectTitle: projTitle,
                conceptName: nextConcept,
                cardType: nextCardType,
                front: nextFront,
                back: nextBack,
                tags: nextTags,
                action: 'updated',
                status: existing ? 'added' : 'pending',
              }
              if (!existing) {
                pendingDraftsById.set(summary.id, summary)
              }
              const searchableIdx = searchableCards.findIndex((s) => s.id === summary.id)
              const updatedSearchItem = {
                id: summary.id,
                projectId: summary.projectId,
                projectTitle: summary.projectTitle,
                conceptName: summary.conceptName,
                cardType: summary.cardType,
                front: summary.front,
                back: summary.back,
                tags: summary.tags ?? [],
                status: summary.status ?? ('added' as const),
              }
              if (searchableIdx >= 0) searchableCards[searchableIdx] = updatedSearchItem
              else searchableCards.push(updatedSearchItem)
              const existingIdx = createdCards.findIndex((c) => c.id === summary.id)
              if (existingIdx >= 0) {
                createdCards[existingIdx] = summary
              } else {
                createdCards.push(summary)
              }
              return {
                ok: true,
                resultText: JSON.stringify({
                  ok: true,
                  pendingConfirmation: !existing,
                  card: summary,
                }),
                logSummary: `更新 Anki 卡片「${summary.conceptName}」`,
              }
            },
            onProgress: flusher.onProgress,
          })
        } finally {
          await flusher.drain()
        }
      })

      let finalReply = result.reply
      if (finalReply.includes('qcard-img://')) {
        const replyProjId = createdCards[0]?.projectId ?? scopeProject?.id
        finalReply = replyProjId
          ? await materializeCardAssetReferences({
              db,
              storage,
              userId: params.userId,
              targetProjectId: replyProjId,
              content: finalReply,
              refToSourceUrl: imageRefToSourceUrl,
              transferredCache: transferredAssetCache,
            })
          : finalReply.replace(/!\[[^\]]*\]\(qcard-img:\/\/\d+\)/g, '').replace(/qcard-img:\/\/\d+/g, '')
      }

      const finishedAt = nowIso()
      await db
        .update(chatMessages)
        .set({
          status: 'completed',
          content: finalReply,
          reasoning: result.reasoning ?? '',
          createdCardsJson: JSON.stringify(createdCards),
          errorMessage: '',
          updatedAt: finishedAt,
        })
        .where(eq(chatMessages.id, pendingMsg.id))

      const autoTitle =
        thread.title === '新对话' && latestUserQuery.trim()
          ? latestUserQuery.trim().replace(/\s+/g, ' ').slice(0, 28)
          : thread.title
      await db
        .update(chatThreads)
        .set({ title: autoTitle, updatedAt: finishedAt })
        .where(eq(chatThreads.id, threadId))
      return
    }

    if (isCardChat) {
      const cardId = params.cardId
      if (!cardId) throw new Error('缺少卡片 ID')

      const [pendingMsg] = await db
        .select()
        .from(cardChatMessages)
        .where(and(eq(cardChatMessages.id, params.assistantMessageId), eq(cardChatMessages.userId, params.userId)))
        .limit(1)
      if (!pendingMsg || pendingMsg.status !== 'generating') return

      const [card] = await db
        .select()
        .from(flashcards)
        .where(and(eq(flashcards.id, cardId), eq(flashcards.userId, params.userId)))
        .limit(1)
      if (!card) throw new Error('卡片不存在')

      const [project] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.id, card.projectId), eq(projects.userId, params.userId)))
        .limit(1)

      const historyRows = await db
        .select()
        .from(cardChatMessages)
        .where(
          and(
            eq(cardChatMessages.cardId, cardId),
            eq(cardChatMessages.userId, params.userId),
            lte(cardChatMessages.createdAt, pendingMsg.createdAt)
          )
        )
        .orderBy(asc(cardChatMessages.createdAt))

      const completedHistory = historyRows.filter(
        (m) => m.id !== pendingMsg.id && (m.role === 'user' || m.status === 'completed')
      )
      const latestUserQuery =
        [...completedHistory].reverse().find((m) => m.role === 'user')?.content ?? ''
      const { contextChunks, knowledgeChunks } = await loadProjectKnowledgeForChat(
        db,
        card.projectId,
        card.conceptName,
        latestUserQuery
      )

      const target = await resolveTargetForChat(db, params.userId, ai, aiToolRunner)
      const resolvedHistory = await resolveChatHistory(completedHistory, {
        db,
        storage,
        userId: params.userId,
        projectId: card.projectId,
        supportsVision: target.supportsVision,
      })

      const result = await stepExec.do('card-chat-agent-turn', async () => {
        const flusher = makeThrottledProgressFlusher(async (reasoning, content) => {
          await db
            .update(cardChatMessages)
            .set({ reasoning, content, updatedAt: nowIso() })
            .where(and(eq(cardChatMessages.id, pendingMsg.id), eq(cardChatMessages.status, 'generating')))
        })
        try {
          return await aiFollowUpCardChat({
            target,
            cfAiBinding: ai.cfAiBinding,
            runner: aiToolRunner,
            projectTitle: project?.title ?? '学习项目',
            card: {
              conceptName: card.conceptName,
              cardType: card.cardType,
              front: card.front,
              back: card.back,
            },
            contextChunks,
            knowledgeChunks,
            history: resolvedHistory,
            onProgress: flusher.onProgress,
          })
        } finally {
          await flusher.drain()
        }
      })

      await db
        .update(cardChatMessages)
        .set({
          status: 'completed',
          content: result.reply,
          reasoning: result.reasoning ?? '',
          errorMessage: '',
          updatedAt: nowIso(),
        })
        .where(eq(cardChatMessages.id, pendingMsg.id))
      return
    }

    const questionId = params.questionId
    if (!questionId) throw new Error('缺少题目 ID')

    const [pendingMsg] = await db
      .select()
      .from(questionChatMessages)
      .where(and(eq(questionChatMessages.id, params.assistantMessageId), eq(questionChatMessages.userId, params.userId)))
      .limit(1)

    if (!pendingMsg || pendingMsg.status !== 'generating') return

    const [question] = await db
      .select()
      .from(quizQuestions)
      .where(and(eq(quizQuestions.id, questionId), eq(quizQuestions.userId, params.userId)))
      .limit(1)
    if (!question) throw new Error('题目不存在')

    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, question.projectId), eq(projects.userId, params.userId)))
      .limit(1)

    const historyRows = await db
      .select()
      .from(questionChatMessages)
      .where(
        and(
          eq(questionChatMessages.questionId, questionId),
          eq(questionChatMessages.userId, params.userId),
          lte(questionChatMessages.createdAt, pendingMsg.createdAt)
        )
      )
      .orderBy(asc(questionChatMessages.createdAt))

    const completedHistory = historyRows.filter(
      (m) => m.id !== pendingMsg.id && (m.role === 'user' || m.status === 'completed')
    )
    const latestUserQuery =
      [...completedHistory].reverse().find((m) => m.role === 'user')?.content ?? ''
    const { contextChunks, knowledgeChunks } = await loadProjectKnowledgeForChat(
      db,
      question.projectId,
      question.conceptName,
      latestUserQuery
    )

    const target = await resolveTargetForChat(db, params.userId, ai, aiToolRunner)
    const rawQuestionImages = parseJsonStringArray(question.userImagesJson)
    const questionAnswerImages =
      target.supportsVision && rawQuestionImages.length > 0
        ? await resolveProjectImagesToDataUris({
            db,
            storage,
            userId: params.userId,
            projectId: question.projectId,
            imageUrls: rawQuestionImages,
          })
        : []

    const resolvedHistory = await resolveChatHistory(completedHistory, {
      db,
      storage,
      userId: params.userId,
      projectId: question.projectId,
      supportsVision: target.supportsVision,
    })

    const result = await stepExec.do('chat-agent-turn', async () => {
      const flusher = makeThrottledProgressFlusher(async (reasoning, content) => {
        await db
          .update(questionChatMessages)
          .set({ reasoning, content, updatedAt: nowIso() })
          .where(and(eq(questionChatMessages.id, pendingMsg.id), eq(questionChatMessages.status, 'generating')))
      })
      try {
        return await aiFollowUpQuestionChat({
          target,
          cfAiBinding: ai.cfAiBinding,
          runner: aiToolRunner,
          projectTitle: project?.title ?? '学习项目',
          question: {
            conceptName: question.conceptName,
            questionType: question.questionType,
            prompt: question.prompt,
            options: JSON.parse(question.optionsJson || '[]') as string[],
            correctAnswer: question.correctAnswer,
            userAnswer: question.userAnswer ?? '',
            userImageDataUris: questionAnswerImages.map((r) => r.dataUri),
            isCorrect: Boolean(question.isCorrect),
            aiGradingNote: question.aiGradingNote ?? '',
            explanation: question.explanation ?? '',
          },
          contextChunks,
          knowledgeChunks,
          history: resolvedHistory,
          onProgress: flusher.onProgress,
        })
      } finally {
        await flusher.drain()
      }
    })

    await db
      .update(questionChatMessages)
      .set({
        status: 'completed',
        content: result.reply,
        reasoning: result.reasoning ?? '',
        errorMessage: '',
        updatedAt: nowIso(),
      })
      .where(eq(questionChatMessages.id, pendingMsg.id))
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI 回复生成失败'
    await db
      .update(chatTable)
      .set({
        status: 'failed',
        errorMessage: message,
        updatedAt: nowIso(),
      })
      .where(eq(chatTable.id, params.assistantMessageId))
  }
}
