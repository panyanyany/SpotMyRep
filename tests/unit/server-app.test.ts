import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadServerConfig, type ServerConfig } from '#/server/config'
import { createLoginRateLimiter } from '#/server/rate-limit'
import { createApp } from '#/server/app'

const TEST_SECRET = '8e3b1c9d7a5f2e4c6b8a0d2f4e6c8a1b3d5f7a9c1e3b5d7f9a1c3e5b7d9f1a3c'
const ROTATED_SECRET = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b'

function extractCookiePair(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy()
  return setCookieHeader!.split(';')[0]
}

function makeConfig(overrides: Record<string, string | undefined> = {}): ServerConfig {
  return loadServerConfig({
    APP_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: '3000',
    SESSION_SECRET: TEST_SECRET,
    AUTH_USERNAME: 'admin',
    AUTH_PASSWORD: 'StrongPassword!2026',
    AUTH_DISPLAY_NAME: 'Admin User',
    AUTH_REQUIRE_ALL: 'false',
    TRUSTED_PROXY: 'false',
    ...overrides,
  })
}

describe('HTTP 应用健康检查、安全响应头与错误边界（B1/B7）', () => {
  it('GET /api/health 返回 200 状态、运行元信息、no-store 与全套安全响应头', async () => {
    const fixedNow = Date.UTC(2026, 5, 1, 12, 30, 0)
    const app = createApp({
      config: makeConfig({ AUTH_REQUIRE_ALL: 'true' }),
      now: () => fixedNow,
    })

    const res = await app.request('http://localhost/api/health')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(res.headers.get('permissions-policy')).toBe(
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    )
    expect(res.headers.get('x-request-id')).toMatch(/^req_/)

    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      env: 'development',
      authRequireAll: true,
      authMode: 'session',
      timestamp: '2026-06-01T12:30:00.000Z',
    })
  })

  it('未知 /api/* 路径返回真实 404 not_found 且附带安全头与 no-store', async () => {
    const app = createApp({ config: makeConfig() })

    const res = await app.request('http://localhost/api/nope')
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-request-id')).toMatch(/^req_/)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })

  it('未捕获异常由统一错误边界返回 500 internal_error，日志与响应均不泄露敏感错误正文或密钥', async () => {
    const canary = `secret-leak-canary-${TEST_SECRET}`
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const app = createApp({
        config: makeConfig(),
        now: () => {
          throw new Error(canary)
        },
      })

      const res = await app.request('http://localhost/api/health')
      expect(res.status).toBe(500)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('x-request-id')).toMatch(/^req_/)

      const text = await res.text()
      expect(JSON.parse(text)).toEqual({ error: 'internal_error' })
      expect(text).not.toContain(canary)
      expect(text).not.toContain(TEST_SECRET)

      expect(errorSpy).toHaveBeenCalled()
      const logged = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n')
      expect(logged).not.toContain(canary)
      expect(logged).not.toContain(TEST_SECRET)
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('认证会话、受保护接口、同源 CSRF 与防爆破限流（B1/B4/B5）', () => {
  it('未登录访问 /api/me 返回匿名态，访问 /api/workspace/summary 返回 401 unauthorized', async () => {
    const app = createApp({ config: makeConfig() })

    const meRes = await app.request('http://localhost/api/me')
    expect(meRes.status).toBe(200)
    expect(meRes.headers.get('cache-control')).toBe('no-store')
    expect(await meRes.json()).toEqual({
      user: null,
      config: { authRequireAll: false, authMode: 'session' },
    })

    const summaryRes = await app.request('http://localhost/api/workspace/summary')
    expect(summaryRes.status).toBe(401)
    expect(summaryRes.headers.get('cache-control')).toBe('no-store')
    expect(await summaryRes.json()).toEqual({ error: 'unauthorized' })
  })

  it('非 GET /api/* 跨站或缺失 Origin 均返回 403 bad_origin；生产/预发配置 SITE_URL 时严格锁定来源', async () => {
    const devApp = createApp({ config: makeConfig() })

    const missingOrigin = await devApp.request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'StrongPassword!2026' }),
    })
    expect(missingOrigin.status).toBe(403)
    expect(await missingOrigin.json()).toEqual({ error: 'bad_origin' })

    const crossOrigin = await devApp.request('http://localhost/api/auth/logout', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    })
    expect(crossOrigin.status).toBe(403)
    expect(await crossOrigin.json()).toEqual({ error: 'bad_origin' })

    // 生产/预发配了 SITE_URL 时，即便伪造 Host 与 Origin 一致也必须拒绝
    const prodApp = createApp({
      config: makeConfig({
        APP_ENV: 'production',
        SITE_URL: 'https://app.example.com',
      }),
    })
    const spoofedHost = await prodApp.request('http://127.0.0.1:3000/api/auth/logout', {
      method: 'POST',
      headers: {
        Host: 'evil.example',
        Origin: 'http://evil.example',
      },
    })
    expect(spoofedHost.status).toBe(403)
    expect(await spoofedHost.json()).toEqual({ error: 'bad_origin' })

    // 匹配 SITE_URL 时放行
    const trustedProd = await prodApp.request('http://127.0.0.1:3000/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://app.example.com',
      },
    })
    expect(trustedProd.status).toBe(204)
    expect(trustedProd.headers.get('set-cookie')).toContain('__Host-sid=')
    expect(trustedProd.headers.get('set-cookie')).toContain('Secure')
  })

  it('错账号或错密码均返回 401 invalid_credentials，连续失败触发 429 rate_limited + Retry-After', async () => {
    let currentNow = Date.UTC(2026, 5, 1, 12, 0, 0)
    const rateLimiter = createLoginRateLimiter({ maxAttempts: 3, windowMs: 60_000 })
    const app = createApp({
      config: makeConfig({ TRUSTED_PROXY: 'true' }),
      rateLimiter,
      now: () => currentNow,
    })

    const attempt = (username: string, password: string, ip: string) =>
      app.request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          'Content-Type': 'application/json',
          'X-Real-IP': ip,
        },
        body: JSON.stringify({ username, password }),
      })

    const r1 = await attempt('admin', 'wrong-1', '203.0.113.10')
    expect(r1.status).toBe(401)
    expect(await r1.json()).toEqual({ error: 'invalid_credentials' })

    currentNow += 5_000
    const r2 = await attempt('nonexistent', 'wrong-2', '203.0.113.10')
    expect(r2.status).toBe(401)
    expect(await r2.json()).toEqual({ error: 'invalid_credentials' })

    currentNow += 5_000
    const r3 = await attempt('admin', 'wrong-3', '203.0.113.10')
    expect(r3.status).toBe(401)
    expect(await r3.json()).toEqual({ error: 'invalid_credentials' })

    // 第 4 次尝试（即便换回正确密码）应被限流拦截
    currentNow += 5_000
    const blocked = await attempt('admin', 'StrongPassword!2026', '203.0.113.10')
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBe('45')
    expect(await blocked.json()).toEqual({ error: 'rate_limited', retryAfter: 45 })

    // 另一客户端 IP 不受影响且可正常登录
    const otherClient = await attempt('admin', 'StrongPassword!2026', '203.0.113.20')
    expect(otherClient.status).toBe(200)
  })

  it('登录成功签发 HttpOnly Cookie、重置限流并解锁受保护接口；篡改/过期/轮换密钥拒签；登出清 Cookie 返回 204', async () => {
    let currentNow = Date.UTC(2026, 5, 1, 12, 0, 0)
    const rateLimiter = createLoginRateLimiter({ maxAttempts: 3, windowMs: 60_000 })
    const config = makeConfig({ SESSION_TTL_DAYS: '1' })
    const app = createApp({ config, rateLimiter, now: () => currentNow })

    // 先制造 2 次失败
    for (let i = 0; i < 2; i += 1) {
      const failRes = await app.request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'bad' }),
      })
      expect(failRes.status).toBe(401)
    }

    // 第 3 次输入正确密码应成功并清空限流计数
    const loginRes = await app.request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'StrongPassword!2026' }),
    })
    expect(loginRes.status).toBe(200)
    expect(await loginRes.json()).toEqual({
      user: { username: 'admin', displayName: 'Admin User' },
    })

    const setCookie = loginRes.headers.get('set-cookie')
    expect(setCookie).toContain('sid=')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Path=/')
    expect(rateLimiter.size).toBe(0)

    const cookiePair = extractCookiePair(setCookie)

    // 带合法 Cookie 访问 /api/me 与 /api/workspace/summary 均返回 200
    const meAuthed = await app.request('http://localhost/api/me', {
      headers: { Cookie: cookiePair },
    })
    expect(meAuthed.status).toBe(200)
    expect(await meAuthed.json()).toEqual({
      user: { username: 'admin', displayName: 'Admin User' },
      config: { authRequireAll: false, authMode: 'session' },
    })

    const summaryAuthed = await app.request('http://localhost/api/workspace/summary', {
      headers: { Cookie: cookiePair },
    })
    expect(summaryAuthed.status).toBe(200)
    expect(await summaryAuthed.json()).toEqual({
      username: 'admin',
      displayName: 'Admin User',
      serverTime: '2026-06-01T12:00:00.000Z',
      environment: 'development',
      authRequireAll: false,
      authMode: 'session',
    })

    // 篡改 Cookie 签名后必须返回 401
    const tamperedCookie = `${cookiePair.slice(0, -1)}${cookiePair.endsWith('A') ? 'B' : 'A'}`
    const summaryTampered = await app.request('http://localhost/api/workspace/summary', {
      headers: { Cookie: tamperedCookie },
    })
    expect(summaryTampered.status).toBe(401)
    expect(await summaryTampered.json()).toEqual({ error: 'unauthorized' })

    // 轮换 SESSION_SECRET 后旧 Cookie 立即失效
    const rotatedApp = createApp({
      config: makeConfig({ SESSION_SECRET: ROTATED_SECRET, SESSION_TTL_DAYS: '1' }),
      now: () => currentNow,
    })
    const summaryRotated = await rotatedApp.request('http://localhost/api/workspace/summary', {
      headers: { Cookie: cookiePair },
    })
    expect(summaryRotated.status).toBe(401)

    // 过期后旧 Cookie 自动失效
    currentNow += 86_400_000 + 1_000
    const summaryExpired = await app.request('http://localhost/api/workspace/summary', {
      headers: { Cookie: cookiePair },
    })
    expect(summaryExpired.status).toBe(401)

    // 登出返回 204 空响应并清除 Cookie
    const logoutRes = await app.request('http://localhost/api/auth/logout', {
      method: 'POST',
      headers: { Origin: 'http://localhost', Cookie: cookiePair },
    })
    expect(logoutRes.status).toBe(204)
    expect(await logoutRes.text()).toBe('')
    const clearCookie = logoutRes.headers.get('set-cookie')
    expect(clearCookie).toContain('sid=')
    expect(clearCookie).toContain('Max-Age=0')
    expect(clearCookie).toContain('HttpOnly')
  })

  it('本机 personal-computer 免登录模式免密放行工作区与预留 AI 教练接口，而 VPS 会话模式未登录返回 401', async () => {
    const localConfig = loadServerConfig({
      HOST_KIND: 'personal-computer',
      APP_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: '3000',
    })
    const localApp = createApp({ config: localConfig })

    const meRes = await localApp.request('http://127.0.0.1:3000/api/me')
    expect(meRes.status).toBe(200)
    expect(await meRes.json()).toEqual({
      user: { username: 'local', displayName: 'Local Studio' },
      config: { authRequireAll: false, authMode: 'none' },
    })

    const loginDisabled = await localApp.request('http://127.0.0.1:3000/api/auth/login', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:3000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'a', password: 'b' }),
    })
    expect(loginDisabled.status).toBe(409)

    const coachStatusRes = await localApp.request('http://127.0.0.1:3000/api/coach/status')
    expect(coachStatusRes.status).toBe(200)
    const statusJson = await coachStatusRes.json()
    expect(statusJson.activeProvider).toBe('deterministic')

    const coachAnalyzeRes = await localApp.request('http://127.0.0.1:3000/api/coach/analyze', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:3000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locale: 'zh',
        exerciseId: 'overhead-press',
        exerciseName: '站姿哑铃过头推举',
        overallScore: 86,
        totalReps: 9,
        detectedVariants: ['B & A'],
        strengths: ['腰椎中立无反弓'],
        improvements: ['底部前臂外偏'],
        nextSessionCues: ['底部前臂垂直'],
        metricsSummary: {
          avgConcentricVelocityMs: 0.52,
          velocityLossPct: 16,
          avgPowerWatts: 76,
          avgEccentricSeconds: 1.1,
        },
      }),
    })
    expect(coachAnalyzeRes.status).toBe(200)
    const coachJson = await coachAnalyzeRes.json()
    expect(coachJson.provider).toBe('deterministic')
    expect(coachJson.verdict).toContain('站姿哑铃过头推举')
    expect(coachJson.priorities).toHaveLength(1)

    // 超过 32 KB 的请求体返回 413 payload_too_large（含流式无 Content-Length 大包），且所有响应附带 CSP 头
    const hugeRes = await localApp.request('http://127.0.0.1:3000/api/coach/analyze', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:3000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(40_000) }),
    })
    expect(hugeRes.status).toBe(413)
    expect(hugeRes.headers.get('content-security-policy')).toContain("default-src 'self'")

    // 非法 JSON 与缺字段请求体返回 400
    const badJsonRes = await localApp.request('http://127.0.0.1:3000/api/coach/analyze', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:3000', 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    })
    expect(badJsonRes.status).toBe(400)

    const badSchemaRes = await localApp.request('http://127.0.0.1:3000/api/coach/analyze', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:3000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ locale: 'zh' }),
    })
    expect(badSchemaRes.status).toBe(400)

    // 跨站 Origin 访问 POST /api/coach/analyze 必须触发 CSRF 403
    const csrfCoachRes = await localApp.request('http://127.0.0.1:3000/api/coach/analyze', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(csrfCoachRes.status).toBe(403)

    // VPS 会话模式下未登录访问预留教练接口（GET 与 POST）必须返回 401
    const vpsApp = createApp({ config: makeConfig({ HOST_KIND: 'development-vps' }) })
    const vpsCoachRes = await vpsApp.request('http://localhost/api/coach/status')
    expect(vpsCoachRes.status).toBe(401)
    const vpsCoachPostRes = await vpsApp.request('http://localhost/api/coach/analyze', {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(vpsCoachPostRes.status).toBe(401)
  })
})

describe('静态资源托管、AUTH_REQUIRE_ALL 全站锁与真实 404（B6/B7）', () => {
  let tempRoot: string
  let clientDistDir: string

  beforeAll(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'scaffold-app-test-'))
    clientDistDir = path.join(tempRoot, 'dist', 'client')
    mkdirSync(path.join(clientDistDir, 'assets'), { recursive: true })
    mkdirSync(path.join(clientDistDir, 'samples'), { recursive: true })
    writeFileSync(
      path.join(clientDistDir, 'index.html'),
      '<!doctype html><html><body><div id="root">scaffold</div></body></html>',
      'utf8',
    )
    writeFileSync(
      path.join(clientDistDir, 'favicon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>',
      'utf8',
    )
    writeFileSync(
      path.join(clientDistDir, 'samples', 'clip.mp4'),
      '0123456789ABCDEF',
      'utf8',
    )
    writeFileSync(
      path.join(clientDistDir, 'assets', 'app.js'),
      'console.log("scaffold-asset");',
      'utf8',
    )
    writeFileSync(path.join(tempRoot, 'package.json'), '{"name":"outside-secret"}', 'utf8')
    symlinkSync(
      path.join(tempRoot, 'package.json'),
      path.join(clientDistDir, 'assets', 'leak-link.js'),
    )
    symlinkSync(
      path.join(clientDistDir, 'index.html'),
      path.join(clientDistDir, 'index-alias.html'),
    )
  })

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('AUTH_REQUIRE_ALL=true 未登录访问 /、/zh、/dashboard 返回 302 到对应语言登录页；登录页、静态资产、/api/health 放行且登录后放行首页', async () => {
    const app = createApp({
      config: makeConfig({ AUTH_REQUIRE_ALL: 'true' }),
      clientDistDir,
    })

    const rootRes = await app.request('http://localhost/')
    expect(rootRes.status).toBe(302)
    expect(rootRes.headers.get('location')).toBe('/sign-in?redirect=%2F')
    expect(rootRes.headers.get('cache-control')).toBe('no-store')
    expect(rootRes.headers.get('x-content-type-options')).toBe('nosniff')

    const zhRes = await app.request('http://localhost/zh')
    expect(zhRes.status).toBe(302)
    expect(zhRes.headers.get('location')).toBe('/zh/sign-in?redirect=%2Fzh')

    const dashRes = await app.request('http://localhost/dashboard')
    expect(dashRes.status).toBe(302)
    expect(dashRes.headers.get('location')).toBe('/sign-in?redirect=%2Fdashboard')

    const zhDashRes = await app.request('http://localhost/zh/dashboard?tab=overview')
    expect(zhDashRes.status).toBe(302)
    expect(zhDashRes.headers.get('location')).toBe(
      '/zh/sign-in?redirect=%2Fzh%2Fdashboard%3Ftab%3Doverview',
    )

    // 登录页、静态资产与 /api/health 在全站锁模式下必须放行
    const signInRes = await app.request('http://localhost/sign-in')
    expect(signInRes.status).toBe(200)
    expect(signInRes.headers.get('content-type')).toContain('text/html')
    expect(signInRes.headers.get('cache-control')).toBe('no-store')

    const zhSignInRes = await app.request('http://localhost/zh/sign-in')
    expect(zhSignInRes.status).toBe(200)
    expect(zhSignInRes.headers.get('content-type')).toContain('text/html')

    const healthRes = await app.request('http://localhost/api/health')
    expect(healthRes.status).toBe(200)

    const assetRes = await app.request('http://localhost/assets/app.js')
    expect(assetRes.status).toBe(200)
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    // 登录后带合法 Cookie 访问 / 返回 200 HTML
    const loginRes = await app.request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'StrongPassword!2026' }),
    })
    expect(loginRes.status).toBe(200)
    const cookiePair = extractCookiePair(loginRes.headers.get('set-cookie'))

    const authedRoot = await app.request('http://localhost/', {
      headers: { Cookie: cookiePair },
    })
    expect(authedRoot.status).toBe(200)
    expect(authedRoot.headers.get('content-type')).toContain('text/html')
    expect(authedRoot.headers.get('cache-control')).toBe('no-store')
    expect(await authedRoot.text()).toContain('id="root"')
  })

  it('静态资产带 immutable 缓存，路径穿越均返回 404 不泄露目录外文件，未知页面返回真实 404', async () => {
    const app = createApp({
      config: makeConfig({ AUTH_REQUIRE_ALL: 'false' }),
      clientDistDir,
    })

    // 公开模式下首页返回 200 HTML + no-store
    const homeRes = await app.request('http://localhost/')
    expect(homeRes.status).toBe(200)
    expect(homeRes.headers.get('content-type')).toContain('text/html')
    expect(homeRes.headers.get('cache-control')).toBe('no-store')

    // 静态资产带长期不可变缓存与正确 MIME
    const assetRes = await app.request('http://localhost/assets/app.js')
    expect(assetRes.status).toBe(200)
    expect(assetRes.headers.get('content-type')).toContain('application/javascript')
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(assetRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await assetRes.text()).toBe('console.log("scaffold-asset");')

    // 路径穿越（明文与百分号编码）均必须返回 404 且绝不泄露外部文件
    for (const traversalUrl of [
      'http://localhost/assets/../../package.json',
      'http://localhost/assets/%2e%2e/%2e%2e/package.json',
      'http://localhost/assets/..%2f..%2f..%2fpackage.json',
    ]) {
      const res = await app.request(traversalUrl)
      expect(res.status).toBe(404)
      expect(await res.text()).not.toContain('outside-secret')
    }

    // 未知前端路径返回真实 404 状态码与 HTML 壳
    const missingPage = await app.request('http://localhost/missing-page')
    expect(missingPage.status).toBe(404)
    expect(missingPage.headers.get('content-type')).toContain('text/html')
    expect(missingPage.headers.get('cache-control')).toBe('no-store')
    expect(await missingPage.text()).toContain('id="root"')

    // 无 clientDistDir 时未知前端路径返回 404 纯文本
    const noDistApp = createApp({ config: makeConfig() })
    const missingText = await noDistApp.request('http://localhost/missing-page')
    expect(missingText.status).toBe(404)
    expect(missingText.headers.get('content-type')).toContain('text/plain')
  })

  it('拒绝通过空路径段、编码斜杠或软链接绕过 index.html 禁令与目录边界（含全站锁与公开模式）', async () => {
    for (const authRequireAll of ['true', 'false'] as const) {
      const app = createApp({
        config: makeConfig({ AUTH_REQUIRE_ALL: authRequireAll }),
        clientDistDir,
      })

      for (const blockedUrl of [
        'http://localhost/index.html',
        'http://localhost//index.html',
        'http://localhost///index.html',
        'http://localhost/%2findex.html',
        'http://localhost/index-alias.html',
      ]) {
        const res = await app.request(blockedUrl)
        expect(res.status, `AUTH_REQUIRE_ALL=${authRequireAll} 请求 ${blockedUrl} 不得返回 200`).toBe(
          404,
        )
        expect(res.headers.get('cache-control')).toBe('no-store')
      }

      const symlinkOutside = await app.request('http://localhost/assets/leak-link.js')
      expect(symlinkOutside.status).toBe(404)
      expect(await symlinkOutside.text()).not.toContain('outside-secret')
    }
  })

  it('静态托管支持标准 HTTP Range（206/416/后缀区间）、HEAD、ETag 304、/samples 缓存头与 /favicon.ico 回落', async () => {
    const app = createApp({ config: makeConfig(), clientDistDir })

    // 正常闭区间 Range -> 206 Partial Content
    const r206 = await app.request('http://localhost/samples/clip.mp4', {
      headers: { Range: 'bytes=2-5' },
    })
    expect(r206.status).toBe(206)
    expect(r206.headers.get('content-type')).toBe('video/mp4')
    expect(r206.headers.get('content-range')).toBe('bytes 2-5/16')
    expect(r206.headers.get('content-length')).toBe('4')
    expect(r206.headers.get('cache-control')).toBe('public, max-age=604800')
    expect(await r206.text()).toBe('2345')

    // 后缀 Range -> 206 最后 4 字节
    const rSuffix = await app.request('http://localhost/samples/clip.mp4', {
      headers: { Range: 'bytes=-4' },
    })
    expect(rSuffix.status).toBe(206)
    expect(rSuffix.headers.get('content-range')).toBe('bytes 12-15/16')
    expect(await rSuffix.text()).toBe('CDEF')

    // 越界或倒序或畸形 Range -> 标准 416 Range Not Satisfiable
    for (const badRange of ['bytes=999-', 'bytes=10-5', 'bytes=-0', 'bytes=-']) {
      const r416 = await app.request('http://localhost/samples/clip.mp4', {
        headers: { Range: badRange },
      })
      expect(r416.status, `非法 Range ${badRange} 应返回 416`).toBe(416)
      expect(r416.headers.get('content-range')).toBe('bytes */16')
    }

    // HEAD 请求与 HEAD+Range 返回正确头且响应体为空
    const headFull = await app.request('http://localhost/samples/clip.mp4', { method: 'HEAD' })
    expect(headFull.status).toBe(200)
    expect(headFull.headers.get('content-length')).toBe('16')
    expect(await headFull.text()).toBe('')
    const etag = headFull.headers.get('etag')
    expect(etag).toBeTruthy()

    const headRange = await app.request('http://localhost/samples/clip.mp4', {
      method: 'HEAD',
      headers: { Range: 'bytes=0-3' },
    })
    expect(headRange.status).toBe(206)
    expect(headRange.headers.get('content-range')).toBe('bytes 0-3/16')
    expect(await headRange.text()).toBe('')

    // If-None-Match 命中 ETag 返回 304 Not Modified
    const r304 = await app.request('http://localhost/samples/clip.mp4', {
      headers: { 'If-None-Match': etag! },
    })
    expect(r304.status).toBe(304)

    // /favicon.ico 自动回落到 /favicon.svg
    const fav = await app.request('http://localhost/favicon.ico')
    expect(fav.status).toBe(200)
    expect(fav.headers.get('content-type')).toContain('image/svg+xml')
  })
})
