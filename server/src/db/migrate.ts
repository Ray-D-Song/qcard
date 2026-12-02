import type { DatabaseSync } from 'node:sqlite'

export const SCHEMA_DDL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  ai_config_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  parse_status TEXT NOT NULL DEFAULT 'ready',
  markdown_content TEXT NOT NULL DEFAULT '',
  char_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_chunks (
  id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  token_estimate INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS memory_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  overall_mastery REAL NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  diagnostic_coverage REAL NOT NULL DEFAULT 0,
  coverage_note TEXT NOT NULL DEFAULT '',
  covered_chunk_ids_json TEXT NOT NULL DEFAULT '[]',
  coverage_signature TEXT NOT NULL DEFAULT '',
  concepts_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_profile_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES memory_profiles(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  quiz_session_id TEXT,
  delta_summary TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quiz_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress',
  question_count INTEGER NOT NULL,
  score REAL,
  ai_feedback TEXT NOT NULL DEFAULT '',
  generation_log_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS quiz_questions (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES quiz_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_index INTEGER NOT NULL,
  concept_name TEXT NOT NULL,
  question_type TEXT NOT NULL,
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  correct_answer TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  hint TEXT NOT NULL DEFAULT '',
  hint_viewed INTEGER NOT NULL DEFAULT 0,
  user_answer TEXT,
  user_images_json TEXT NOT NULL DEFAULT '[]',
  source_chunk_ids_json TEXT NOT NULL DEFAULT '[]',
  is_correct INTEGER,
  ai_grading_note TEXT
);

CREATE TABLE IF NOT EXISTS flashcards (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  concept_name TEXT NOT NULL,
  card_type TEXT NOT NULL DEFAULT 'basic',
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  due_at TEXT NOT NULL,
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 0,
  elapsed_days INTEGER NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  state INTEGER NOT NULL DEFAULT 0,
  last_review_at TEXT,
  suspended INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_logs (
  id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL REFERENCES flashcards(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL,
  state INTEGER NOT NULL,
  due_at TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  review_mode TEXT NOT NULL DEFAULT 'recite',
  user_answer TEXT NOT NULL DEFAULT '',
  ai_accuracy_score INTEGER,
  ai_feedback TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);
CREATE INDEX IF NOT EXISTS idx_documents_project ON documents(project_id, user_id);
CREATE INDEX IF NOT EXISTS idx_chunks_project ON document_chunks(project_id, user_id);
CREATE INDEX IF NOT EXISTS idx_quiz_sessions_project ON quiz_sessions(project_id, user_id);
CREATE INDEX IF NOT EXISTS idx_flashcards_due ON flashcards(user_id, project_id, due_at, suspended);
CREATE INDEX IF NOT EXISTS idx_review_logs_user ON review_logs(user_id, reviewed_at);

CREATE TABLE IF NOT EXISTS project_assets (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  asset_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  data_base64 TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assets_project ON project_assets(project_id, user_id);

CREATE TABLE IF NOT EXISTS question_chat_messages (
  id TEXT PRIMARY KEY NOT NULL,
  question_id TEXT NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES quiz_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_qchat_question ON question_chat_messages(question_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS card_generation_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'generating',
  planned_count INTEGER NOT NULL DEFAULT 0,
  created_count INTEGER NOT NULL DEFAULT 0,
  rationale TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  generation_log_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_cardgen_project ON card_generation_jobs(project_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS card_chat_messages (
  id TEXT PRIMARY KEY NOT NULL,
  card_id TEXT NOT NULL REFERENCES flashcards(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cchat_card ON card_chat_messages(card_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS chat_threads (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '新对话',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_threads_user ON chat_threads(user_id, updated_at);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  created_cards_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_thread ON chat_messages(thread_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS chat_assets (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  data_base64 TEXT,
  created_at TEXT NOT NULL
);
`

export const SCHEMA_STATEMENTS: string[] = SCHEMA_DDL.trim()
  .replace(/^PRAGMA\s+[^;]+;\s*/im, '')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean)

export function ensureSqliteSchema(sqlite: DatabaseSync): void {
  sqlite.exec(SCHEMA_DDL)
  const cols = sqlite.prepare('PRAGMA table_info(quiz_sessions)').all() as Array<{ name?: string }>
  if (!cols.some((c) => c.name === 'generation_log_json')) {
    sqlite.exec("ALTER TABLE quiz_sessions ADD COLUMN generation_log_json TEXT NOT NULL DEFAULT '[]';")
  }
  const qCols = sqlite.prepare('PRAGMA table_info(quiz_questions)').all() as Array<{ name?: string }>
  if (!qCols.some((c) => c.name === 'hint')) {
    sqlite.exec("ALTER TABLE quiz_questions ADD COLUMN hint TEXT NOT NULL DEFAULT '';")
  }
  if (!qCols.some((c) => c.name === 'hint_viewed')) {
    sqlite.exec('ALTER TABLE quiz_questions ADD COLUMN hint_viewed INTEGER NOT NULL DEFAULT 0;')
  }
  if (!qCols.some((c) => c.name === 'user_images_json')) {
    sqlite.exec("ALTER TABLE quiz_questions ADD COLUMN user_images_json TEXT NOT NULL DEFAULT '[]';")
  }
  if (!qCols.some((c) => c.name === 'source_chunk_ids_json')) {
    sqlite.exec("ALTER TABLE quiz_questions ADD COLUMN source_chunk_ids_json TEXT NOT NULL DEFAULT '[]';")
  }
  const mpCols = sqlite.prepare('PRAGMA table_info(memory_profiles)').all() as Array<{ name?: string }>
  if (!mpCols.some((c) => c.name === 'diagnostic_coverage')) {
    sqlite.exec('ALTER TABLE memory_profiles ADD COLUMN diagnostic_coverage REAL NOT NULL DEFAULT 0;')
  }
  if (!mpCols.some((c) => c.name === 'coverage_note')) {
    sqlite.exec("ALTER TABLE memory_profiles ADD COLUMN coverage_note TEXT NOT NULL DEFAULT '';")
  }
  if (!mpCols.some((c) => c.name === 'covered_chunk_ids_json')) {
    sqlite.exec("ALTER TABLE memory_profiles ADD COLUMN covered_chunk_ids_json TEXT NOT NULL DEFAULT '[]';")
  }
  if (!mpCols.some((c) => c.name === 'coverage_signature')) {
    sqlite.exec("ALTER TABLE memory_profiles ADD COLUMN coverage_signature TEXT NOT NULL DEFAULT '';")
  }
  const rlCols = sqlite.prepare('PRAGMA table_info(review_logs)').all() as Array<{ name?: string }>
  if (!rlCols.some((c) => c.name === 'review_mode')) {
    sqlite.exec("ALTER TABLE review_logs ADD COLUMN review_mode TEXT NOT NULL DEFAULT 'recite';")
  }
  if (!rlCols.some((c) => c.name === 'user_answer')) {
    sqlite.exec("ALTER TABLE review_logs ADD COLUMN user_answer TEXT NOT NULL DEFAULT '';")
  }
  if (!rlCols.some((c) => c.name === 'ai_accuracy_score')) {
    sqlite.exec('ALTER TABLE review_logs ADD COLUMN ai_accuracy_score INTEGER;')
  }
  if (!rlCols.some((c) => c.name === 'ai_feedback')) {
    sqlite.exec("ALTER TABLE review_logs ADD COLUMN ai_feedback TEXT NOT NULL DEFAULT '';")
  }
}
