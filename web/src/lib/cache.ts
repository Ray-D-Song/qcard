const pageCache = new Map<string, unknown>()
const SESSION_PREFIX = 'qcard_cache:'
const AUTH_HINT_KEY = 'qcard_auth_hint'

export function getCached<T>(key: string): T | undefined {
  if (pageCache.has(key)) {
    return pageCache.get(key) as T
  }
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_PREFIX}${key}`)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as T
    pageCache.set(key, parsed)
    return parsed
  } catch {
    return undefined
  }
}

export function setCached<T>(key: string, value: T): void {
  pageCache.set(key, value)
  try {
    window.sessionStorage.setItem(`${SESSION_PREFIX}${key}`, JSON.stringify(value))
  } catch {
    // Ignore storage quota or serialization errors
  }
}

export function invalidateCached(prefix?: string): void {
  if (!prefix) {
    pageCache.clear()
    try {
      const keysToRemove: string[] = []
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i)
        if (k?.startsWith(SESSION_PREFIX)) keysToRemove.push(k)
      }
      for (const k of keysToRemove) window.sessionStorage.removeItem(k)
    } catch {
      // Ignore storage errors
    }
    return
  }

  for (const key of pageCache.keys()) {
    if (key.startsWith(prefix)) {
      pageCache.delete(key)
    }
  }
  try {
    const fullPrefix = `${SESSION_PREFIX}${prefix}`
    const keysToRemove: string[] = []
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i)
      if (k?.startsWith(fullPrefix)) keysToRemove.push(k)
    }
    for (const k of keysToRemove) window.sessionStorage.removeItem(k)
  } catch {
    // Ignore storage errors
  }
}

export function getAuthHint<T>(): T | undefined {
  try {
    const raw = window.localStorage.getItem(AUTH_HINT_KEY)
    if (!raw) return undefined
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

export function setAuthHint<T>(value: T): void {
  try {
    window.localStorage.setItem(AUTH_HINT_KEY, JSON.stringify(value))
  } catch {
    // Ignore storage errors
  }
}

export function clearAuthHint(): void {
  try {
    window.localStorage.removeItem(AUTH_HINT_KEY)
  } catch {
    // Ignore storage errors
  }
}
