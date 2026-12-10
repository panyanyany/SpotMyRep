// 单进程同源 Hono HTTP 应用：统一挂载安全头、请求编号、错误边界、同源 CSRF、鉴权 API 与前端静态资源托管。

import type { Stats } from 'node:fs'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { Hono } from 'hono'
import { routePath } from 'hono/route'
import {
  isKnownAppPath,
  type PublicUser,
  type SessionResponse,
  type WorkspaceSummary,
} from '../shared/contracts.ts'
import {
  authenticateCredentials,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createSessionToken,
  sessionCookieName,
  verifySessionToken,
} from './auth.ts'
import {
  createDeterministicCoachProvider,
  parseCoachAnalyzeRequest,
  resolveCoachStatus,
  type CoachProvider,
} from './coach.ts'
import type { ServerConfig } from './config.ts'
import { createLoginRateLimiter, type LoginRateLimiter } from './rate-limit.ts'
import {
  applySecurityHeaders,
  extractClientKey,
  isSecureRequest,
  isTrustedOrigin,
} from './security.ts'
import { newRequestId, REQUEST_ID_HEADER, writeTextLog } from './text-log.ts'

export interface CreateAppOptions {
  config: ServerConfig
  clientDistDir?: string
  rateLimiter?: LoginRateLimiter
  coachProvider?: CoachProvider
  now?: () => number
  getRemoteAddress?: (request: Request) => string | null | undefined
}

type AppVariables = {
  requestId: string
}

const DEFAULT_RATE_LIMIT_MAX_ATTEMPTS = 10
const DEFAULT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000
const SAFE_HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const MODEL_CACHE_CONTROL = 'public, max-age=604800'
const STATIC_CACHE_CONTROL = 'public, max-age=3600'
const MAX_COACH_BODY_BYTES = 32 * 1024
const APP_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://cdn.jsdelivr.net https://storage.googleapis.com; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'self'"

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

/** 本地个人电脑免登录模式下的虚拟本地身份（仅在 authMode=none 时启用）。 */
const LOCAL_ATHLETE_USER: PublicUser = {
  username: 'local',
  displayName: 'Local Studio',
}

/**
 * 从 Cookie 请求头安全提取指定名称的原始值，避免对无关脏 Cookie 解码抛错。
 */
function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null
  for (const segment of cookieHeader.split(';')) {
    const trimmed = segment.trim()
    const separatorIndex = trimmed.indexOf('=')
    if (separatorIndex <= 0) continue
    if (trimmed.slice(0, separatorIndex).trim() === name) {
      return trimmed.slice(separatorIndex + 1).trim()
    }
  }
  return null
}

interface ResolvedStaticFile {
  filePath: string
  fileStat: Stats
}

/**
 * 安全解析前端静态构建目录内的文件路径与 Stats：拒绝目录穿越（..）、空路径段、反斜杠、空字节、符号链接越界与任何解析到根目录 index.html 的请求。
 */
async function resolveSafeStaticFile(
  rootDir: string,
  pathname: string,
): Promise<ResolvedStaticFile | null> {
  if (!pathname.startsWith('/') || pathname === '/' || pathname === '/index.html') {
    return null
  }
  if (pathname.includes('\0') || pathname.includes('\\')) {
    return null
  }

  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (!decoded.startsWith('/') || decoded === '/' || decoded === '/index.html') {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null
  }

  // 拒绝空路径段（如 //index.html 或 /%2findex.html）、当前目录与上级目录段，防止路径规范化绕过禁令。
  const segments = decoded.split('/').slice(1)
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return null
  }

  const resolvedRoot = path.resolve(rootDir)
  const candidate = path.resolve(resolvedRoot, `.${decoded}`)
  if (candidate === resolvedRoot || !candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    return null
  }

  try {
    const [realRoot, realCandidate, fileStat] = await Promise.all([
      realpath(resolvedRoot),
      realpath(candidate),
      stat(candidate),
    ])
    if (!fileStat.isFile()) return null
    if (realCandidate === realRoot || !realCandidate.startsWith(`${realRoot}${path.sep}`)) {
      return null
    }
    // 统一拦截指向根目录 index.html 的规范路径（含软链接别名或大小写变体），确保 HTML 入口必经鉴权与已知路由校验。
    if (
      realCandidate === path.join(realRoot, 'index.html') ||
      path.relative(realRoot, realCandidate).toLowerCase() === 'index.html'
    ) {
      return null
    }
    return { filePath: realCandidate, fileStat }
  } catch {
    return null
  }
}

type ParsedByteRange = { ok: true; start: number; end: number } | { ok: false }

/** 解析 RFC 9110 单段 bytes=start-end / bytes=start- / bytes=-suffix Range 请求头。 */
function parseSingleByteRange(rangeHeader: string, totalSize: number): ParsedByteRange {
  if (totalSize <= 0) return { ok: false }
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match) return { ok: false }
  const rawStart = match[1]
  const rawEnd = match[2]
  if (rawStart === '' && rawEnd === '') return { ok: false }

  if (rawStart === '') {
    const suffixLength = Number(rawEnd)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { ok: false }
    const start = Math.max(0, totalSize - suffixLength)
    return { ok: true, start, end: totalSize - 1 }
  }

  const start = Number(rawStart)
  const end = rawEnd === '' ? totalSize - 1 : Math.min(totalSize - 1, Number(rawEnd))
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { ok: false }
  }
  return { ok: true, start, end }
}

/** 定长读取文件指定闭区间 [start, end]，避免 Range 请求将整段视频读入内存。 */
async function readFileByteRange(filePath: string, start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
  const length = end - start + 1
  const arrayBuffer = new ArrayBuffer(length)
  const view = new Uint8Array(arrayBuffer)
  const handle = await open(filePath, 'r')
  try {
    let offset = 0
    while (offset < length) {
      const { bytesRead } = await handle.read(view, offset, length - offset, start + offset)
      if (bytesRead <= 0) break
      offset += bytesRead
    }
    return offset === length ? view : view.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

/** 流式读取 UTF-8 请求体并在超过字节上限时立即中止，防止大包打满内存。 */
async function readBoundedUtf8Body(request: Request, maxBytes: number): Promise<string | null> {
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null
    }
  }
  const body = request.body
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8')
}

/**
 * 根据文件扩展名推导静态资源的 Content-Type。
 */
function contentTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_BY_EXTENSION[ext] ?? 'application/octet-stream'
}

/**
 * 去掉非根路径的单尾斜杠，用于统一判断登录页与语言前缀。
 */
function stripTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
}

/** 构造带 no-store 的 HTML 响应（支持 HEAD 请求省略响应体）。 */
function htmlResponse(html: Buffer, status: 200 | 404, isHead: boolean): Response {
  return new Response(isHead ? null : new Uint8Array(html), {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(html.byteLength),
      'Cache-Control': 'no-store',
    },
  })
}

/** 构造纯文本 404 响应（支持 HEAD 请求省略响应体）。 */
function notFoundTextResponse(isHead: boolean): Response {
  return new Response(isHead ? null : 'Not Found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

/**
 * 构建轻量可登录脚手架的 Hono HTTP 应用实例，可供单测直接调用或由 Node HTTP 入口监听。
 */
export function createApp(options: CreateAppOptions): Hono<{ Variables: AppVariables }> {
  const { config, clientDistDir } = options
  const now = options.now ?? (() => Date.now())
  const rateLimiter =
    options.rateLimiter ??
    createLoginRateLimiter({
      maxAttempts: DEFAULT_RATE_LIMIT_MAX_ATTEMPTS,
      windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
    })
  const coachProvider = options.coachProvider ?? createDeterministicCoachProvider()

  /** 统一由服务端验签会话 Cookie，返回公开用户信息或 null，不信任任何客户端声明。 */
  function readAuthenticatedUser(request: Request): PublicUser | null {
    if (config.authMode === 'none') {
      return LOCAL_ATHLETE_USER
    }
    const cookieName = sessionCookieName(isSecureRequest(request, config))
    const token = readCookieValue(request.headers.get('cookie'), cookieName)
    if (!token) return null
    const payload = verifySessionToken(token, config.sessionSecret, now())
    if (!payload) return null
    return {
      username: payload.username,
      displayName: payload.displayName,
    }
  }

  /** 读取前端 SPA 入口 HTML；未构建客户端产物时返回 null。 */
  async function readClientIndexHtml(): Promise<Buffer | null> {
    if (!clientDistDir) return null
    try {
      return await readFile(path.join(path.resolve(clientDistDir), 'index.html'))
    } catch {
      return null
    }
  }

  const app = new Hono<{ Variables: AppVariables }>()

  // 统一错误边界：捕获所有未处理异常，记录脱敏日志并返回 500，绝不回显原始异常消息或密钥。
  app.onError((error, c) => {
    const requestId = c.get('requestId') || newRequestId()
    const method = c.req.method.replace(/[^A-Z]/g, '').slice(0, 16)
    const matched = routePath(c, -1) || 'unmatched'
    writeTextLog('ERROR', 'api', 'request.failed', '未捕获的服务端异常', {
      reference: requestId,
      details: [`路由：${method} ${matched} → 500 internal_error`],
      error,
    })

    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      [REQUEST_ID_HEADER]: requestId,
    })
    if (c.req.path.startsWith('/api/')) {
      headers.set('X-Robots-Tag', 'noindex, nofollow')
    }
    applySecurityHeaders(headers)
    return new Response(JSON.stringify({ error: 'internal_error' }), {
      status: 500,
      headers,
    })
  })

  // 全局安全响应头、CSP/HSTS 与服务端生成的 X-Request-Id 中间件。
  app.use('*', async (c, next) => {
    const requestId = newRequestId()
    c.set('requestId', requestId)
    await next()
    applySecurityHeaders(c.res.headers)
    if (!c.res.headers.has('Content-Security-Policy')) {
      c.res.headers.set('Content-Security-Policy', APP_CSP)
    }
    if (config.cookieSecure && !c.res.headers.has('Strict-Transport-Security')) {
      c.res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    }
    if (!c.res.headers.has(REQUEST_ID_HEADER)) {
      c.res.headers.set(REQUEST_ID_HEADER, requestId)
    }
  })

  // /api/* 统一禁索引、禁缓存，并对非 GET 请求执行同源 CSRF Origin 校验。
  app.use('/api/*', async (c, next) => {
    if (!SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
      if (!isTrustedOrigin(c.req.raw, config)) {
        c.header('Cache-Control', 'no-store')
        c.header('X-Robots-Tag', 'noindex, nofollow')
        return c.json({ error: 'bad_origin' }, 403)
      }
    }
    await next()
    c.res.headers.set('X-Robots-Tag', 'noindex, nofollow')
    if (!c.res.headers.has('Cache-Control')) {
      c.res.headers.set('Cache-Control', 'no-store')
    }
  })

  app.get('/api/health', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({
      ok: true,
      env: config.appEnv,
      authRequireAll: config.authRequireAll,
      authMode: config.authMode,
      timestamp: new Date(now()).toISOString(),
    })
  })

  app.get('/api/me', (c) => {
    c.header('Cache-Control', 'no-store')
    const payload: SessionResponse = {
      user: readAuthenticatedUser(c.req.raw),
      config: { authRequireAll: config.authRequireAll, authMode: config.authMode },
    }
    return c.json(payload, 200)
  })

  app.post('/api/auth/login', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (config.authMode === 'none') {
      return c.json({ error: 'auth_disabled' }, 409)
    }
    const nowMs = now()
    const remoteAddress = options.getRemoteAddress?.(c.req.raw) ?? null
    const clientKey = extractClientKey(c.req.raw, config, remoteAddress)

    const limit = rateLimiter.check(clientKey, nowMs)
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSeconds))
      return c.json({ error: 'rate_limited', retryAfter: limit.retryAfterSeconds }, 429)
    }

    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_request' }, 400)
    }

    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    const { username, password } = body as Record<string, unknown>
    if (typeof username !== 'string' || typeof password !== 'string') {
      return c.json({ error: 'invalid_request' }, 400)
    }

    const user = authenticateCredentials(config.accounts, username, password)
    if (!user) {
      rateLimiter.recordFailure(clientKey, nowMs)
      return c.json({ error: 'invalid_credentials' }, 401)
    }

    rateLimiter.reset(clientKey)
    const token = createSessionToken(user, config.sessionSecret, config.sessionTtlSeconds, nowMs)
    const secure = isSecureRequest(c.req.raw, config)
    c.header(
      'Set-Cookie',
      buildSessionCookieHeader(token, { secure, maxAgeSeconds: config.sessionTtlSeconds }),
    )
    return c.json({ user }, 200)
  })

  app.post('/api/auth/logout', (c) => {
    c.header('Cache-Control', 'no-store')
    const secure = isSecureRequest(c.req.raw, config)
    c.header('Set-Cookie', buildClearSessionCookieHeader({ secure }))
    return c.body(null, 204)
  })

  app.get('/api/workspace/summary', (c) => {
    c.header('Cache-Control', 'no-store')
    const user = readAuthenticatedUser(c.req.raw)
    if (!user) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    const summary: WorkspaceSummary = {
      username: user.username,
      displayName: user.displayName,
      serverTime: new Date(now()).toISOString(),
      environment: config.appEnv,
      authRequireAll: config.authRequireAll,
      authMode: config.authMode,
    }
    return c.json(summary, 200)
  })

  // 预留 AI 教练接口：受同一鉴权边界保护，当前默认走本地确定性教练，后续可平滑切换至 BYOK 大模型。
  app.get('/api/coach/status', (c) => {
    c.header('Cache-Control', 'no-store')
    const user = readAuthenticatedUser(c.req.raw)
    if (!user) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    return c.json(resolveCoachStatus(), 200)
  })

  app.post('/api/coach/analyze', async (c) => {
    c.header('Cache-Control', 'no-store')
    const user = readAuthenticatedUser(c.req.raw)
    if (!user) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    const rawText = await readBoundedUtf8Body(c.req.raw, MAX_COACH_BODY_BYTES)
    if (rawText === null) {
      return c.json({ error: 'payload_too_large' }, 413)
    }
    let body: unknown
    try {
      body = JSON.parse(rawText)
    } catch {
      return c.json({ error: 'invalid_request' }, 400)
    }
    const parsed = parseCoachAnalyzeRequest(body)
    if (!parsed) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    const analysis = await coachProvider.analyze(parsed, now())
    return c.json(analysis, 200)
  })

  app.all('/api/*', (c) => {
    return c.json({ error: 'not_found' }, 404)
  })

  // 前端静态资产与页面路由托管：先安全匹配静态文件，再按已知路由白名单执行 AUTH_REQUIRE_ALL 与真实 404。
  app.on(['GET', 'HEAD'], '*', async (c) => {
    const url = new URL(c.req.url)
    const pathname = url.pathname
    const isHead = c.req.method.toUpperCase() === 'HEAD'

    if (clientDistDir) {
      // 兼容旧浏览器默认请求的 /favicon.ico：优先命中磁盘文件，否则透明回落到 /favicon.svg 消除 404
      const resolvedStatic =
        (await resolveSafeStaticFile(clientDistDir, pathname)) ??
        (pathname === '/favicon.ico'
          ? await resolveSafeStaticFile(clientDistDir, '/favicon.svg')
          : null)
      if (resolvedStatic) {
        const { filePath, fileStat } = resolvedStatic
        const etag = `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}"`
        const cacheControl = pathname.startsWith('/assets/')
          ? IMMUTABLE_CACHE_CONTROL
          : pathname.startsWith('/models/') || pathname.startsWith('/samples/')
            ? MODEL_CACHE_CONTROL
            : STATIC_CACHE_CONTROL
        const headers = new Headers({
          'Content-Type': contentTypeForPath(filePath),
          'Accept-Ranges': 'bytes',
          'Cache-Control': cacheControl,
          ETag: etag,
        })
        const rangeHeader = c.req.header('range')
        if (c.req.header('if-none-match') === etag && !rangeHeader) {
          return new Response(null, { status: 304, headers })
        }
        // 支持浏览器 <video> 的标准 HTTP Range 请求（206 Partial Content / 416 Range Not Satisfiable）
        if (rangeHeader) {
          const parsedRange = parseSingleByteRange(rangeHeader, fileStat.size)
          if (!parsedRange.ok) {
            headers.set('Content-Range', `bytes */${fileStat.size}`)
            headers.set('Content-Length', '0')
            return new Response(null, { status: 416, headers })
          }
          const rangeLength = parsedRange.end - parsedRange.start + 1
          headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${fileStat.size}`)
          headers.set('Content-Length', String(rangeLength))
          if (isHead) {
            return new Response(null, { status: 206, headers })
          }
          const slice = await readFileByteRange(filePath, parsedRange.start, parsedRange.end)
          return new Response(slice, { status: 206, headers })
        }
        // HEAD 请求不执行 readFile，避免探测大型模型或视频文件时读盘
        if (isHead) {
          headers.set('Content-Length', String(fileStat.size))
          return new Response(null, { status: 200, headers })
        }
        const content = await readFile(filePath)
        headers.set('Content-Length', String(content.byteLength))
        const bodyView = new Uint8Array(
          content.buffer as ArrayBuffer,
          content.byteOffset,
          content.byteLength,
        )
        return new Response(bodyView, { status: 200, headers })
      }

      // /assets/* 下未命中的资源直接返回纯文本 404，防止脚本或样式请求拿到 HTML 壳。
      if (pathname.startsWith('/assets/')) {
        return notFoundTextResponse(isHead)
      }
    }

    // 未知前端路径绝不返回 200 假装成功：有构建产物则返回带 404 状态码的 HTML，否则返回 404 纯文本。
    if (!isKnownAppPath(pathname)) {
      const html = await readClientIndexHtml()
      return html ? htmlResponse(html, 404, isHead) : notFoundTextResponse(isHead)
    }

    const normalized = stripTrailingSlash(pathname)
    const isLoginPage = normalized === '/sign-in' || normalized === '/zh/sign-in'

    // 开启全站锁时，未认证访问非登录页由服务端直接 302 跳转至对应语言登录页，不依赖前端守卫兜底。
    if (config.authRequireAll && !isLoginPage) {
      const user = readAuthenticatedUser(c.req.raw)
      if (!user) {
        const isZh = normalized === '/zh' || normalized.startsWith('/zh/')
        const loginBase = isZh ? '/zh/sign-in' : '/sign-in'
        const redirectTarget = `${url.pathname}${url.search}`
        const location = `${loginBase}?redirect=${encodeURIComponent(redirectTarget)}`
        return new Response(null, {
          status: 302,
          headers: {
            Location: location,
            'Cache-Control': 'no-store',
          },
        })
      }
    }

    const html = await readClientIndexHtml()
    return html ? htmlResponse(html, 200, isHead) : notFoundTextResponse(isHead)
  })

  return app
}
