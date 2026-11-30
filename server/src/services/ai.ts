import {
  type ConceptMastery,
  DEFAULT_CF_AI_MODEL,
  type MemoryProfileData,
  type QuestionType,
  type QuizMode,
  UserAiConfigSchema,
  computeConceptStatus,
} from '@qcard/shared'
import { eq } from 'drizzle-orm'
import { jsonrepair } from 'jsonrepair'
import { z } from 'zod'
import type { QCardDb, SystemAiConfig } from '../adapters/types.js'
import { systemSettings, users } from '../db/schema.js'

export interface ResolvedAiTarget {
  kind: 'cloudflare_binding' | 'cloudflare_rest' | 'openai_compatible'
  model: string
  baseUrl?: string
  apiKey?: string
  cfAccountId?: string
  cfApiToken?: string
}

const GeneratedQuizPayloadSchema = z.object({
  questions: z
    .array(
      z.object({
        conceptName: z.string().min(1),
        conceptDescription: z.string().default(''),
        questionType: z.enum(['mcq', 'boolean', 'short_answer']),
        prompt: z.string().min(1),
        options: z.array(z.string()).default([]),
        correctAnswer: z.string().min(1),
        explanation: z.string().default(''),
      })
    )
    .min(1),
})

const EvaluatedQuizPayloadSchema = z.object({
  overallSummary: z.string().min(1),
  deltaSummary: z.string().default(''),
  questionGrades: z
    .array(
      z.object({
        questionId: z.string(),
        isCorrect: z.boolean(),
        scoreRatio: z.number().min(0).max(1).default(0),
        gradingNote: z.string().default(''),
      })
    )
    .default([]),
  conceptUpdates: z
    .array(
      z.object({
        name: z.string().min(1),
        description: z.string().default(''),
        masteryDelta: z.number().optional(),
        suggestedMastery: z.number().min(0).max(100),
        misconceptions: z.array(z.string()).default([]),
      })
    )
    .default([]),
})

const GeneratedCardsPayloadSchema = z.object({
  cards: z
    .array(
      z.object({
        conceptName: z.string().min(1),
        cardType: z.enum(['basic', 'cloze']).default('basic'),
        front: z.string().min(1),
        back: z.string().min(1),
        tags: z.array(z.string()).default([]),
      })
    )
    .min(1),
})

export async function resolveUserAiTarget(
  db: QCardDb,
  userId: string,
  systemConfig: SystemAiConfig
): Promise<ResolvedAiTarget> {
  const [userRow] = await db
    .select({ aiConfigJson: users.aiConfigJson })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)

  const settingsRows = await db.select().from(systemSettings)
  const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value]))

  if (userRow?.aiConfigJson) {
    try {
      const parsed = UserAiConfigSchema.parse(JSON.parse(userRow.aiConfigJson))
      if (parsed.mode === 'openai_compatible' && parsed.baseUrl && parsed.apiKey) {
        return {
          kind: 'openai_compatible',
          baseUrl: parsed.baseUrl.replace(/\/+$/, ''),
          apiKey: parsed.apiKey,
          model: parsed.model || 'gpt-4o-mini',
        }
      }
      if (parsed.mode === 'cloudflare_ai') {
        const model = parsed.model || systemConfig.aiModel || DEFAULT_CF_AI_MODEL
        if (systemConfig.cfAiBinding) {
          return { kind: 'cloudflare_binding', model }
        }
        if (systemConfig.cfAccountId && systemConfig.cfApiToken) {
          return {
            kind: 'cloudflare_rest',
            model,
            cfAccountId: systemConfig.cfAccountId,
            cfApiToken: systemConfig.cfApiToken,
          }
        }
      }
    } catch {
      // Ignore malformed user config and fall through to system config
    }
  }

  const dbMode = settingsMap.get('system_ai_mode')
  const dbBaseUrl = settingsMap.get('system_ai_base_url') || systemConfig.aiBaseUrl
  const dbApiKey = settingsMap.get('system_ai_api_key') || systemConfig.aiApiKey
  const dbModel = settingsMap.get('system_ai_model') || systemConfig.aiModel

  if (dbMode === 'openai_compatible' && dbBaseUrl && dbApiKey) {
    return {
      kind: 'openai_compatible',
      baseUrl: dbBaseUrl.replace(/\/+$/, ''),
      apiKey: dbApiKey,
      model: dbModel || 'gpt-4o-mini',
    }
  }

  if (systemConfig.cfAiBinding) {
    return {
      kind: 'cloudflare_binding',
      model: dbModel || DEFAULT_CF_AI_MODEL,
    }
  }

  if (dbBaseUrl && dbApiKey) {
    return {
      kind: 'openai_compatible',
      baseUrl: dbBaseUrl.replace(/\/+$/, ''),
      apiKey: dbApiKey,
      model: dbModel || 'gpt-4o-mini',
    }
  }

  if (systemConfig.cfAccountId && systemConfig.cfApiToken) {
    return {
      kind: 'cloudflare_rest',
      model: dbModel || DEFAULT_CF_AI_MODEL,
      cfAccountId: systemConfig.cfAccountId,
      cfApiToken: systemConfig.cfApiToken,
    }
  }

  throw new Error(
    '尚未配置 AI 模型服务。请在环境变量中设置 AI_BASE_URL / AI_API_KEY，或在「个人设置 / 管理员设置」中配置模型，或使用 Cloudflare Workers AI 部署。'
  )
}

function extractJsonText(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const fenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim()
  }
  const firstBrace = withoutThink.indexOf('{')
  const lastBrace = withoutThink.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return withoutThink.slice(firstBrace, lastBrace + 1)
  }
  return withoutThink
}

function parseJsonWithRepair(raw: string): unknown {
  const extracted = extractJsonText(raw)
  try {
    return JSON.parse(extracted)
  } catch {
    return JSON.parse(jsonrepair(extracted))
  }
}

export interface AiStreamProgress {
  receivedChars: number
  detectedConcepts: string[]
}

export interface AiCompletionRunner {
  completeJson<T>(
    target: ResolvedAiTarget,
    messages: Array<{ role: 'system' | 'user'; content: string }>,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    cfAiBinding?: SystemAiConfig['cfAiBinding'],
    onProgress?: (info: AiStreamProgress) => void | Promise<void>
  ): Promise<T>
}

function detectConceptsInPartialJson(buffer: string): string[] {
  const found: string[] = []
  for (const m of buffer.matchAll(/"conceptName"\s*:\s*"([^"]+)"/g)) {
    if (m[1] && !found.includes(m[1])) {
      found.push(m[1])
    }
  }
  return found
}

async function readSseBody(
  body: ReadableStream<Uint8Array>,
  onProgress?: (info: AiStreamProgress) => void | Promise<void>
): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let sseBuffer = ''
  let content = ''
  let reasoningChars = 0
  let lastReportAt = 0

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    sseBuffer += decoder.decode(value, { stream: true })
    const lines = sseBuffer.split('\n')
    sseBuffer = lines.pop() ?? ''

    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      try {
        const parsed = JSON.parse(payload) as {
          response?: string
          choices?: Array<{
            delta?: { content?: string; reasoning_content?: string }
            message?: { content?: string }
          }>
        }
        const delta =
          parsed.choices?.[0]?.delta?.content ??
          parsed.choices?.[0]?.message?.content ??
          (typeof parsed.response === 'string' ? parsed.response : '')
        const reasoningDelta = parsed.choices?.[0]?.delta?.reasoning_content ?? ''
        if (reasoningDelta) reasoningChars += reasoningDelta.length
        if (delta) content += delta

        const totalChars = content.length + reasoningChars
        const now = Date.now()
        if (onProgress && totalChars > 0 && now - lastReportAt >= 650) {
          lastReportAt = now
          await onProgress({
            receivedChars: totalChars,
            detectedConcepts: detectConceptsInPartialJson(content),
          })
        }
      } catch {
        // Ignore partial SSE JSON chunks
      }
    }
  }

  if (onProgress) {
    await onProgress({
      receivedChars: content.length + reasoningChars,
      detectedConcepts: detectConceptsInPartialJson(content),
    })
  }
  return content
}

async function readOpenAiStream(
  res: Response,
  onProgress?: (info: AiStreamProgress) => void | Promise<void>
): Promise<string> {
  const ctype = res.headers.get('content-type') ?? ''
  if (!ctype.includes('text/event-stream') || !res.body) {
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
    return data.choices?.[0]?.message?.content ?? ''
  }
  return readSseBody(res.body, onProgress)
}

export const defaultAiRunner: AiCompletionRunner = {
  async completeJson(target, messages, schema, cfAiBinding, onProgress) {
    let lastError: unknown
    const startedAt = Date.now()

    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 && Date.now() - startedAt > 12_000) {
        break
      }
      try {
        let content = ''

        if (target.kind === 'cloudflare_binding') {
          if (!cfAiBinding) throw new Error('Cloudflare AI binding 不可用')
          const input: Record<string, unknown> = {
            messages,
            response_format: { type: 'json_object' },
            max_tokens: 3072,
            temperature: 0.3,
          }
          if (target.model.includes('qwen3.8')) {
            input.reasoning_effort = 'low'
          }
          if (onProgress) {
            input.stream = true
          }

          const resp = (await cfAiBinding.run(target.model, input)) as
            | ReadableStream<Uint8Array>
            | { response?: unknown; choices?: Array<{ message?: { content?: string } }> }

          if (resp instanceof ReadableStream) {
            content = await readSseBody(resp, onProgress)
          } else if (typeof resp?.response === 'string') {
            content = resp.response
          } else if (resp?.response && typeof resp.response === 'object') {
            content = JSON.stringify(resp.response)
          } else if (resp?.choices?.[0]?.message?.content) {
            content = resp.choices[0].message.content
          } else {
            content = JSON.stringify(resp)
          }
        } else if (target.kind === 'cloudflare_rest') {
          const res = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${target.cfAccountId}/ai/v1/chat/completions`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${target.cfApiToken}`,
              },
              body: JSON.stringify({
                model: target.model,
                messages,
                response_format: { type: 'json_object' },
                max_tokens: 3072,
                temperature: 0.3,
                stream: Boolean(onProgress),
              }),
            }
          )
          if (!res.ok) {
            const errText = await res.text()
            throw new Error(`Cloudflare AI 请求失败 (${res.status}): ${errText}`)
          }
          content = await readOpenAiStream(res, onProgress)
        } else {
          const endpoint = target.baseUrl!.endsWith('/chat/completions')
            ? target.baseUrl!
            : `${target.baseUrl}/chat/completions`
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${target.apiKey}`,
            },
            body: JSON.stringify({
              model: target.model,
              messages,
              response_format: { type: 'json_object' },
              max_tokens: 3072,
              temperature: 0.3,
              stream: Boolean(onProgress),
            }),
          })
          if (!res.ok) {
            const errText = await res.text()
            throw new Error(`AI 服务请求失败 (${res.status}): ${errText}`)
          }
          content = await readOpenAiStream(res, onProgress)
        }

        const parsedJson = parseJsonWithRepair(content)
        return schema.parse(parsedJson)
      } catch (err) {
        lastError = err
      }
    }

    throw lastError instanceof Error ? lastError : new Error('AI 返回结构解析失败')
  },
}

export function selectContextWithMeta(
  chunks: Array<{ heading: string; content: string }>,
  priorityKeywords: string[] = [],
  maxTotalChars = 7_500
): { context: string; headings: string[]; chunkCount: number; totalChars: number } {
  const scored = chunks.map((chunk, idx) => {
    const text = `${chunk.heading}\n${chunk.content}`.toLowerCase()
    const hits = priorityKeywords.reduce(
      (acc, kw) => (kw && text.includes(kw.toLowerCase()) ? acc + 1 : acc),
      0
    )
    return { chunk, idx, hits }
  })

  if (priorityKeywords.length > 0) {
    scored.sort((a, b) => b.hits - a.hits || a.idx - b.idx)
  }

  let total = 0
  const selected: string[] = []
  const headings: string[] = []
  for (const item of scored) {
    const formatted = `### [${item.chunk.heading}]\n${item.chunk.content}`
    if (total + formatted.length > maxTotalChars && selected.length > 0) break
    selected.push(formatted)
    if (item.chunk.heading && !headings.includes(item.chunk.heading)) {
      headings.push(item.chunk.heading)
    }
    total += formatted.length
  }
  return {
    context: selected.join('\n\n---\n\n'),
    headings,
    chunkCount: selected.length,
    totalChars: total,
  }
}

function selectContextChunks(
  chunks: Array<{ heading: string; content: string }>,
  priorityKeywords: string[] = [],
  maxTotalChars = 14_000
): string {
  return selectContextWithMeta(chunks, priorityKeywords, maxTotalChars).context
}

export async function aiGenerateQuiz(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiCompletionRunner
  projectTitle: string
  mode: QuizMode
  questionCount: number
  focusTopic?: string
  chunks: Array<{ heading: string; content: string }>
  currentProfile: MemoryProfileData | null
  precomputedContext?: string
  onProgress?: (info: AiStreamProgress) => void | Promise<void>
}): Promise<z.infer<typeof GeneratedQuizPayloadSchema>> {
  const runner = options.runner ?? defaultAiRunner
  const weakConcepts =
    options.currentProfile?.concepts
      .filter((c) => c.status === 'weak' || c.status === 'unassessed' || c.status === 'learning')
      .sort((a, b) => a.mastery - b.mastery) ?? []

  const priorityKeywords = [
    ...(options.focusTopic ? [options.focusTopic] : []),
    ...weakConcepts.slice(0, 5).map((c) => c.name),
  ]
  const context = options.precomputedContext ?? selectContextChunks(options.chunks, priorityKeywords)

  const modeInstruction =
    options.mode === 'diagnostic'
      ? '这是首次【摸底测验】，请均匀覆盖资料的核心概念（从基础到关键细节），用于诊断学习者当前知识掌握程度。'
      : options.mode === 'weak_focus'
        ? `这是【薄弱项强化测验】，请重点针对记忆档案中的薄弱/未掌握概念出题：${weakConcepts.map((c) => `${c.name}(${c.mastery}%)`).join('、') || '核心概念'}。`
        : '这是【综合做题巩固】，请结合资料与当前记忆档案，出题检验理解深度与应用能力。'

  const profileHint = options.currentProfile
    ? `当前记忆档案概览（总掌握度 ${options.currentProfile.overallMastery}%）：\n${JSON.stringify(
        options.currentProfile.concepts.slice(0, 15).map((c) => ({
          name: c.name,
          mastery: c.mastery,
          status: c.status,
          misconceptions: c.misconceptions,
        }))
      )}`
    : '当前尚无记忆档案。'

  const systemPrompt = `你是 QCard 的 AI 导师与出题专家。严格输出合法 JSON（不要 Markdown 代码块外多余文字）。
必须使用与资料主要语言一致的语言出题（中文资料用中文，英文资料用英文）。
每道题必须包含字段：
- conceptName: 简短清晰的知识点名称（3-20字）
- conceptDescription: 一句话说明该知识点
- questionType: "mcq"（四选一单选）、"boolean"（判断题）或 "short_answer"（简答题）
- prompt: 题干（若参考资料包含与本题直接相关的图片链接如 ![描述](/api/projects/.../assets/...)，请原样保留该 Markdown 图片语法在题干中）
- options: 当 questionType 为 "mcq" 时提供 4 个选项文本数组；为 "boolean" 时提供 ["正确", "错误"]；为 "short_answer" 时为 []
- correctAnswer: 当 mcq 时必须与 options 中某一项完全一致；当 boolean 时为 "正确" 或 "错误"；当 short_answer 时为简洁标准答案要点
- explanation: 详细解析与资料依据`

  const userPrompt = `项目：${options.projectTitle}
模式：${modeInstruction}
${options.focusTopic ? `指定专题：${options.focusTopic}\n` : ''}目标题数：${options.questionCount} 题（混合单选、判断与少量简答题）
${profileHint}

参考资料内容：
${context}

请返回 JSON 对象：{ "questions": [ ... ] }`

  return runner.completeJson(
    options.target,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    GeneratedQuizPayloadSchema,
    options.cfAiBinding,
    options.onProgress
  )
}

export async function aiEvaluateAndReviseProfile(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiCompletionRunner
  projectTitle: string
  currentProfile: MemoryProfileData | null
  questionsWithAnswers: Array<{
    id: string
    conceptName: string
    questionType: QuestionType
    prompt: string
    correctAnswer: string
    userAnswer: string
    explanation: string
  }>
}): Promise<{
  grades: Array<{ questionId: string; isCorrect: boolean; gradingNote: string }>
  newProfile: MemoryProfileData
  deltaSummary: string
  score: number
}> {
  const runner = options.runner ?? defaultAiRunner

  const systemPrompt = `你是 QCard 的 AI 学习评估师，负责批改测验并构建或修正用户的「记忆档案（Memory Profile）」。
严格输出合法 JSON：
{
  "overallSummary": "面向学习者的总体评价与下一步学习建议",
  "deltaSummary": "本次测验相对于上一版记忆档案的关键变化摘要（若为首次摸底则总结摸底结论）",
  "questionGrades": [
    { "questionId": "...", "isCorrect": true/false, "scoreRatio": 0~1, "gradingNote": "批改点评" }
  ],
  "conceptUpdates": [
    {
      "name": "知识点名称（尽量与原档案或题目的 conceptName 保持一致）",
      "description": "知识点简要描述",
      "suggestedMastery": 0~100 的整数,
      "misconceptions": ["若答错或理解有偏差，指出具体误区；无误区则为空数组"]
    }
  ]
}`

  const userPrompt = `项目：${options.projectTitle}
现有记忆档案：${options.currentProfile ? JSON.stringify(options.currentProfile) : '无（首次摸底建档）'}

本次作答详情：
${JSON.stringify(options.questionsWithAnswers, null, 2)}

请仔细核对每题答案（对简答题请基于语义要点评判，给出 0~1 的 scoreRatio，>=0.6 记为 isCorrect=true），并更新所有涉及到的知识点掌握度。`

  const aiResult = await runner.completeJson(
    options.target,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    EvaluatedQuizPayloadSchema,
    options.cfAiBinding
  )

  const aiGradeMap = new Map(aiResult.questionGrades.map((g) => [g.questionId, g]))
  const grades = options.questionsWithAnswers.map((q) => {
    const graded = aiGradeMap.get(q.id)
    if (q.questionType === 'mcq' || q.questionType === 'boolean') {
      const exact = q.userAnswer.trim().toLowerCase() === q.correctAnswer.trim().toLowerCase()
      return {
        questionId: q.id,
        isCorrect: exact,
        gradingNote: graded?.gradingNote || (exact ? '回答正确' : `正确答案：${q.correctAnswer}`),
      }
    }
    return {
      questionId: q.id,
      isCorrect: graded?.isCorrect ?? false,
      gradingNote: graded?.gradingNote || q.explanation,
    }
  })

  const correctTotal = grades.filter((g) => g.isCorrect).length
  const score = Math.round((correctTotal / Math.max(1, grades.length)) * 100)

  // Merge updated concepts with existing profile concepts so untouched concepts are preserved
  const now = new Date().toISOString()
  const conceptMap = new Map<string, ConceptMastery>()
  for (const existing of options.currentProfile?.concepts ?? []) {
    conceptMap.set(existing.name.toLowerCase(), { ...existing })
  }

  // Track attempts/correct counts from this quiz per concept
  const quizConceptStats = new Map<string, { attempts: number; correct: number }>()
  for (const q of options.questionsWithAnswers) {
    const key = q.conceptName.toLowerCase()
    const prev = quizConceptStats.get(key) ?? { attempts: 0, correct: 0 }
    const isCorrect = grades.find((g) => g.questionId === q.id)?.isCorrect ?? false
    quizConceptStats.set(key, {
      attempts: prev.attempts + 1,
      correct: prev.correct + (isCorrect ? 1 : 0),
    })
  }

  for (const update of aiResult.conceptUpdates) {
    const key = update.name.toLowerCase()
    const prev = conceptMap.get(key)
    const quizStat = quizConceptStats.get(key) ?? { attempts: 1, correct: 0 }
    const nextAttempts = (prev?.attempts ?? 0) + quizStat.attempts
    const nextCorrect = (prev?.correctCount ?? 0) + quizStat.correct
    const blendedMastery = prev
      ? Math.round(prev.mastery * 0.4 + update.suggestedMastery * 0.6)
      : Math.round(update.suggestedMastery)
    const clampedMastery = Math.max(0, Math.min(100, blendedMastery))

    conceptMap.set(key, {
      conceptId: prev?.conceptId ?? crypto.randomUUID(),
      name: prev?.name ?? update.name,
      description: update.description || prev?.description || '',
      mastery: clampedMastery,
      status: computeConceptStatus(clampedMastery, nextAttempts),
      attempts: nextAttempts,
      correctCount: nextCorrect,
      misconceptions:
        update.misconceptions.length > 0
          ? Array.from(new Set(update.misconceptions)).slice(0, 5)
          : quizStat.correct === quizStat.attempts
            ? []
            : (prev?.misconceptions ?? []),
      lastTestedAt: now,
    })
  }

  // Ensure every tested concept is present even if AI omitted one from conceptUpdates
  for (const q of options.questionsWithAnswers) {
    const key = q.conceptName.toLowerCase()
    if (!conceptMap.has(key)) {
      const stat = quizConceptStats.get(key) ?? { attempts: 1, correct: 0 }
      const mastery = Math.round((stat.correct / Math.max(1, stat.attempts)) * 100)
      conceptMap.set(key, {
        conceptId: crypto.randomUUID(),
        name: q.conceptName,
        description: '',
        mastery,
        status: computeConceptStatus(mastery, stat.attempts),
        attempts: stat.attempts,
        correctCount: stat.correct,
        misconceptions: [],
        lastTestedAt: now,
      })
    }
  }

  const concepts = Array.from(conceptMap.values()).sort((a, b) => a.mastery - b.mastery)
  const overallMastery =
    concepts.length > 0
      ? Math.round(concepts.reduce((sum, c) => sum + c.mastery, 0) / concepts.length)
      : score

  return {
    grades,
    newProfile: {
      overallMastery,
      summary: aiResult.overallSummary,
      concepts,
    },
    deltaSummary: aiResult.deltaSummary || aiResult.overallSummary,
    score,
  }
}

export async function aiGenerateFlashcards(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiCompletionRunner
  projectTitle: string
  count: number
  preferWeak: boolean
  cardTypes: Array<'basic' | 'cloze'>
  chunks: Array<{ heading: string; content: string }>
  profile: MemoryProfileData | null
  existingFronts: string[]
}): Promise<z.infer<typeof GeneratedCardsPayloadSchema>> {
  const runner = options.runner ?? defaultAiRunner
  const sortedConcepts = [...(options.profile?.concepts ?? [])].sort((a, b) => a.mastery - b.mastery)
  const priorityConcepts = options.preferWeak
    ? sortedConcepts.filter((c) => c.mastery < 80)
    : sortedConcepts
  const keywords = priorityConcepts.slice(0, 6).map((c) => c.name)
  const context = selectContextChunks(options.chunks, keywords)

  const allowCloze = options.cardTypes.includes('cloze')
  const allowBasic = options.cardTypes.includes('basic')

  const systemPrompt = `你是 QCard 的 Anki 制卡专家，遵循间隔重复制卡原则（原子化、最小信息原则、清晰准确）。
严格输出合法 JSON：
{
  "cards": [
    {
      "conceptName": "关联知识点名称",
      "cardType": "basic" 或 "cloze",
      "front": "问题正面；若为 cloze 则使用 Anki 挖空语法如：TCP 三次握手是为了同步双方的 {{c1::序列号(ISN)}} 并确认双向通信能力。若资料中有关联图片 ![描述](/api/projects/.../assets/...)，可原样附带在正面或背面",
      "back": "答案背面；若为 cloze 则写简洁补充解析或关键提示",
      "tags": ["标签1", "标签2"]
    }
  ]
}
允许的 cardType：${[allowBasic ? 'basic' : null, allowCloze ? 'cloze' : null].filter(Boolean).join('、')}。`

  const userPrompt = `项目：${options.projectTitle}
目标卡片数量：${options.count} 张
记忆档案（优先针对低掌握度和存在误区的知识点制卡）：
${options.profile ? JSON.stringify(sortedConcepts.slice(0, 15)) : '暂无记忆档案，请覆盖核心概念'}

已有卡片正面（请避免重复）：
${options.existingFronts.slice(0, 30).join('\n') || '无'}

资料原文节选：
${context}`

  return runner.completeJson(
    options.target,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    GeneratedCardsPayloadSchema,
    options.cfAiBinding
  )
}
