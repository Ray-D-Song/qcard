import * as React from 'react'
import { type AuthCapabilities, type UserInfo, api } from '@/lib/api'
import { clearAuthHint, getAuthHint, invalidateCached, setAuthHint } from '@/lib/cache'

interface AuthHintPayload {
  user: UserInfo
  capabilities: AuthCapabilities
}

interface AuthContextValue {
  user: UserInfo | null
  capabilities: AuthCapabilities
  loading: boolean
  refresh: () => Promise<void>
  logout: () => Promise<void>
  setUser: React.Dispatch<React.SetStateAction<UserInfo | null>>
}

const DEFAULT_CAPABILITIES: AuthCapabilities = {
  hasCloudflareAiBinding: false,
  hasSystemOpenAi: false,
  supportsVision: false,
  systemSupportsVision: false,
}

const AuthContext = React.createContext<AuthContextValue>({
  user: null,
  capabilities: DEFAULT_CAPABILITIES,
  loading: true,
  refresh: async () => {},
  logout: async () => {},
  setUser: () => {},
})

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const initialHint = getAuthHint<AuthHintPayload>()
  const [user, setUser] = React.useState<UserInfo | null>(() => initialHint?.user ?? null)
  const [capabilities, setCapabilities] = React.useState<AuthCapabilities>(
    () => ({ ...DEFAULT_CAPABILITIES, ...(initialHint?.capabilities ?? {}) })
  )
  const [loading, setLoading] = React.useState(() => !initialHint)

  const refresh = React.useCallback(async () => {
    try {
      const res = await api.me()
      const prevHint = getAuthHint<AuthHintPayload>()
      if (prevHint && prevHint.user.id !== res.user.id) {
        invalidateCached()
      }
      setUser((prev) => (JSON.stringify(prev) === JSON.stringify(res.user) ? prev : res.user))
      setCapabilities((prev) =>
        JSON.stringify(prev) === JSON.stringify(res.capabilities) ? prev : res.capabilities
      )
      setAuthHint<AuthHintPayload>({ user: res.user, capabilities: res.capabilities })
    } catch {
      clearAuthHint()
      invalidateCached()
      setUser(null)
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void refresh()
  }, [refresh])

  const logout = React.useCallback(async () => {
    await api.logout()
    clearAuthHint()
    invalidateCached()
    setUser(null)
  }, [])

  return (
    <AuthContext.Provider value={{ user, capabilities, loading, refresh, logout, setUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return React.useContext(AuthContext)
}
