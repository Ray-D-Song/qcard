import * as React from 'react'

interface RouterContextValue {
  path: string
  navigate: (to: string) => void
}

const RouterContext = React.createContext<RouterContextValue>({
  path: '/',
  navigate: () => {},
})

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [path, setPath] = React.useState(() => window.location.pathname || '/')

  React.useEffect(() => {
    const onPopState = () => setPath(window.location.pathname || '/')
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = React.useCallback((to: string) => {
    const currentFull = `${window.location.pathname}${window.location.search}`
    if (to === currentFull) return
    window.history.pushState(null, '', to)
    setPath(window.location.pathname || '/')
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }, [])

  return <RouterContext.Provider value={{ path, navigate }}>{children}</RouterContext.Provider>
}

export function useRouter() {
  return React.useContext(RouterContext)
}
