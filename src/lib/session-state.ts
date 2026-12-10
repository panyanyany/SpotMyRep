// 前端四态会话状态机（loading / authenticated / anonymous / error）与并发竞态隔离。
import { ApiProtocolError, type ClientConfig, type PublicUser, type SessionResponse } from './api'

export type SessionSnapshot = {
  status: 'loading' | 'authenticated' | 'anonymous' | 'error'
  user: PublicUser | null
  config: ClientConfig | null
  refreshing: boolean
  stale: boolean
  error: unknown
  identityEpoch: number
}

export type SessionDependencies = {
  load: () => Promise<SessionResponse>
  login: (credentials: { username: string; password: string }) => Promise<{ user: PublicUser; config?: ClientConfig }>
  logout: () => Promise<unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validPublicUser(value: unknown): value is PublicUser {
  return isRecord(value) && typeof value.username === 'string' && value.username.length > 0 && typeof value.displayName === 'string'
}

function validClientConfig(value: unknown): value is ClientConfig {
  if (!isRecord(value) || typeof value.authRequireAll !== 'boolean') return false
  if (value.authMode !== undefined && value.authMode !== 'session' && value.authMode !== 'none') {
    return false
  }
  return true
}

/** 即使 JSON 解码成功也必须核对契约；只有显式 null 表示匿名，缺省或非法字段视为协议错误。 */
function validSession(data: unknown): data is SessionResponse {
  if (!isRecord(data) || !validClientConfig(data.config)) return false
  return data.user === null || validPublicUser(data.user)
}

/** 创建可被 useSyncExternalStore 直接订阅的会话状态控制器。 */
export function createSessionController(dependencies: SessionDependencies) {
  let snapshot: SessionSnapshot = {
    status: 'loading',
    user: null,
    config: null,
    refreshing: false,
    stale: false,
    error: null,
    identityEpoch: 0,
  }
  let request = 0
  let signInRequest = 0
  let logoutRequest = 0
  const listeners = new Set<() => void>()

  // 每次变更发布新快照对象，无变更时保持引用稳定以适配 useSyncExternalStore。
  function publish(next: SessionSnapshot) {
    snapshot = next
    for (const listener of listeners) listener()
  }

  /** 拉取 /api/me 刷新当前身份与运行配置；并发请求中只有最新者允许写入快照。 */
  async function refresh(): Promise<void> {
    const current = ++request
    publish({ ...snapshot, refreshing: true })
    try {
      const data = await dependencies.load()
      if (current !== request) return
      if (!validSession(data)) throw new ApiProtocolError(200)
      const identityChanged = snapshot.user?.username !== data.user?.username
      publish({
        status: data.user ? 'authenticated' : 'anonymous',
        user: data.user,
        config: data.config,
        refreshing: false,
        stale: false,
        error: null,
        identityEpoch: snapshot.identityEpoch + Number(identityChanged),
      })
    } catch (error) {
      // 过期请求仍向调用方抛出原异常，但不允许污染更新后的身份或登出状态。
      if (current === request) {
        publish({
          ...snapshot,
          status: snapshot.config ? snapshot.status : 'error',
          refreshing: false,
          stale: snapshot.config !== null,
          error,
        })
      }
      throw error
    }
  }

  /** 提交账号密码登录；成功即刻更新已认证身份，并使早先发起的在途刷新和退出失效。 */
  async function login(username: string, password: string): Promise<PublicUser> {
    const currentLogin = ++signInRequest
    const logoutBefore = logoutRequest
    const result = await dependencies.login({ username, password })
    if (!isRecord(result) || !validPublicUser(result.user)) {
      throw new ApiProtocolError(200)
    }
    if (currentLogin !== signInRequest || logoutBefore !== logoutRequest) {
      return result.user
    }
    ++request
    const nextConfig = validClientConfig(result.config) ? result.config : snapshot.config
    if (nextConfig) {
      const identityChanged = snapshot.user?.username !== result.user.username
      publish({
        status: 'authenticated',
        user: result.user,
        config: nextConfig,
        refreshing: false,
        stale: false,
        error: null,
        identityEpoch: snapshot.identityEpoch + Number(identityChanged),
      })
    } else {
      // 首次 /api/me 尚未成功拉回配置时，立即重拉一次以补齐权威 config。
      await refresh()
    }
    return result.user
  }

  /** 退出登录；若期间已被新登录、身份变更或后发退出取代，则返回 superseded 而不覆盖新状态。 */
  async function logout(): Promise<'signed-out' | 'superseded'> {
    const signIn = signInRequest
    const epoch = snapshot.identityEpoch
    const currentLogout = ++logoutRequest
    await dependencies.logout()
    if (signIn !== signInRequest || epoch !== snapshot.identityEpoch || currentLogout !== logoutRequest) {
      return 'superseded'
    }
    // 截断登出前在途的 refresh，防止迟到响应把旧身份写回页面。
    ++request
    publish({
      ...snapshot,
      status: 'anonymous',
      user: null,
      refreshing: false,
      stale: false,
      error: null,
      identityEpoch: snapshot.identityEpoch + 1,
    })
    return 'signed-out'
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    refresh,
    login,
    logout,
  }
}
