import { z } from 'zod'

export const UserRoleSchema = z.enum(['admin', 'user'])
export type UserRole = z.infer<typeof UserRoleSchema>

export const AiProviderModeSchema = z.enum(['system', 'cloudflare_ai', 'openai_compatible'])
export type AiProviderMode = z.infer<typeof AiProviderModeSchema>

export const FollowUpSuggestionsModeSchema = z.enum(['system', 'enabled', 'disabled'])
export type FollowUpSuggestionsMode = z.infer<typeof FollowUpSuggestionsModeSchema>

export const UserAiConfigSchema = z.object({
  mode: AiProviderModeSchema.default('system'),
  baseUrl: z.string().url().optional().or(z.literal('')),
  apiKey: z.string().optional().or(z.literal('')),
  model: z.string().optional().or(z.literal('')),
  auxModel: z.string().optional().or(z.literal('')),
  supportsVision: z.boolean().optional().default(false),
  followUpSuggestions: FollowUpSuggestionsModeSchema.optional().default('system'),
})
export type UserAiConfig = z.infer<typeof UserAiConfigSchema>

export const OpenAiTestInputSchema = z.object({
  baseUrl: z.string().trim().url('请填写合法的 Base URL（如 https://api.openai.com/v1）'),
  apiKey: z.string().optional().default(''),
  model: z.string().trim().min(1, '请填写主模型名称'),
  auxModel: z.string().trim().optional().default(''),
  testVision: z.boolean().optional().default(false),
})
export type OpenAiTestInput = z.infer<typeof OpenAiTestInputSchema>

export interface OpenAiTestProbeResult {
  ok: boolean
  latencyMs: number
  model: string
  replyPreview?: string
  error?: string
}

export interface OpenAiConfigTestResult {
  connection: OpenAiTestProbeResult
  auxConnection?: OpenAiTestProbeResult
  vision?: OpenAiTestProbeResult
}

export const CLOUDFLARE_AI_PRESETS = [
  {
    id: '@cf/qwen/qwen3.8-27b',
    label: 'Qwen 3.8 27B (主模型默认推荐)',
    description: '262K 上下文，支持多模态识图、中文知识库理解、推理与工具调用',
    supportsVision: true,
  },
  {
    id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    label: 'Llama 3.3 70B Instruct FP8 Fast',
    description: '纯文本高速推理，JSON 结构化输出稳定、标准 Workers AI 额度可用',
    supportsVision: false,
  },
  {
    id: '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
    label: 'DeepSeek V4.1 Flash',
    description: '1M 上下文，支持图文多模态与深度出题（需 Paid/AI Credits）',
    supportsVision: true,
  },
] as const

export const CLOUDFLARE_AUX_AI_PRESETS = [
  {
    id: '@cf/meta/llama-3.1-8b-instruct-fast',
    label: 'Llama 3.1 8B Instruct Fast (辅助模型推荐)',
    description: '极速低延迟小模型（60K 上下文），适合生成快速提问选项等轻量任务',
    supportsVision: false,
  },
  {
    id: '@cf/ibm-granite/granite-4.0-h-micro',
    label: 'Granite 4.0 H Micro (超轻量极速)',
    description: '超小参数微模型，轻量文本提取与短选项生成延迟极低',
    supportsVision: false,
  },
  {
    id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    label: 'Llama 3.3 70B Instruct FP8 Fast',
    description: '需要更高质量辅助改写或复杂短问题推荐时可选用',
    supportsVision: false,
  },
] as const

export const DEFAULT_CF_AI_MODEL = '@cf/qwen/qwen3.8-27b'
export const DEFAULT_CF_AUX_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast'

export const CF_KNOWN_VISION_MODELS = new Set<string>([
  '@cf/qwen/qwen3.8-27b',
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
  '@cf/meta/llama-3.2-11b-vision-instruct',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/meta/llama-4-maverick-17b-128e-instruct',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
  '@cf/mistral/mistral-small-3.1-24b-instruct',
  '@cf/google/gemma-3-12b-it',
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/moonshotai/kimi-k2.5',
  '@cf/moonshotai/kimi-k2.6',
  '@cf/llava-hf/llava-1.5-7b-hf',
  '@cf/unum/uform-gen2-qwen-500m',
  '@cf/moondream/moondream3.1-9b-a2b',
  '@cf/cloudflare/clef',
])

export const CF_KNOWN_TEXT_ONLY_MODELS = new Set<string>([
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/meta/llama-3.1-8b-instruct-fast',
  '@cf/meta/llama-3.1-8b-instruct-fp8',
  '@cf/meta/llama-3.1-8b-instruct-awq',
  '@cf/meta/llama-3.2-1b-instruct',
  '@cf/meta/llama-3.2-3b-instruct',
  '@cf/meta/llama-3-8b-instruct',
  '@cf/ibm-granite/granite-4.0-h-micro',
  '@cf/qwen/qwq-32b',
  '@cf/qwen/qwen2.5-coder-32b-instruct',
  '@cf/qwen/qwen3-30b-a3b-fp8',
  '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
  '@cf/openai/gpt-oss-120b',
  '@cf/openai/gpt-oss-20b',
])

export function detectCloudflareAiVision(modelId?: string | null): boolean {
  const normalized = (modelId || DEFAULT_CF_AI_MODEL).trim().toLowerCase()
  if (!normalized) return false
  if (CF_KNOWN_VISION_MODELS.has(normalized)) return true
  if (CF_KNOWN_TEXT_ONLY_MODELS.has(normalized)) return false
  return /(?:vision|[-_]vl\b|vl[-_]|llava|moondream|uform|llama-4|gemma-3|gemma-4|mistral-small-3\.1|qwen3\.8|deepseek-v4|kimi-k2)/.test(
    normalized
  )
}

export const ConceptStatusSchema = z.enum(['unassessed', 'weak', 'learning', 'mastered'])
export type ConceptStatus = z.infer<typeof ConceptStatusSchema>

export const ConceptMasterySchema = z.object({
  conceptId: z.string(),
  name: z.string(),
  description: z.string(),
  mastery: z.number().min(0).max(100),
  status: ConceptStatusSchema,
  attempts: z.number().int().min(0),
  correctCount: z.number().int().min(0),
  misconceptions: z.array(z.string()),
  lastTestedAt: z.string().nullable(),
})
export type ConceptMastery = z.infer<typeof ConceptMasterySchema>

export const MemoryProfileDataSchema = z.object({
  overallMastery: z.number().min(0).max(100),
  summary: z.string(),
  diagnosticCoverage: z.number().min(0).max(100).optional(),
  coverageNote: z.string().optional(),
  concepts: z.array(ConceptMasterySchema),
})
export type MemoryProfileData = z.infer<typeof MemoryProfileDataSchema>

export const QuestionTypeSchema = z.enum(['mcq', 'boolean', 'short_answer'])
export type QuestionType = z.infer<typeof QuestionTypeSchema>

export const QuizModeSchema = z.enum(['diagnostic', 'practice', 'weak_focus'])
export type QuizMode = z.infer<typeof QuizModeSchema>

export const QuizStatusSchema = z.enum(['generating', 'in_progress', 'grading', 'completed', 'failed'])
export type QuizStatus = z.infer<typeof QuizStatusSchema>

export const AgentStepStatusSchema = z.enum(['pending', 'running', 'done', 'error'])
export type AgentStepStatus = z.infer<typeof AgentStepStatusSchema>

export const AgentStepLogSchema = z.object({
  step: z.string(),
  title: z.string(),
  status: AgentStepStatusSchema,
  detail: z.string(),
  items: z.array(z.string()).optional(),
  updatedAt: z.string(),
})
export type AgentStepLog = z.infer<typeof AgentStepLogSchema>

export const CardTypeSchema = z.enum(['basic', 'cloze'])
export type CardType = z.infer<typeof CardTypeSchema>

export const ReviewRatingSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
])
export type ReviewRating = z.infer<typeof ReviewRatingSchema>

export const RegisterInputSchema = z.object({
  email: z.string().email('请输入有效邮箱'),
  name: z.string().min(1, '请输入昵称').max(60),
  password: z.string().min(6, '密码至少 6 位').max(128),
})

export const LoginInputSchema = z.object({
  email: z.string().email('请输入有效邮箱'),
  password: z.string().min(1, '请输入密码'),
})

export const CreateProjectInputSchema = z.object({
  title: z.string().min(1, '请输入项目名称').max(120),
  description: z.string().max(500).optional().default(''),
})

export const CreateQuizInputSchema = z.object({
  mode: QuizModeSchema.optional(),
  questionCount: z.number().int().min(3).max(25).optional(),
  focusTopic: z.string().max(120).optional(),
})

export const SubmitQuizInputSchema = z.object({
  answers: z.array(
    z.object({
      questionId: z.string(),
      userAnswer: z.string(),
      userImages: z.array(z.string().min(1).max(300)).max(6).optional(),
      hintViewed: z.boolean().optional(),
    })
  ),
})

export const GenerateCardsInputSchema = z.object({
  count: z.number().int().min(1).max(40).optional(),
  preferWeak: z.boolean().default(true),
  cardTypes: z.array(CardTypeSchema).min(1).default(['basic', 'cloze']),
})

export const ReviewCardInputSchema = z.object({
  rating: ReviewRatingSchema,
  durationMs: z.number().int().min(0).max(600_000).default(0),
  reviewMode: z.enum(['recite', 'ai_eval']).optional().default('recite'),
  userAnswer: z.string().max(4000).optional().default(''),
  aiAccuracyScore: z.number().int().min(0).max(100).optional(),
  aiFeedback: z.string().max(4000).optional().default(''),
})

export interface ReviewHistoryLogItem {
  id: string
  cardId: string
  projectId: string
  projectTitle: string
  conceptName: string
  cardType: 'basic' | 'cloze'
  front: string
  back: string
  rating: ReviewRating
  state: number
  dueAt: string
  reviewedAt: string
  durationMs: number
  reviewMode: 'recite' | 'ai_eval'
  userAnswer: string
  aiAccuracyScore: number | null
  aiFeedback: string
}

export interface ReviewHistorySummary {
  totalReviews: number
  todayReviews: number
  passRate: number
  avgDurationMs: number
  ratingCounts: Record<ReviewRating, number>
}

export const EvaluateCardAnswerInputSchema = z
  .object({
    userAnswer: z.string().max(4000).default(''),
    userImages: z.array(z.string().min(1).max(300)).max(4).optional(),
  })
  .refine((v) => v.userAnswer.trim().length > 0 || (v.userImages && v.userImages.length > 0), {
    message: '请输入回答或上传手写图片后再提交 AI 评估',
  })
export type EvaluateCardAnswerInput = z.infer<typeof EvaluateCardAnswerInputSchema>

export interface CardAnswerEvaluationResult {
  isCorrect: boolean
  accuracyScore: number
  suggestedRating: ReviewRating
  feedback: string
}

export interface CardGenerationJobItem {
  id: string
  projectId: string
  status: 'generating' | 'completed' | 'failed'
  plannedCount: number
  createdCount: number
  rationale: string
  errorMessage: string
  generationLogs: AgentStepLog[]
  createdAt: string
  completedAt: string | null
}

export const QuestionFollowUpMessageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(8000).default(''),
    images: z.array(z.string().min(1).max(300)).max(10).optional(),
  })
  .refine((m) => m.content.trim().length > 0 || (m.images && m.images.length > 0), {
    message: '消息内容和图片不能同时为空',
  })
export type QuestionFollowUpMessage = z.infer<typeof QuestionFollowUpMessageSchema>

export const QuestionFollowUpInputSchema = z.object({
  messages: z.array(QuestionFollowUpMessageSchema).min(1).max(30),
})
export type QuestionFollowUpInput = z.infer<typeof QuestionFollowUpInputSchema>

export const ChatCreatedCardSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  conceptName: z.string(),
  cardType: CardTypeSchema,
  front: z.string(),
  back: z.string(),
  tags: z.array(z.string()).optional(),
  action: z.enum(['created', 'updated']).optional(),
  status: z.enum(['pending', 'added']).optional(),
})
export type ChatCreatedCardSummary = z.infer<typeof ChatCreatedCardSchema>

export const CreateChatThreadInputSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  projectId: z.string().min(1).nullable().optional().default(null),
})
export type CreateChatThreadInput = z.infer<typeof CreateChatThreadInputSchema>

export const UpdateChatThreadInputSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  projectId: z.string().min(1).nullable().optional(),
})
export type UpdateChatThreadInput = z.infer<typeof UpdateChatThreadInputSchema>

export const SendGlobalChatInputSchema = z.object({
  projectId: z.string().min(1).nullable().optional(),
  messages: z.array(QuestionFollowUpMessageSchema).min(1).max(40),
})
export type SendGlobalChatInput = z.infer<typeof SendGlobalChatInputSchema>

export function computeConceptStatus(mastery: number, attempts: number): ConceptStatus {
  if (attempts === 0) return 'unassessed'
  if (mastery < 55) return 'weak'
  if (mastery < 80) return 'learning'
  return 'mastered'
}

export const SUPPORTED_UPLOAD_EXTENSIONS = ['.md', '.markdown', '.txt', '.docx', '.pdf', '.zip'] as const

export const CreateMarkdownDocumentInputSchema = z.object({
  filename: z.string().trim().min(1, '请输入文档名称').max(180),
  markdownContent: z.string().trim().min(1, 'Markdown 内容不能为空').max(2_000_000),
})
export type CreateMarkdownDocumentInput = z.infer<typeof CreateMarkdownDocumentInputSchema>

export const UpdateMarkdownDocumentInputSchema = z.object({
  filename: z.string().trim().min(1, '请输入文档名称').max(180).optional(),
  markdownContent: z.string().trim().min(1, 'Markdown 内容不能为空').max(2_000_000),
})
export type UpdateMarkdownDocumentInput = z.infer<typeof UpdateMarkdownDocumentInputSchema>
