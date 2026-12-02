import type {
  AgentStepLog,
  CardAnswerEvaluationResult,
  CardGenerationJobItem,
  ConceptMastery,
  EvaluateCardAnswerInput,
  OpenAiConfigTestResult,
  OpenAiTestInput,
  QuestionFollowUpMessage,
  QuizStatus,
  ReviewHistoryLogItem,
  ReviewHistorySummary,
  ReviewRating,
  UserAiConfig,
} from '@qcard/shared'

export interface UserInfo {
  id: string
  email: string
  name: string
  role: 'admin' | 'user'
  aiConfig: {
    mode: 'system' | 'cloudflare_ai' | 'openai_compatible'
    baseUrl: string
    model: string
    auxModel?: string
    supportsVision?: boolean
    hasApiKey: boolean
    apiKey: string
  } | null
  createdAt: string
}

export interface AuthCapabilities {
  hasCloudflareAiBinding: boolean
  hasSystemOpenAi: boolean
  supportsVision: boolean
  systemSupportsVision: boolean
  effectiveMode?: 'cloudflare_ai' | 'openai_compatible' | 'unconfigured'
  effectiveModel?: string
}

export interface ProjectSummary {
  id: string
  title: string
  description: string
  createdAt: string
  updatedAt: string
  documentCount: number
  cardCount: number
  dueCount: number
  memoryProfile: { version: number; overallMastery: number; diagnosticCoverage?: number } | null
}

export interface DocumentItem {
  id: string
  filename: string
  mimeType: string
  fileSize: number
  parseStatus: string
  charCount: number
  createdAt: string
}

export interface MemoryProfileDetail {
  id: string
  version: number
  overallMastery: number
  diagnosticCoverage?: number
  coverageNote?: string
  summary: string
  concepts: ConceptMastery[]
  updatedAt: string
  revisions?: Array<{
    id: string
    version: number
    quizSessionId: string | null
    deltaSummary: string
    createdAt: string
  }>
}

export interface QuizQuestionItem {
  id: string
  orderIndex: number
  conceptName: string
  questionType: 'mcq' | 'boolean' | 'short_answer'
  prompt: string
  hint?: string
  hintViewed?: boolean
  options: string[]
  userAnswer?: string | null
  userImages?: string[]
  correctAnswer?: string
  explanation?: string
  isCorrect?: boolean | null
  aiGradingNote?: string | null
  chatMessageCount?: number
}

export interface ProjectChatHistoryItem {
  questionId: string
  sessionId: string
  sessionMode: 'diagnostic' | 'practice' | 'weak_focus' | string
  sessionCreatedAt: string
  messageCount: number
  lastMessageAt: string
  lastUserPreview: string
  lastAssistantPreview: string
  hasGenerating: boolean
  hasFailed: boolean
  question: QuizQuestionItem
}

export interface FlashcardItem {
  id: string
  projectId: string
  conceptName: string
  cardType: 'basic' | 'cloze'
  front: string
  back: string
  tags: string[]
  dueAt: string
  reps: number
  lapses: number
  state: number
  suspended: boolean
  createdAt: string
  intervals: Record<ReviewRating, string>
  chatMessageCount?: number
}

export interface QuestionChatMessageItem {
  id: string
  role: 'user' | 'assistant'
  status: 'completed' | 'generating' | 'failed'
  content: string
  reasoning?: string
  images?: string[]
  errorMessage?: string
  createdAt: string
  updatedAt: string
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  })

  if (!res.ok) {
    let message = `请求失败 (${res.status})`
    try {
      const body = (await res.json()) as { error?: string }
      if (body.error) message = body.error
    } catch {
      // Ignore parse error
    }
    throw new Error(message)
  }

  return (await res.json()) as T
}

export const api = {
  authStatus: () =>
    request<{ hasUsers: boolean; registrationEnabled: boolean; supportsCloudflareAi: boolean }>('/auth/status'),
  register: (data: { email: string; name: string; password: string }) =>
    request<{ user: UserInfo }>('/auth/register', { method: 'POST', body: JSON.stringify(data) }),
  login: (data: { email: string; password: string }) =>
    request<{ user: UserInfo }>('/auth/login', { method: 'POST', body: JSON.stringify(data) }),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  me: () =>
    request<{
      user: UserInfo
      capabilities: AuthCapabilities
    }>('/auth/me'),
  cfModelVision: (model: string, signal?: AbortSignal) =>
    request<{ model: string; supportsVision: boolean; source: 'catalog' | 'heuristic' }>(
      `/auth/cf-model-vision?model=${encodeURIComponent(model)}`,
      { signal }
    ),
  updateMyAiConfig: (data: UserAiConfig) =>
    request<{ aiConfig: UserInfo['aiConfig'] }>('/auth/me/ai-config', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  testMyAiConfig: (data: OpenAiTestInput) =>
    request<OpenAiConfigTestResult>('/auth/me/ai-config/test', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  adminSettings: () =>
    request<{
      registrationEnabled: boolean
      systemAi: {
        mode: 'system' | 'cloudflare_ai' | 'openai_compatible'
        baseUrl: string
        model: string
        auxModel: string
        supportsVision: boolean
        hasApiKey: boolean
        apiKey: string
        hasCfBinding: boolean
      }
      stats: { usersCount: number; projectsCount: number }
    }>('/admin/settings'),
  updateAdminSettings: (data: {
    registrationEnabled?: boolean
    systemAiMode?: 'system' | 'cloudflare_ai' | 'openai_compatible'
    systemAiBaseUrl?: string
    systemAiApiKey?: string
    systemAiModel?: string
    systemAiAuxModel?: string
    systemAiSupportsVision?: boolean
  }) => request<{ ok: boolean }>('/admin/settings', { method: 'PATCH', body: JSON.stringify(data) }),
  testAdminSystemAi: (data: OpenAiTestInput) =>
    request<OpenAiConfigTestResult>('/admin/settings/test-ai', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  adminUsers: () =>
    request<{
      users: Array<{ id: string; email: string; name: string; role: 'admin' | 'user'; createdAt: string }>
    }>('/admin/users'),

  listProjects: () => request<{ projects: ProjectSummary[] }>('/projects'),
  createProject: (data: { title: string; description: string }) =>
    request<{ project: ProjectSummary }>('/projects', { method: 'POST', body: JSON.stringify(data) }),
  getProject: (projectId: string) =>
    request<{
      project: ProjectSummary
      documents: DocumentItem[]
      memoryProfile: MemoryProfileDetail | null
      stats: { cardCount: number; dueCount: number }
    }>(`/projects/${projectId}`),
  deleteProject: (projectId: string) => request<{ ok: boolean }>(`/projects/${projectId}`, { method: 'DELETE' }),
  listProjectChatHistories: (projectId: string) =>
    request<{ histories: ProjectChatHistoryItem[] }>(`/projects/${projectId}/chat-histories`),

  uploadDocuments: (
    projectId: string,
    files: File[],
    onProgress?: (info: { phase: 'uploading' | 'processing'; uploadPercent: number; loaded: number; total: number }) => void
  ) =>
    new Promise<{
      documents: Array<{ id: string; filename: string; charCount: number; chunkCount: number }>
      assetsCount?: number
    }>((resolve, reject) => {
      const form = new FormData()
      for (const file of files) {
        form.append('files', file)
      }

      const xhr = new XMLHttpRequest()
      xhr.open('POST', `/api/projects/${projectId}/documents`)
      xhr.withCredentials = true

      xhr.upload.onprogress = (e) => {
        if (!e.lengthComputable || !onProgress) return
        const uploadPercent = Math.min(100, Math.round((e.loaded / Math.max(1, e.total)) * 100))
        onProgress({ phase: 'uploading', uploadPercent, loaded: e.loaded, total: e.total })
      }

      xhr.upload.onload = () => {
        onProgress?.({ phase: 'processing', uploadPercent: 100, loaded: 1, total: 1 })
      }

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText))
          } catch {
            reject(new Error('服务器响应解析失败'))
          }
          return
        }
        let message = `上传失败 (${xhr.status})`
        try {
          const body = JSON.parse(xhr.responseText) as { error?: string }
          if (body.error) message = body.error
        } catch {
          // Ignore invalid JSON error payload
        }
        reject(new Error(message))
      }

      xhr.onerror = () => reject(new Error('网络错误，上传中断'))
      xhr.onabort = () => reject(new Error('上传已取消'))
      xhr.send(form)
    }),
  previewDocument: (projectId: string, docId: string) =>
    request<{ id: string; filename: string; markdownContent: string; charCount: number }>(
      `/projects/${projectId}/documents/${docId}/preview`
    ),
  deleteDocument: (projectId: string, docId: string) =>
    request<{ ok: boolean }>(`/projects/${projectId}/documents/${docId}`, { method: 'DELETE' }),
  uploadImageAsset: (projectId: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ asset: { id: string; url: string; mimeType: string; byteSize: number } }>(
      `/projects/${projectId}/assets`,
      { method: 'POST', body: form }
    )
  },

  listQuizzes: (projectId: string) =>
    request<{
      quizzes: Array<{
        id: string
        mode: 'diagnostic' | 'practice' | 'weak_focus'
        status: QuizStatus
        questionCount: number
        score: number | null
        aiFeedback: string
        generationLogs: AgentStepLog[]
        createdAt: string
        completedAt: string | null
      }>
    }>(`/projects/${projectId}/quizzes`),
  createQuiz: (
    projectId: string,
    data: { mode?: 'diagnostic' | 'practice' | 'weak_focus'; questionCount: number; focusTopic?: string }
  ) =>
    request<{
      session: {
        id: string
        projectId: string
        mode: string
        status: QuizStatus
        questionCount: number
        generationLogs: AgentStepLog[]
      }
    }>(`/projects/${projectId}/quizzes`, { method: 'POST', body: JSON.stringify(data) }),
  getQuiz: (sessionId: string) =>
    request<{
      session: {
        id: string
        projectId: string
        mode: 'diagnostic' | 'practice' | 'weak_focus'
        status: QuizStatus
        questionCount: number
        score: number | null
        aiFeedback: string
        generationLogs: AgentStepLog[]
        createdAt: string
      }
      memoryProfile: MemoryProfileDetail | null
      questions: QuizQuestionItem[]
    }>(`/quizzes/${sessionId}`),
  deleteQuiz: (sessionId: string) => request<{ ok: boolean }>(`/quizzes/${sessionId}`, { method: 'DELETE' }),
  saveQuizDraft: (
    sessionId: string,
    answers: Array<{ questionId: string; userAnswer: string; userImages?: string[]; hintViewed?: boolean }>,
    keepalive?: boolean
  ) =>
    request<{ ok: boolean; savedCount: number }>(`/quizzes/${sessionId}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ answers }),
      keepalive,
    }),
  submitQuiz: (
    sessionId: string,
    answers: Array<{ questionId: string; userAnswer: string; userImages?: string[]; hintViewed?: boolean }>
  ) =>
    request<{
      session: {
        id: string
        status: QuizStatus
        generationLogs: AgentStepLog[]
      }
    }>(`/quizzes/${sessionId}/submit`, { method: 'POST', body: JSON.stringify({ answers }) }),
  recordQuestionHint: (questionId: string) =>
    request<{ hint: string; hintViewed: boolean }>(`/quizzes/questions/${questionId}/hint`, {
      method: 'POST',
    }),
  getQuestionMessages: (questionId: string, signal?: AbortSignal) =>
    request<{ messages: QuestionChatMessageItem[] }>(`/quizzes/questions/${questionId}/messages`, {
      signal,
    }),
  clearQuestionMessages: (questionId: string) =>
    request<{ ok: boolean }>(`/quizzes/questions/${questionId}/messages`, {
      method: 'DELETE',
    }),
  retryQuestionChatMessage: (questionId: string, messageId: string) =>
    request<{ message: QuestionChatMessageItem }>(
      `/quizzes/questions/${questionId}/messages/${messageId}/retry`,
      { method: 'POST' }
    ),
  chatQuestionFollowUp: (questionId: string, messages: QuestionFollowUpMessage[], signal?: AbortSignal) =>
    request<{ userMessage: QuestionChatMessageItem; assistantMessage: QuestionChatMessageItem }>(
      `/quizzes/questions/${questionId}/chat`,
      {
        method: 'POST',
        body: JSON.stringify({ messages }),
        signal,
      }
    ),
  getQuestionSuggestions: (questionId: string, signal?: AbortSignal) =>
    request<{ suggestions: string[]; model: string }>(`/quizzes/questions/${questionId}/suggestions`, {
      signal,
    }),
  evaluateProjectCoverage: (projectId: string) =>
    request<{ diagnosticCoverage: number; coverageNote: string }>(`/projects/${projectId}/coverage`, {
      method: 'POST',
    }),

  listProjectCards: (projectId: string) => request<{ cards: FlashcardItem[] }>(`/projects/${projectId}/cards`),
  listProjectDueCards: (projectId: string, scope?: 'due' | 'all') =>
    request<{ cards: FlashcardItem[] }>(
      `/projects/${projectId}/cards/due${scope === 'all' ? '?scope=all' : ''}`
    ),
  listAllDueCards: (scope?: 'due' | 'all') =>
    request<{ cards: FlashcardItem[] }>(`/cards/due${scope === 'all' ? '?scope=all' : ''}`),
  getCardGenJob: (projectId: string) =>
    request<{ job: CardGenerationJobItem | null }>(`/projects/${projectId}/cards/jobs`),
  generateCards: (
    projectId: string,
    data: { count?: number; preferWeak: boolean; cardTypes: Array<'basic' | 'cloze'> }
  ) =>
    request<{ job: CardGenerationJobItem }>(`/projects/${projectId}/cards/generate`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  evaluateCardAnswer: (cardId: string, data: EvaluateCardAnswerInput) =>
    request<CardAnswerEvaluationResult>(`/cards/${cardId}/evaluate`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateCard: (cardId: string, data: { front?: string; back?: string; suspended?: boolean }) =>
    request<{ card: FlashcardItem }>(`/cards/${cardId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteCard: (cardId: string) => request<{ ok: boolean }>(`/cards/${cardId}`, { method: 'DELETE' }),
  reviewCard: (
    cardId: string,
    rating: ReviewRating,
    durationMs: number,
    extra?: {
      reviewMode?: 'recite' | 'ai_eval'
      userAnswer?: string
      aiAccuracyScore?: number
      aiFeedback?: string
    }
  ) =>
    request<{ card: FlashcardItem }>(`/cards/${cardId}/review`, {
      method: 'POST',
      body: JSON.stringify({ rating, durationMs, ...(extra ?? {}) }),
    }),
  listCardReviewHistory: (options?: { projectId?: string; rating?: ReviewRating; limit?: number }) => {
    const params = new URLSearchParams()
    if (options?.rating) params.set('rating', String(options.rating))
    if (options?.limit) params.set('limit', String(options.limit))
    const qs = params.toString()
    const base = options?.projectId ? `/projects/${options.projectId}/cards/reviews` : '/cards/reviews'
    return request<{ logs: ReviewHistoryLogItem[]; summary: ReviewHistorySummary }>(
      `${base}${qs ? `?${qs}` : ''}`
    )
  },
  getCardMessages: (cardId: string, signal?: AbortSignal) =>
    request<{ messages: QuestionChatMessageItem[] }>(`/cards/${cardId}/messages`, {
      signal,
    }),
  clearCardMessages: (cardId: string) =>
    request<{ ok: boolean }>(`/cards/${cardId}/messages`, {
      method: 'DELETE',
    }),
  retryCardChatMessage: (cardId: string, messageId: string) =>
    request<{ message: QuestionChatMessageItem }>(`/cards/${cardId}/messages/${messageId}/retry`, {
      method: 'POST',
    }),
  chatCardFollowUp: (cardId: string, messages: QuestionFollowUpMessage[], signal?: AbortSignal) =>
    request<{ userMessage: QuestionChatMessageItem; assistantMessage: QuestionChatMessageItem }>(
      `/cards/${cardId}/chat`,
      {
        method: 'POST',
        body: JSON.stringify({ messages }),
        signal,
      }
    ),
  getCardSuggestions: (cardId: string, signal?: AbortSignal) =>
    request<{ suggestions: string[]; model: string }>(`/cards/${cardId}/suggestions`, {
      signal,
    }),
}
