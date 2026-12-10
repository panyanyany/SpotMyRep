import { afterEach, describe, expect, it, vi } from 'vitest'
import { KNOWN_APP_ROUTE_PATTERNS, isKnownAppPath } from '#/shared/contracts'
import { safeRedirectPath } from '#/lib/redirect'
import { ApiProtocolError, ApiRequestError, api, errorCode } from '#/lib/api'
import { createSessionController } from '#/lib/session-state'
import type { ClientConfig, PublicUser, SessionResponse } from '#/shared/contracts'
import { DEFAULT_LOCALE, LOCALES, LOCALE_META, isLocale, localePath, site } from '#/config/site'
import { en } from '#/content/en'
import { zh } from '#/content/zh'
import {
  getContent,
  htmlLang,
  loadContent,
  localeFromParam,
  localeFromPathname,
  stripLocale,
  switchLocalePath,
} from '#/lib/i18n'
import {
  THEMES,
  THEME_COLOR,
  applyColorMode,
  applySkin,
  isColorMode,
  isThemeName,
  readColorMode,
  readSkin,
  toggleColorMode,
  toggleSkin,
} from '#/lib/theme'

describe('共享路由白名单 (isKnownAppPath)', () => {
  it('放行全部已知中英文应用路由及其单尾斜杠形式', () => {
    expect(KNOWN_APP_ROUTE_PATTERNS).toEqual([
      '/',
      '/zh',
      '/sign-in',
      '/zh/sign-in',
      '/dashboard',
      '/zh/dashboard',
      '/dashboard/settings',
      '/zh/dashboard/settings',
    ])

    const validPaths = [
      '/',
      '/zh',
      '/zh/',
      '/sign-in',
      '/sign-in/',
      '/zh/sign-in',
      '/zh/sign-in/',
      '/dashboard',
      '/dashboard/',
      '/zh/dashboard',
      '/zh/dashboard/',
      '/dashboard/settings',
      '/dashboard/settings/',
      '/zh/dashboard/settings',
      '/zh/dashboard/settings/',
    ]
    for (const path of validPaths) {
      expect(isKnownAppPath(path), path).toBe(true)
    }
  })

  it('拒绝未知路径、默认语言前缀 /en、旧 SaaS 路由及非法双斜杠', () => {
    const invalidPaths = [
      '',
      '//',
      '/en',
      '/en/',
      '/en/dashboard',
      '/fr',
      '/admin',
      '/pricing',
      '/guides',
      '/dashboard/billing',
      '/zh/dashboard/unknown',
      '/zh//',
      '//dashboard',
      '/sign-in?redirect=/',
      '/unknown',
    ]
    for (const path of invalidPaths) {
      expect(isKnownAppPath(path), path).toBe(false)
    }
  })
})

describe('安全跳转校验 (safeRedirectPath)', () => {
  it('允许合法站内路径并保留查询参数与锚点', () => {
    expect(safeRedirectPath('/dashboard', '/')).toBe('/dashboard')
    expect(safeRedirectPath('/zh/dashboard/settings?tab=theme#top', '/')).toBe('/zh/dashboard/settings?tab=theme#top')
    expect(safeRedirectPath('/sign-in?redirect=%2Fdashboard', '/')).toBe('/sign-in?redirect=%2Fdashboard')
  })

  it('拦截各类开放重定向与控制字符攻击载荷并回退默认地址', () => {
    const fallback = '/dashboard'
    const payloads = [
      null,
      undefined,
      '',
      'dashboard',
      'https://evil.example/phish',
      'http://evil.example',
      'javascript:alert(1)',
      '//evil.example/path',
      '///evil.example',
      '/\\evil.example',
      '/\\\tevil.example',
      '/\t/evil.example',
      '/\n/evil.example',
      '/\r/evil.example',
      '/\u0000/dashboard',
      '/\u007f/dashboard',
      '/..//evil.example',
      '/a/..//evil.example',
    ]
    for (const payload of payloads) {
      expect(safeRedirectPath(payload, fallback), String(payload)).toBe(fallback)
    }
  })
})

/** 递归提取对象与数组结构的键形状，验证中英文文案树严格对称且无空值。 */
function collectShape(value: unknown, prefix = ''): string[] {
  if (typeof value === 'string') {
    expect(value.trim().length, `empty string at ${prefix}`).toBeGreaterThan(0)
    return [prefix]
  }
  if (Array.isArray(value)) {
    return [
      `${prefix}:array(${value.length})`,
      ...value.flatMap((item, index) => collectShape(item, `${prefix}[${index}]`)),
    ]
  }
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .flatMap((key) => collectShape((value as Record<string, unknown>)[key], prefix ? `${prefix}.${key}` : key))
  }
  return [`${prefix}:${typeof value}`]
}

describe('双语路由与文案对称性 (i18n & content)', () => {
  it('在英文默认路径与 /zh 路径间准确解析和切换语言', () => {
    expect(LOCALES).toEqual(['en', 'zh'])
    expect(DEFAULT_LOCALE).toBe('en')
    expect(isLocale('en')).toBe(true)
    expect(isLocale('zh')).toBe(true)
    expect(isLocale('ja')).toBe(false)
    expect(localeFromParam('zh')).toBe('zh')
    expect(localeFromParam('unknown')).toBe('en')
    expect(htmlLang('en')).toBe('en')
    expect(htmlLang('zh')).toBe('zh-CN')
    expect(LOCALE_META.zh.name).toBe('简体中文')

    expect(localeFromPathname('/')).toBe('en')
    expect(localeFromPathname('/dashboard')).toBe('en')
    expect(localeFromPathname('/zh')).toBe('zh')
    expect(localeFromPathname('/zh/dashboard/settings')).toBe('zh')
    expect(localeFromPathname('/en/dashboard')).toBe('en')

    expect(stripLocale('/')).toBe('/')
    expect(stripLocale('/zh')).toBe('/')
    expect(stripLocale('/zh/dashboard/settings')).toBe('/dashboard/settings')
    expect(stripLocale('/dashboard')).toBe('/dashboard')

    expect(localePath('en', '/')).toBe('/')
    expect(localePath('zh', '/')).toBe('/zh')
    expect(localePath('zh', '/dashboard/settings')).toBe('/zh/dashboard/settings')

    expect(switchLocalePath('/', 'zh')).toBe('/zh')
    expect(switchLocalePath('/zh', 'en')).toBe('/')
    expect(switchLocalePath('/dashboard/settings', 'zh')).toBe('/zh/dashboard/settings')
    expect(switchLocalePath('/zh/dashboard/settings', 'en')).toBe('/dashboard/settings')
  })

  it('EN 与 ZH 文案结构完全一致、涵盖必要错误码且支持异步加载缓存', async () => {
    const enContent = en(site)
    const zhContent = zh(site)
    expect(collectShape(zhContent)).toEqual(collectShape(enContent))

    const requiredErrors = [
      'invalid_credentials',
      'unauthorized',
      'rate_limited',
      'bad_origin',
      'network_error',
      'invalid_response',
      'not_found',
      'internal_error',
    ] as const
    for (const code of requiredErrors) {
      expect(enContent.errors[code]).toBeTruthy()
      expect(zhContent.errors[code]).toBeTruthy()
    }

    const loadedEn = await loadContent('en')
    const loadedZh = await loadContent('zh')
    expect(getContent('en')).toBe(loadedEn)
    expect(getContent('zh')).toBe(loadedZh)
  })
})

describe('主题与皮肤工具 (theme.ts)', () => {
  const originalDocument = globalThis.document
  const originalLocalStorage = globalThis.localStorage

  afterEach(() => {
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: originalLocalStorage, configurable: true, writable: true })
  })

  it('校验并同步亮/暗色与 classic/acid 皮肤到 documentElement.dataset 与 localStorage', () => {
    expect(THEMES).toEqual(['classic', 'acid'])
    expect(THEME_COLOR.classic).toBeTruthy()
    expect(THEME_COLOR.acid).toBeTruthy()
    expect(isThemeName('classic')).toBe(true)
    expect(isThemeName('acid')).toBe(true)
    expect(isThemeName('neon')).toBe(false)
    expect(isColorMode('light')).toBe(true)
    expect(isColorMode('dark')).toBe(true)
    expect(isColorMode('sepia')).toBe(false)

    const dataset: Record<string, string> = {}
    const storage = new Map<string, string>()
    Object.defineProperty(globalThis, 'document', {
      value: { documentElement: { dataset } },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value)
        },
      },
      configurable: true,
      writable: true,
    })

    expect(applyColorMode('dark')).toBe('dark')
    expect(dataset.theme).toBe('dark')
    expect(storage.get('theme')).toBe('dark')
    expect(readColorMode()).toBe('dark')
    expect(toggleColorMode()).toBe('light')
    expect(dataset.theme).toBe('light')
    expect(storage.get('theme')).toBe('light')

    expect(applySkin('acid')).toBe('acid')
    expect(dataset.skin).toBe('acid')
    expect(storage.get('skin')).toBe('acid')
    expect(readSkin()).toBe('acid')
    expect(toggleSkin()).toBe('classic')
    expect(dataset.skin).toBe('classic')
    expect(storage.get('skin')).toBe('classic')
  })
})

describe('同源严格 JSON 客户端 (api.ts)', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    vi.restoreAllMocks()
    globalThis.fetch = originalFetch
  })

  it('默认使用 same-origin 凭证并解析合法 JSON 与 204 空响应', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    globalThis.fetch = fetchMock

    const data = await api<{ ok: boolean }>('/api/health')
    expect(data).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/health',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    )

    await expect(api('/api/auth/logout', { method: 'POST', response: 'empty' })).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
    )
  })

  it('非 JSON 正文、损坏 JSON 或错误状态码抛出明确协议/请求异常', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<html>502</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(new Response('{broken', { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('not-empty', { status: 200, headers: { 'Content-Type': 'text/plain' } }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'invalid_credentials', message: 'Bad login' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('<html>503</html>', { status: 503, headers: { 'Content-Type': 'text/html' } }))
    globalThis.fetch = fetchMock

    await expect(api('/api/me')).rejects.toMatchObject({ name: 'ApiProtocolError', status: 200, code: 'invalid_response' })
    await expect(api('/api/me')).rejects.toBeInstanceOf(ApiProtocolError)
    await expect(api('/api/auth/logout', { method: 'POST', response: 'empty' })).rejects.toBeInstanceOf(ApiProtocolError)

    await expect(api('/api/auth/login', { json: { username: 'a', password: 'b' } })).rejects.toMatchObject({
      status: 401,
      code: 'invalid_credentials',
      message: 'Bad login',
    })
    await expect(api('/api/me')).rejects.toMatchObject({ status: 503, code: 'http_503' })

    expect(errorCode(new ApiRequestError(429, 'rate_limited'))).toBe('rate_limited')
    expect(errorCode(new ApiProtocolError(200))).toBe('invalid_response')
    expect(errorCode(new DOMException('aborted', 'AbortError'))).toBe('aborted')
    expect(errorCode(new TypeError('Failed to fetch'))).toBe('network_error')
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('四态会话状态机 (createSessionController)', () => {
  const publicConfig: ClientConfig = { authRequireAll: false }
  const lockedConfig: ClientConfig = { authRequireAll: true }
  const alice: PublicUser = { username: 'alice', displayName: 'Alice' }
  const bob: PublicUser = { username: 'bob', displayName: 'Bob' }

  it('初始快照稳定为 loading，首次加载失败进入 error 而非伪装未登录', async () => {
    const failure = new Error('backend unavailable')
    const session = createSessionController({
      load: async () => {
        throw failure
      },
      login: async () => ({ user: alice }),
      logout: async () => {},
    })

    const initial = session.getSnapshot()
    expect(initial).toMatchObject({ status: 'loading', user: null, config: null, stale: false, refreshing: false })
    expect(session.getSnapshot()).toBe(initial)

    const observe = vi.fn()
    const unsubscribe = session.subscribe(observe)
    await expect(session.refresh()).rejects.toBe(failure)
    expect(observe).toHaveBeenCalled()
    expect(session.getSnapshot()).toMatchObject({
      status: 'error',
      user: null,
      config: null,
      stale: false,
      refreshing: false,
      error: failure,
    })

    unsubscribe()
    observe.mockClear()
    await expect(session.refresh()).rejects.toBe(failure)
    expect(observe).not.toHaveBeenCalled()
  })

  it('已登录刷新失败保留身份并标 stale，恢复后清除错误；显式 null 才转匿名', async () => {
    const pending = deferred<SessionResponse>()
    const failure = new Error('temporary network drop')
    const load = vi
      .fn<() => Promise<SessionResponse>>()
      .mockResolvedValueOnce({ user: alice, config: publicConfig })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ user: { ...alice, displayName: 'Alice Updated' }, config: lockedConfig })
      .mockResolvedValueOnce({ user: null, config: lockedConfig })
      .mockRejectedValueOnce(failure)

    const session = createSessionController({
      load,
      login: async () => ({ user: alice }),
      logout: async () => {},
    })

    await session.refresh()
    const epoch = session.getSnapshot().identityEpoch
    expect(session.getSnapshot()).toMatchObject({ status: 'authenticated', user: alice, config: publicConfig })

    const refreshing = session.refresh()
    expect(session.getSnapshot()).toMatchObject({ status: 'authenticated', user: alice, refreshing: true })
    pending.reject(failure)
    await expect(refreshing).rejects.toBe(failure)
    expect(session.getSnapshot()).toMatchObject({
      status: 'authenticated',
      user: alice,
      config: publicConfig,
      stale: true,
      refreshing: false,
      error: failure,
      identityEpoch: epoch,
    })

    await session.refresh()
    expect(session.getSnapshot()).toMatchObject({
      status: 'authenticated',
      user: { username: 'alice', displayName: 'Alice Updated' },
      config: lockedConfig,
      stale: false,
      error: null,
      identityEpoch: epoch,
    })

    await session.refresh()
    expect(session.getSnapshot()).toMatchObject({
      status: 'anonymous',
      user: null,
      config: lockedConfig,
      identityEpoch: epoch + 1,
    })

    await expect(session.refresh()).rejects.toBe(failure)
    expect(session.getSnapshot()).toMatchObject({
      status: 'anonymous',
      user: null,
      config: lockedConfig,
      stale: true,
      error: failure,
    })
  })

  it('拒绝非法会话响应结构并保持故障可见性', async () => {
    const invalidPayloads: unknown[] = [
      null,
      {},
      { user: null },
      { user: null, config: { authRequireAll: 'true' } },
      { user: false, config: publicConfig },
      { user: { username: '', displayName: 'Empty' }, config: publicConfig },
      { user: { username: 'alice', displayName: 123 }, config: publicConfig },
    ]

    for (const bad of invalidPayloads) {
      const load = vi
        .fn()
        .mockResolvedValueOnce(bad)
        .mockResolvedValueOnce({ user: alice, config: publicConfig })
        .mockResolvedValueOnce(bad)
      const session = createSessionController({
        load: load as () => Promise<SessionResponse>,
        login: async () => ({ user: alice }),
        logout: async () => {},
      })

      await expect(session.refresh()).rejects.toBeInstanceOf(ApiProtocolError)
      expect(session.getSnapshot()).toMatchObject({ status: 'error', user: null, config: null })

      await session.refresh()
      await expect(session.refresh()).rejects.toBeInstanceOf(ApiProtocolError)
      expect(session.getSnapshot()).toMatchObject({ status: 'authenticated', user: alice, stale: true })
    }
  })

  it('并发刷新时旧成功与旧失败响应都不能覆盖或污染更新的会话状态', async () => {
    const older = deferred<SessionResponse>()
    const newer = deferred<SessionResponse>()
    const load = vi
      .fn<() => Promise<SessionResponse>>()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    const session = createSessionController({
      load,
      login: async () => ({ user: bob }),
      logout: async () => {},
    })

    const oldReq = session.refresh()
    const newReq = session.refresh()
    newer.resolve({ user: bob, config: publicConfig })
    await newReq
    const current = session.getSnapshot()
    expect(current).toMatchObject({ status: 'authenticated', user: bob })

    older.resolve({ user: alice, config: publicConfig })
    await oldReq
    expect(session.getSnapshot()).toBe(current)

    const staleFailure = deferred<SessionResponse>()
    const load2 = vi
      .fn<() => Promise<SessionResponse>>()
      .mockReturnValueOnce(staleFailure.promise)
      .mockResolvedValueOnce({ user: alice, config: publicConfig })
    const session2 = createSessionController({
      load: load2,
      login: async () => ({ user: alice }),
      logout: async () => {},
    })
    const failingOld = session2.refresh()
    await session2.refresh()
    const afterNew = session2.getSnapshot()
    const oldErr = new Error('stale error')
    staleFailure.reject(oldErr)
    await expect(failingOld).rejects.toBe(oldErr)
    expect(session2.getSnapshot()).toBe(afterNew)
  })

  it('login 成功切换身份、使在途旧刷新和旧登出失效，失败保持原状态', async () => {
    const pendingLogout = deferred<void>()
    const pendingRefresh = deferred<SessionResponse>()
    const load = vi
      .fn<() => Promise<SessionResponse>>()
      .mockResolvedValueOnce({ user: alice, config: publicConfig })
      .mockReturnValueOnce(pendingRefresh.promise)
    const loginErr = new ApiRequestError(401, 'invalid_credentials')
    const login = vi
      .fn<(creds: { username: string; password: string }) => Promise<{ user: PublicUser }>>()
      .mockRejectedValueOnce(loginErr)
      .mockResolvedValueOnce({ user: bob })

    const session = createSessionController({
      load,
      login,
      logout: () => pendingLogout.promise,
    })

    await session.refresh()
    await expect(session.login('bob', 'wrong')).rejects.toBe(loginErr)
    expect(session.getSnapshot()).toMatchObject({ status: 'authenticated', user: alice })

    const logoutPromise = session.logout()
    const refreshPromise = session.refresh()
    const loggedIn = await session.login('bob', 'secret')
    expect(loggedIn).toEqual(bob)

    const afterLogin = session.getSnapshot()
    expect(afterLogin).toMatchObject({ status: 'authenticated', user: bob, config: publicConfig, stale: false })

    pendingLogout.resolve()
    expect(await logoutPromise).toBe('superseded')
    expect(session.getSnapshot()).toBe(afterLogin)

    pendingRefresh.resolve({ user: alice, config: publicConfig })
    await refreshPromise
    expect(session.getSnapshot()).toBe(afterLogin)
  })

  it('logout 使在途刷新失效且支持并发退出去重，失败时保留身份', async () => {
    const inFlightRefresh = deferred<SessionResponse>()
    const firstLogout = deferred<void>()
    const secondLogout = deferred<void>()
    const load = vi
      .fn<() => Promise<SessionResponse>>()
      .mockResolvedValueOnce({ user: alice, config: publicConfig })
      .mockReturnValueOnce(inFlightRefresh.promise)
    const logout = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('csrf error'))
      .mockReturnValueOnce(firstLogout.promise)
      .mockReturnValueOnce(secondLogout.promise)

    const session = createSessionController({
      load,
      login: async () => ({ user: alice }),
      logout,
    })

    await session.refresh()
    const beforeFail = session.getSnapshot()
    await expect(session.logout()).rejects.toThrow('csrf error')
    expect(session.getSnapshot()).toBe(beforeFail)

    const lateRefresh = session.refresh()
    const olderLogout = session.logout()
    const newerLogout = session.logout()

    firstLogout.resolve()
    expect(await olderLogout).toBe('superseded')
    expect(session.getSnapshot().user).toEqual(alice)

    secondLogout.resolve()
    expect(await newerLogout).toBe('signed-out')
    const signedOut = session.getSnapshot()
    expect(signedOut).toMatchObject({ status: 'anonymous', user: null, stale: false, refreshing: false })

    inFlightRefresh.resolve({ user: alice, config: publicConfig })
    await lateRefresh
    expect(session.getSnapshot()).toBe(signedOut)
  })
})
