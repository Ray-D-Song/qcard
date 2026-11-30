const pageCache = new Map<string, unknown>()

export function getCached<T>(key: string): T | undefined {
  return pageCache.get(key) as T | undefined
}

export function setCached<T>(key: string, value: T): void {
  pageCache.set(key, value)
}

export function invalidateCached(prefix?: string): void {
  if (!prefix) {
    pageCache.clear()
    return
  }
  for (const key of pageCache.keys()) {
    if (key.startsWith(prefix)) {
      pageCache.delete(key)
    }
  }
}
