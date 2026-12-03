import type {
  AgentStepLog,
  CardAnswerEvaluationResult,
  CardGenerationJobItem,
  ChatCreatedCardSummary,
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
} from '@qcard/shared';
import { Platform } from 'react-native';
import { getAuthToken, getServerUrl, hydrateClientConfig } from '~/lib/server-config';

export interface UploadedAssetResponse {
  asset: { id: string; url: string; mimeType: string; byteSize: number };
}

function uploadImageAsset(path: string, file: UploadableFile): Promise<UploadedAssetResponse> {
  const form = new FormData();
  if (typeof File !== 'undefined' && file instanceof File) {
    form.append('file', file);
  } else {
    const nativeFile = file as { uri: string; name: string; type?: string };
    form.append('file', {
      uri: nativeFile.uri,
      name: nativeFile.name,
      type: nativeFile.type || 'image/jpeg',
    } as unknown as Blob);
  }
  return request<UploadedAssetResponse>(path, { method: 'POST', body: form });
}

export interface UserInfo {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'user';
  aiConfig: {
    mode: 'system' | 'cloudflare_ai' | 'openai_compatible';
    baseUrl: string;
    model: string;
    auxModel?: string;
    supportsVision?: boolean;
    followUpSuggestions?: 'system' | 'enabled' | 'disabled';
    hasApiKey: boolean;
    apiKey: string;
  } | null;
  createdAt: string;
}

export interface AuthCapabilities {
  hasCloudflareAiBinding: boolean;
  hasSystemOpenAi: boolean;
  supportsVision: boolean;
  systemSupportsVision: boolean;
  followUpSuggestionsEnabled: boolean;
  systemFollowUpSuggestionsEnabled: boolean;
}

export interface ProjectSummary {
  id: string;
  title: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  documentCount: number;
  cardCount: number;
  dueCount: number;
  memoryProfile: {
    version: number;
    overallMastery: number;
    diagnosticCoverage: number;
    updatedAt: string;
  } | null;
}

export interface DocumentItem {
  id: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  charCount: number;
  markdownContent?: string;
  createdAt: string;
}

export interface MemoryProfileDetail {
  id: string;
  version: number;
  overallMastery: number;
  diagnosticCoverage: number;
  coverageNote: string;
  summary: string;
  concepts: ConceptMastery[];
  updatedAt: string;
}

export interface QuizQuestionItem {
  id: string;
  conceptName: string;
  questionType: 'mcq' | 'boolean' | 'short_answer';
  prompt: string;
  options: string[];
  correctAnswer?: string;
  explanation?: string;
  hint?: string;
  hintViewed?: boolean;
  userAnswer: string | null;
  userImages?: string[];
  isCorrect: boolean | null;
  aiGradingNote: string | null;
  chatMessageCount?: number;
}

export interface ProjectChatHistoryItem {
  projectId: string;
  projectTitle: string;
  questionId: string;
  sessionId: string;
  sessionMode: string;
  sessionCreatedAt: string;
  messageCount: number;
  lastMessageAt: string;
  lastUserPreview: string;
  lastAssistantPreview: string;
  hasGenerating: boolean;
  hasFailed: boolean;
  question: QuizQuestionItem;
}

export interface FlashcardItem {
  id: string;
  projectId: string;
  conceptName: string;
  cardType: 'basic' | 'cloze';
  front: string;
  back: string;
  tags: string[];
  dueAt: string;
  reps: number;
  lapses: number;
  state: number;
  suspended: boolean;
  createdAt: string;
  intervals: Record<ReviewRating, string>;
  chatMessageCount?: number;
}

export interface QuestionChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  status: 'completed' | 'generating' | 'failed';
  content: string;
  reasoning?: string;
  images?: string[];
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export type UploadableFile =
  | File
  | {
      uri: string;
      name: string;
      type?: string;
      size?: number;
    };

export function buildApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getServerUrl();
  const normalizedPath = path.startsWith('/api') ? path : `/api${path.startsWith('/') ? path : `/${path}`}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function resolveAssetUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return pathOrUrl;
  if (/^(https?:\/\/|data:|file:|content:)/i.test(pathOrUrl)) return pathOrUrl;
  const base = getServerUrl();
  if (!base) return pathOrUrl;
  return `${base}${pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`}`;
}

export function getAuthHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  await hydrateClientConfig();
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  const authHeaders = getAuthHeaders();

  const res = await fetch(buildApiUrl(path), {
    ...init,
    credentials: Platform.OS === 'web' && !getServerUrl() ? 'include' : 'omit',
    headers: {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      ...authHeaders,
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Ignore parse error
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export const api = {
  authStatus: () =>
    request<{ hasUsers: boolean; registrationEnabled: boolean; supportsCloudflareAi: boolean }>('/auth/status'),
  register: (data: { email: string; name: string; password: string }) =>
    request<{ user: UserInfo; token?: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  login: (data: { email: string; password: string }) =>
    request<{ user: UserInfo; token?: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  me: () =>
    request<{
      user: UserInfo;
      capabilities: AuthCapabilities;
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
  updateMyPreferences: (data: { followUpSuggestions: 'system' | 'enabled' | 'disabled' }) =>
    request<{ aiConfig: UserInfo['aiConfig']; capabilities: AuthCapabilities }>(
      '/auth/me/preferences',
      {
        method: 'PATCH',
        body: JSON.stringify(data),
      }
    ),
  testMyAiConfig: (data: OpenAiTestInput) =>
    request<OpenAiConfigTestResult>('/auth/me/ai-config/test', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  adminSettings: () =>
    request<{
      registrationEnabled: boolean;
      followUpSuggestionsEnabled: boolean;
      systemAi: {
        mode: 'system' | 'cloudflare_ai' | 'openai_compatible';
        baseUrl: string;
        model: string;
        auxModel: string;
        supportsVision: boolean;
        hasApiKey: boolean;
        apiKey: string;
        hasCfBinding: boolean;
      };
      stats: { usersCount: number; projectsCount: number };
    }>('/admin/settings'),
  updateAdminSettings: (data: {
    registrationEnabled?: boolean;
    followUpSuggestionsEnabled?: boolean;
    systemAiMode?: 'system' | 'cloudflare_ai' | 'openai_compatible';
    systemAiBaseUrl?: string;
    systemAiApiKey?: string;
    systemAiModel?: string;
    systemAiAuxModel?: string;
    systemAiSupportsVision?: boolean;
  }) => request<{ ok: boolean }>('/admin/settings', { method: 'PATCH', body: JSON.stringify(data) }),
  testAdminSystemAi: (data: OpenAiTestInput) =>
    request<OpenAiConfigTestResult>('/admin/settings/test-ai', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  adminUsers: () =>
    request<{
      users: Array<{ id: string; email: string; name: string; role: 'admin' | 'user'; createdAt: string }>;
    }>('/admin/users'),

  listProjects: () => request<{ projects: ProjectSummary[] }>('/projects'),
  createProject: (data: { title: string; description: string }) =>
    request<{ project: ProjectSummary }>('/projects', { method: 'POST', body: JSON.stringify(data) }),
  getProject: (projectId: string) =>
    request<{
      project: ProjectSummary;
      documents: DocumentItem[];
      memoryProfile: MemoryProfileDetail | null;
      stats: { cardCount: number; dueCount: number };
    }>(`/projects/${projectId}`),
  deleteProject: (projectId: string) => request<{ ok: boolean }>(`/projects/${projectId}`, { method: 'DELETE' }),
  listProjectChatHistories: (projectId: string) =>
    request<{ histories: ProjectChatHistoryItem[] }>(`/projects/${projectId}/chat-histories`),

  uploadDocuments: async (
    projectId: string,
    files: UploadableFile[],
    onProgress?: (info: { phase: 'uploading' | 'processing'; uploadPercent: number; loaded: number; total: number }) => void
  ): Promise<{
    documents: Array<{ id: string; filename: string; charCount: number; chunkCount: number }>;
    assetsCount?: number;
  }> => {
    await hydrateClientConfig();
    const form = new FormData();
    for (const file of files) {
      if (typeof File !== 'undefined' && file instanceof File) {
        form.append('files', file);
      } else {
        const nativeFile = file as { uri: string; name: string; type?: string };
        form.append('files', {
          uri: nativeFile.uri,
          name: nativeFile.name,
          type: nativeFile.type || 'application/octet-stream',
        } as unknown as Blob);
      }
    }

    if (Platform.OS === 'web' && typeof XMLHttpRequest !== 'undefined') {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', buildApiUrl(`/projects/${projectId}/documents`));
        xhr.withCredentials = !getServerUrl();
        const headers = getAuthHeaders();
        for (const [k, v] of Object.entries(headers)) {
          xhr.setRequestHeader(k, v);
        }

        xhr.upload.onprogress = (evt) => {
          if (!evt.lengthComputable) return;
          const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
          onProgress?.({
            phase: pct >= 100 ? 'processing' : 'uploading',
            uploadPercent: pct,
            loaded: evt.loaded,
            total: evt.total,
          });
        };

        xhr.upload.onloadend = () => {
          onProgress?.({ phase: 'processing', uploadPercent: 100, loaded: 1, total: 1 });
        };

        xhr.onload = () => {
          let body: Record<string, unknown> = {};
          try {
            body = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
          } catch {
            // Ignore JSON parse error
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(
              body as {
                documents: Array<{ id: string; filename: string; charCount: number; chunkCount: number }>;
                assetsCount?: number;
              }
            );
          } else {
            reject(new Error(typeof body.error === 'string' ? body.error : `上传失败 (${xhr.status})`));
          }
        };

        xhr.onerror = () => reject(new Error('网络错误，资料上传中断，请重试'));
        xhr.onabort = () => reject(new Error('已取消上传'));
        xhr.send(form);
      });
    }

    onProgress?.({ phase: 'uploading', uploadPercent: 30, loaded: 0, total: 1 });
    const res = await request<{
      documents: Array<{ id: string; filename: string; charCount: number; chunkCount: number }>;
      assetsCount?: number;
    }>(`/projects/${projectId}/documents`, {
      method: 'POST',
      body: form,
    });
    onProgress?.({ phase: 'processing', uploadPercent: 100, loaded: 1, total: 1 });
    return res;
  },

  uploadProjectAsset: (projectId: string, file: UploadableFile) =>
    uploadImageAsset(`/projects/${projectId}/assets`, file),

  deleteDocument: (projectId: string, docId: string) =>
    request<{ ok: boolean }>(`/projects/${projectId}/documents/${docId}`, { method: 'DELETE' }),
  previewDocument: (projectId: string, docId: string) =>
    request<{ id: string; filename: string; markdownContent: string; charCount: number }>(
      `/projects/${projectId}/documents/${docId}/preview`
    ),
  createMarkdownDocument: (
    projectId: string,
    data: { filename: string; markdownContent: string }
  ) =>
    request<{
      document: { id: string; filename: string; charCount: number; chunkCount: number };
    }>(`/projects/${projectId}/documents/markdown`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateDocument: (
    projectId: string,
    docId: string,
    data: { filename?: string; markdownContent: string }
  ) =>
    request<{
      document: {
        id: string;
        filename: string;
        markdownContent: string;
        charCount: number;
        chunkCount: number;
        createdAt: string;
      };
    }>(`/projects/${projectId}/documents/${docId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  listQuizzes: (projectId: string) =>
    request<{
      quizzes: Array<{
        id: string;
        mode: string;
        status: QuizStatus;
        questionCount: number;
        score: number | null;
        aiFeedback: string;
        createdAt: string;
        completedAt: string | null;
      }>;
    }>(`/projects/${projectId}/quizzes`),

  createQuiz: (
    projectId: string,
    data: { mode?: 'diagnostic' | 'practice' | 'weak_focus'; questionCount?: number; focusTopic?: string }
  ) =>
    request<{
      session: {
        id: string;
        mode: string;
        status: QuizStatus;
        questionCount: number;
        generationLogs: AgentStepLog[];
      };
    }>(`/projects/${projectId}/quizzes`, { method: 'POST', body: JSON.stringify(data) }),

  getQuiz: (sessionId: string) =>
    request<{
      session: {
        id: string;
        projectId: string;
        mode: 'diagnostic' | 'practice' | 'weak_focus';
        status: QuizStatus;
        questionCount: number;
        score: number | null;
        aiFeedback: string;
        generationLogs: AgentStepLog[];
        createdAt: string;
        completedAt?: string | null;
      };
      memoryProfile: MemoryProfileDetail | null;
      questions: QuizQuestionItem[];
    }>(`/quizzes/${sessionId}`),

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

  viewQuestionHint: (questionId: string) =>
    request<{ hint: string; hintViewed: boolean }>(`/quizzes/questions/${questionId}/hint`, {
      method: 'POST',
    }),

  deleteQuiz: (sessionId: string) => request<{ ok: boolean }>(`/quizzes/${sessionId}`, { method: 'DELETE' }),

  submitQuiz: (
    sessionId: string,
    answers: Array<{ questionId: string; userAnswer: string; userImages?: string[]; hintViewed?: boolean }>
  ) =>
    request<{
      session: {
        id: string;
        status: QuizStatus;
        score: number | null;
        aiFeedback: string;
        generationLogs: AgentStepLog[];
      };
    }>(`/quizzes/${sessionId}/submit`, { method: 'POST', body: JSON.stringify({ answers }) }),

  getQuestionMessages: (questionId: string, signal?: AbortSignal) =>
    request<{ messages: QuestionChatMessageItem[] }>(`/quizzes/questions/${questionId}/messages`, {
      signal,
    }),
  clearQuestionMessages: (questionId: string) =>
    request<{ ok: boolean }>(`/quizzes/questions/${questionId}/messages`, { method: 'DELETE' }),
  retryQuestionChatMessage: (questionId: string, messageId: string) =>
    request<{ message: QuestionChatMessageItem }>(
      `/quizzes/questions/${questionId}/messages/${messageId}/retry`,
      { method: 'POST' }
    ),
  chatQuestionFollowUp: (questionId: string, messages: QuestionFollowUpMessage[], signal?: AbortSignal) =>
    request<{ userMessage: QuestionChatMessageItem; assistantMessage: QuestionChatMessageItem }>(
      `/quizzes/questions/${questionId}/chat`,
      { method: 'POST', body: JSON.stringify({ messages }), signal }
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
      reviewMode?: 'recite' | 'ai_eval';
      userAnswer?: string;
      aiAccuracyScore?: number;
      aiFeedback?: string;
    }
  ) =>
    request<{ card: FlashcardItem }>(`/cards/${cardId}/review`, {
      method: 'POST',
      body: JSON.stringify({ rating, durationMs, ...(extra ?? {}) }),
    }),
  listCardReviewHistory: (options?: { projectId?: string; rating?: ReviewRating; limit?: number }) => {
    const params = new URLSearchParams();
    if (options?.rating) params.set('rating', String(options.rating));
    if (options?.limit) params.set('limit', String(options.limit));
    const qs = params.toString();
    const base = options?.projectId ? `/projects/${options.projectId}/cards/reviews` : '/cards/reviews';
    return request<{ logs: ReviewHistoryLogItem[]; summary: ReviewHistorySummary }>(
      `${base}${qs ? `?${qs}` : ''}`
    );
  },
  getCardMessages: (cardId: string, signal?: AbortSignal) =>
    request<{ messages: QuestionChatMessageItem[] }>(`/cards/${cardId}/messages`, { signal }),
  clearCardMessages: (cardId: string) =>
    request<{ ok: boolean }>(`/cards/${cardId}/messages`, { method: 'DELETE' }),
  retryCardChatMessage: (cardId: string, messageId: string) =>
    request<{ message: QuestionChatMessageItem }>(`/cards/${cardId}/messages/${messageId}/retry`, {
      method: 'POST',
    }),
  chatCardFollowUp: (cardId: string, messages: QuestionFollowUpMessage[], signal?: AbortSignal) =>
    request<{ userMessage: QuestionChatMessageItem; assistantMessage: QuestionChatMessageItem }>(
      `/cards/${cardId}/chat`,
      { method: 'POST', body: JSON.stringify({ messages }), signal }
    ),
  getCardSuggestions: (cardId: string, signal?: AbortSignal) =>
    request<{ suggestions: string[]; model: string }>(`/cards/${cardId}/suggestions`, { signal }),

  listChatThreads: (signal?: AbortSignal) =>
    request<{ threads: ChatThreadItem[] }>('/chat/threads', { signal }),
  listAllQuestionChatHistories: (signal?: AbortSignal) =>
    request<{ histories: ProjectChatHistoryItem[] }>('/chat/question-histories', { signal }),
  createChatThread: (data?: { title?: string; projectId?: string | null }) =>
    request<{ thread: ChatThreadItem }>('/chat/threads', {
      method: 'POST',
      body: JSON.stringify(data ?? {}),
    }),
  updateChatThread: (threadId: string, data: { title?: string; projectId?: string | null }) =>
    request<{ thread: ChatThreadItem }>(`/chat/threads/${threadId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteChatThread: (threadId: string) =>
    request<{ ok: boolean }>(`/chat/threads/${threadId}`, { method: 'DELETE' }),
  listChatMessages: (threadId: string, signal?: AbortSignal) =>
    request<{
      thread: { id: string; title: string; projectId: string | null; projectTitle: string | null };
      messages: GlobalChatMessageItem[];
    }>(`/chat/threads/${threadId}/messages`, { signal }),
  sendChatMessage: (
    threadId: string,
    data: { projectId?: string | null; messages: QuestionFollowUpMessage[] },
    signal?: AbortSignal
  ) =>
    request<{ userMessage: GlobalChatMessageItem; assistantMessage: GlobalChatMessageItem }>(
      `/chat/threads/${threadId}/messages`,
      { method: 'POST', body: JSON.stringify(data), signal }
    ),
  retryChatMessage: (threadId: string, messageId: string) =>
    request<{ message: GlobalChatMessageItem }>(
      `/chat/threads/${threadId}/messages/${messageId}/retry`,
      { method: 'POST' }
    ),
  confirmChatCard: (threadId: string, messageId: string, cardId: string) =>
    request<{ ok: boolean; alreadyAdded: boolean; card: ChatCreatedCardSummary }>(
      `/chat/threads/${threadId}/messages/${messageId}/cards/${cardId}/confirm`,
      { method: 'POST' }
    ),
  getChatSuggestions: (projectId?: string | null, signal?: AbortSignal) => {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return request<{ suggestions: string[]; model: string; disabled?: boolean }>(
      `/chat/suggestions${qs}`,
      { signal }
    );
  },
  uploadChatAsset: (file: UploadableFile) => uploadImageAsset('/chat/assets', file),
};

export interface ChatThreadItem {
  id: string;
  title: string;
  projectId: string | null;
  projectTitle: string | null;
  messageCount?: number;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GlobalChatMessageItem extends QuestionChatMessageItem {
  threadId: string;
  projectId: string | null;
  projectTitle: string | null;
  createdCards: ChatCreatedCardSummary[];
}
