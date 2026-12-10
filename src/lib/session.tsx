// React 会话上下文：将四态会话控制器桥接到页面与导航组件。
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { api, type PublicUser, type SessionResponse } from './api'
import { createSessionController, type SessionSnapshot } from './session-state'

export type SessionContextValue = SessionSnapshot & {
  /** 兼容守卫标志：首次加载或首次故障均保持 loading=true，防止误判为未登录。 */
  loading: boolean
  refresh: () => Promise<void>
  login: (username: string, password: string) => Promise<PublicUser>
  logout: () => Promise<'signed-out' | 'superseded'>
}

const SessionContext = createContext<SessionContextValue | null>(null)

/** 根级会话提供器：挂载后向同源 /api/me 读取身份与全站锁配置。 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [controller] = useState(() =>
    createSessionController({
      load: () => api<SessionResponse>('/api/me'),
      login: (credentials) => api<{ user: PublicUser }>('/api/auth/login', { json: credentials }),
      logout: () => api('/api/auth/logout', { method: 'POST', response: 'empty' }),
    }),
  )
  const [initialSnapshot] = useState(controller.getSnapshot)
  const getInitialSnapshot = useCallback(() => initialSnapshot, [initialSnapshot])
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, getInitialSnapshot)
  const { refresh, login, logout } = controller
  const loading = snapshot.status === 'loading' || snapshot.status === 'error'

  useEffect(() => {
    void refresh().catch((error) => {
      console.error('session load failed', error)
    })
  }, [refresh])

  const value = useMemo<SessionContextValue>(
    () => ({ ...snapshot, loading, refresh, login, logout }),
    [snapshot, loading, refresh, login, logout],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

/** 读取当前会话状态与登录/登出/刷新操作。 */
export function useSession(): SessionContextValue {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used inside SessionProvider')
  return value
}
