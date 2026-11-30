import * as React from 'react'
import { type UserInfo, api } from '@/lib/api'
import { invalidateCached } from '@/lib/cache'

interface AuthContextValue {
  user: UserInfo | null
  capabilities: { hasCloudflareAiBinding: boolean; hasSystemOpenAi: boolean }
  loading: boolean
  refresh: () => Promise<void>
  logout: () => Promise<void>
  setUser: React.Dispatch<React.SetStateAction<UserInfo | null>>
}

const AuthContext = React.createContext<AuthContextValue>({
  user: null,
  capabilities: { hasCloudflareAiBinding: false, hasSystemOpenAi: false },
  loading: true,
  refresh: async () => {},
  logout: async () => {},
  setUser: () => {},
})

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = React.useState<UserInfo | null>(null)
  const [capabilities, setCapabilities] = React.useState({
    hasCloudflareAiBinding: false,
    hasSystemOpenAi: false,
  })
  const [loading, setLoading] = React.useState(true)

  const refresh = React.useCallback(async () => {
    try {
      const res = await api.me()
      setUser(res.user)
      setCapabilities(res.capabilities)
    } catch {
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
