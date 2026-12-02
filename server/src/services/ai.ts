import {
  type AgentStepLog,
  CF_KNOWN_TEXT_ONLY_MODELS,
  CF_KNOWN_VISION_MODELS,
  type CardAnswerEvaluationResult,
  type ConceptMastery,
  DEFAULT_CF_AI_MODEL,
  DEFAULT_CF_AUX_MODEL,
  type FollowUpSuggestionsMode,
  type MemoryProfileData,
  type OpenAiConfigTestResult,
  type OpenAiTestProbeResult,
  type QuestionType,
  type QuizMode,
  type ReviewRating,
  UserAiConfigSchema,
  computeConceptStatus,
  detectCloudflareAiVision,
} from '@qcard/shared'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { QCardDb, SystemAiConfig } from '../adapters/types.js'
import { systemSettings, users } from '../db/schema.js'

export interface ResolvedAiTarget {
  kind: 'cloudflare_binding' | 'cloudflare_rest' | 'openai_compatible'
  model: string
  supportsVision: boolean
  baseUrl?: string
  apiKey?: string
  cfAccountId?: string
  cfApiToken?: string
}

export interface AgentToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface AgentToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export type AgentContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type AgentChatMessage =
  | { role: 'system' | 'user'; content: string | AgentContentPart[] }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: Array<{
        id: string
        type: 'function'
        function: { name: string; arguments: string }
      }>
    }
  | { role: 'tool'; tool_call_id: string; name: string; content: string }

export interface AgentTurnResult {
  assistantText: string
  reasoningSnippet: string
  reasoningText?: string
  toolCalls: AgentToolCall[]
}

export interface AiStreamProgress {
  reasoning: string
  content: string
}

export interface AiToolRunner {
  runTurn(
    target: ResolvedAiTarget,
    messages: AgentChatMessage[],
    tools: AgentToolDefinition[],
    cfAiBinding?: SystemAiConfig['cfAiBinding'],
    options?: { maxTokens?: number; temperature?: number }
  ): Promise<AgentTurnResult>
  runTurnStream?(
    target: ResolvedAiTarget,
    messages: AgentChatMessage[],
    tools: AgentToolDefinition[],
    cfAiBinding?: SystemAiConfig['cfAiBinding'],
    options?: {
      maxTokens?: number
      temperature?: number
      onProgress?: (progress: AiStreamProgress) => void | Promise<void>
    }
  ): Promise<AgentTurnResult>
}

const AddQuestionArgsSchema = z.object({
  conceptName: z.string().min(1),
  conceptDescription: z.string().default(''),
  questionType: z.enum(['mcq', 'boolean', 'short_answer']),
  prompt: z.string().min(1),
  options: z.array(z.string()).default([]),
  correctAnswer: z.string().min(1),
  explanation: z.string().default(''),
  hint: z.string().default(''),
  sourceChunkIndices: z.array(z.number().int().nonnegative()).optional(),
})

const GradeQuestionArgsSchema = z.object({
  questionId: z.string().min(1),
  isCorrect: z.boolean(),
  gradingNote: z.string().default(''),
})

const UpdateConceptMasteryArgsSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(''),
  suggestedMastery: z.number().min(0).max(100),
  misconceptions: z.array(z.string()).default([]),
})

const CommitMemoryProfileArgsSchema = z.object({
  overallSummary: z.string().min(1),
  deltaSummary: z.string().default(''),
  diagnosticCoverage: z.number().min(0).max(100).optional(),
  coverageNote: z.string().default(''),
  coveredChunkIndices: z.array(z.number().int().nonnegative()).optional(),
})

const ReportCoverageArgsSchema = z.object({
  diagnosticCoverage: z.number().min(0).max(100).optional(),
  coveredChunkIndices: z.array(z.number().int().nonnegative()).optional(),
  coverageNote: z.string().default(''),
})

const PlanFlashcardsArgsSchema = z.object({
  plannedCount: z.number().int().min(1).max(40),
  rationale: z.string().default(''),
})

const CreateFlashcardArgsSchema = z.object({
  conceptName: z.string().min(1),
  cardType: z.enum(['basic', 'cloze']).default('basic'),
  front: z.string().min(1),
  back: z.string().min(1),
  tags: z.array(z.string()).default([]),
})

export type AiModelRole = 'primary' | 'auxiliary'

interface CfVisionCacheEntry {
  supportsVision: boolean
  source: 'catalog' | 'heuristic'
  expiresAt: number
}

const cfVisionCache = new Map<string, CfVisionCacheEntry>()
const CF_VISION_CACHE_TTL_MS = 10 * 60 * 1000

function inferVisionFromCatalogEntry(entry: {
  task?: { id?: string; name?: string; description?: string }
  tags?: string[]
  description?: string
  properties?: Array<{ property_id?: string; value?: string }>
}): boolean | null {
  const haystack = [
    entry.task?.id,
    entry.task?.name,
    entry.task?.description,
    ...(entry.tags ?? []),
    entry.description,
    ...(entry.properties ?? []).flatMap((p) => [p.property_id, p.value]),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  if (!haystack) return null
  if (/(image-to-text|image to text|multimodal|vision|visual|text and image|image input|accepts images)/.test(haystack)) {
    return true
  }
  if (entry.task?.name && /text generation/i.test(entry.task.name)) {
    return false
  }
  return null
}

/** Auto-detects whether a Cloudflare Workers AI model accepts image input via catalog + built-in rules. */
export async function detectCloudflareAiVisionWithCatalog(
  modelId: string,
  systemConfig?: SystemAiConfig
): Promise<{ supportsVision: boolean; source: 'catalog' | 'heuristic' }> {
  const normalized = (modelId || DEFAULT_CF_AI_MODEL).trim().toLowerCase()
  if (CF_KNOWN_VISION_MODELS.has(normalized)) {
    return { supportsVision: true, source: 'catalog' }
  }
  if (CF_KNOWN_TEXT_ONLY_MODELS.has(normalized)) {
    return { supportsVision: false, source: 'catalog' }
  }

  const cached = cfVisionCache.get(normalized)
  if (cached && cached.expiresAt > Date.now()) {
    return { supportsVision: cached.supportsVision, source: cached.source }
  }

  const searchTerm = normalized.split('/').pop() || normalized
  try {
    let entries: Array<{
      id?: string
      name?: string
      description?: string
      task?: { id?: string; name?: string; description?: string }
      tags?: string[]
      properties?: Array<{ property_id?: string; value?: string }>
    }> = []

    if (systemConfig?.cfAiBinding?.models) {
      entries = await systemConfig.cfAiBinding.models({ search: searchTerm, per_page: 20 })
    } else if (systemConfig?.cfAccountId && systemConfig?.cfApiToken) {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${systemConfig.cfAccountId}/ai/models/search?search=${encodeURIComponent(searchTerm)}&per_page=20`,
        {
          headers: {
            Authorization: `Bearer ${systemConfig.cfApiToken}`,
          },
        }
      )
      if (res.ok) {
        const json = (await res.json()) as { result?: typeof entries }
        if (Array.isArray(json.result)) entries = json.result
      }
    }

    const match = entries.find(
      (e) => e.name?.toLowerCase() === normalized || e.id?.toLowerCase() === normalized
    )
    if (match) {
      const catalogFlag = inferVisionFromCatalogEntry(match)
      if (catalogFlag !== null) {
        const resolved: CfVisionCacheEntry = {
          supportsVision: catalogFlag,
          source: 'catalog',
          expiresAt: Date.now() + CF_VISION_CACHE_TTL_MS,
        }
        cfVisionCache.set(normalized, resolved)
        return { supportsVision: resolved.supportsVision, source: resolved.source }
      }
    }
  } catch {
    // Fall back to deterministic name pattern matching when catalog lookup is unavailable
  }

  const heuristic: CfVisionCacheEntry = {
    supportsVision: detectCloudflareAiVision(normalized),
    source: 'heuristic',
    expiresAt: Date.now() + 60_000,
  }
  cfVisionCache.set(normalized, heuristic)
  return { supportsVision: heuristic.supportsVision, source: heuristic.source }
}

export interface SystemDefaultAiResolution {
  mode: 'cloudflare_ai' | 'openai_compatible'
  baseUrl: string
  apiKey: string
  hasApiKey: boolean
  model: string
  auxModel: string
  supportsVision: boolean
  hasCfBinding: boolean
}

export async function readSystemDefaultAiConfig(
  db: QCardDb,
  systemConfig: SystemAiConfig
): Promise<SystemDefaultAiResolution> {
  const settingsRows = await db.select().from(systemSettings)
  const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value]))
  return resolveSystemDefaultAiFromMap(settingsMap, systemConfig)
}

async function resolveSystemDefaultAiFromMap(
  settingsMap: Map<string, string>,
  systemConfig: SystemAiConfig
): Promise<SystemDefaultAiResolution> {
  const dbMode = settingsMap.get('system_ai_mode')
  const dbBaseUrl = settingsMap.get('system_ai_base_url') || systemConfig.aiBaseUrl || ''
  const storedApiKey = settingsMap.get('system_ai_api_key') ?? ''
  const dbApiKey = storedApiKey || systemConfig.aiApiKey || ''
  const dbPrimaryModel = settingsMap.get('system_ai_model') || systemConfig.aiModel || ''
  const dbAuxModel = settingsMap.get('system_ai_aux_model') || systemConfig.aiAuxModel || ''
  const hasCfCreds = Boolean(systemConfig.cfAiBinding || (systemConfig.cfAccountId && systemConfig.cfApiToken))

  const explicitOpenAi = dbMode === 'openai_compatible'
  const fallbackOpenAi = !systemConfig.cfAiBinding && Boolean(dbBaseUrl && dbApiKey) && dbMode !== 'cloudflare_ai'
  const mode: 'cloudflare_ai' | 'openai_compatible' =
    explicitOpenAi || fallbackOpenAi || !hasCfCreds ? 'openai_compatible' : 'cloudflare_ai'

  const effectiveModel =
    mode === 'cloudflare_ai' ? dbPrimaryModel || DEFAULT_CF_AI_MODEL : dbPrimaryModel || 'gpt-4o-mini'
  const effectiveAuxModel =
    mode === 'cloudflare_ai' ? dbAuxModel || DEFAULT_CF_AUX_MODEL : dbAuxModel

  let supportsVision = false
  if (mode === 'cloudflare_ai') {
    const cfCheck = await detectCloudflareAiVisionWithCatalog(effectiveModel, systemConfig)
    supportsVision = cfCheck.supportsVision
  } else {
    supportsVision = settingsMap.has('system_ai_supports_vision')
      ? settingsMap.get('system_ai_supports_vision') === 'true'
      : Boolean(systemConfig.aiSupportsVision)
  }

  return {
    mode,
    baseUrl: dbBaseUrl,
    apiKey: dbApiKey,
    hasApiKey: Boolean(dbApiKey),
    model: effectiveModel,
    auxModel: effectiveAuxModel,
    supportsVision,
    hasCfBinding: Boolean(systemConfig.cfAiBinding),
  }
}

export async function resolveUserAiTarget(
  db: QCardDb,
  userId: string,
  systemConfig: SystemAiConfig,
  role: AiModelRole = 'primary'
): Promise<ResolvedAiTarget> {
  const [userRow] = await db
    .select({ aiConfigJson: users.aiConfigJson })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)

  const settingsRows = await db.select().from(systemSettings)
  const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value]))
  const pickModel = (primary?: string, aux?: string, fallback?: string): string =>
    role === 'auxiliary' ? aux || primary || fallback || '' : primary || fallback || ''

  if (userRow?.aiConfigJson) {
    try {
      const parsed = UserAiConfigSchema.parse(JSON.parse(userRow.aiConfigJson))
      if (parsed.mode === 'openai_compatible' && parsed.baseUrl && parsed.apiKey) {
        const model = pickModel(parsed.model, parsed.auxModel, 'gpt-4o-mini')
        return {
          kind: 'openai_compatible',
          baseUrl: parsed.baseUrl.replace(/\/+$/, ''),
          apiKey: parsed.apiKey,
          model,
          supportsVision: role === 'primary' ? Boolean(parsed.supportsVision) : false,
        }
      }
      if (parsed.mode === 'cloudflare_ai') {
        const cfModel =
          role === 'auxiliary'
            ? parsed.auxModel || systemConfig.aiAuxModel || DEFAULT_CF_AUX_MODEL
            : parsed.model || systemConfig.aiModel || DEFAULT_CF_AI_MODEL
        const cfVision =
          role === 'primary'
            ? (await detectCloudflareAiVisionWithCatalog(cfModel, systemConfig)).supportsVision
            : false
        if (systemConfig.cfAiBinding) {
          return { kind: 'cloudflare_binding', model: cfModel, supportsVision: cfVision }
        }
        if (systemConfig.cfAccountId && systemConfig.cfApiToken) {
          return {
            kind: 'cloudflare_rest',
            model: cfModel,
            supportsVision: cfVision,
            cfAccountId: systemConfig.cfAccountId,
            cfApiToken: systemConfig.cfApiToken,
          }
        }
      }
    } catch {
      // Ignore malformed user config and fall through to system config
    }
  }

  const sys = await resolveSystemDefaultAiFromMap(settingsMap, systemConfig)
  const sysVision = role === 'primary' ? sys.supportsVision : false

  if (sys.mode === 'openai_compatible' && sys.baseUrl && sys.apiKey) {
    return {
      kind: 'openai_compatible',
      baseUrl: sys.baseUrl.replace(/\/+$/, ''),
      apiKey: sys.apiKey,
      model: pickModel(sys.model, sys.auxModel, 'gpt-4o-mini'),
      supportsVision: sysVision,
    }
  }

  if (systemConfig.cfAiBinding) {
    const cfModel = role === 'auxiliary' ? sys.auxModel || DEFAULT_CF_AUX_MODEL : sys.model || DEFAULT_CF_AI_MODEL
    return {
      kind: 'cloudflare_binding',
      model: cfModel,
      supportsVision: role === 'primary' ? sys.supportsVision : false,
    }
  }

  if (sys.baseUrl && sys.apiKey) {
    return {
      kind: 'openai_compatible',
      baseUrl: sys.baseUrl.replace(/\/+$/, ''),
      apiKey: sys.apiKey,
      model: pickModel(sys.model, sys.auxModel, 'gpt-4o-mini'),
      supportsVision: sysVision,
    }
  }

  if (systemConfig.cfAccountId && systemConfig.cfApiToken) {
    const cfModel = role === 'auxiliary' ? sys.auxModel || DEFAULT_CF_AUX_MODEL : sys.model || DEFAULT_CF_AI_MODEL
    return {
      kind: 'cloudflare_rest',
      model: cfModel,
      supportsVision: role === 'primary' ? sys.supportsVision : false,
      cfAccountId: systemConfig.cfAccountId,
      cfApiToken: systemConfig.cfApiToken,
    }
  }

  throw new Error(
    '尚未配置 AI 模型服务。请在环境变量中设置 AI_BASE_URL / AI_API_KEY，或在「个人设置 / 管理员设置」中配置模型，或使用 Cloudflare Workers AI 部署。'
  )
}

export async function resolveEffectiveUserCapabilities(
  db: QCardDb,
  userId: string,
  systemConfig: SystemAiConfig
): Promise<{
  hasCloudflareAiBinding: boolean
  hasSystemOpenAi: boolean
  supportsVision: boolean
  systemSupportsVision: boolean
  followUpSuggestionsEnabled: boolean
  systemFollowUpSuggestionsEnabled: boolean
  effectiveMode: 'cloudflare_ai' | 'openai_compatible' | 'unconfigured'
  effectiveModel: string
}> {
  const sys = await readSystemDefaultAiConfig(db, systemConfig)
  const [sysSuggRow] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, 'follow_up_suggestions_enabled'))
    .limit(1)
  const systemFollowUpSuggestionsEnabled = sysSuggRow ? sysSuggRow.value !== 'false' : true

  const [userRow] = await db
    .select({ aiConfigJson: users.aiConfigJson })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  let userSuggestionsPref: FollowUpSuggestionsMode = 'system'
  if (userRow?.aiConfigJson) {
    try {
      const parsed = JSON.parse(userRow.aiConfigJson) as { followUpSuggestions?: unknown }
      if (parsed.followUpSuggestions === 'enabled' || parsed.followUpSuggestions === 'disabled') {
        userSuggestionsPref = parsed.followUpSuggestions
      }
    } catch {
      // Ignore malformed JSON
    }
  }
  const followUpSuggestionsEnabled =
    userSuggestionsPref === 'enabled'
      ? true
      : userSuggestionsPref === 'disabled'
        ? false
        : systemFollowUpSuggestionsEnabled

  try {
    const target = await resolveUserAiTarget(db, userId, systemConfig, 'primary')
    return {
      hasCloudflareAiBinding: Boolean(systemConfig.cfAiBinding),
      hasSystemOpenAi: Boolean(systemConfig.aiBaseUrl && systemConfig.aiApiKey),
      supportsVision: target.supportsVision,
      systemSupportsVision: sys.supportsVision,
      followUpSuggestionsEnabled,
      systemFollowUpSuggestionsEnabled,
      effectiveMode: target.kind === 'openai_compatible' ? 'openai_compatible' : 'cloudflare_ai',
      effectiveModel: target.model,
    }
  } catch {
    return {
      hasCloudflareAiBinding: Boolean(systemConfig.cfAiBinding),
      hasSystemOpenAi: Boolean(systemConfig.aiBaseUrl && systemConfig.aiApiKey),
      supportsVision: false,
      systemSupportsVision: sys.supportsVision,
      followUpSuggestionsEnabled,
      systemFollowUpSuggestionsEnabled,
      effectiveMode: 'unconfigured',
      effectiveModel: '',
    }
  }
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return {}
    return JSON.parse(trimmed) as Record<string, unknown>
  }
  return {}
}

function extractThinkSnippet(
  rawText: string,
  options?: { streaming?: boolean }
): { cleanText: string; reasoning: string } {
  const thinks: string[] = []
  let cleanText = rawText
    .replace(/<(?:think|thinking)>([\s\S]*?)<\/(?:think|thinking)>/gi, (_full, inner: string) => {
      if (inner.trim()) thinks.push(inner.trim())
      return ''
    })
    .trim()

  // Handle truncated/unclosed <think> when streaming or when max_tokens cuts off before </think>
  const unclosedMatch = cleanText.match(/^\s*<(?:think|thinking)>([\s\S]*)$/i)
  if (unclosedMatch) {
    if (unclosedMatch[1]?.trim()) thinks.push(unclosedMatch[1].trim())
    cleanText = ''
  } else if (
    options?.streaming &&
    /^\s*<(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?)?$/i.test(cleanText)
  ) {
    // Avoid flashing partial opening <think> tag tokens before the full tag arrives
    cleanText = ''
  }

  return {
    cleanText,
    reasoning: thinks.join('\n\n'),
  }
}

interface ByteReadableStream {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>
  }
}

function isReadableByteStream(val: unknown): val is ByteReadableStream {
  return Boolean(val && typeof val === 'object' && typeof (val as ByteReadableStream).getReader === 'function')
}

export async function consumeSseReasoningStream(
  stream: ByteReadableStream,
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
): Promise<AgentTurnResult> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let explicitReasoning = ''
  let rawContent = ''
  let lastNotifiedReasoning = ''
  let lastNotifiedContent = ''
  let lastNotifyMs = 0

  const maybeNotify = async (force = false) => {
    const tagSplit = extractThinkSnippet(rawContent, { streaming: !force })
    const combinedReasoning = [explicitReasoning.trim(), tagSplit.reasoning.trim()]
      .filter(Boolean)
      .join('\n\n')
    const cleanContent = tagSplit.cleanText
    if (combinedReasoning === lastNotifiedReasoning && cleanContent === lastNotifiedContent) {
      return
    }
    const now = Date.now()
    const isFirstReasoning = !lastNotifiedReasoning && Boolean(combinedReasoning)
    const isFirstContent = !lastNotifiedContent && Boolean(cleanContent)
    if (!force && !isFirstReasoning && !isFirstContent && now - lastNotifyMs < 250) {
      return
    }
    lastNotifyMs = now
    lastNotifiedReasoning = combinedReasoning
    lastNotifiedContent = cleanContent
    await onProgress?.({ reasoning: combinedReasoning, content: cleanContent })
  }

  const processLine = async (rawLine: string) => {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith(':')) return
    const payloadStr = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed
    if (!payloadStr || payloadStr === '[DONE]') return

    let chunk: {
      response?: string
      reasoning_content?: string
      reasoning?: string
      thinking?: string
      choices?: Array<{
        delta?: {
          content?: string | null
          reasoning_content?: string | null
          reasoning?: string | null
          thinking?: string | null
        }
        message?: {
          content?: string | null
          reasoning_content?: string | null
          reasoning?: string | null
          thinking?: string | null
        }
      }>
    }
    try {
      chunk = JSON.parse(payloadStr) as typeof chunk
    } catch {
      return
    }

    const delta = chunk.choices?.[0]?.delta
    const deltaReasoning =
      delta?.reasoning_content ??
      delta?.reasoning ??
      delta?.thinking ??
      chunk.reasoning_content ??
      chunk.reasoning ??
      chunk.thinking
    const deltaContent = delta?.content ?? chunk.response

    if (typeof deltaReasoning === 'string' && deltaReasoning.length > 0) {
      explicitReasoning += deltaReasoning
    }
    if (typeof deltaContent === 'string' && deltaContent.length > 0) {
      rawContent += deltaContent
    }

    // Fallback if provider only includes full message at stream end
    const msg = chunk.choices?.[0]?.message
    if (!delta && msg) {
      if (!explicitReasoning) {
        const mr = msg.reasoning_content ?? msg.reasoning ?? msg.thinking
        if (typeof mr === 'string' && mr) explicitReasoning = mr
      }
      if (!rawContent && typeof msg.content === 'string' && msg.content) {
        rawContent = msg.content
      }
    }

    await maybeNotify(false)
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      await processLine(line)
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) {
    await processLine(buffer)
  }

  await maybeNotify(true)

  const { cleanText, reasoning } = extractThinkSnippet(rawContent)
  const finalReasoning = [explicitReasoning.trim(), reasoning.trim()].filter(Boolean).join('\n\n')
  return {
    assistantText: cleanText,
    reasoningSnippet: finalReasoning.slice(0, 240),
    reasoningText: finalReasoning,
    toolCalls: [],
  }
}

function normalizeProviderResponse(resp: unknown): AgentTurnResult {
  const data = (resp ?? {}) as {
    response?: string | null
    reasoning_content?: string | null
    reasoning?: string | null
    tool_calls?: Array<{
      id?: string
      name?: string
      arguments?: unknown
      function?: { name?: string; arguments?: unknown }
    }>
    choices?: Array<{
      message?: {
        content?: string | null
        reasoning_content?: string | null
        reasoning?: string | null
        thinking?: string | null
        tool_calls?: Array<{
          id?: string
          name?: string
          arguments?: unknown
          function?: { name?: string; arguments?: unknown }
        }>
      }
    }>
  }

  const msg = data.choices?.[0]?.message
  const rawContent = msg?.content ?? (typeof data.response === 'string' ? data.response : '') ?? ''
  const { cleanText, reasoning } = extractThinkSnippet(rawContent)
  const rawReasoning =
    msg?.reasoning_content?.trim() ||
    msg?.reasoning?.trim() ||
    msg?.thinking?.trim() ||
    data.reasoning_content?.trim() ||
    data.reasoning?.trim() ||
    reasoning
  const rawCalls = msg?.tool_calls ?? data.tool_calls ?? []

  const toolCalls: AgentToolCall[] = []
  for (let i = 0; i < rawCalls.length; i++) {
    const tc = rawCalls[i]!
    const name = tc.function?.name ?? tc.name ?? ''
    if (!name) continue
    const rawArgs = tc.function ? tc.function.arguments : tc.arguments
    try {
      toolCalls.push({
        id: tc.id || `call_${crypto.randomUUID().slice(0, 8)}_${i}`,
        name,
        arguments: parseToolArgs(rawArgs),
      })
    } catch {
      // Skip unparseable tool call so caller can inform model via tool error if needed
    }
  }

  return {
    assistantText: cleanText,
    reasoningSnippet: rawReasoning.slice(0, 240),
    reasoningText: rawReasoning,
    toolCalls,
  }
}

function buildOpenAiEndpoint(target: ResolvedAiTarget): { endpoint: string; apiKey: string } {
  const endpoint =
    target.kind === 'cloudflare_rest'
      ? `https://api.cloudflare.com/client/v4/accounts/${target.cfAccountId}/ai/v1/chat/completions`
      : target.baseUrl!.endsWith('/chat/completions')
        ? target.baseUrl!
        : `${target.baseUrl}/chat/completions`
  const apiKey = (target.kind === 'cloudflare_rest' ? target.cfApiToken : target.apiKey) ?? ''
  return { endpoint, apiKey }
}

function toOpenAiTools(tools: AgentToolDefinition[]) {
  return tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }))
}

async function runSingleAiTurn(
  target: ResolvedAiTarget,
  messages: AgentChatMessage[],
  tools: AgentToolDefinition[],
  cfAiBinding?: SystemAiConfig['cfAiBinding'],
  options?: {
    maxTokens?: number
    temperature?: number
    stream?: boolean
    onProgress?: (progress: AiStreamProgress) => void | Promise<void>
  }
): Promise<AgentTurnResult> {
  const maxTokens = options?.maxTokens ?? 4096
  const temperature = options?.temperature ?? 0.3
  const openAiTools = toOpenAiTools(tools)
  const useStream = Boolean(options?.stream) && openAiTools.length === 0

  if (target.kind === 'cloudflare_binding') {
    if (!cfAiBinding) throw new Error('Cloudflare AI binding 不可用')
    const payload: Record<string, unknown> = {
      messages,
      max_tokens: maxTokens,
      temperature,
    }
    if (openAiTools.length > 0) payload.tools = openAiTools
    if (useStream) payload.stream = true
    const resp = await cfAiBinding.run(target.model, payload)
    if (useStream && isReadableByteStream(resp)) {
      return consumeSseReasoningStream(resp, options?.onProgress)
    }
    return normalizeProviderResponse(resp)
  }

  const { endpoint, apiKey } = buildOpenAiEndpoint(target)
  const reqBody: Record<string, unknown> = {
    model: target.model,
    messages,
    max_tokens: maxTokens,
    temperature,
  }
  if (openAiTools.length > 0) {
    reqBody.tools = openAiTools
    reqBody.tool_choice = 'auto'
  }
  if (useStream) {
    reqBody.stream = true
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(reqBody),
  })

  if (!res.ok) {
    // Some OpenAI-compatible gateways reject stream=true; fallback transparently to non-stream
    if (useStream && (res.status === 400 || res.status === 422)) {
      return runSingleAiTurn(target, messages, tools, cfAiBinding, { maxTokens, stream: false })
    }
    const errText = await res.text()
    throw new Error(`AI 服务请求失败 (${res.status}): ${errText}`)
  }

  const contentType = res.headers.get('content-type') || ''
  if (useStream && contentType.includes('text/event-stream') && res.body && isReadableByteStream(res.body)) {
    return consumeSseReasoningStream(res.body, options?.onProgress)
  }

  const json = await res.json()
  return normalizeProviderResponse(json)
}

export const defaultAiToolRunner: AiToolRunner = {
  runTurn(target, messages, tools, cfAiBinding, options) {
    return runSingleAiTurn(target, messages, tools, cfAiBinding, {
      maxTokens: options?.maxTokens,
      temperature: options?.temperature,
      stream: false,
    })
  },
  runTurnStream(target, messages, tools, cfAiBinding, options) {
    return runSingleAiTurn(target, messages, tools, cfAiBinding, {
      maxTokens: options?.maxTokens,
      temperature: options?.temperature,
      stream: true,
      onProgress: options?.onProgress,
    })
  },
}

export interface KnowledgeChunkItem {
  id?: string
  chunkIndex: number
  heading: string
  content: string
  filename?: string
  projectId?: string
  projectTitle?: string
}

function buildKnowledgeTools(): AgentToolDefinition[] {
  return [
    {
      name: 'list_knowledge_sections',
      description: '列出项目知识库中的所有文档章节目录和分块索引，便于决定接下来读取哪些章节。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'read_knowledge_chunks',
      description: '按分块索引读取知识库完整原文内容（含 Markdown 配图链接）。每次最多传入 4 个索引。',
      parameters: {
        type: 'object',
        properties: {
          indices: {
            type: 'array',
            items: { type: 'integer' },
            description: '要读取的分块编号数组，例如 [0, 1, 2]',
          },
        },
        required: ['indices'],
      },
    },
    {
      name: 'search_knowledge',
      description: '按关键词在全部知识库分块中检索相关段落，返回命中的分块索引及摘要。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '检索关键词' },
        },
        required: ['keyword'],
      },
    },
  ]
}

function executeKnowledgeTool(
  name: string,
  args: Record<string, unknown>,
  chunks: KnowledgeChunkItem[],
  coveredChunkIndices?: Set<number>
): { handled: boolean; resultText: string; logSummary?: string; readIndices?: number[] } {
  if (name === 'list_knowledge_sections') {
    const hasCoverage = Boolean(coveredChunkIndices && coveredChunkIndices.size > 0)
    const uncoveredIndices: number[] = []
    const toc = chunks.map((c, idx) => {
      const isCovered = coveredChunkIndices?.has(idx) ?? false
      if (!isCovered) uncoveredIndices.push(idx)
      const tag = hasCoverage ? (isCovered ? ' [已摸底]' : ' [未摸底 ★ 优先]') : ''
      const projLabel = c.projectTitle ? `[项目：${c.projectTitle}] ` : ''
      return `[${idx}] ${projLabel}${c.filename ? `${c.filename} / ` : ''}${c.heading || '正文'}${tag} (${c.content.length}字)`
    })
    return {
      handled: true,
      resultText: JSON.stringify({
        totalChunks: chunks.length,
        ...(hasCoverage
          ? {
              coveredChunks: coveredChunkIndices!.size,
              uncoveredChunks: uncoveredIndices.length,
              recommendedStartIndices: uncoveredIndices.slice(0, 8),
            }
          : {}),
        sections: toc,
      }),
      logSummary: hasCoverage
        ? `扫描知识库目录（${uncoveredIndices.length}/${chunks.length} 个分块待摸底）`
        : `查看知识库目录（共 ${chunks.length} 个分块）`,
    }
  }

  if (name === 'read_knowledge_chunks') {
    const rawIndices = Array.isArray(args.indices) ? args.indices : []
    const indices = rawIndices
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n) && n >= 0 && n < chunks.length)
      .slice(0, 4)
    const items = indices.map((idx) => ({
      index: idx,
      ...(chunks[idx]!.projectId ? { projectId: chunks[idx]!.projectId, projectTitle: chunks[idx]!.projectTitle } : {}),
      ...(chunks[idx]!.filename ? { filename: chunks[idx]!.filename } : {}),
      heading: chunks[idx]!.heading,
      content: chunks[idx]!.content,
    }))
    return {
      handled: true,
      resultText: JSON.stringify({ chunks: items }),
      logSummary: `阅读分块 ${indices.map((i) => `[${i}] ${chunks[i]!.heading}`).join('、')}`,
      readIndices: indices,
    }
  }

  if (name === 'search_knowledge') {
    const keyword = String(args.keyword ?? '').trim().toLowerCase()
    const matches = chunks
      .map((c, idx) => ({ idx, c }))
      .filter(({ c }) => !keyword || c.heading.toLowerCase().includes(keyword) || c.content.toLowerCase().includes(keyword))
      .slice(0, 8)
      .map(({ idx, c }) => ({
        index: idx,
        ...(c.projectId ? { projectId: c.projectId, projectTitle: c.projectTitle } : {}),
        ...(c.filename ? { filename: c.filename } : {}),
        heading: c.heading,
        snippet: c.content.slice(0, 220),
      }))
    return {
      handled: true,
      resultText: JSON.stringify({ keyword, matches }),
      logSummary: `检索关键词「${keyword}」命中 ${matches.length} 处`,
    }
  }

  return { handled: false, resultText: '' }
}

function appendAssistantAndToolMessages(
  messages: AgentChatMessage[],
  turn: AgentTurnResult,
  toolOutputs: Array<{ id: string; name: string; output: string }>
) {
  messages.push({
    role: 'assistant',
    content: turn.assistantText || null,
    tool_calls: turn.toolCalls.map((tc) => ({
      id: tc.id,
      type: 'function',
      function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
    })),
  })
  for (const out of toolOutputs) {
    messages.push({
      role: 'tool',
      tool_call_id: out.id,
      name: out.name,
      content: out.output,
    })
  }
}

export interface AgentStepExecutor {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>
}

export interface GeneratedQuestionRecord {
  conceptName: string
  conceptDescription: string
  questionType: QuestionType
  prompt: string
  options: string[]
  correctAnswer: string
  explanation: string
  hint: string
  sourceChunkIds: string[]
}

export async function runQuizAgent(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  stepExecutor?: AgentStepExecutor
  projectTitle: string
  mode: QuizMode
  questionCount: number
  focusTopic?: string
  chunks: KnowledgeChunkItem[]
  currentProfile: MemoryProfileData | null
  previousConcepts?: string[]
  previousCoveredChunkIds?: string[]
  onQuestionAdded?: (question: GeneratedQuestionRecord, orderIndex: number) => Promise<void>
  onLogUpdate?: (logs: AgentStepLog[]) => Promise<void>
}): Promise<{ questions: GeneratedQuestionRecord[]; summary: string }> {
  const runner = options.runner ?? defaultAiToolRunner
  const stepExec: AgentStepExecutor = options.stepExecutor ?? {
    do: async (_name, fn) => fn(),
  }

  const weakConcepts =
    options.currentProfile?.concepts
      .filter((c) => c.status === 'weak' || c.status === 'unassessed' || c.status === 'learning')
      .sort((a, b) => a.mastery - b.mastery) ?? []

  const isIncrementalDiagnostic = options.mode === 'diagnostic' && Boolean(options.currentProfile)
  const coveredConceptNames = Array.from(
    new Set([
      ...(options.currentProfile?.concepts.map((c) => c.name.trim()) ?? []),
      ...(options.previousConcepts?.map((c) => c.trim()) ?? []),
    ])
  ).filter(Boolean)

  const prevChunkIdSet = new Set(options.previousCoveredChunkIds ?? [])
  const coveredChunkIndices = new Set<number>()
  options.chunks.forEach((chunk, idx) => {
    if (chunk.id && prevChunkIdSet.has(chunk.id)) {
      coveredChunkIndices.add(idx)
    }
  })
  if (coveredConceptNames.length > 0) {
    const matchedIds = collectKeywordMatchedChunkIds(options.chunks, coveredConceptNames)
    options.chunks.forEach((chunk, idx) => {
      const key = chunk.id ?? String(idx)
      if (matchedIds.has(key)) coveredChunkIndices.add(idx)
    })
  }
  const uncoveredSections = options.chunks
    .map((c, idx) => ({ idx, title: c.heading || `分块 ${idx + 1}` }))
    .filter((item) => !coveredChunkIndices.has(item.idx))

  const ts0 = new Date().toISOString()
  let logs: AgentStepLog[] = [
    {
      step: 'agent_planning',
      title: '初始化出题 Agent 与策略',
      status: 'done',
      detail: isIncrementalDiagnostic
        ? `启动增量摸底 Agent（已建档 ${options.currentProfile?.concepts.length ?? 0} 个知识点，待探索 ${uncoveredSections.length}/${options.chunks.length} 个分块）`
        : options.mode === 'diagnostic'
          ? `无历史记忆档案，启动首次摸底诊断 Agent（目标 ${options.questionCount} 题，知识库共 ${options.chunks.length} 个分块）`
          : `已读取记忆档案（综合掌握度 ${Math.round(options.currentProfile?.overallMastery ?? 0)}%），模型：${options.target.model}`,
      items: isIncrementalDiagnostic
        ? uncoveredSections.slice(0, 5).map((u) => `待摸底分块 [${u.idx}]：${u.title}`)
        : weakConcepts.slice(0, 5).map((c) => `关注薄弱点：${c.name} (${Math.round(c.mastery)}%)`),
      updatedAt: ts0,
    },
    {
      step: 'agent_exploring',
      title: 'Agent 自主检索与阅读资料',
      status: 'running',
      detail: '等待 Agent 调用知识库工具...',
      updatedAt: ts0,
    },
    {
      step: 'agent_drafting',
      title: 'Agent 调用工具逐题生成题目',
      status: 'pending',
      detail: `目标 ${options.questionCount} 题`,
      updatedAt: ts0,
    },
    {
      step: 'agent_finalizing',
      title: '完成测验构建并就绪',
      status: 'pending',
      detail: '等待 Agent 调用 finish_quiz...',
      updatedAt: ts0,
    },
  ]

  const patchLog = async (stepName: string, patch: Partial<AgentStepLog>) => {
    const now = new Date().toISOString()
    logs = logs.map((s) => (s.step === stepName ? { ...s, ...patch, updatedAt: now } : s))
    if (options.onLogUpdate) {
      await options.onLogUpdate(logs)
    }
  }

  await options.onLogUpdate?.(logs)

  const tools: AgentToolDefinition[] = [
    ...buildKnowledgeTools(),
    {
      name: 'add_quiz_question',
      description: '向当前测验添加一道结构化题目（每次调用添加 1 道题，严格校验字段）。',
      parameters: {
        type: 'object',
        properties: {
          conceptName: { type: 'string', description: '知识点名称（3-20字）' },
          conceptDescription: { type: 'string', description: '一句话说明该知识点' },
          questionType: { type: 'string', enum: ['mcq', 'boolean', 'short_answer'] },
          prompt: {
            type: 'string',
            description:
              '纯净的题干正文。严禁将做题提示、解题步骤、公式口诀或答案线索（如“提示：...”、“方法：...”、“最高位照抄，其余各位...”等）写进题干！必须留出独立思考空间；如需配图可原样放入 ![描述](/api/projects/.../assets/...)',
          },
          hint: {
            type: 'string',
            description:
              '独立于题干的做题提示（仅在用户主动点击“查看提示”时弹窗展示）：点明关键切入点、相关公式或思路方向，但不要直接说出答案',
          },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: 'mcq 提供 4 个选项；boolean 提供 ["正确", "错误"]；short_answer 提供 []',
          },
          correctAnswer: {
            type: 'string',
            description: 'mcq 必须与 options 某一项完全一致；boolean 为 "正确" 或 "错误"；short_answer 为参考要点',
          },
          explanation: { type: 'string', description: '详细解析与资料依据' },
          sourceChunkIndices: {
            type: 'array',
            items: { type: 'integer' },
            description: '可选：本题直接考查的知识分块编号数组，例如 [3, 4]',
          },
        },
        required: ['conceptName', 'questionType', 'prompt', 'hint', 'options', 'correctAnswer', 'explanation'],
      },
    },
    {
      name: 'finish_quiz',
      description: '当所有题目都已通过 add_quiz_question 添加完毕后调用此工具结束出题。',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: '本次出题覆盖知识点总结' },
        },
        required: ['summary'],
      },
    },
  ]

  const modePrompt = isIncrementalDiagnostic
    ? `这是【增量摸底诊断测验】：用户知识库较大，已有记忆档案（已评估 ${coveredConceptNames.length} 个知识点，综合掌握度 ${Math.round(options.currentProfile?.overallMastery ?? 0)}%）。请先调用 list_knowledge_sections，**务必优先读取标注为 [未摸底 ★ 优先] 的分块或 recommendedStartIndices 中的全新章节**，专门考察尚未评估过的新知识点以补全知识地图；严禁重复出已摸底的概念（仅当全部章节均已覆盖时才补充抽查）。`
    : options.mode === 'diagnostic'
      ? '这是首次【摸底诊断测验】，请先调用 list_knowledge_sections 浏览完整资料目录，再用 read_knowledge_chunks 抽样阅读不同章节，均匀覆盖核心知识点来出题。'
      : options.mode === 'weak_focus'
        ? `这是【薄弱项强化测验】，请重点检索并阅读这些薄弱知识点所在章节：${weakConcepts.map((c) => `${c.name}(${c.mastery}%)`).join('、') || '核心概念'}。`
        : '这是【综合巩固做题】，请结合记忆档案自主阅读不同章节并出题。'

  const profileSummaryLine = options.currentProfile
    ? `当前记忆档案（综合掌握度 ${Math.round(options.currentProfile.overallMastery)}%，已建档 ${options.currentProfile.concepts.length} 个知识点）：${options.currentProfile.concepts
        .slice(0, 40)
        .map((c) => `${c.name}(${Math.round(c.mastery)}%)`)
        .join('、')}`
    : '当前尚无记忆档案。'

  const avoidLine =
    isIncrementalDiagnostic && coveredConceptNames.length > 0
      ? `\n已考过的知识点列表（请优先避开并挖掘新概念）：${coveredConceptNames.slice(0, 50).join('、')}`
      : ''

  const messages: AgentChatMessage[] = [
    {
      role: 'system',
      content: `你是 QCard 的自主出题 Agent。你必须通过调用工具完成任务，绝对不要直接在回复里输出 JSON 文本！
工作流程：
1. 先调用 list_knowledge_sections 了解资料全貌，再按需调用 read_knowledge_chunks 或 search_knowledge 阅读相关内容（不要凭空编造）。
2. 每构思好一道题，就调用 add_quiz_question 工具写入题库，直到达到目标题数 ${options.questionCount} 题。
3. 全部出完后调用 finish_quiz 工具结束任务。
题干纯净度规范：
- 题干（prompt）只描述问题本身与必要已知条件，**绝对不要**在 prompt 中夹带“提示：...”、步骤口诀或解题引导（例如不要写“最高位照抄，其余各位异或”或“先提取公因子再化简”）。
- 每道题必须把思路引导单独写进 **hint** 字段，供用户在卡壳时手动点击按钮弹窗查看。
语言要求：与资料主要语言保持一致；题型请混合 mcq、boolean 与少量 short_answer。`,
    },
    {
      role: 'user',
      content: `项目：${options.projectTitle}
策略：${modePrompt}
${options.focusTopic ? `指定考核主题：${options.focusTopic}\n` : ''}目标题数：${options.questionCount} 题
${profileSummaryLine}${avoidLine}

请开始调用工具查看资料并逐题出题。`,
    },
  ]

  const addedQuestions: GeneratedQuestionRecord[] = []
  const exploreLogs: string[] = []
  let lastReadChunkIndices: number[] = []
  let quizSummary = ''
  let finished = false
  let nudged = false
  const maxTurns = Math.max(12, options.questionCount + 8)

  for (let turn = 0; turn < maxTurns && !finished; turn++) {
    const turnResult = await stepExec.do(`quiz-agent-turn-${turn}`, async () =>
      runner.runTurn(options.target, messages, tools, options.cfAiBinding)
    )

    if (turnResult.toolCalls.length === 0) {
      if (addedQuestions.length >= Math.min(1, options.questionCount)) {
        finished = true
        quizSummary = turnResult.assistantText || `已完成 ${addedQuestions.length} 道题目`
        break
      }
      if (!nudged) {
        nudged = true
        messages.push({ role: 'assistant', content: turnResult.assistantText || '...' })
        messages.push({
          role: 'user',
          content: '请不要直接回复文字，请立即调用 list_knowledge_sections / read_knowledge_chunks / add_quiz_question 工具来完成出题。',
        })
        continue
      }
      throw new Error('AI 未能调用出题工具生成题目，请更换支持 Tool Calling 的模型或重试')
    }

    const toolOutputs: Array<{ id: string; name: string; output: string }> = []
    for (const tc of turnResult.toolCalls) {
      const kRes = executeKnowledgeTool(
        tc.name,
        tc.arguments,
        options.chunks,
        isIncrementalDiagnostic ? coveredChunkIndices : undefined
      )
      if (kRes.handled) {
        if (kRes.logSummary) exploreLogs.push(kRes.logSummary)
        if (kRes.readIndices && kRes.readIndices.length > 0) {
          lastReadChunkIndices = kRes.readIndices
        }
        toolOutputs.push({ id: tc.id, name: tc.name, output: kRes.resultText })
        continue
      }

      if (tc.name === 'add_quiz_question') {
        const parsed = AddQuestionArgsSchema.safeParse(tc.arguments)
        if (!parsed.success) {
          toolOutputs.push({
            id: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: false, error: parsed.error.message }),
          })
          continue
        }

        const q = parsed.data
        const sourceIndices =
          q.sourceChunkIndices && q.sourceChunkIndices.length > 0
            ? q.sourceChunkIndices.filter((idx) => idx >= 0 && idx < options.chunks.length)
            : lastReadChunkIndices
        const sourceChunkIds = Array.from(
          new Set(
            sourceIndices
              .map((idx) => options.chunks[idx]?.id ?? String(idx))
              .filter(Boolean)
          )
        )
        const record: GeneratedQuestionRecord = {
          conceptName: q.conceptName,
          conceptDescription: q.conceptDescription,
          questionType: q.questionType,
          prompt: q.prompt,
          options: q.options,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          hint: q.hint,
          sourceChunkIds,
        }
        const orderIndex = addedQuestions.length
        addedQuestions.push(record)
        await options.onQuestionAdded?.(record, orderIndex)
        toolOutputs.push({
          id: tc.id,
          name: tc.name,
          output: JSON.stringify({
            ok: true,
            addedCount: addedQuestions.length,
            remaining: Math.max(0, options.questionCount - addedQuestions.length),
          }),
        })
        continue
      }

      if (tc.name === 'finish_quiz') {
        if (addedQuestions.length === 0) {
          toolOutputs.push({
            id: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: false, error: '尚未添加任何题目，请先调用 add_quiz_question' }),
          })
          continue
        }
        quizSummary = String(tc.arguments.summary ?? `已生成 ${addedQuestions.length} 道题目`)
        finished = true
        toolOutputs.push({ id: tc.id, name: tc.name, output: JSON.stringify({ ok: true }) })
        continue
      }

      toolOutputs.push({
        id: tc.id,
        name: tc.name,
        output: JSON.stringify({ error: `未知工具: ${tc.name}` }),
      })
    }

    appendAssistantAndToolMessages(messages, turnResult, toolOutputs)

    await patchLog('agent_exploring', {
      status: addedQuestions.length > 0 ? 'done' : 'running',
      detail:
        exploreLogs.length > 0
          ? `已执行 ${exploreLogs.length} 次资料检索与阅读`
          : turnResult.reasoningSnippet || 'Agent 正在定位知识库章节...',
      items: exploreLogs.slice(-6),
    })

    if (addedQuestions.length > 0) {
      await patchLog('agent_drafting', {
        status: finished ? 'done' : 'running',
        detail: `已通过 add_quiz_question 生成 ${addedQuestions.length} / ${options.questionCount} 题（模型：${options.target.model}）`,
        items: addedQuestions.map((q, idx) => `第 ${idx + 1} 题 · ${q.conceptName}`),
      })
    }
  }

  if (addedQuestions.length === 0) {
    throw new Error('Agent 未能成功添加任何题目，请检查资料内容或模型配置')
  }

  await patchLog('agent_exploring', { status: 'done' })
  await patchLog('agent_drafting', {
    status: 'done',
    detail: `共生成 ${addedQuestions.length} 道题目`,
    items: addedQuestions.map((q, idx) => `第 ${idx + 1} 题 · ${q.conceptName}`),
  })
  await patchLog('agent_finalizing', {
    status: 'done',
    detail: quizSummary || `共 ${addedQuestions.length} 道题目已就绪，可以开始作答`,
  })

  return { questions: addedQuestions, summary: quizSummary }
}

const GENERIC_COVERAGE_TOKENS = new Set([
  '概念',
  '原理',
  '基础',
  '应用',
  '定义',
  '方法',
  '规则',
  '问题',
  '分析',
  '设计',
  '系统',
  '结构',
  '特性',
  '实现',
  '计算',
  '综合',
])

function extractCoverageTokens(phrase: string): { full: string; tokens: string[] } {
  const full = phrase.trim().toLowerCase()
  if (!full) return { full: '', tokens: [] }
  const rawParts = full
    .split(/[\s,，、；;。.·:：()（）[\]【】《》/+\-&与和及的之用对中]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !GENERIC_COVERAGE_TOKENS.has(t))
  return {
    full,
    tokens: Array.from(new Set(rawParts)),
  }
}

function collectKeywordMatchedChunkIds(chunks: KnowledgeChunkItem[], phrases: string[]): Set<string> {
  const uniquePhrases = Array.from(new Set(phrases.map((s) => s.trim()).filter(Boolean)))
  const matchers = uniquePhrases.map(extractCoverageTokens).filter((m) => m.full.length >= 2)
  const matched = new Set<string>()
  if (matchers.length === 0 || chunks.length === 0) return matched

  chunks.forEach((c, idx) => {
    const headingLower = c.heading.toLowerCase()
    const hay = `${headingLower}\n${c.content.toLowerCase()}`
    const hit = matchers.some((m) => {
      if (hay.includes(m.full)) return true
      if (m.tokens.length === 0) return false
      if (m.tokens.some((tok) => headingLower.includes(tok))) return true
      if (m.tokens.some((tok) => tok.length >= 3 && hay.includes(tok))) return true
      let bodyHits = 0
      for (const tok of m.tokens) {
        if (hay.includes(tok)) {
          bodyHits += 1
          if (bodyHits >= 2) return true
        }
      }
      return false
    })
    if (hit) {
      matched.add(c.id ?? String(idx))
    }
  })
  return matched
}

function fnv1a32(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function computeCoverageSignature(chunkIds: string[], completedQuestionIds: string[]): string {
  const sortedChunks = [...chunkIds].sort().join(',')
  const sortedQuestions = [...completedQuestionIds].sort().join(',')
  const payload = `${sortedChunks}|${sortedQuestions}`
  return `v1:${chunkIds.length}:${completedQuestionIds.length}:${fnv1a32(payload, 0x811c9dc5)}${fnv1a32(payload, 0x9e3779b1)}`
}

export function computeDeterministicChunkCoverage(
  chunks: KnowledgeChunkItem[],
  coveredChunkIds: Iterable<string>
): {
  percentage: number
  matchedCount: number
  totalCount: number
  liveCoveredIds: string[]
  uncoveredHeadings: string[]
  coverageNote: string
} {
  if (chunks.length === 0) {
    return {
      percentage: 0,
      matchedCount: 0,
      totalCount: 0,
      liveCoveredIds: [],
      uncoveredHeadings: [],
      coverageNote: '暂无知识库资料',
    }
  }

  const inputSet = new Set(coveredChunkIds)
  let totalWeight = 0
  let coveredWeight = 0
  let matchedCount = 0
  const liveCoveredIds: string[] = []
  const uncoveredHeadings: string[] = []

  chunks.forEach((c, idx) => {
    const key = c.id ?? String(idx)
    const weight = Math.max(120, Math.min(2400, c.content.trim().length))
    totalWeight += weight
    if (inputSet.has(key)) {
      coveredWeight += weight
      matchedCount += 1
      liveCoveredIds.push(key)
    } else if (c.heading.trim()) {
      uncoveredHeadings.push(c.heading.trim())
    }
  })

  const uniqueUncovered = Array.from(new Set(uncoveredHeadings))
  const percentage = totalWeight > 0 ? Math.min(100, Math.round((coveredWeight / totalWeight) * 100)) : 0
  const previewUncovered = uniqueUncovered.slice(0, 3).join('、')
  const coverageNote =
    matchedCount === 0
      ? `共 ${chunks.length} 个知识分块，尚未开始摸底做题`
      : percentage < 100 && previewUncovered
        ? `已覆盖 ${matchedCount} / ${chunks.length} 个知识分块（${percentage}%）；尚有 ${previewUncovered} 等章节待摸底`
        : `已覆盖全项目 ${matchedCount} / ${chunks.length} 个核心知识分块（${percentage}%）`

  return {
    percentage,
    matchedCount,
    totalCount: chunks.length,
    liveCoveredIds,
    uncoveredHeadings: uniqueUncovered,
    coverageNote,
  }
}

export function summarizeKnowledgeCoverage(
  chunks: KnowledgeChunkItem[],
  assessedConceptNames: string[],
  options?: {
    extraSearchPhrases?: string[]
    testedQuestionsCount?: number
    preCoveredIds?: Iterable<string>
  }
): {
  totalChunks: number
  matchedChunks: number
  matchedChunkIds: string[]
  fallbackPercentage: number
  uncoveredHeadings: string[]
  outlineText: string
} {
  const combinedPhrases = Array.from(
    new Set([...assessedConceptNames, ...(options?.extraSearchPhrases ?? [])].map((s) => s.trim()).filter(Boolean))
  )

  if (chunks.length === 0) {
    return {
      totalChunks: 0,
      matchedChunks: 0,
      matchedChunkIds: [],
      fallbackPercentage: combinedPhrases.length > 0 || (options?.testedQuestionsCount ?? 0) > 0 ? 100 : 0,
      uncoveredHeadings: [],
      outlineText: '暂无知识库章节',
    }
  }

  const matchedIdSet = collectKeywordMatchedChunkIds(chunks, combinedPhrases)
  if (options?.preCoveredIds) {
    for (const id of options.preCoveredIds) matchedIdSet.add(id)
  }

  const outlineLines: string[] = []
  chunks.forEach((c, idx) => {
    const key = c.id ?? String(idx)
    const isCovered = matchedIdSet.has(key)
    if (idx < 100) {
      const label = `${c.filename ? `${c.filename} / ` : ''}${c.heading || '正文'}`
      outlineLines.push(`[${idx}] ${label} (${c.content.length}字)${isCovered ? ' [已测]' : ' [未摸底]'}`)
    }
  })

  const det = computeDeterministicChunkCoverage(chunks, matchedIdSet)

  return {
    totalChunks: chunks.length,
    matchedChunks: det.matchedCount,
    matchedChunkIds: det.liveCoveredIds,
    fallbackPercentage: det.percentage,
    uncoveredHeadings: det.uncoveredHeadings,
    outlineText: outlineLines.join('\n') + (chunks.length > 100 ? `\n...（其余 ${chunks.length - 100} 个分块略）` : ''),
  }
}

export async function aiEvaluateAndReviseProfile(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  stepExecutor?: AgentStepExecutor
  onLogUpdate?: (logs: AgentStepLog[]) => Promise<void>
  projectTitle: string
  currentProfile: MemoryProfileData | null
  knowledgeChunks?: KnowledgeChunkItem[]
  previousCoveredChunkIds?: string[]
  historicalQuestions?: Array<{
    conceptName: string
    prompt: string
    isCorrect?: boolean | null
    sourceChunkIds?: string[]
  }>
  hasNewDocsSinceProfile?: boolean
  questionsWithAnswers: Array<{
    id: string
    conceptName: string
    questionType: QuestionType
    prompt: string
    correctAnswer: string
    userAnswer: string
    userImageDataUris?: string[]
    explanation: string
    hintViewed?: boolean
    sourceChunkIds?: string[]
  }>
}): Promise<{
  grades: Array<{ questionId: string; isCorrect: boolean; gradingNote: string }>
  newProfile: MemoryProfileData
  deltaSummary: string
  score: number
  coveredChunkIds: string[]
}> {
  const runner = options.runner ?? defaultAiToolRunner
  const stepExec: AgentStepExecutor = options.stepExecutor ?? {
    do: async (_name, fn) => fn(),
  }

  const ts0 = new Date().toISOString()
  let logs: AgentStepLog[] = [
    {
      step: 'grade_init',
      title: '保存答卷并读取记忆档案',
      status: 'done',
      detail: options.currentProfile
        ? `已保存 ${options.questionsWithAnswers.length} 题作答，载入现有记忆档案（综合掌握度 ${Math.round(options.currentProfile.overallMastery)}%）`
        : `已保存 ${options.questionsWithAnswers.length} 题作答，准备构建初版记忆档案`,
      updatedAt: ts0,
    },
    {
      step: 'grade_questions',
      title: 'AI 批改 Agent 逐题评判',
      status: 'running',
      detail: `正在调用模型 ${options.target.model} 核对答案与简答语义...`,
      updatedAt: ts0,
    },
    {
      step: 'grade_concepts',
      title: '诊断薄弱知识点与常见误区',
      status: 'pending',
      detail: '等待逐题批改完成...',
      updatedAt: ts0,
    },
    {
      step: 'grade_commit',
      title: '更新记忆档案并记录版本演进',
      status: 'pending',
      detail: '等待知识点评估完成...',
      updatedAt: ts0,
    },
  ]

  const patchLog = async (stepName: string, patch: Partial<AgentStepLog>) => {
    const now = new Date().toISOString()
    logs = logs.map((s) => (s.step === stepName ? { ...s, ...patch, updatedAt: now } : s))
    if (options.onLogUpdate) {
      await options.onLogUpdate(logs)
    }
  }

  await options.onLogUpdate?.(logs)

  const tools: AgentToolDefinition[] = [
    {
      name: 'grade_question',
      description: '为指定题目评判正误并给出批改点评。',
      parameters: {
        type: 'object',
        properties: {
          questionId: { type: 'string' },
          isCorrect: { type: 'boolean' },
          gradingNote: { type: 'string' },
        },
        required: ['questionId', 'isCorrect', 'gradingNote'],
      },
    },
    {
      name: 'update_concept_mastery',
      description: '更新或新增某个知识点的掌握度与误区诊断。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          suggestedMastery: { type: 'number', minimum: 0, maximum: 100 },
          misconceptions: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'suggestedMastery', 'misconceptions'],
      },
    },
    {
      name: 'commit_memory_profile',
      description: '在完成所有题目批改和知识点更新后，提交总体评价、档案变更摘要以及累计摸底覆盖度评估。',
      parameters: {
        type: 'object',
        properties: {
          overallSummary: { type: 'string' },
          deltaSummary: { type: 'string' },
          diagnosticCoverage: {
            type: 'number',
            minimum: 0,
            maximum: 100,
            description: '累计已做的所有题目对全项目知识库核心知识点的覆盖百分比（0~100 整数）',
          },
          coverageNote: {
            type: 'string',
            description: '一句话概括当前摸底已覆盖内容与仍待覆盖的章节（例如：已覆盖前3章核心概念，还剩时序电路与卡诺图待测）',
          },
          coveredChunkIndices: {
            type: 'array',
            items: { type: 'integer' },
            description: '累计已被历史与本次题目覆盖的知识分块编号数组，例如 [0, 1, 3, 4]',
          },
        },
        required: ['overallSummary', 'deltaSummary', 'diagnosticCoverage', 'coverageNote'],
      },
    },
  ]

  const historicalQuestions = options.historicalQuestions ?? []
  const chunks = options.knowledgeChunks ?? []
  const preCoveredIds = new Set<string>(options.previousCoveredChunkIds ?? [])
  for (const hq of historicalQuestions) {
    for (const id of hq.sourceChunkIds ?? []) preCoveredIds.add(id)
  }
  for (const cq of options.questionsWithAnswers) {
    for (const id of cq.sourceChunkIds ?? []) preCoveredIds.add(id)
  }

  const allKnownConceptNames = Array.from(
    new Set([
      ...(options.currentProfile?.concepts.map((c) => c.name) ?? []),
      ...historicalQuestions.map((q) => q.conceptName),
      ...options.questionsWithAnswers.map((q) => q.conceptName),
    ])
  ).filter(Boolean)

  const extraSearchPhrases = [
    ...historicalQuestions.map((q) => `${q.conceptName} ${q.prompt.slice(0, 80)}`),
    ...options.questionsWithAnswers.map((q) => `${q.conceptName} ${q.prompt.slice(0, 80)}`),
  ]
  const totalTestedQuestionsCount = historicalQuestions.length + options.questionsWithAnswers.length

  const coverageSnapshot = summarizeKnowledgeCoverage(chunks, allKnownConceptNames, {
    extraSearchPhrases,
    testedQuestionsCount: totalTestedQuestionsCount,
    preCoveredIds,
  })

  const questionImageBlocks: Array<{
    questionNumber: number
    questionId: string
    conceptName: string
    imageNumber: number
    dataUri: string
  }> = []

  const serializedQuestions = options.questionsWithAnswers.map((q, idx) => {
    const imgCount = q.userImageDataUris?.length ?? 0
    if (options.target.supportsVision && imgCount > 0) {
      q.userImageDataUris!.forEach((dataUri, imgIdx) => {
        questionImageBlocks.push({
          questionNumber: idx + 1,
          questionId: q.id,
          conceptName: q.conceptName,
          imageNumber: imgIdx + 1,
          dataUri,
        })
      })
    }
    return {
      id: q.id,
      conceptName: q.conceptName,
      questionType: q.questionType,
      prompt: q.prompt,
      correctAnswer: q.correctAnswer,
      userAnswer: q.userAnswer,
      userImageCount: imgCount,
      explanation: q.explanation,
      hintViewed: Boolean(q.hintViewed),
    }
  })

  const historicalDigest =
    historicalQuestions.length > 0
      ? `历史已完成测验记录（共 ${historicalQuestions.length} 题，加上本次 ${options.questionsWithAnswers.length} 题累计已做 ${totalTestedQuestionsCount} 题）：\n${historicalQuestions
          .slice(0, 45)
          .map(
            (q, i) =>
              `${i + 1}. [${q.conceptName}] ${q.prompt.replace(/\s+/g, ' ').slice(0, 72)}（${q.isCorrect ? '对' : '错'}）`
          )
          .join('\n')}${historicalQuestions.length > 45 ? `\n...（其余 ${historicalQuestions.length - 45} 题略）` : ''}`
      : '无（这是该项目首次做题测验）'

  const baseUserPrompt = `项目：${options.projectTitle}
现有记忆档案：${
    options.currentProfile
      ? `综合掌握度 ${Math.round(options.currentProfile.overallMastery)}%，此前累计摸底覆盖度 ${Math.round(options.currentProfile.diagnosticCoverage ?? 0)}%${options.currentProfile.coverageNote ? `（此前进度说明：${options.currentProfile.coverageNote}）` : ''}，已有知识点（未在本次测验出现的旧知识点系统会自动保留，无需重复更新）：${JSON.stringify(
          options.currentProfile.concepts.map((c) => ({
            name: c.name,
            mastery: c.mastery,
            attempts: c.attempts,
          }))
        )}`
      : '无（首次摸底建档）'
  }

${historicalDigest}

项目知识库章节目录（共 ${coverageSnapshot.totalChunks} 个分块，其中按关键词匹配已覆盖约 ${coverageSnapshot.matchedChunks} 块，供评估累计摸底覆盖百分比）：
${coverageSnapshot.outlineText}

本次作答详情（共 ${options.questionsWithAnswers.length} 题）：
${JSON.stringify(serializedQuestions, null, 2)}`

  const userMessageContent: string | AgentContentPart[] =
    questionImageBlocks.length > 0
      ? [
          {
            type: 'text',
            text: `${baseUserPrompt}\n\n以下附带学生上传的手写或拍照作答图片，请按题号与 questionId 仔细辨认推导过程与最终答案后调用 grade_question：`,
          },
          ...questionImageBlocks.flatMap((block): AgentContentPart[] => [
            {
              type: 'text',
              text: `【第 ${block.questionNumber} 题 · ${block.conceptName}（questionId: ${block.questionId}）手写/图片作答 #${block.imageNumber}】`,
            },
            {
              type: 'image_url',
              image_url: { url: block.dataUri },
            },
          ]),
        ]
      : baseUserPrompt

  const messages: AgentChatMessage[] = [
    {
      role: 'system',
      content: `你是 QCard 的 AI 学习评估 Agent，负责批改作答并构建或修正用户的「记忆档案（Memory Profile）」。
请通过调用工具完成评估（不要输出纯文本 JSON）：
1. 对每道题调用 grade_question（简答题及手写图片作答请仔细识别公式、推导过程与最终结论，按要点评判并指出具体步骤对错）。
2. **必须将 hintViewed（做题时是否点击查看了 AI 提示）纳入熟练度评价体系**：
   - 若 hintViewed 为 false 且答对：属于独立回忆掌握，可给予高熟练度评估；
   - 若 hintViewed 为 true 且答对：说明依赖提示辅助才做对（非完全独立掌握），suggestedMastery 应适度扣减（例如控制在 60~78 之间，明显低于独立答对），并在 gradingNote 或 misconceptions 中注明「借助提示作答，建议脱离提示后再练巩固」；
   - 若 hintViewed 为 true 且仍答错：说明即使有提示仍存在较大理解盲区，应给较低掌握度并指出误区。
3. 对每个涉及的知识点调用 update_concept_mastery 更新掌握度（0~100）和误区。
4. 最后**必须调用 commit_memory_profile** 提交总体评价、变更摘要，并结合「项目知识库章节目录」、历史已测题目记录与本次测验客观评估累计覆盖进度：
   - diagnosticCoverage：历史所有已测题目 + 本次测验题目累计占全项目核心知识点的覆盖百分比（0~100）；${options.currentProfile && !options.hasNewDocsSinceProfile ? `此前已累计达 ${Math.round(options.currentProfile.diagnosticCoverage ?? 0)}%，在知识库未新增资料的情况下，累计覆盖度应保持不低于 ${Math.round(options.currentProfile.diagnosticCoverage ?? 0)}%（如涉新章节则应提升）！` : ''}
   - coverageNote：简明指出累计已覆盖章节和尚未摸底的重要章节。`,
    },
    {
      role: 'user',
      content: userMessageContent,
    },
  ]

  const aiGradeMap = new Map<string, { isCorrect: boolean; gradingNote: string }>()
  const conceptUpdates: Array<z.infer<typeof UpdateConceptMasteryArgsSchema>> = []
  let overallSummary = ''
  let deltaSummary = ''
  let agentDiagnosticCoverage: number | undefined
  let agentCoverageNote = ''
  let agentCoveredIndices: number[] = []
  let committed = false

  let nudgedForCommit = false
  for (let turn = 0; turn < 10 && !committed; turn++) {
    const turnResult = await stepExec.do(`grade-agent-turn-${turn}`, async () =>
      runner.runTurn(options.target, messages, tools, options.cfAiBinding)
    )
    if (turnResult.toolCalls.length === 0) {
      if (!committed && !nudgedForCommit && turn < 9) {
        nudgedForCommit = true
        messages.push({ role: 'assistant', content: turnResult.assistantText || '' })
        messages.push({
          role: 'user',
          content:
            '请不要结束对话，继续调用工具完成 grade_question、update_concept_mastery 并最终调用 commit_memory_profile 提交本次累计评估（含 diagnosticCoverage 与 coverageNote）。',
        })
        continue
      }
      break
    }

    const toolOutputs: Array<{ id: string; name: string; output: string }> = []
    for (const tc of turnResult.toolCalls) {
      if (tc.name === 'grade_question') {
        const parsed = GradeQuestionArgsSchema.safeParse(tc.arguments)
        if (parsed.success) {
          aiGradeMap.set(parsed.data.questionId, {
            isCorrect: parsed.data.isCorrect,
            gradingNote: parsed.data.gradingNote,
          })
          toolOutputs.push({ id: tc.id, name: tc.name, output: '{"ok":true}' })
        } else {
          toolOutputs.push({ id: tc.id, name: tc.name, output: JSON.stringify({ error: parsed.error.message }) })
        }
      } else if (tc.name === 'update_concept_mastery') {
        const parsed = UpdateConceptMasteryArgsSchema.safeParse(tc.arguments)
        if (parsed.success) {
          conceptUpdates.push(parsed.data)
          toolOutputs.push({ id: tc.id, name: tc.name, output: '{"ok":true}' })
        } else {
          toolOutputs.push({ id: tc.id, name: tc.name, output: JSON.stringify({ error: parsed.error.message }) })
        }
      } else if (tc.name === 'commit_memory_profile') {
        const parsed = CommitMemoryProfileArgsSchema.safeParse(tc.arguments)
        if (parsed.success) {
          overallSummary = parsed.data.overallSummary
          deltaSummary = parsed.data.deltaSummary
          if (typeof parsed.data.diagnosticCoverage === 'number') {
            agentDiagnosticCoverage = Math.max(0, Math.min(100, Math.round(parsed.data.diagnosticCoverage)))
          }
          if (parsed.data.coverageNote.trim()) {
            agentCoverageNote = parsed.data.coverageNote.trim()
          }
          if (parsed.data.coveredChunkIndices?.length) {
            agentCoveredIndices = parsed.data.coveredChunkIndices.filter(
              (idx) => idx >= 0 && idx < chunks.length
            )
          }
          committed = true
          toolOutputs.push({ id: tc.id, name: tc.name, output: '{"ok":true}' })
        } else {
          toolOutputs.push({ id: tc.id, name: tc.name, output: JSON.stringify({ error: parsed.error.message }) })
        }
      } else {
        toolOutputs.push({ id: tc.id, name: tc.name, output: '{"error":"unknown tool"}' })
      }
    }
    appendAssistantAndToolMessages(messages, turnResult, toolOutputs)

    if (aiGradeMap.size > 0) {
      await patchLog('grade_questions', {
        status: aiGradeMap.size >= options.questionsWithAnswers.length || conceptUpdates.length > 0 ? 'done' : 'running',
        detail: `已批改 ${aiGradeMap.size} / ${options.questionsWithAnswers.length} 题`,
        items: options.questionsWithAnswers
          .filter((q) => aiGradeMap.has(q.id))
          .map((q) => `${q.conceptName}：${aiGradeMap.get(q.id)!.isCorrect ? '✓' : '✗'}`),
      })
    }

    if (conceptUpdates.length > 0) {
      await patchLog('grade_concepts', {
        status: committed ? 'done' : 'running',
        detail: `已评估 ${conceptUpdates.length} 个知识点掌握度`,
        items: conceptUpdates.map((c) => `${c.name} → ${Math.round(c.suggestedMastery)}%`),
      })
    }
  }

  const grades = options.questionsWithAnswers.map((q) => {
    const graded = aiGradeMap.get(q.id)
    if (q.questionType === 'mcq' || q.questionType === 'boolean') {
      if (q.userAnswer.trim().length === 0 && (q.userImageDataUris?.length ?? 0) > 0 && graded) {
        return {
          questionId: q.id,
          isCorrect: graded.isCorrect,
          gradingNote: graded.gradingNote || (graded.isCorrect ? '手写图片回答正确' : `正确答案：${q.correctAnswer}`),
        }
      }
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

  const now = new Date().toISOString()
  const conceptMap = new Map<string, ConceptMastery>()
  for (const existing of options.currentProfile?.concepts ?? []) {
    conceptMap.set(existing.name.toLowerCase(), { ...existing })
  }

  const quizConceptStats = new Map<string, { attempts: number; correct: number; usedHint: boolean }>()
  for (const q of options.questionsWithAnswers) {
    const key = q.conceptName.toLowerCase()
    const prev = quizConceptStats.get(key) ?? { attempts: 0, correct: 0, usedHint: false }
    const isCorrect = grades.find((g) => g.questionId === q.id)?.isCorrect ?? false
    quizConceptStats.set(key, {
      attempts: prev.attempts + 1,
      correct: prev.correct + (isCorrect ? 1 : 0),
      usedHint: prev.usedHint || Boolean(q.hintViewed),
    })
  }

  for (const update of conceptUpdates) {
    const key = update.name.toLowerCase()
    const prev = conceptMap.get(key)
    const quizStat = quizConceptStats.get(key) ?? { attempts: 1, correct: 0, usedHint: false }
    const nextAttempts = (prev?.attempts ?? 0) + quizStat.attempts
    const nextCorrect = (prev?.correctCount ?? 0) + quizStat.correct
    const assistedCap =
      quizStat.usedHint && quizStat.correct > 0 ? Math.min(update.suggestedMastery, 78) : update.suggestedMastery
    const blendedMastery = prev
      ? Math.round(prev.mastery * 0.4 + assistedCap * 0.6)
      : Math.round(assistedCap)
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
          : quizStat.correct === quizStat.attempts && !quizStat.usedHint
            ? []
            : (prev?.misconceptions ?? []),
      lastTestedAt: now,
    })
  }

  for (const q of options.questionsWithAnswers) {
    const key = q.conceptName.toLowerCase()
    if (!conceptMap.has(key)) {
      const stat = quizConceptStats.get(key) ?? { attempts: 1, correct: 0, usedHint: false }
      const rawMastery = Math.round((stat.correct / Math.max(1, stat.attempts)) * 100)
      const mastery = stat.usedHint ? Math.min(rawMastery, 75) : rawMastery
      conceptMap.set(key, {
        conceptId: crypto.randomUUID(),
        name: q.conceptName,
        description: '',
        mastery,
        status: computeConceptStatus(mastery, stat.attempts),
        attempts: stat.attempts,
        correctCount: stat.correct,
        misconceptions: stat.usedHint ? ['曾查看做题提示，建议脱离提示复测'] : [],
        lastTestedAt: now,
      })
    }
  }

  const concepts = Array.from(conceptMap.values()).sort((a, b) => a.mastery - b.mastery)
  const overallMastery =
    concepts.length > 0
      ? Math.round(concepts.reduce((sum, c) => sum + c.mastery, 0) / concepts.length)
      : score

  const allPhrasesForMatch = Array.from(new Set([...concepts.map((c) => c.name), ...extraSearchPhrases]))
  const finalLedgerIds = new Set<string>(preCoveredIds)
  for (const matchedId of collectKeywordMatchedChunkIds(chunks, allPhrasesForMatch)) {
    finalLedgerIds.add(matchedId)
  }
  for (const idx of agentCoveredIndices) {
    const chunkKey = chunks[idx]?.id ?? String(idx)
    finalLedgerIds.add(chunkKey)
  }

  const deterministic = computeDeterministicChunkCoverage(chunks, finalLedgerIds)
  const prevCoverage =
    options.currentProfile && !options.hasNewDocsSinceProfile
      ? Math.max(0, Math.min(100, Math.round(options.currentProfile.diagnosticCoverage ?? 0)))
      : 0
  const baseCoverage =
    chunks.length > 0 ? deterministic.percentage : (agentDiagnosticCoverage ?? 100)
  const resolvedDiagnosticCoverage = Math.max(prevCoverage, baseCoverage)
  const resolvedCoverageNote =
    chunks.length > 0
      ? deterministic.coverageNote
      : agentCoverageNote || `已评估 ${concepts.length} 个知识点`

  const fallbackSummary = `本次测验得分 ${score}%，当前综合掌握度 ${overallMastery}%。`

  await patchLog('grade_questions', {
    status: 'done',
    detail: `已完成全部 ${grades.length} 题批改（得分 ${score}%）`,
  })
  await patchLog('grade_concepts', {
    status: 'done',
    detail: `已更新 ${concepts.length} 个知识点掌握度（综合 ${overallMastery}% · 摸底覆盖 ${resolvedDiagnosticCoverage}%）`,
    items: concepts.slice(0, 8).map((c) => `${c.name} ${Math.round(c.mastery)}%`),
  })
  await patchLog('grade_commit', {
    status: 'done',
    detail: deltaSummary || overallSummary || fallbackSummary,
  })

  return {
    grades,
    newProfile: {
      overallMastery,
      summary: overallSummary || fallbackSummary,
      diagnosticCoverage: resolvedDiagnosticCoverage,
      coverageNote: resolvedCoverageNote,
      concepts,
    },
    deltaSummary: deltaSummary || overallSummary || fallbackSummary,
    score,
    coveredChunkIds: deterministic.liveCoveredIds,
  }
}

/**
 * Evaluates what percentage of the project's knowledge base has been covered by existing quizzes/concepts
 * using a persisted chunk coverage ledger + deterministic weighted computation (zero jitter on unchanged state).
 */
export async function aiEvaluateDiagnosticCoverage(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  projectTitle: string
  chunks: KnowledgeChunkItem[]
  assessedConcepts: Array<{ name: string; attempts: number; mastery: number }>
  testedQuestionsCount: number
  testedQuestions?: Array<{ conceptName: string; prompt: string; sourceChunkIds?: string[] }>
  previousCoveredChunkIds?: string[]
  hasNewDocsSinceProfile?: boolean
}): Promise<{
  diagnosticCoverage: number
  coverageNote: string
  coveredChunkIds: string[]
  coveredChunkCount: number
  totalChunkCount: number
}> {
  const runner = options.runner ?? defaultAiToolRunner
  const chunks = options.chunks
  const testedQuestions = options.testedQuestions ?? []
  const conceptNames = options.assessedConcepts.map((c) => c.name)

  if (chunks.length === 0 || (conceptNames.length === 0 && options.testedQuestionsCount === 0)) {
    return {
      diagnosticCoverage: 0,
      coverageNote:
        chunks.length > 0 ? `共 ${chunks.length} 个知识分块，尚未开始摸底做题` : '暂无知识库资料',
      coveredChunkIds: [],
      coveredChunkCount: 0,
      totalChunkCount: chunks.length,
    }
  }

  const baseLedger = new Set<string>(options.previousCoveredChunkIds ?? [])
  for (const tq of testedQuestions) {
    for (const id of tq.sourceChunkIds ?? []) baseLedger.add(id)
  }
  const extraSearchPhrases = testedQuestions.map((q) => `${q.conceptName} ${q.prompt.slice(0, 80)}`)
  for (const matchedId of collectKeywordMatchedChunkIds(chunks, [...conceptNames, ...extraSearchPhrases])) {
    baseLedger.add(matchedId)
  }

  const snapshot = summarizeKnowledgeCoverage(chunks, conceptNames, {
    extraSearchPhrases,
    testedQuestionsCount: options.testedQuestionsCount,
    preCoveredIds: baseLedger,
  })

  const tools: AgentToolDefinition[] = [
    ...buildKnowledgeTools(),
    {
      name: 'report_diagnostic_coverage',
      description: '提交离散的知识分块覆盖清单（coveredChunkIndices）与覆盖摘要，由系统精确加权算出百分比。',
      parameters: {
        type: 'object',
        properties: {
          coveredChunkIndices: {
            type: 'array',
            items: { type: 'integer' },
            description: '累计已被测试覆盖的所有分块索引列表（0 到 totalChunks-1），例如 [0, 1, 3, 5]',
          },
          diagnosticCoverage: {
            type: 'number',
            minimum: 0,
            maximum: 100,
            description: '可选参考百分比；系统将以离散分块台账精确加权计算为准',
          },
          coverageNote: {
            type: 'string',
            description: '简短说明已覆盖的板块以及还未测到的重点章节',
          },
        },
        required: ['coveredChunkIndices', 'coverageNote'],
      },
    },
  ]

  const coveredSet = new Set<number>()
  chunks.forEach((ch, idx) => {
    const key = ch.id ?? String(idx)
    if (baseLedger.has(key)) coveredSet.add(idx)
  })

  const testedQuestionsDigest =
    testedQuestions.length > 0
      ? `\n累计已做题干摘录（共 ${testedQuestions.length} 题）：\n${testedQuestions
          .slice(0, 50)
          .map((q, i) => `${i + 1}. [${q.conceptName}] ${q.prompt.replace(/\s+/g, ' ').slice(0, 68)}`)
          .join('\n')}${testedQuestions.length > 50 ? `\n...（其余 ${testedQuestions.length - 50} 题略）` : ''}`
      : ''

  const messages: AgentChatMessage[] = [
    {
      role: 'system',
      content: `你是 QCard 的知识覆盖度审计 Agent。你的核心职责不是“估算百分比”，而是**精确对照知识库目录与历史已做题目，输出已被测验覆盖的离散分块编号清单 coveredChunkIndices**，随后系统将根据分块内容权重确定性地算出稳定百分比。
请调用 report_diagnostic_coverage 提交所有已测分块编号（如有需要可先用 read_knowledge_chunks 确认尚标为 [未摸底] 的分块是否已被考到）。`,
    },
    {
      role: 'user',
      content: `项目：${options.projectTitle}
知识库总分块数：${snapshot.totalChunks}（当前已有确定性溯源/关键词命中分块：${Array.from(coveredSet).join(', ') || '无'}）
章节概览：
${snapshot.outlineText}

累计已完成题目数：${options.testedQuestionsCount} 题
已评估知识点列表（${options.assessedConcepts.length} 个）：
${options.assessedConcepts.map((c) => `- ${c.name}（练习 ${c.attempts} 次，掌握度 ${Math.round(c.mastery)}%）`).join('\n') || '无'}${testedQuestionsDigest}`,
    },
  ]

  let agentReportedIndices: number[] = []
  let agentNote = ''
  for (let turn = 0; turn < 5; turn++) {
    const turnResult = await runner.runTurn(options.target, messages, tools, options.cfAiBinding, {
      temperature: 0,
    })
    if (turnResult.toolCalls.length === 0) break
    const toolOutputs: Array<{ id: string; name: string; output: string }> = []
    for (const tc of turnResult.toolCalls) {
      const kRes = executeKnowledgeTool(tc.name, tc.arguments, chunks, coveredSet)
      if (kRes.handled) {
        toolOutputs.push({ id: tc.id, name: tc.name, output: kRes.resultText })
        continue
      }
      if (tc.name === 'report_diagnostic_coverage') {
        const parsed = ReportCoverageArgsSchema.safeParse(tc.arguments)
        if (parsed.success) {
          agentReportedIndices = (parsed.data.coveredChunkIndices ?? []).filter(
            (idx) => idx >= 0 && idx < chunks.length
          )
          agentNote = parsed.data.coverageNote.trim()
          toolOutputs.push({ id: tc.id, name: tc.name, output: '{"ok":true}' })
          const mergedLedger = new Set<string>(baseLedger)
          for (const idx of agentReportedIndices) {
            mergedLedger.add(chunks[idx]?.id ?? String(idx))
          }
          const det = computeDeterministicChunkCoverage(chunks, mergedLedger)
          return {
            diagnosticCoverage: det.percentage,
            coverageNote: det.coverageNote || agentNote,
            coveredChunkIds: det.liveCoveredIds,
            coveredChunkCount: det.matchedCount,
            totalChunkCount: det.totalCount,
          }
        }
        toolOutputs.push({ id: tc.id, name: tc.name, output: JSON.stringify({ error: parsed.error.message }) })
        continue
      }
      toolOutputs.push({ id: tc.id, name: tc.name, output: '{"error":"unknown tool"}' })
    }
    appendAssistantAndToolMessages(messages, turnResult, toolOutputs)
  }

  const fallbackDet = computeDeterministicChunkCoverage(chunks, baseLedger)
  return {
    diagnosticCoverage: fallbackDet.percentage,
    coverageNote: fallbackDet.coverageNote || agentNote,
    coveredChunkIds: fallbackDet.liveCoveredIds,
    coveredChunkCount: fallbackDet.matchedCount,
    totalChunkCount: fallbackDet.totalCount,
  }
}

export async function aiGenerateFlashcards(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  stepExecutor?: AgentStepExecutor
  projectTitle: string
  count?: number
  preferWeak: boolean
  cardTypes: Array<'basic' | 'cloze'>
  chunks: KnowledgeChunkItem[]
  profile: MemoryProfileData | null
  existingFronts: string[]
  existingConceptCounts?: Record<string, number>
  wrongQuestions?: Array<{ conceptName: string; prompt: string; gradingNote: string }>
  onPlanDecided?: (plannedCount: number, rationale: string) => Promise<void>
  onCardCreated?: (card: z.infer<typeof CreateFlashcardArgsSchema>, index: number) => Promise<void>
  onLogUpdate?: (logs: AgentStepLog[]) => Promise<void>
}): Promise<{
  cards: Array<z.infer<typeof CreateFlashcardArgsSchema>>
  plannedCount: number
  rationale: string
}> {
  const runner = options.runner ?? defaultAiToolRunner
  const stepExec: AgentStepExecutor = options.stepExecutor ?? {
    do: async (_name, fn) => fn(),
  }
  const sortedConcepts = [...(options.profile?.concepts ?? [])].sort((a, b) => a.mastery - b.mastery)
  const allowCloze = options.cardTypes.includes('cloze')
  const allowBasic = options.cardTypes.includes('basic')
  const maxAllowedCards = 40
  let targetCount =
    typeof options.count === 'number' ? Math.max(1, Math.min(maxAllowedCards, Math.round(options.count))) : undefined
  let rationale = ''

  const ts0 = new Date().toISOString()
  let logs: AgentStepLog[] = [
    {
      step: 'card_exploring',
      title: '检索薄弱知识点与资料原文',
      status: 'running',
      detail: `正在结合记忆档案（${sortedConcepts.length} 个知识点）与已有 ${options.existingFronts.length} 张卡片分析制卡缺口...`,
      updatedAt: ts0,
    },
    {
      step: 'card_planning',
      title: 'Agent 自主规划制卡数量与重点',
      status: 'pending',
      detail: '等待检索分析完成...',
      updatedAt: ts0,
    },
    {
      step: 'card_drafting',
      title: '逐张生成原子化 Anki 记忆卡',
      status: 'pending',
      detail: '等待制卡规划...',
      updatedAt: ts0,
    },
    {
      step: 'card_finalizing',
      title: '完成去重入库并同步复习队列',
      status: 'pending',
      detail: '等待制卡完成...',
      updatedAt: ts0,
    },
  ]

  const patchLog = async (stepName: string, patch: Partial<AgentStepLog>) => {
    const now = new Date().toISOString()
    logs = logs.map((s) => (s.step === stepName ? { ...s, ...patch, updatedAt: now } : s))
    if (options.onLogUpdate) {
      await options.onLogUpdate(logs)
    }
  }

  await options.onLogUpdate?.(logs)

  const tools: AgentToolDefinition[] = [
    ...buildKnowledgeTools(),
    {
      name: 'plan_flashcards',
      description:
        '在查看知识库目录、记忆档案薄弱点、错题与现有卡片分布后，由 Agent 自主规划本次应生成的卡片数量（1~40 张）与规划依据。',
      parameters: {
        type: 'object',
        properties: {
          plannedCount: {
            type: 'integer',
            minimum: 1,
            maximum: 40,
            description: '结合薄弱知识点、误区数量、资料体量与现有卡片缺口决定的生成张数（建议 4~30 张）',
          },
          rationale: {
            type: 'string',
            description: '一句话说明为什么规划这个数量，重点覆盖哪些薄弱或未制卡知识点',
          },
        },
        required: ['plannedCount', 'rationale'],
      },
    },
    {
      name: 'create_flashcard',
      description: '创建一张 Anki 记忆卡。每次调用创建 1 张卡片，可在单轮中并行调用多次。',
      parameters: {
        type: 'object',
        properties: {
          conceptName: { type: 'string' },
          cardType: {
            type: 'string',
            enum: [allowBasic ? 'basic' : null, allowCloze ? 'cloze' : null].filter(Boolean),
          },
          front: {
            type: 'string',
            description:
              '正面内容；cloze 请使用 {{c1::答案}} 语法；若有关联图片可原样附带 ![描述](/api/projects/.../assets/...)',
          },
          back: { type: 'string', description: '背面答案或解析提示' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['conceptName', 'cardType', 'front', 'back', 'tags'],
      },
    },
    {
      name: 'finish_flashcards',
      description: '当规划数量的 Anki 记忆卡均创建完毕后调用此工具结束。',
      parameters: {
        type: 'object',
        properties: { summary: { type: 'string' } },
        required: ['summary'],
      },
    },
  ]

  const existingDistLines = Object.entries(options.existingConceptCounts ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([name, cnt]) => `${name}: ${cnt}张`)
    .join('、')

  const wrongLines = (options.wrongQuestions ?? [])
    .slice(0, 12)
    .map((w, i) => `${i + 1}. [${w.conceptName}] ${w.prompt.replace(/\s+/g, ' ').slice(0, 72)}`)
    .join('\n')

  const messages: AgentChatMessage[] = [
    {
      role: 'system',
      content: `你是 QCard 的自主 Anki 制卡 Agent（遵循最小信息原则与原子化制卡原则）。
请严格通过调用工具完成任务，不要直接输出 JSON：
1. 先调用 list_knowledge_sections 与 read_knowledge_chunks 阅读薄弱知识点、错题对应的原文与配图。
2. **先调用 plan_flashcards 自主决定本次最适合生成的卡片数量（1~40 张）**：
   - 低掌握度（<70%）或存在误区/近期做错、且目前已有卡片较少的知识点：每个重点/易错点建议规划 2~3 张原子化卡片；
   - 掌握较好或已有充足卡片覆盖的知识点：避免重复刷卡，仅针对缺口补充或跳过；
   - 综合资料体量与尚未制卡的薄弱点，自行确定最合理的张数（通常 4~30 张，最多不超过 40 张）。
3. 随后逐张（或同轮批量）调用 create_flashcard 创建对应数量的高质量卡片（严禁与已有卡片重复）。卡片正反面若包含数学公式、上下标或逻辑表达式，请统一使用 Markdown LaTeX 语法包裹（行内用 $...$，如 $g_i = b_i \\oplus b_{i+1}$；独立公式块用 $$...$$）。
4. 全部创建完成后调用 finish_flashcards。`,
    },
    {
      role: 'user',
      content: `项目：${options.projectTitle}
数量模式：${targetCount ? `建议参考数量 ${targetCount} 张（如明显有重复或不足可在 plan_flashcards 微调）` : '由 Agent 根据薄弱项与已有卡片缺口自主决定张数（1~40 张）'}
知识库分块总数：${options.chunks.length} 块
${options.preferWeak ? '优先制卡策略：优先针对低掌握度和存在误区的知识点' : '覆盖范围：综合全项目'}
记忆档案：${options.profile ? JSON.stringify(sortedConcepts.slice(0, 25)) : '暂无档案'}
${wrongLines ? `近期答错/待加强题目：\n${wrongLines}\n` : ''}各知识点现有卡片统计（共 ${options.existingFronts.length} 张）：${existingDistLines || '暂无'}
已有卡片正面样本（避免重复）：${options.existingFronts.slice(0, 25).join(' | ') || '无'}`,
    },
  ]

  const cards: Array<z.infer<typeof CreateFlashcardArgsSchema>> = []
  const exploreLogs: string[] = []
  let finished = false
  let finishSummary = ''
  let nudged = false
  const maxTurns = 16

  for (let turn = 0; turn < maxTurns && !finished; turn++) {
    const turnResult = await stepExec.do(`card-agent-turn-${turn}`, async () =>
      runner.runTurn(options.target, messages, tools, options.cfAiBinding)
    )
    if (turnResult.toolCalls.length === 0) {
      if (cards.length > 0) {
        finished = true
        finishSummary = turnResult.assistantText || `已完成 ${cards.length} 张卡片`
        break
      }
      if (!nudged) {
        nudged = true
        messages.push({ role: 'assistant', content: turnResult.assistantText || '...' })
        messages.push({
          role: 'user',
          content: '请勿只返回文字，请调用 plan_flashcards 与 create_flashcard 工具生成卡片并调用 finish_flashcards 结束。',
        })
        continue
      }
      break
    }

    const toolOutputs: Array<{ id: string; name: string; output: string }> = []
    for (const tc of turnResult.toolCalls) {
      const kRes = executeKnowledgeTool(tc.name, tc.arguments, options.chunks)
      if (kRes.handled) {
        if (kRes.logSummary) exploreLogs.push(kRes.logSummary)
        toolOutputs.push({ id: tc.id, name: tc.name, output: kRes.resultText })
        continue
      }

      if (tc.name === 'plan_flashcards') {
        const parsed = PlanFlashcardsArgsSchema.safeParse(tc.arguments)
        if (parsed.success) {
          targetCount = Math.max(1, Math.min(maxAllowedCards, parsed.data.plannedCount))
          rationale = parsed.data.rationale.trim()
          await options.onPlanDecided?.(targetCount, rationale)
          await patchLog('card_exploring', {
            status: 'done',
            detail:
              exploreLogs.length > 0
                ? `已检索资料并定位薄弱点（${exploreLogs.length} 次检索）`
                : '已分析记忆档案薄弱点与已有卡片分布',
            items: exploreLogs.slice(-5),
          })
          await patchLog('card_planning', {
            status: 'done',
            detail: `已规划生成 ${targetCount} 张卡片${rationale ? `：${rationale}` : ''}`,
          })
          await patchLog('card_drafting', {
            status: 'running',
            detail: `正在按规划生成第 1 / ${targetCount} 张卡片...`,
          })
          toolOutputs.push({
            id: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: true, plannedCount: targetCount }),
          })
        } else {
          toolOutputs.push({
            id: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: false, error: parsed.error.message }),
          })
        }
        continue
      }

      if (tc.name === 'create_flashcard') {
        const effectiveCap = targetCount ?? maxAllowedCards
        if (cards.length >= effectiveCap) {
          toolOutputs.push({
            id: tc.id,
            name: tc.name,
            output: JSON.stringify({
              ok: false,
              error: `已达到本次规划上限 ${effectiveCap} 张，请调用 finish_flashcards 结束。`,
            }),
          })
          continue
        }
        const parsed = CreateFlashcardArgsSchema.safeParse(tc.arguments)
        if (parsed.success) {
          const idx = cards.length
          cards.push(parsed.data)
          await options.onCardCreated?.(parsed.data, idx)
          toolOutputs.push({
            id: tc.id,
            name: tc.name,
            output: JSON.stringify({
              ok: true,
              createdCount: cards.length,
              ...(targetCount ? { remaining: Math.max(0, targetCount - cards.length) } : {}),
            }),
          })
        } else {
          toolOutputs.push({
            id: tc.id,
            name: tc.name,
            output: JSON.stringify({ ok: false, error: parsed.error.message }),
          })
        }
        continue
      }

      if (tc.name === 'finish_flashcards') {
        finishSummary = String(tc.arguments.summary ?? '').trim()
        finished = true
        toolOutputs.push({ id: tc.id, name: tc.name, output: '{"ok":true}' })
        continue
      }

      toolOutputs.push({ id: tc.id, name: tc.name, output: '{"error":"unknown tool"}' })
    }
    appendAssistantAndToolMessages(messages, turnResult, toolOutputs)

    if (exploreLogs.length > 0 && logs[0]?.status === 'running') {
      await patchLog('card_exploring', {
        status: cards.length > 0 ? 'done' : 'running',
        detail: `已执行 ${exploreLogs.length} 次资料检索与阅读`,
        items: exploreLogs.slice(-5),
      })
    }

    if (cards.length > 0) {
      if (logs[1]?.status !== 'done') {
        await patchLog('card_exploring', { status: 'done' })
        await patchLog('card_planning', {
          status: 'done',
          detail: targetCount ? `计划生成 ${targetCount} 张卡片` : '已确定制卡范围',
        })
      }
      await patchLog('card_drafting', {
        status: finished ? 'done' : 'running',
        detail: targetCount
          ? `已生成 ${cards.length} / ${targetCount} 张卡片（模型：${options.target.model}）`
          : `已生成 ${cards.length} 张卡片（模型：${options.target.model}）`,
        items: cards.map((c, i) => `${i + 1}. ${c.conceptName}`),
      })
    }
  }

  if (cards.length === 0) {
    throw new Error('AI 未能通过工具创建任何 Anki 卡片，请重试')
  }

  const finalRationale = rationale || finishSummary || `AI 结合记忆档案自主规划并生成了 ${cards.length} 张卡片`
  await patchLog('card_exploring', { status: 'done' })
  await patchLog('card_planning', {
    status: 'done',
    detail: `规划 ${targetCount ?? cards.length} 张 · ${finalRationale}`,
  })
  await patchLog('card_drafting', {
    status: 'done',
    detail: `已完成全部 ${cards.length} 张卡片创建`,
    items: cards.map((c, i) => `${i + 1}. ${c.conceptName}`),
  })
  await patchLog('card_finalizing', {
    status: 'done',
    detail: `已保存 ${cards.length} 张 Anki 记忆卡到待复习队列`,
  })

  return {
    cards,
    plannedCount: targetCount ?? cards.length,
    rationale: finalRationale,
  }
}

const EvaluateCardToolSchema = z.object({
  isCorrect: z.boolean(),
  accuracyScore: z.number().min(0).max(100),
  suggestedRating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  feedback: z.string().min(1),
})

/**
 * Semantically evaluates a student's typed or handwritten answer for an Anki flashcard
 * and recommends an FSRS rating (1=重来, 2=困难, 3=良好, 4=简单).
 */
export async function aiEvaluateFlashcardAnswer(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  projectTitle: string
  card: {
    conceptName: string
    cardType: 'basic' | 'cloze'
    front: string
    back: string
  }
  userAnswer: string
  userImageDataUris?: string[]
}): Promise<CardAnswerEvaluationResult> {
  const runner = options.runner ?? defaultAiToolRunner
  const tools: AgentToolDefinition[] = [
    {
      name: 'submit_card_evaluation',
      description: '提交对学生本次 Anki 回忆作答的评分结果与简明反馈。',
      parameters: {
        type: 'object',
        properties: {
          isCorrect: { type: 'boolean', description: '核心要点是否回答正确或基本准确' },
          accuracyScore: { type: 'number', minimum: 0, maximum: 100, description: '回答准确度 0~100' },
          suggestedRating: {
            type: 'integer',
            enum: [1, 2, 3, 4],
            description: '建议 FSRS 评分：1=重来(错误/未答出), 2=困难(部分对或模糊), 3=良好(正确且掌握核心), 4=简单(精准完整且表述清晰)',
          },
          feedback: { type: 'string', description: '2~3 句简体中文点评，肯定做对的部分并指出遗漏或误区' },
        },
        required: ['isCorrect', 'accuracyScore', 'suggestedRating', 'feedback'],
      },
    },
  ]

  const imgCount = options.target.supportsVision ? (options.userImageDataUris?.length ?? 0) : 0
  const basePrompt = `项目：${options.projectTitle}
知识点：${options.card.conceptName}
卡片类型：${options.card.cardType === 'cloze' ? 'Cloze 填空卡' : '问答记忆卡'}
卡片正面：${options.card.front}
标准参考背面/答案：${options.card.back}
学生文字回答：${options.userAnswer.trim() || (imgCount > 0 ? '（以手写图片作答）' : '（未填写文字）')}
${imgCount > 0 ? `学生上传作答图片数：${imgCount} 张` : ''}`

  const userContent: string | AgentContentPart[] =
    imgCount > 0
      ? [
          { type: 'text', text: `${basePrompt}\n\n以下为学生提交的手写或拍照回答，请先辨认内容再与标准答案语义比对：` },
          ...options.userImageDataUris!.map(
            (url): AgentContentPart => ({ type: 'image_url', image_url: { url } })
          ),
        ]
      : basePrompt

  const messages: AgentChatMessage[] = [
    {
      role: 'system',
      content: `你是 QCard 的 Anki 主动回忆评估助教。请将学生的回答与标准答案进行**语义等价比对**（不必逐字一致，重点看核心概念、逻辑因果与公式推导是否准确），然后调用 submit_card_evaluation 提交评估结果。若反馈（feedback）中包含数学公式、上下标或逻辑表达式，请使用 Markdown LaTeX 格式包裹（如 $g_i = b_i \\oplus b_{i+1}$）。
FSRS 评分参考：
- 1（重来）：明显错误、概念混淆或未命中核心答案；
- 2（困难）：答对一部分但遗漏关键点或条件模糊；
- 3（良好）：核心要点完整正确；
- 4（简单）：非常精准完整、无遗漏。`,
    },
    { role: 'user', content: userContent },
  ]

  const turnResult = await runner.runTurn(options.target, messages, tools, options.cfAiBinding, {
    maxTokens: 1024,
    temperature: 0.2,
  })

  for (const tc of turnResult.toolCalls) {
    if (tc.name === 'submit_card_evaluation') {
      const parsed = EvaluateCardToolSchema.safeParse(tc.arguments)
      if (parsed.success) {
        return {
          isCorrect: parsed.data.isCorrect,
          accuracyScore: Math.round(parsed.data.accuracyScore),
          suggestedRating: parsed.data.suggestedRating,
          feedback: parsed.data.feedback.trim(),
        }
      }
    }
  }

  // Fallback: parse inline JSON if provider responded in text instead of calling tool
  const raw = turnResult.assistantText.trim()
  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const candidate = JSON.parse(jsonMatch[0]) as Record<string, unknown>
      const score = Math.max(0, Math.min(100, Math.round(Number(candidate.accuracyScore ?? 60))))
      const ratingNum = Number(candidate.suggestedRating ?? (score >= 85 ? 4 : score >= 65 ? 3 : score >= 40 ? 2 : 1))
      const suggestedRating = ([1, 2, 3, 4].includes(ratingNum) ? ratingNum : 3) as ReviewRating
      return {
        isCorrect: Boolean(candidate.isCorrect ?? score >= 60),
        accuracyScore: score,
        suggestedRating,
        feedback: String(candidate.feedback || raw).slice(0, 500),
      }
    } catch {
      // Fall through to plain-text fallback
    }
  }

  return {
    isCorrect: false,
    accuracyScore: 50,
    suggestedRating: 2,
    feedback: raw || '已完成 AI 评估，请结合上方参考答案自检并选择对应评分。',
  }
}

function buildInteractiveFlashcardTool(): AgentToolDefinition {
  return {
    name: 'create_flashcard',
    description:
      '创建并保存一张 Anki 记忆卡到指定项目卡组中。可在单轮或连续多轮调用多次；正面支持 Markdown 与 LaTeX（$...$ / $$...$$），cloze 卡使用 {{c1::答案}} 语法。',
    parameters: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: '目标知识库项目 ID（全局模式下优先根据所检索资料所属项目或用户指定的项目填写）',
        },
        projectTitle: {
          type: 'string',
          description: '可选目标项目名称，作为 projectId 的辅助匹配',
        },
        conceptName: { type: 'string', description: '核心知识点名称' },
        cardType: {
          type: 'string',
          enum: ['basic', 'cloze'],
          description: 'basic 为问答记忆卡，cloze 为填空卡（使用 {{c1::...}}）',
        },
        front: { type: 'string', description: '卡片正面问题或含 {{c1::...}} 的挖空句' },
        back: { type: 'string', description: '卡片背面参考答案与简要解析' },
        tags: { type: 'array', items: { type: 'string' }, description: '知识点标签列表' },
      },
      required: ['conceptName', 'cardType', 'front', 'back'],
    },
  }
}

function formatKnowledgeExcerpt(contextChunks: KnowledgeChunkItem[]): string {
  return contextChunks
    .slice(0, 4)
    .map((c) => {
      const sourcePrefix = [c.projectTitle, c.filename].filter(Boolean).join(' · ')
      const title = c.heading || `片段 ${c.chunkIndex + 1}`
      return `【${sourcePrefix ? `${sourcePrefix} / ` : ''}${title}】\n${c.content.slice(0, 1200)}`
    })
    .join('\n\n')
}

async function runFollowUpChatStream(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner: AiToolRunner
  systemPrompt: string
  history: Array<{ role: 'user' | 'assistant'; content: string; imageDataUris?: string[] }>
  knowledgeChunks?: KnowledgeChunkItem[]
  extraTools?: AgentToolDefinition[]
  onToolCall?: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<{ handled: boolean; resultText: string; logSummary?: string }>
  maxToolRounds?: number
  initialUserImageUris?: string[]
  initialUserImageLabel?: string
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const initialImgs = options.target.supportsVision ? (options.initialUserImageUris ?? []) : []
  let attachedInitialImgs = false

  const chatMessages: AgentChatMessage[] = options.history.map((m) => {
    if (m.role === 'assistant') {
      return { role: 'assistant', content: m.content }
    }
    const msgImgs = options.target.supportsVision ? (m.imageDataUris ?? []) : []
    const extraImgs = !attachedInitialImgs ? initialImgs : []
    attachedInitialImgs = true

    if (msgImgs.length === 0 && extraImgs.length === 0) {
      const skippedNotice =
        !options.target.supportsVision && (m.imageDataUris?.length ?? 0) > 0
          ? `${m.content ? `${m.content}\n` : ''}[附带 ${m.imageDataUris!.length} 张图片（当前模型未开启图片多模态）]`
          : m.content
      return { role: 'user', content: skippedNotice }
    }

    const parts: AgentContentPart[] = []
    if (extraImgs.length > 0) {
      parts.push({ type: 'text', text: options.initialUserImageLabel || '[附带作答图片]：' })
      for (const uri of extraImgs) {
        parts.push({ type: 'image_url', image_url: { url: uri } })
      }
    }
    parts.push({
      type: 'text',
      text: m.content.trim() || '请帮我查看并分析我上传的图片内容。',
    })
    for (const uri of msgImgs) {
      parts.push({ type: 'image_url', image_url: { url: uri } })
    }
    return { role: 'user', content: parts }
  })

  const workMessages: AgentChatMessage[] = [{ role: 'system', content: options.systemPrompt }, ...chatMessages]
  const allKnowledgeChunks = options.knowledgeChunks ?? []
  const knowledgeTools = allKnowledgeChunks.length > 0 ? buildKnowledgeTools() : []
  const allTools = [...knowledgeTools, ...(options.extraTools ?? [])]

  const runFollowUpTurn = (
    turnMessages: AgentChatMessage[],
    maxTokens: number,
    turnTools: AgentToolDefinition[],
    fixedReasoning?: string
  ) =>
    options.onProgress && options.runner.runTurnStream
      ? options.runner.runTurnStream(options.target, turnMessages, turnTools, options.cfAiBinding, {
          maxTokens,
          onProgress: (p) =>
            options.onProgress?.({
              reasoning: fixedReasoning ? `${fixedReasoning}\n${p.reasoning}`.trim() : p.reasoning,
              content: p.content,
            }),
        })
      : options.runner.runTurn(options.target, turnMessages, turnTools, options.cfAiBinding, { maxTokens })

  let reply = ''
  let reasoning = ''
  let toolLog = ''
  let didToolCall = false

  if (allTools.length > 0) {
    const maxRounds = options.maxToolRounds ?? (options.extraTools?.length ? 5 : 3)
    for (let round = 0; round < maxRounds; round++) {
      const turn = await runFollowUpTurn(workMessages, 4096, allTools, toolLog || undefined)
      const turnReasoning = (turn.reasoningText ?? turn.reasoningSnippet ?? '').trim()

      if (turn.toolCalls.length > 0) {
        didToolCall = true
        const outputs: Array<{ id: string; name: string; output: string }> = []
        const knowledgeSummaries: string[] = []
        const customSummaries: string[] = []
        for (const tc of turn.toolCalls) {
          const parsedArgs = parseToolArgs(tc.arguments)
          if (options.onToolCall) {
            const customRes = await options.onToolCall(tc.name, parsedArgs)
            if (customRes.handled) {
              outputs.push({ id: tc.id, name: tc.name, output: customRes.resultText })
              if (customRes.logSummary) customSummaries.push(customRes.logSummary)
              continue
            }
          }
          const res = executeKnowledgeTool(tc.name, parsedArgs, allKnowledgeChunks)
          outputs.push({
            id: tc.id,
            name: tc.name,
            output: res.handled ? res.resultText : JSON.stringify({ error: '未知工具' }),
          })
          if (res.logSummary) knowledgeSummaries.push(res.logSummary)
        }
        const batchLogs = [
          knowledgeSummaries.length > 0 ? `检索参考资料：${knowledgeSummaries.join('；')}` : '',
          customSummaries.length > 0 ? customSummaries.join('；') : '',
        ].filter(Boolean)
        if (batchLogs.length > 0) {
          toolLog = [toolLog, ...batchLogs].filter(Boolean).join('\n')
          await options.onProgress?.({ reasoning: toolLog, content: '' })
        }
        appendAssistantAndToolMessages(workMessages, turn, outputs)
        continue
      }

      reply = turn.assistantText.trim()
      reasoning = [toolLog, turnReasoning].filter(Boolean).join('\n').trim()
      break
    }

    if (!reply) {
      if (didToolCall) {
        workMessages.push({
          role: 'user',
          content: '请严格基于以上检索结果与工具执行结果，用清晰简洁的简体中文给出最终回答或制卡结果，不要再调用工具。',
        })
      }
      const finalTurn = await runFollowUpTurn(workMessages, 4096, [], toolLog || undefined)
      reply = finalTurn.assistantText.trim()
      const finalReasoning = (finalTurn.reasoningText ?? finalTurn.reasoningSnippet ?? '').trim()
      reasoning = [toolLog, finalReasoning].filter(Boolean).join('\n').trim()
    }
  } else {
    const result = await runFollowUpTurn(workMessages, 8192, [])
    reply = result.assistantText.trim()
    reasoning = (result.reasoningText ?? result.reasoningSnippet ?? '').trim()
  }

  // If thinking tokens exhausted the turn before outputting final text, prompt once for direct final answer
  if (!reply && reasoning) {
    await options.onProgress?.({ reasoning, content: '' })
    const summaryTurn = await runFollowUpTurn(
      [
        ...workMessages,
        {
          role: 'assistant',
          content: `（初步思考：\n${reasoning.slice(0, 2500)}\n）`,
        },
        {
          role: 'user',
          content: '请直接根据以上分析与参考资料，用清晰简洁的简体中文给出最终解答正文，不需要再输出思考过程。',
        },
      ],
      2048,
      [],
      reasoning
    )
    reply = summaryTurn.assistantText.trim()
    if (!reply) {
      reply = reasoning
      reasoning = ''
    }
  }

  if (!reply) {
    throw new Error('AI 未返回有效回复，请重试')
  }
  return { reply, ...(reasoning ? { reasoning } : {}) }
}

/**
 * Answers a student's follow-up question about a graded quiz item using project knowledge context.
 */
export async function aiFollowUpQuestionChat(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  projectTitle: string
  question: {
    conceptName: string
    questionType: string
    prompt: string
    options: string[]
    correctAnswer: string
    userAnswer: string
    userImageDataUris?: string[]
    isCorrect: boolean
    aiGradingNote: string
    explanation: string
  }
  contextChunks: KnowledgeChunkItem[]
  knowledgeChunks?: KnowledgeChunkItem[]
  history: Array<{ role: 'user' | 'assistant'; content: string; imageDataUris?: string[] }>
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const runner = options.runner ?? defaultAiToolRunner
  const excerpt = formatKnowledgeExcerpt(options.contextChunks)
  const hasTools = (options.knowledgeChunks?.length ?? 0) > 0

  const optionsText =
    options.question.options.length > 0
      ? `选项：\n${options.question.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`
      : '题型：简答题（无选项）'

  const submittedImgCount = options.question.userImageDataUris?.length ?? 0

  const systemPrompt = `你是 QCard 的 AI 错题辅导助教。请严格结合当前项目的参考资料，耐心、清晰、直击痛点地解答学生的追问。

项目：${options.projectTitle}
知识点：${options.question.conceptName}
题干：${options.question.prompt}
${optionsText}
参考答案：${options.question.correctAnswer}
学生文字作答：${options.question.userAnswer || (submittedImgCount > 0 ? '（以手写图片作答为主）' : '未作答')}
${submittedImgCount > 0 ? `学生提交的作答图片数：${submittedImgCount} 张\n` : ''}判定结果：${options.question.isCorrect ? '正确' : '错误 / 需加强'}
AI 批注：${options.question.aiGradingNote || '无'}
原题解析：${options.question.explanation || '无'}

${excerpt ? `相关知识库原文摘录：\n${excerpt}\n` : ''}要求：
1. **严格依据参考资料**：优先以当前项目的参考资料为准；${hasTools ? '若上方摘录不足以确定细节、定义、公式约定或学生提到新概念，请主动调用 search_knowledge / read_knowledge_chunks / list_knowledge_sections 检索原文后再作答；若资料中未提及则如实说明，不要臆造。' : '若资料中未涵盖部分细节，请如实区分资料原文与补充解释。'}
2. **直击重点、简洁高效**：先用 1~2 句话直接给出结论并点透核心因果，再聚焦回答学生当前提出的具体疑问；全文通常控制在 120~260 字以内，不要铺陈背景、完整真值表或多余对比大表（除非学生明确要求“详细推导/列完整表/展开讲”）。
3. 用简体中文与简洁 Markdown 排版（重点加粗，数学公式/上下标/逻辑符号统一用 $...$ 或 $$...$$ 包裹）。`

  return runFollowUpChatStream({
    target: options.target,
    cfAiBinding: options.cfAiBinding,
    runner,
    systemPrompt,
    history: options.history,
    knowledgeChunks: options.knowledgeChunks,
    initialUserImageUris: options.question.userImageDataUris,
    initialUserImageLabel: '[学生在本题原答卷上传的手写/作答图片]：',
    onProgress: options.onProgress,
  })
}

/**
 * Answers a student's follow-up / extension question for an Anki flashcard during review.
 */
export async function aiFollowUpCardChat(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  projectTitle: string
  card: {
    conceptName: string
    cardType: 'basic' | 'cloze'
    front: string
    back: string
  }
  contextChunks: KnowledgeChunkItem[]
  knowledgeChunks?: KnowledgeChunkItem[]
  history: Array<{ role: 'user' | 'assistant'; content: string; imageDataUris?: string[] }>
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const runner = options.runner ?? defaultAiToolRunner
  const excerpt = formatKnowledgeExcerpt(options.contextChunks)
  const hasTools = (options.knowledgeChunks?.length ?? 0) > 0

  const systemPrompt = `你是 QCard 的 Anki 记忆卡学习助教。学生正在复习这张记忆卡，请严格结合卡片正反面与当前项目参考资料，用通俗透彻、启发思考的方式解答学生的追问与概念拓展需求。

项目：${options.projectTitle}
知识点：${options.card.conceptName}
卡片类型：${options.card.cardType === 'cloze' ? 'Cloze 填空卡' : '问答记忆卡'}
卡片正面：${options.card.front}
卡片背面（标准答案）：${options.card.back}

${excerpt ? `相关知识库原文摘录：\n${excerpt}\n` : ''}要求：
1. **严格依据参考资料**：优先对照项目参考资料中的定义、约定与推导逻辑作答；${hasTools ? '如果摘录内容不完整或涉及新名词/相邻章节，请主动调用 search_knowledge / read_knowledge_chunks / list_knowledge_sections 查阅参考资料后再回答；资料未提及的内容请如实注明。' : '资料未提及的补充解释请明确区分。'}
2. **简练直击痛点**：先用 1~2 句话正面给出结论并说明核心原因，再补充最多 2 条关键点或 1 句对比口诀；正文总长度控制在 120~250 字以内，不要罗列冗长推导、完整真值表或无关扩展（除非学生主动要求展开或举例）。
3. 用简体中文与简洁 Markdown 排版（重点加粗，数学公式、上下标或逻辑表达式使用 $...$ / $$...$$ LaTeX 包裹）。`

  return runFollowUpChatStream({
    target: options.target,
    cfAiBinding: options.cfAiBinding,
    runner,
    systemPrompt,
    history: options.history,
    knowledgeChunks: options.knowledgeChunks,
    onProgress: options.onProgress,
  })
}

function parseSuggestionLines(rawText: string, fallback: string[]): string[] {
  const lines = rawText
    .split('\n')
    .map((line) =>
      line
        .replace(/^[-*•\d.\s、()（）]+/, '')
        .replace(/^["'「『]+|["'」』]+$/g, '')
        .trim()
    )
    .filter((line) => line.length >= 4 && line.length <= 45)
    .slice(0, 3)

  return lines.length > 0 ? lines : fallback
}

/**
 * Generates 3 tailored quick follow-up prompt options for an Anki flashcard using the auxiliary model.
 */
export async function aiGenerateCardSuggestions(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  card: {
    conceptName: string
    front: string
    back: string
  }
}): Promise<{ suggestions: string[] }> {
  const runner = options.runner ?? defaultAiToolRunner
  const result = await runner.runTurn(
    options.target,
    [
      {
        role: 'system',
        content: `你是学习助手的问题建议器（辅助模型）。请根据学生正在背诵的 Anki 记忆卡，生成 3 个最值得继续拓展追问的简短中文问题。
要求：
1. 每条不超过 22 个字，口语自然，直击底层原理推导、易混对比或具体例子。
2. 每行输出 1 个问题，不要编号、不要引号、不要多余解释。`,
      },
      {
        role: 'user',
        content: `知识点：${options.card.conceptName}
正面：${options.card.front.slice(0, 400)}
背面：${options.card.back.slice(0, 400)}`,
      },
    ],
    [],
    options.cfAiBinding
  )

  return {
    suggestions: parseSuggestionLines(result.assistantText, [
      `${options.card.conceptName}为什么是这个结论？`,
      '有哪些最容易混淆的概念要区分？',
      '能举一个直白具体的应用例子吗？',
    ]),
  }
}

/**
 * Generates 3 tailored quick follow-up prompt options using the fast auxiliary model.
 */
export async function aiGenerateQuestionSuggestions(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  question: {
    conceptName: string
    prompt: string
    correctAnswer: string
    userAnswer: string
    isCorrect: boolean
    aiGradingNote: string
  }
}): Promise<{ suggestions: string[] }> {
  const runner = options.runner ?? defaultAiToolRunner
  const systemPrompt = `你是学习助手的问题建议器（辅助模型）。请根据学生刚做完的一道题，生成 3 个最值得继续追问的简短中文问题。
要求：
1. 每条不超过 22 个字，口语自然，直击这道题的易错点、概念对比或具体推演。
2. 优先围绕学生做错的原因（若做对了则围绕延伸变式或边界情况）。
3. 每行输出 1 个问题，不要编号、不要引号、不要多余解释。`

  const userPrompt = `知识点：${options.question.conceptName}
题干：${options.question.prompt.slice(0, 400)}
参考答案：${options.question.correctAnswer}
学生作答：${options.question.userAnswer || '未作答'}
结果：${options.question.isCorrect ? '正确' : '错误/需加强'}
批注：${options.question.aiGradingNote || '无'}`

  const result = await runner.runTurn(
    options.target,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    [],
    options.cfAiBinding
  )

  const fallback = options.question.isCorrect
    ? [
        `${options.question.conceptName}有哪些容易考错的变式？`,
        '这个知识点还有哪些边界条件要注意？',
        '能出一道进阶例子巩固一下吗？',
      ]
    : [
        `为什么我选的「${(options.question.userAnswer || '答案').slice(0, 10)}」不对？`,
        `${options.question.conceptName}最核心的判断依据是什么？`,
        '用一个直白例子帮我彻底搞懂这题',
      ]

  return {
    suggestions: parseSuggestionLines(result.assistantText, fallback),
  }
}

export interface InteractiveCreateFlashcardInput {
  projectId?: string
  projectTitle?: string
  conceptName: string
  cardType: 'basic' | 'cloze'
  front: string
  back: string
  tags: string[]
}

/**
 * Multi-turn global or project-scoped Chat tutor with knowledge retrieval and live Anki flashcard creation.
 */
export async function aiGeneralKnowledgeChat(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  scopeProject: { id: string; title: string } | null
  projects: Array<{ id: string; title: string; documentCount: number; cardCount: number }>
  contextChunks: KnowledgeChunkItem[]
  knowledgeChunks?: KnowledgeChunkItem[]
  history: Array<{ role: 'user' | 'assistant'; content: string; imageDataUris?: string[] }>
  onCreateFlashcard: (
    input: InteractiveCreateFlashcardInput
  ) => Promise<{ ok: boolean; resultText: string; logSummary?: string }>
  onProgress?: (progress: AiStreamProgress) => void | Promise<void>
}): Promise<{ reply: string; reasoning?: string }> {
  const runner = options.runner ?? defaultAiToolRunner
  const excerpt = formatKnowledgeExcerpt(options.contextChunks)
  const hasKnowledge = (options.knowledgeChunks?.length ?? 0) > 0
  const projectListText =
    options.projects.length > 0
      ? options.projects
          .slice(0, 30)
          .map((p) => `- ${p.title} (id: ${p.id}, 资料 ${p.documentCount} 份, 卡片 ${p.cardCount} 张)`)
          .join('\n')
      : '（当前暂无知识库项目）'

  const scopeDesc = options.scopeProject
    ? `当前知识库范围：已限定为项目「${options.scopeProject.title}」(id: ${options.scopeProject.id})。`
    : '当前知识库范围：全局知识库（覆盖用户全部项目资料）。'

  const systemPrompt = `你是 QCard 学习问答与制卡助手。你可以查阅当前选定范围内的学习资料回答问题，也可以在用户需要时调用工具动态制作 Anki 记忆卡。

${scopeDesc}
可用知识库项目列表：
${projectListText}

${excerpt ? `与当前问题最相关的知识库摘录：\n${excerpt}\n` : ''}核心规范：
1. **严格依据参考资料**：优先对照知识库原文中的定义、结论与推导逻辑回答；${hasKnowledge ? '若上方摘录不足或涉及新概念/跨章节细节，请主动调用 search_knowledge、read_knowledge_chunks 或 list_knowledge_sections 查阅原文后再回答；若资料未提及则如实注明。' : '当前范围内暂无上传文档，若资料未涵盖请明确说明。'}
2. **动态制作 Anki 记忆卡**：当用户要求制作记忆卡/Anki 卡/抽认卡、整理知识点成卡或对错题做卡时，请直接调用 create_flashcard 工具创建（支持同轮或连续创建多张）。
   - ${options.scopeProject ? `默认写入当前项目「${options.scopeProject.title}」（projectId: ${options.scopeProject.id}）。` : '处于全局知识库模式时，请根据检索命中的参考资料所属 projectId 或用户指定的项目填写 projectId（若存在多个项目且无法判断归属，先向用户确认目标项目）。'}
   - 概念卡片聚焦单点记忆；填空卡（cloze）使用 {{c1::答案}} 语法；数学公式或上下标统一使用 Markdown LaTeX（$...$ / $$...$$）。
   - 调用 create_flashcard 完成后，向用户简要总结已生成的卡片数量、归属项目与知识点名称。
3. 使用清晰简洁的简体中文 Markdown 排版。`

  return runFollowUpChatStream({
    target: options.target,
    cfAiBinding: options.cfAiBinding,
    runner,
    systemPrompt,
    history: options.history,
    knowledgeChunks: options.knowledgeChunks,
    extraTools: [buildInteractiveFlashcardTool()],
    onToolCall: async (name, args) => {
      if (name !== 'create_flashcard') return { handled: false, resultText: '' }
      const parsed = CreateFlashcardArgsSchema.extend({
        projectId: z.string().optional(),
        projectTitle: z.string().optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return {
          handled: true,
          resultText: JSON.stringify({ error: '制卡参数不完整，请提供 conceptName、cardType、front、back' }),
        }
      }
      const cardRes = await options.onCreateFlashcard({
        projectId: parsed.data.projectId?.trim() || undefined,
        projectTitle: parsed.data.projectTitle?.trim() || undefined,
        conceptName: parsed.data.conceptName,
        cardType: parsed.data.cardType,
        front: parsed.data.front,
        back: parsed.data.back,
        tags: parsed.data.tags,
      })
      return { handled: true, resultText: cardRes.resultText, logSummary: cardRes.logSummary }
    },
    maxToolRounds: 5,
    initialUserImageLabel: '[附带学习图片]：',
    onProgress: options.onProgress,
  })
}

/**
 * Generates 3 starter prompt suggestions for standalone Chat using the auxiliary model.
 */
export async function aiGenerateChatSuggestions(options: {
  target: ResolvedAiTarget
  cfAiBinding?: SystemAiConfig['cfAiBinding']
  runner?: AiToolRunner
  scopeLabel: string
  topicsSummary: string
}): Promise<{ suggestions: string[] }> {
  const runner = options.runner ?? defaultAiToolRunner
  const result = await runner.runTurn(
    options.target,
    [
      {
        role: 'system',
        content: `你是学习助手的推荐提问生成器（辅助模型）。请根据用户当前选定的知识库范围与主题，生成 3 个实用简短的中文开场提问或制卡指令。
要求：
1. 每条不超过 22 个字，口语自然，可包含提问知识点、对比区别或直接让助手生成 Anki 记忆卡。
2. 每行输出 1 条，不要编号、不要引号、不要多余解释。`,
      },
      {
        role: 'user',
        content: `知识库范围：${options.scopeLabel}\n内容主题：\n${options.topicsSummary.slice(0, 600) || '暂无具体资料，可通用提问或让助手制卡'}`,
      },
    ],
    [],
    options.cfAiBinding
  )

  return {
    suggestions: parseSuggestionLines(result.assistantText, [
      '梳理当前知识库的核心考点框架',
      '帮我对比几个最容易混淆的概念',
      '根据重点内容制作 3 张 Anki 记忆卡',
    ]),
  }
}

// Valid 32x32 solid red RGB PNG (~99 bytes) so VLMs with >=14px or >=28px patch checks accept it cleanly
const TEST_RED_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGN4KOtBU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAL+LGEz7cHNhAAAAAElFTkSuQmCC'

const VISION_REFUSAL_RE =
  /无法(?:查看|识别|读取|看到|处理|解析).{0,6}(?:图片|图像|视觉|截图)|不支持.{0,6}(?:图片|图像|视觉|多模态)|没有(?:收到|提供|看到).{0,6}(?:图片|图像)|请(?:上传|提供|发送).{0,6}(?:图片|图像)|cannot\s+(?:view|see|read|process)\s+(?:images?|this\s+image)|do\s+not\s+support\s+images?|unable\s+to\s+(?:view|see|read)\s+images?/i

/**
 * Tests connectivity (and optional auxiliary model + multimodal image input)
 * for a custom OpenAI-compatible configuration before saving.
 */
export async function testOpenAiCompatibleConfig(options: {
  baseUrl: string
  apiKey: string
  model: string
  auxModel?: string
  testVision?: boolean
  runner?: AiToolRunner
}): Promise<OpenAiConfigTestResult> {
  const runner = options.runner ?? defaultAiToolRunner
  const normalizedBaseUrl = options.baseUrl.trim().replace(/\/+$/, '')
  const primaryModel = options.model.trim()
  const auxModel = (options.auxModel ?? '').trim()

  const runProbe = async (
    probeModel: string,
    messages: AgentChatMessage[],
    optionsCheckVision = false
  ): Promise<OpenAiTestProbeResult> => {
    const start = Date.now()
    const target: ResolvedAiTarget = {
      kind: 'openai_compatible',
      baseUrl: normalizedBaseUrl,
      apiKey: options.apiKey,
      model: probeModel,
      supportsVision: optionsCheckVision,
    }
    try {
      const res = await runner.runTurn(target, messages, [], undefined, { maxTokens: 512 })
      const latencyMs = Math.max(1, Date.now() - start)
      const text = (res.assistantText || res.reasoningSnippet || '').trim()
      if (!text) {
        return {
          ok: false,
          latencyMs,
          model: probeModel,
          error: '接口已响应但未返回文本内容，请检查模型名称或配额限制',
        }
      }
      if (optionsCheckVision && VISION_REFUSAL_RE.test(res.assistantText || text)) {
        return {
          ok: false,
          latencyMs,
          model: probeModel,
          replyPreview: text.slice(0, 120),
          error: '模型返回表示无法读取图片（当前模型或中转网关可能不支持图片多模态）',
        }
      }
      return {
        ok: true,
        latencyMs,
        model: probeModel,
        replyPreview: text.slice(0, 120),
      }
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.max(1, Date.now() - start),
        model: probeModel,
        error: err instanceof Error ? err.message : '连接测试失败',
      }
    }
  }

  const connection = await runProbe(primaryModel, [
    { role: 'user', content: '连接测试：请仅回复 OK 两个字母。' },
  ])

  const auxPromise =
    connection.ok && auxModel && auxModel !== primaryModel
      ? runProbe(auxModel, [{ role: 'user', content: '连接测试：请仅回复 OK 两个字母。' }])
      : Promise.resolve(undefined)

  const visionPromise =
    connection.ok && options.testVision
      ? runProbe(
          primaryModel,
          [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: '多模态识图测试：这是一张纯色测试图片，请用一句话简述图片的主色调（例如红色）。',
                },
                {
                  type: 'image_url',
                  image_url: { url: TEST_RED_PNG_DATA_URI },
                },
              ],
            },
          ],
          true
        )
      : Promise.resolve(undefined)

  const [auxConnection, vision] = await Promise.all([auxPromise, visionPromise])

  return {
    connection,
    ...(auxConnection ? { auxConnection } : {}),
    ...(vision ? { vision } : {}),
  }
}
