/** Safely parses a JSON array string, returning `[]` on malformed or non-array payloads. */
export function safeParseJsonArray<T = string>(raw: string | null | undefined): T[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

/** Parses a JSON array column keeping only string entries. */
export function parseJsonStringArray(raw: string | null | undefined): string[] {
  return safeParseJsonArray<unknown>(raw).filter((x): x is string => typeof x === 'string')
}
