import type { ReviewRating } from '@qcard/shared'
import { type SQL, inArray, lte, or, sql } from 'drizzle-orm'
import { type Card, type Grade, Rating, type State, createEmptyCard, fsrs } from 'ts-fsrs'
import { flashcards } from '../db/schema.js'

/**
 * Matches flashcards currently due for review, keeping cards whose most recent
 * review rating is Again (1) in Learning/Relearning active across page reloads.
 */
export function buildDueFlashcardCondition(nowIsoStr: string): SQL {
  return or(
    lte(flashcards.dueAt, nowIsoStr),
    sql`(${inArray(flashcards.state, [1, 3])} AND (
      SELECT rl.rating FROM review_logs rl
      WHERE rl.card_id = ${flashcards.id}
      ORDER BY rl.reviewed_at DESC, rl.rowid DESC
      LIMIT 1
    ) = 1)`
  )!
}

const scheduler = fsrs({
  enable_fuzz: true,
  enable_short_term: true,
})

export interface StoredCardSrs {
  dueAt: string
  stability: number
  difficulty: number
  elapsedDays: number
  scheduledDays: number
  reps: number
  lapses: number
  state: number
  lastReviewAt: string | null
}

function toFsrsCard(row: StoredCardSrs): Card {
  const empty = createEmptyCard(new Date(row.dueAt))
  return {
    ...empty,
    due: new Date(row.dueAt),
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: row.elapsedDays,
    scheduled_days: row.scheduledDays,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state as State,
    last_review: row.lastReviewAt ? new Date(row.lastReviewAt) : undefined,
  }
}

function toRating(r: ReviewRating): Grade {
  switch (r) {
    case 1:
      return Rating.Again
    case 2:
      return Rating.Hard
    case 3:
      return Rating.Good
    case 4:
      return Rating.Easy
  }
}

export function formatIntervalLabel(from: Date, to: Date): string {
  const diffMs = Math.max(0, to.getTime() - from.getTime())
  const mins = Math.round(diffMs / 60_000)
  if (mins < 60) return `${Math.max(1, mins)} 分钟`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} 小时`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days} 天`
  const months = Math.round(days / 30)
  return `${months} 个月`
}

export function scheduleReview(row: StoredCardSrs, rating: ReviewRating, now = new Date()): StoredCardSrs {
  const card = toFsrsCard(row)
  const outcome = scheduler.repeat(card, now)
  const next = outcome[toRating(rating)].card

  return {
    dueAt: next.due.toISOString(),
    stability: next.stability,
    difficulty: next.difficulty,
    elapsedDays: next.elapsed_days,
    scheduledDays: next.scheduled_days,
    reps: next.reps,
    lapses: next.lapses,
    state: Number(next.state),
    lastReviewAt: now.toISOString(),
  }
}

export function previewIntervals(row: StoredCardSrs, now = new Date()): Record<ReviewRating, string> {
  const card = toFsrsCard(row)
  const outcome = scheduler.repeat(card, now)
  return {
    1: formatIntervalLabel(now, outcome[Rating.Again].card.due),
    2: formatIntervalLabel(now, outcome[Rating.Hard].card.due),
    3: formatIntervalLabel(now, outcome[Rating.Good].card.due),
    4: formatIntervalLabel(now, outcome[Rating.Easy].card.due),
  }
}
