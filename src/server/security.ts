// 服务端 HTTP 安全策略：统一安全响应头、同源 CSRF Origin 校验、客户端限流键提取与 HTTPS 安全传输判断。

import type { ServerConfig } from './config.ts'

/** 禁用本脚手架不需要的高敏感浏览器权限，降低跨站或第三方脚本滥用面。 */
export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'

const DEFAULT_SECURITY_HEADERS: readonly (readonly [string, string])[] = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['Permissions-Policy', PERMISSIONS_POLICY],
]

/**
 * 为响应头补全基础安全策略；保留路由已设置的更严格策略，不覆盖已有同名头。
 */
export function applySecurityHeaders(headers: Headers): Headers {
  for (const [key, value] of DEFAULT_SECURITY_HEADERS) {
    if (!headers.has(key)) {
      headers.set(key, value)
    }
  }
  return headers
}

/**
 * 仅当配置启用可信代理（TRUSTED_PROXY=true）时读取单值 X-Forwarded-Proto，避免直连场景被客户端伪造协议。
 */
function resolveForwardedProto(request: Request, config: ServerConfig): 'http:' | 'https:' | null {
  if (!config.trustedProxy) return null
  const raw = request.headers.get('x-forwarded-proto')?.trim().toLowerCase()
  if (!raw || raw.includes(',')) return null
  if (raw === 'http') return 'http:'
  if (raw === 'https') return 'https:'
  return null
}

/**
 * 判断当前请求是否应按安全传输处理（Cookie 附带 Secure 并使用 __Host-sid 前缀）。
 * 生产环境或配置了 https:// SITE_URL 时始终启用安全 Cookie，防止反代内部 HTTP 跳降级。
 */
export function isSecureRequest(request: Request, config: ServerConfig): boolean {
  if (config.cookieSecure) return true
  const forwardedProto = resolveForwardedProto(request, config)
  if (forwardedProto !== null) {
    return forwardedProto === 'https:'
  }
  try {
    return new URL(request.url).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 解析并校验严格的 HTTP(S) Origin 字符串（不允许路径、凭据或尾斜杠）。
 */
function parseStrictOrigin(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  try {
    const parsed = new URL(trimmed)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password ||
      parsed.origin !== trimmed
    ) {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

/**
 * 根据请求头 Host 与协议推导当前同源 Origin；仅在 trustedProxy=true 时采信 X-Forwarded-Proto。
 */
function deriveRequestOrigin(request: Request, config: ServerConfig): string | null {
  let requestUrl: URL
  try {
    requestUrl = new URL(request.url)
  } catch {
    return null
  }

  const protocol = resolveForwardedProto(request, config) ?? requestUrl.protocol
  if (protocol !== 'http:' && protocol !== 'https:') return null

  const hostHeader = request.headers.get('host')?.trim()
  const host = hostHeader && hostHeader.length > 0 ? hostHeader : requestUrl.host
  if (!host || /[\s/\\@]/.test(host)) return null

  try {
    const derived = new URL(`${protocol}//${host}`)
    if (derived.username || derived.password || derived.pathname !== '/') {
      return null
    }
    return derived.origin
  } catch {
    return null
  }
}

/**
 * 校验非 GET 接口请求的同源 CSRF Origin：
 * - 优先比对配置的 SITE_URL origin；
 * - staging/production 若已配置 SITE_URL 则严格锁定该 origin，拒绝通过伪造 Host 绕过；
 * - 未配置 SITE_URL 或 development（如 Vite 本地代理）时回退比对当前请求 Host + 协议推导的同源 origin。
 */
export function isTrustedOrigin(request: Request, config: ServerConfig): boolean {
  const origin = parseStrictOrigin(request.headers.get('origin'))
  if (!origin) return false

  if (config.siteUrl !== null) {
    const siteOrigin = parseStrictOrigin(new URL(config.siteUrl).origin)
    if (siteOrigin && origin === siteOrigin) {
      return true
    }
    if (config.appEnv === 'production' || config.appEnv === 'staging') {
      return false
    }
  }

  const derivedOrigin = deriveRequestOrigin(request, config)
  return derivedOrigin !== null && origin === derivedOrigin
}

/**
 * 提取登录限流用的客户端标识键：
 * - TRUSTED_PROXY=true 时仅采信反代注入的单值 X-Real-IP（拒绝逗号拼接或含空白的脏值）；
 * - 否则忽略代理头，直接使用底层连接 remoteAddress 或回退 'direct'。
 */
export function extractClientKey(
  request: Request,
  config: ServerConfig,
  remoteAddress?: string | null,
): string {
  if (config.trustedProxy) {
    const realIp = request.headers.get('x-real-ip')?.trim()
    if (realIp && realIp.length <= 128 && !realIp.includes(',') && !/\s/.test(realIp)) {
      return realIp
    }
  }
  const normalizedRemote = remoteAddress?.trim()
  return normalizedRemote && normalizedRemote.length > 0 ? normalizedRemote : 'direct'
}
