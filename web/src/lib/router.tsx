import * as React from 'react'

interface RouterContextValue {
  path: string
  search: string
  navigate: (to: string) => void
}

const RouterContext = React.createContext<RouterContextValue>({
  path: '/',
  search: '',
  navigate: () => {},
})

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const [locationState, setLocationState] = React.useState(() => ({
    path: window.location.pathname || '/',
    search: window.location.search || '',
  }))

  React.useEffect(() => {
    const onPopState = () =>
      setLocationState({
        path: window.location.pathname || '/',
        search: window.location.search || '',
      })
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = React.useCallback((to: string) => {
    const currentFull = `${window.location.pathname}${window.location.search}`
    if (to === currentFull) return
    window.history.pushState(null, '', to)
    setLocationState({
      path: window.location.pathname || '/',
      search: window.location.search || '',
    })
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }, [])

  return (
    <RouterContext.Provider value={{ path: locationState.path, search: locationState.search, navigate }}>
      {children}
    </RouterContext.Provider>
  )
}

export function useRouter() {
  return React.useContext(RouterContext)
}
