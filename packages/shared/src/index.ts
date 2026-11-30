import { z } from 'zod'

export const UserRoleSchema = z.enum(['admin', 'user'])
export type UserRole = z.infer<typeof UserRoleSchema>

export const AiProviderModeSchema = z.enum(['system', 'cloudflare_ai', 'openai_compatible'])
export type AiProviderMode = z.infer<typeof AiProviderModeSchema>

export const UserAiConfigSchema = z.object({
  mode: AiProviderModeSchema.default('system'),
  baseUrl: z.string().url().optional().or(z.literal('')),
  apiKey: z.string().optional().or(z.literal('')),
  model: z.string().optional().or(z.literal('')),
})
export type UserAiConfig = z.infer<typeof UserAiConfigSchema>

export const CLOUDFLARE_AI_PRESETS = [
  {
    id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    label: 'Llama 3.3 70B Instruct FP8 Fast (默认推荐)',
    description: '速度快、JSON 结构化输出稳定、标准 Workers AI 额度可用',
  },
  {
    id: '@cf/qwen/qwen3.8-27b',
    label: 'Qwen 3.8 27B (中文/长上下文推荐)',
    description: '262K 上下文，中文知识库与推理能力强',
  },
  {
    id: '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
    label: 'DeepSeek V4.1 Flash',
    description: '1M 上下文，适合复杂知识梳理与深度出题（需 Paid/AI Credits）',
  },
] as const

export const DEFAULT_CF_AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'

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
  questionCount: z.number().int().min(3).max(25).default(6),
  focusTopic: z.string().max(120).optional(),
})

export const SubmitQuizInputSchema = z.object({
  answers: z.array(
    z.object({
      questionId: z.string(),
      userAnswer: z.string(),
    })
  ),
})

export const GenerateCardsInputSchema = z.object({
  count: z.number().int().min(3).max(40).default(12),
  preferWeak: z.boolean().default(true),
  cardTypes: z.array(CardTypeSchema).min(1).default(['basic', 'cloze']),
})

export const ReviewCardInputSchema = z.object({
  rating: ReviewRatingSchema,
  durationMs: z.number().int().min(0).max(600_000).default(0),
})

export const QuestionFollowUpMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(8000),
})
export type QuestionFollowUpMessage = z.infer<typeof QuestionFollowUpMessageSchema>

export const QuestionFollowUpInputSchema = z.object({
  messages: z.array(QuestionFollowUpMessageSchema).min(1).max(30),
})
export type QuestionFollowUpInput = z.infer<typeof QuestionFollowUpInputSchema>

export function computeConceptStatus(mastery: number, attempts: number): ConceptStatus {
  if (attempts === 0) return 'unassessed'
  if (mastery < 55) return 'weak'
  if (mastery < 80) return 'learning'
  return 'mastered'
}

export const SUPPORTED_UPLOAD_EXTENSIONS = ['.md', '.markdown', '.txt', '.docx', '.pdf', '.zip'] as const
