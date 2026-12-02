import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').$type<'admin' | 'user'>().notNull().default('user'),
  aiConfigJson: text('ai_config_json'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const documents = sqliteTable('documents', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  storageKey: text('storage_key').notNull(),
  parseStatus: text('parse_status').$type<'pending' | 'ready' | 'failed'>().notNull().default('ready'),
  markdownContent: text('markdown_content').notNull().default(''),
  charCount: integer('char_count').notNull().default(0),
  createdAt: text('created_at').notNull(),
})

export const documentChunks = sqliteTable('document_chunks', {
  id: text('id').primaryKey(),
  documentId: text('document_id')
    .notNull()
    .references(() => documents.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  chunkIndex: integer('chunk_index').notNull(),
  heading: text('heading').notNull().default(''),
  content: text('content').notNull(),
  tokenEstimate: integer('token_estimate').notNull().default(0),
})

export const projectAssets = sqliteTable('project_assets', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
  assetPath: text('asset_path').notNull(),
  mimeType: text('mime_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  storageKey: text('storage_key').notNull(),
  dataBase64: text('data_base64'),
  createdAt: text('created_at').notNull(),
})

export const memoryProfiles = sqliteTable('memory_profiles', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .unique()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(1),
  overallMastery: real('overall_mastery').notNull().default(0),
  summary: text('summary').notNull().default(''),
  diagnosticCoverage: real('diagnostic_coverage').notNull().default(0),
  coverageNote: text('coverage_note').notNull().default(''),
  coveredChunkIdsJson: text('covered_chunk_ids_json').notNull().default('[]'),
  coverageSignature: text('coverage_signature').notNull().default(''),
  conceptsJson: text('concepts_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const memoryProfileRevisions = sqliteTable('memory_profile_revisions', {
  id: text('id').primaryKey(),
  profileId: text('profile_id')
    .notNull()
    .references(() => memoryProfiles.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  quizSessionId: text('quiz_session_id'),
  deltaSummary: text('delta_summary').notNull().default(''),
  snapshotJson: text('snapshot_json').notNull(),
  createdAt: text('created_at').notNull(),
})

export const quizSessions = sqliteTable('quiz_sessions', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  mode: text('mode').$type<'diagnostic' | 'practice' | 'weak_focus'>().notNull(),
  status: text('status')
    .$type<'generating' | 'in_progress' | 'grading' | 'completed' | 'failed'>()
    .notNull()
    .default('in_progress'),
  questionCount: integer('question_count').notNull(),
  score: real('score'),
  aiFeedback: text('ai_feedback').notNull().default(''),
  generationLogJson: text('generation_log_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  completedAt: text('completed_at'),
})

export const quizQuestions = sqliteTable('quiz_questions', {
  id: text('id').primaryKey(),
  sessionId: text('session_id')
    .notNull()
    .references(() => quizSessions.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  orderIndex: integer('order_index').notNull(),
  conceptName: text('concept_name').notNull(),
  questionType: text('question_type').$type<'mcq' | 'boolean' | 'short_answer'>().notNull(),
  prompt: text('prompt').notNull(),
  optionsJson: text('options_json').notNull().default('[]'),
  correctAnswer: text('correct_answer').notNull(),
  explanation: text('explanation').notNull().default(''),
  hint: text('hint').notNull().default(''),
  hintViewed: integer('hint_viewed', { mode: 'boolean' }).notNull().default(false),
  userAnswer: text('user_answer'),
  userImagesJson: text('user_images_json').notNull().default('[]'),
  sourceChunkIdsJson: text('source_chunk_ids_json').notNull().default('[]'),
  isCorrect: integer('is_correct', { mode: 'boolean' }),
  aiGradingNote: text('ai_grading_note'),
})

export const questionChatMessages = sqliteTable('question_chat_messages', {
  id: text('id').primaryKey(),
  questionId: text('question_id')
    .notNull()
    .references(() => quizQuestions.id, { onDelete: 'cascade' }),
  sessionId: text('session_id')
    .notNull()
    .references(() => quizSessions.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  status: text('status').$type<'completed' | 'generating' | 'failed'>().notNull().default('completed'),
  content: text('content').notNull().default(''),
  reasoning: text('reasoning').notNull().default(''),
  imagesJson: text('images_json').notNull().default('[]'),
  errorMessage: text('error_message').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const flashcards = sqliteTable('flashcards', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  conceptName: text('concept_name').notNull(),
  cardType: text('card_type').$type<'basic' | 'cloze'>().notNull().default('basic'),
  front: text('front').notNull(),
  back: text('back').notNull(),
  tagsJson: text('tags_json').notNull().default('[]'),
  dueAt: text('due_at').notNull(),
  stability: real('stability').notNull().default(0),
  difficulty: real('difficulty').notNull().default(0),
  elapsedDays: integer('elapsed_days').notNull().default(0),
  scheduledDays: integer('scheduled_days').notNull().default(0),
  reps: integer('reps').notNull().default(0),
  lapses: integer('lapses').notNull().default(0),
  state: integer('state').notNull().default(0),
  lastReviewAt: text('last_review_at'),
  suspended: integer('suspended', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const reviewLogs = sqliteTable('review_logs', {
  id: text('id').primaryKey(),
  cardId: text('card_id')
    .notNull()
    .references(() => flashcards.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  rating: integer('rating').notNull(),
  state: integer('state').notNull(),
  dueAt: text('due_at').notNull(),
  reviewedAt: text('reviewed_at').notNull(),
  durationMs: integer('duration_ms').notNull().default(0),
  reviewMode: text('review_mode').$type<'recite' | 'ai_eval'>().notNull().default('recite'),
  userAnswer: text('user_answer').notNull().default(''),
  aiAccuracyScore: integer('ai_accuracy_score'),
  aiFeedback: text('ai_feedback').notNull().default(''),
})

export const cardGenerationJobs = sqliteTable('card_generation_jobs', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').$type<'generating' | 'completed' | 'failed'>().notNull().default('generating'),
  plannedCount: integer('planned_count').notNull().default(0),
  createdCount: integer('created_count').notNull().default(0),
  rationale: text('rationale').notNull().default(''),
  errorMessage: text('error_message').notNull().default(''),
  generationLogJson: text('generation_log_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  completedAt: text('completed_at'),
})

export const cardChatMessages = sqliteTable('card_chat_messages', {
  id: text('id').primaryKey(),
  cardId: text('card_id')
    .notNull()
    .references(() => flashcards.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  status: text('status').$type<'completed' | 'generating' | 'failed'>().notNull().default('completed'),
  content: text('content').notNull().default(''),
  reasoning: text('reasoning').notNull().default(''),
  imagesJson: text('images_json').notNull().default('[]'),
  errorMessage: text('error_message').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const chatThreads = sqliteTable('chat_threads', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  title: text('title').notNull().default('新对话'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const chatMessages = sqliteTable('chat_messages', {
  id: text('id').primaryKey(),
  threadId: text('thread_id')
    .notNull()
    .references(() => chatThreads.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  status: text('status').$type<'completed' | 'generating' | 'failed'>().notNull().default('completed'),
  content: text('content').notNull().default(''),
  reasoning: text('reasoning').notNull().default(''),
  imagesJson: text('images_json').notNull().default('[]'),
  createdCardsJson: text('created_cards_json').notNull().default('[]'),
  errorMessage: text('error_message').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const chatAssets = sqliteTable('chat_assets', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  mimeType: text('mime_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  storageKey: text('storage_key').notNull(),
  dataBase64: text('data_base64'),
  createdAt: text('created_at').notNull(),
})
