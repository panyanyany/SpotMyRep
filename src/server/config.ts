// 环境变量配置模型与加载入口：VPS/公网环境采用 fail-closed 策略，仅本机 personal-computer 回环开发允许零配置免登录模式。

import type { AuthMode, HostKind } from '../shared/contracts.ts'

export type AppEnv = 'development' | 'staging' | 'production'

export interface AuthAccount {
  username: string
  displayName: string
  password: string
}

export interface ConfigIssue {
  variable: string
  message: string
}

export interface ServerConfig {
  appEnv: AppEnv
  hostKind: HostKind | null
  authMode: AuthMode
  host: string
  port: number
  siteUrl: string | null
  sessionSecret: string
  sessionTtlDays: number
  sessionTtlSeconds: number
  authRequireAll: boolean
  trustedProxy: boolean
  cookieSecure: boolean
  accounts: readonly AuthAccount[]
}

export type ConfigValidationResult =
  | { ok: true; config: ServerConfig; issues: [] }
  | { ok: false; config: null; issues: ConfigIssue[] }

/**
 * 配置校验失败异常：只暴露变量名与原因，严禁包含任何密码或密钥原文。
 */
export class ConfigValidationError extends Error {
  readonly issues: readonly ConfigIssue[]

  constructor(issues: readonly ConfigIssue[]) {
    const details = issues.map((issue) => `${issue.variable}: ${issue.message}`).join('; ')
    super(`服务端环境变量配置无效：${details}`)
    this.name = 'ConfigValidationError'
    this.issues = issues
  }
}

const VALID_APP_ENVS: ReadonlySet<AppEnv> = new Set(['development', 'staging', 'production'])
const VALID_HOST_KINDS: ReadonlySet<HostKind> = new Set([
  'personal-computer',
  'development-vps',
  'production-vps',
])
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1'])
const SESSION_SECRET_MIN_LENGTH = 32
const SESSION_SECRET_MIN_UNIQUE_CHARS = 4
// 拒绝常见示例或弱占位密钥，避免带着 .env.example 模板直接暴露到公网。
const PLACEHOLDER_SECRET_MARKERS = [
  'replace-with',
  'changeme',
  'change-me',
  'example',
  'your-secret',
  'your_secret',
  'placeholder',
  'default-secret',
  'secret-key',
  'dummy',
  'todo',
  'insert-',
]

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase())
}

function isLoopbackSiteUrl(siteUrl: string | null): boolean {
  if (!siteUrl) return true
  try {
    const parsed = new URL(siteUrl)
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return LOOPBACK_HOSTS.has(hostname)
  } catch {
    return false
  }
}

function parseHostKind(raw: string | undefined, issues: ConfigIssue[]): HostKind | null {
  if (raw === undefined || raw.trim() === '') return null
  const normalized = raw.trim().toLowerCase()
  if (VALID_HOST_KINDS.has(normalized as HostKind)) {
    return normalized as HostKind
  }
  issues.push({
    variable: 'HOST_KIND',
    message: '仅允许 personal-computer、development-vps 或 production-vps',
  })
  return null
}

function validateSessionSecret(raw: string | undefined, issues: ConfigIssue[]): string {
  const secret = raw?.trim() ?? ''
  if (secret.length === 0) {
    issues.push({ variable: 'SESSION_SECRET', message: '缺少必填会话签名密钥' })
    return ''
  }
  if (secret.length < SESSION_SECRET_MIN_LENGTH) {
    issues.push({
      variable: 'SESSION_SECRET',
      message: `长度不足，至少需要 ${SESSION_SECRET_MIN_LENGTH} 个字符`,
    })
    return ''
  }
  const lowered = secret.toLowerCase()
  if (PLACEHOLDER_SECRET_MARKERS.some((marker) => lowered.includes(marker))) {
    issues.push({
      variable: 'SESSION_SECRET',
      message: '检测到示例占位值，请替换为高熵随机密钥',
    })
    return ''
  }
  if (new Set(secret).size < SESSION_SECRET_MIN_UNIQUE_CHARS) {
    issues.push({
      variable: 'SESSION_SECRET',
      message: '熵值过低，请使用随机生成的高熵密钥',
    })
    return ''
  }
  return secret
}

function parseBooleanFlag(
  raw: string | undefined,
  variable: string,
  defaultValue: boolean,
  issues: ConfigIssue[],
): boolean {
  if (raw === undefined || raw.trim() === '') return defaultValue
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false
  issues.push({ variable, message: '仅允许 true 或 false' })
  return defaultValue
}

function parseIntegerInRange(
  raw: string | undefined,
  variable: string,
  defaultValue: number,
  min: number,
  max: number,
  issues: ConfigIssue[],
): number {
  if (raw === undefined || raw.trim() === '') return defaultValue
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    issues.push({ variable, message: `必须为 ${min}–${max} 之间的整数` })
    return defaultValue
  }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    issues.push({ variable, message: `必须为 ${min}–${max} 之间的整数` })
    return defaultValue
  }
  return value
}

function parseSiteUrl(raw: string | undefined, issues: ConfigIssue[]): string | null {
  if (raw === undefined || raw.trim() === '') return null
  const trimmed = raw.trim()
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      issues.push({ variable: 'SITE_URL', message: '必须使用 http:// 或 https:// 协议' })
      return null
    }
    return trimmed.replace(/\/+$/, '')
  } catch {
    issues.push({ variable: 'SITE_URL', message: '必须是合法的 http/https URL' })
    return null
  }
}

function parseAuthUsers(raw: string | undefined, issues: ConfigIssue[]): AuthAccount[] {
  if (raw === undefined || raw.trim() === '') return []

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // 不回显 JSON.parse 原始异常片段，防止密码内容通过错误信息泄漏。
    issues.push({ variable: 'AUTH_USERS', message: '必须是合法的 JSON 数组' })
    return []
  }

  if (!Array.isArray(parsed)) {
    issues.push({ variable: 'AUTH_USERS', message: '必须是 JSON 数组格式' })
    return []
  }

  const users: AuthAccount[] = []
  for (let index = 0; index < parsed.length; index++) {
    const entry = parsed[index]
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      issues.push({ variable: 'AUTH_USERS', message: `第 ${index + 1} 项必须是对象` })
      continue
    }

    const record = entry as Record<string, unknown>
    const username = typeof record.username === 'string' ? record.username.trim() : ''
    const password = typeof record.password === 'string' ? record.password : ''
    const hasValidDisplayName =
      record.displayName === undefined || typeof record.displayName === 'string'

    if (username.length === 0) {
      issues.push({ variable: 'AUTH_USERS', message: `第 ${index + 1} 项缺少非空 username` })
    }
    if (password.trim().length === 0) {
      issues.push({ variable: 'AUTH_USERS', message: `第 ${index + 1} 项缺少非空 password` })
    }
    if (!hasValidDisplayName) {
      issues.push({ variable: 'AUTH_USERS', message: `第 ${index + 1} 项的 displayName 必须为字符串` })
    }

    if (username.length > 0 && password.trim().length > 0 && hasValidDisplayName) {
      const displayName =
        typeof record.displayName === 'string' && record.displayName.trim().length > 0
          ? record.displayName.trim()
          : username
      users.push({ username, displayName, password })
    }
  }

  return users
}

/**
 * 判断是否满足“本机开源免登录模式”全部安全前提：
 * 仅当显式声明 HOST_KIND=personal-computer、APP_ENV=development、监听回环地址、未启用全站锁/可信代理/公网 SITE_URL，
 * 且未提供任何 AUTH_* 或 SESSION_SECRET 配置时启用，绝不放宽 VPS 或公网部署边界。
 */
function shouldUseLocalNoAuthMode(params: {
  hostKind: HostKind | null
  appEnv: AppEnv
  host: string
  siteUrl: string | null
  authRequireAll: boolean
  trustedProxy: boolean
  env: Record<string, string | undefined>
}): boolean {
  if (params.hostKind !== 'personal-computer') return false
  if (params.appEnv !== 'development') return false
  if (!isLoopbackHost(params.host)) return false
  if (params.authRequireAll || params.trustedProxy) return false
  if (!isLoopbackSiteUrl(params.siteUrl)) return false

  const hasAnyAuthConfig =
    Boolean(params.env.SESSION_SECRET?.trim()) ||
    Boolean(params.env.AUTH_USERNAME?.trim()) ||
    Boolean(params.env.AUTH_PASSWORD?.length) ||
    Boolean(params.env.AUTH_USERS?.trim())

  return !hasAnyAuthConfig
}

/**
 * 校验并解析服务端环境变量，供服务启动与 `pnpm doctor` 共用。
 */
export function validateServerEnv(
  env: Record<string, string | undefined>,
): ConfigValidationResult {
  const issues: ConfigIssue[] = []

  const rawAppEnv = env.APP_ENV?.trim() || 'development'
  const appEnv: AppEnv = VALID_APP_ENVS.has(rawAppEnv as AppEnv)
    ? (rawAppEnv as AppEnv)
    : (issues.push({
        variable: 'APP_ENV',
        message: '仅允许 development、staging 或 production',
      }),
      'development')

  const hostKind = parseHostKind(env.HOST_KIND, issues)
  const host = env.HOST?.trim() || '127.0.0.1'
  const port = parseIntegerInRange(env.PORT, 'PORT', 3000, 1, 65535, issues)
  const siteUrl = parseSiteUrl(env.SITE_URL, issues)
  const sessionTtlDays = parseIntegerInRange(
    env.SESSION_TTL_DAYS,
    'SESSION_TTL_DAYS',
    7,
    1,
    90,
    issues,
  )
  const authRequireAll = parseBooleanFlag(env.AUTH_REQUIRE_ALL, 'AUTH_REQUIRE_ALL', false, issues)
  const trustedProxy = parseBooleanFlag(env.TRUSTED_PROXY, 'TRUSTED_PROXY', false, issues)

  const localNoAuth = shouldUseLocalNoAuthMode({
    hostKind,
    appEnv,
    host,
    siteUrl,
    authRequireAll,
    trustedProxy,
    env,
  })

  if (localNoAuth) {
    if (issues.length > 0) {
      return { ok: false, config: null, issues }
    }
    return {
      ok: true,
      issues: [],
      config: {
        appEnv,
        hostKind,
        authMode: 'none',
        host,
        port,
        siteUrl,
        sessionSecret: '',
        sessionTtlDays,
        sessionTtlSeconds: sessionTtlDays * 86400,
        authRequireAll: false,
        trustedProxy: false,
        cookieSecure: false,
        accounts: [],
      },
    }
  }

  const sessionSecret = validateSessionSecret(env.SESSION_SECRET, issues)

  const accounts: AuthAccount[] = []
  const seenUsernames = new Set<string>()

  const hasSingleUsernameProp = env.AUTH_USERNAME !== undefined && env.AUTH_USERNAME.trim() !== ''
  const hasSinglePasswordProp = env.AUTH_PASSWORD !== undefined && env.AUTH_PASSWORD.length > 0
  const singleUsername = env.AUTH_USERNAME?.trim() ?? ''
  const singlePassword = env.AUTH_PASSWORD ?? ''

  if (hasSingleUsernameProp && singlePassword.trim().length === 0) {
    issues.push({
      variable: 'AUTH_PASSWORD',
      message: '已设置 AUTH_USERNAME，但 AUTH_PASSWORD 缺失或仅为空白字符',
    })
  } else if (!hasSingleUsernameProp && hasSinglePasswordProp) {
    issues.push({
      variable: 'AUTH_USERNAME',
      message: '已设置 AUTH_PASSWORD，但 AUTH_USERNAME 缺失或为空',
    })
  } else if (hasSingleUsernameProp && singlePassword.trim().length > 0) {
    const displayName = env.AUTH_DISPLAY_NAME?.trim() || singleUsername
    accounts.push({
      username: singleUsername,
      displayName,
      password: singlePassword,
    })
    seenUsernames.add(singleUsername.toLowerCase())
  }

  const extraAccounts = parseAuthUsers(env.AUTH_USERS, issues)
  for (const account of extraAccounts) {
    const normalized = account.username.toLowerCase()
    if (seenUsernames.has(normalized)) {
      issues.push({
        variable: 'AUTH_USERS',
        message: '存在重复的登录用户名（按去首尾空格并忽略大小写查重）',
      })
      continue
    }
    seenUsernames.add(normalized)
    accounts.push(account)
  }

  if (accounts.length === 0) {
    issues.push({
      variable: 'AUTH_USERNAME',
      message: '至少需要配置 1 个有效登录账号（AUTH_USERNAME/AUTH_PASSWORD 或 AUTH_USERS）',
    })
  }

  if (issues.length > 0) {
    return { ok: false, config: null, issues }
  }

  const cookieSecure = appEnv === 'production' || (siteUrl !== null && siteUrl.startsWith('https://'))
  return {
    ok: true,
    issues: [],
    config: {
      appEnv,
      hostKind,
      authMode: 'session',
      host,
      port,
      siteUrl,
      sessionSecret,
      sessionTtlDays,
      sessionTtlSeconds: sessionTtlDays * 86400,
      authRequireAll,
      trustedProxy,
      cookieSecure,
      accounts,
    },
  }
}

/**
 * 加载服务端配置；若存在任意配置问题则直接抛错拒绝启动（fail-closed）。
 */
export function loadServerConfig(
  env: Record<string, string | undefined> = process.env,
): ServerConfig {
  const result = validateServerEnv(env)
  if (!result.ok) {
    throw new ConfigValidationError(result.issues)
  }
  return result.config
}
