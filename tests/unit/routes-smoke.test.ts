import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RouterProvider, createMemoryHistory, isNotFound } from '@tanstack/react-router'
import { ApiProtocolError, ApiRequestError } from '#/lib/api'
import { en } from '#/content/en'
import { zh } from '#/content/zh'
import { site } from '#/config/site'
import { KNOWN_APP_ROUTE_PATTERNS, isKnownAppPath } from '#/shared/contracts'
import { createAppRouter } from '#/router'
import {
  buildSignInRedirectHref,
  isValidLocaleParam,
  resolveDashboardGuardState,
  resolveHomeGateState,
  resolvePageTitle,
  resolvePostLoginRedirect,
  resolveSignInErrorCode,
} from '#/routes/-helpers'

describe('路由辅助与守卫逻辑 (routes/-helpers)', () => {
  it('登录成功后的跳转地址经安全过滤，默认落到当前语言工作区并防止回跳登录页循环', () => {
    expect(resolvePostLoginRedirect(undefined, 'en')).toBe('/dashboard')
    expect(resolvePostLoginRedirect(undefined, 'zh')).toBe('/zh/dashboard')
    expect(resolvePostLoginRedirect('/dashboard/settings?tab=theme', 'en')).toBe('/dashboard/settings?tab=theme')
    expect(resolvePostLoginRedirect('/zh/dashboard', 'zh')).toBe('/zh/dashboard')

    // 开放重定向载荷全部回退到当前语言工作区
    expect(resolvePostLoginRedirect('https://evil.example/steal', 'en')).toBe('/dashboard')
    expect(resolvePostLoginRedirect('//evil.example/steal', 'zh')).toBe('/zh/dashboard')
    expect(resolvePostLoginRedirect('/\\evil.example', 'en')).toBe('/dashboard')

    // 防止登录成功后重定向回登录页形成死循环
    expect(resolvePostLoginRedirect('/sign-in', 'en')).toBe('/dashboard')
    expect(resolvePostLoginRedirect('/sign-in?redirect=%2F', 'en')).toBe('/dashboard')
    expect(resolvePostLoginRedirect('/zh/sign-in', 'zh')).toBe('/zh/dashboard')
  })

  it('登录失败错误码统一映射到本地化文案表，不泄露未定义或内部原始信息', () => {
    const enErrors = en(site).errors
    const zhErrors = zh(site).errors

    const cases: Array<[unknown, keyof typeof enErrors]> = [
      [new ApiRequestError(401, 'invalid_credentials'), 'invalid_credentials'],
      [new ApiRequestError(429, 'rate_limited'), 'rate_limited'],
      [new ApiRequestError(403, 'bad_origin'), 'bad_origin'],
      [new ApiRequestError(500, 'internal_error'), 'internal_error'],
      [new ApiRequestError(503, 'http_503'), 'internal_error'],
      [new ApiProtocolError(200), 'invalid_response'],
      [new TypeError('Failed to fetch'), 'network_error'],
      [new Error('unexpected crash'), 'network_error'],
    ]

    for (const [error, expected] of cases) {
      const code = resolveSignInErrorCode(error)
      expect(code).toBe(expected)
      expect(Object.hasOwn(enErrors, code)).toBe(true)
      expect(Object.hasOwn(zhErrors, code)).toBe(true)
    }
  })

  it('首页全站锁守卫与工作区四态守卫严格区分加载、故障、匿名与已登录', () => {
    // 公开模式：首页正常放行，仅首次故障时提示重试
    expect(resolveHomeGateState({ status: 'loading', config: null })).toBe('allow')
    expect(resolveHomeGateState({ status: 'anonymous', config: { authRequireAll: false } })).toBe('allow')
    expect(resolveHomeGateState({ status: 'authenticated', config: { authRequireAll: false } })).toBe('allow')
    expect(resolveHomeGateState({ status: 'error', config: null })).toBe('allow-with-error')

    // 全站锁模式：未登录跳转登录页，加载中占位，故障保持可见而非跳登录
    expect(resolveHomeGateState({ status: 'anonymous', config: { authRequireAll: true } })).toBe('redirect')
    expect(resolveHomeGateState({ status: 'loading', config: { authRequireAll: true } })).toBe('loading')
    expect(resolveHomeGateState({ status: 'error', config: { authRequireAll: true } })).toBe('error')
    expect(resolveHomeGateState({ status: 'authenticated', config: { authRequireAll: true } })).toBe('allow')

    // 工作区四态守卫：故障态绝不降级为匿名态
    expect(resolveDashboardGuardState('loading')).toBe('loading')
    expect(resolveDashboardGuardState('error')).toBe('error')
    expect(resolveDashboardGuardState('anonymous')).toBe('anonymous')
    expect(resolveDashboardGuardState('authenticated')).toBe('authenticated')
  })

  it('语言前缀校验拒绝 /en 与未知语言，并生成对应语言登录跳转地址与页面标题', () => {
    expect(isValidLocaleParam(undefined)).toBe(true)
    expect(isValidLocaleParam('zh')).toBe(true)
    expect(isValidLocaleParam('en')).toBe(false)
    expect(isValidLocaleParam('fr')).toBe(false)
    expect(isValidLocaleParam('')).toBe(false)

    expect(buildSignInRedirectHref('en', '/dashboard', '?tab=1')).toBe('/sign-in?redirect=%2Fdashboard%3Ftab%3D1')
    expect(buildSignInRedirectHref('zh', '/zh/dashboard/settings', '')).toBe(
      '/zh/sign-in?redirect=%2Fzh%2Fdashboard%2Fsettings',
    )

    const enContent = en(site)
    const zhContent = zh(site)
    expect(resolvePageTitle('/', enContent)).toBe(enContent.meta.homeTitle)
    expect(resolvePageTitle('/zh', zhContent)).toBe(zhContent.meta.homeTitle)
    expect(resolvePageTitle('/sign-in', enContent)).toBe(enContent.meta.signInTitle)
    expect(resolvePageTitle('/zh/sign-in', zhContent)).toBe(zhContent.meta.signInTitle)
    expect(resolvePageTitle('/dashboard', enContent)).toBe(enContent.meta.dashboardTitle)
    expect(resolvePageTitle('/zh/dashboard', zhContent)).toBe(zhContent.meta.dashboardTitle)
    expect(resolvePageTitle('/dashboard/settings', enContent)).toBe(enContent.meta.settingsTitle)
    expect(resolvePageTitle('/zh/dashboard/settings', zhContent)).toBe(zhContent.meta.settingsTitle)
    expect(resolvePageTitle('/unknown-page', enContent)).toBe(enContent.meta.notFoundTitle)
    expect(resolvePageTitle('/en/dashboard', enContent)).toBe(enContent.meta.notFoundTitle)
  })
})

describe('路由树与路由器装配 (routeTree & createAppRouter)', () => {
  it('自动生成的 routeTree 与 KNOWN_APP_ROUTE_PATTERNS / isKnownAppPath 严格对齐且零违禁业务路由', () => {
    const router = createAppRouter(createMemoryHistory({ initialEntries: ['/'] }))
    const routeIds = Object.keys(router.routesById).sort()

    expect(routeIds).toEqual([
      '/{-$locale}',
      '/{-$locale}/',
      '/{-$locale}/dashboard',
      '/{-$locale}/dashboard/',
      '/{-$locale}/dashboard/settings',
      '/{-$locale}/sign-in',
      '__root__',
    ])

    // 禁止残留任何管理后台或原 SaaS 业务路由
    const forbiddenFragments = ['/admin', '/billing', '/pricing', '/guides', '/orders', '/v/']
    for (const id of routeIds) {
      for (const fragment of forbiddenFragments) {
        expect(id).not.toContain(fragment)
      }
    }

    // 叶子页面路由按双语（'' 与 '/zh'）展开后与服务端白名单 1-to-1 对齐
    const leafPatterns = ['/', '/sign-in', '/dashboard', '/dashboard/settings']
    const expanded = leafPatterns
      .flatMap((suffix) => [suffix, suffix === '/' ? '/zh' : `/zh${suffix}`])
      .sort()
    expect(expanded).toEqual([...KNOWN_APP_ROUTE_PATTERNS].sort())
    for (const path of expanded) {
      expect(isKnownAppPath(path), path).toBe(true)
    }
  })

  it('路由器正确加载全部双语已知页面，并将 /en 与未知路径判为未命中（404）', async () => {
    for (const path of KNOWN_APP_ROUTE_PATTERNS) {
      const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
      await router.load()
      const matches = router.state.matches
      const last = matches[matches.length - 1]
      expect(last?.status, `expected loaded route for ${path}`).toBe('success')
      expect(
        matches.some((m) => m.status === 'notFound' || isNotFound(m.error)),
        `expected no 404 for ${path}`,
      ).toBe(false)
      expect(last?.routeId, `expected concrete page route for ${path}`).not.toBe('__root__')
    }

    const notFoundPaths = ['/en', '/en/', '/en/dashboard', '/fr', '/admin', '/pricing', '/missing-page', '/does-not-exist']
    for (const path of notFoundPaths) {
      const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
      await router.load()
      const matches = router.state.matches
      const hasNotFound = matches.some((m) => m.status === 'notFound' || isNotFound(m.error))
      expect(hasNotFound, `expected 404/notFound for ${path}`).toBe(true)
    }
  })

  it('首屏渲染中英文首页与 404 页均只包含单层导航外壳且无运行时崩溃', async () => {
    const cases = [
      { path: '/', expect404: false, expectedText: site.brandName },
      { path: '/zh', expect404: false, expectedText: '为本地开源开箱即用而设计' },
      { path: '/zh/', expect404: false, expectedText: '为本地开源开箱即用而设计' },
      { path: '/en/', expect404: true, expectedText: 'Page not found' },
      { path: '/en/dashboard', expect404: true, expectedText: 'Page not found' },
      { path: '/zh/unknown-route', expect404: true, expectedText: '页面不存在' },
    ]

    for (const item of cases) {
      const router = createAppRouter(createMemoryHistory({ initialEntries: [item.path] }))
      await router.load()
      const html = renderToString(createElement(RouterProvider, { router }))
      expect((html.match(/<header\b/g) ?? []).length, item.path).toBe(1)
      expect((html.match(/<footer\b/g) ?? []).length, item.path).toBe(1)
      expect(html.includes('not-found-page'), item.path).toBe(item.expect404)
      expect(html.includes('root-error-page'), item.path).toBe(false)
      expect(html, item.path).toContain(item.expectedText)
    }
  })
})

