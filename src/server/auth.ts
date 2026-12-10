import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { AuthAccount } from './config.ts'

export interface PublicUser {
  username: string
  displayName: string
}

export interface SessionPayload extends PublicUser {
  /** 会话过期时间（Unix 秒级时间戳） */
  exp: number
}

/** 生产/HTTPS 使用 __Host- 前缀防止子域覆盖，开发 HTTP 使用 sid */
export const SESSION_COOKIE_NAME = {
  secure: '__Host-sid',
  insecure: 'sid',
} as const

/**
 * 根据是否处于安全传输（HTTPS/生产）返回会话 Cookie 名称。
 */
export function sessionCookieName(secure: boolean): string {
  return secure ? SESSION_COOKIE_NAME.secure : SESSION_COOKIE_NAME.insecure
}

const SCRYPT_PREFIX = 'scrypt:'
const SCRYPT_SALT_BYTES = 16
const SCRYPT_KEY_LENGTH = 64
const HEX_PATTERN = /^[0-9a-f]+$/i
// 预置合法格式的占位 scrypt 哈希，用于在用户名不存在时执行同等开销的常量时间校验，避免账号枚举。
const DUMMY_SCRYPT_HASH = `scrypt:${'00'.repeat(SCRYPT_SALT_BYTES)}:${'00'.repeat(SCRYPT_KEY_LENGTH)}`

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

/**
 * 使用随机 16 字节盐与 Node 原生 scrypt 生成可写入环境变量的密码哈希（格式：scrypt:<saltHex>:<hashHex>）。
 */
export function hashPassword(plain: string): string {
  if (typeof plain !== 'string' || plain.length === 0 || plain.trim().length === 0) {
    throw new Error('待哈希密码不能为空')
  }
  const saltHex = randomBytes(SCRYPT_SALT_BYTES).toString('hex')
  const derivedHex = scryptSync(plain, saltHex, SCRYPT_KEY_LENGTH).toString('hex')
  return `${SCRYPT_PREFIX}${saltHex}:${derivedHex}`
}

/**
 * 常量时间密码校验：
 * - 以 `scrypt:` 开头的值严格按 `scrypt:<saltHex>:<hashHex>` 解析并比对，畸形格式一律拒绝，绝不回退明文比对；
 * - 明文密码先计算固定 32 字节 SHA-256 摘要再用 timingSafeEqual 比较，避免长度时序泄漏。
 */
export function verifyPassword(input: string, stored: string): boolean {
  if (input.length === 0 || stored.length === 0) return false

  if (stored.startsWith(SCRYPT_PREFIX)) {
    const parts = stored.split(':')
    if (parts.length !== 3) return false
    const [, saltHex, hashHex] = parts
    if (
      saltHex.length < 16 ||
      saltHex.length % 2 !== 0 ||
      hashHex.length < 32 ||
      hashHex.length % 2 !== 0 ||
      !HEX_PATTERN.test(saltHex) ||
      !HEX_PATTERN.test(hashHex)
    ) {
      return false
    }
    const expected = Buffer.from(hashHex, 'hex')
    const derived = scryptSync(input, saltHex, expected.length)
    return derived.length === expected.length && timingSafeEqual(derived, expected)
  }

  return timingSafeEqual(sha256Digest(input), sha256Digest(stored))
}

/**
 * 校验环境变量账号凭据；无论账号是否存在均执行常量时间比对，避免通过响应耗时枚举用户名。
 */
export function authenticateCredentials(
  accounts: readonly AuthAccount[],
  username: string,
  password: string,
): PublicUser | null {
  const normalizedUsername = username.trim().toLowerCase()
  const matched =
    normalizedUsername.length > 0
      ? accounts.find((account) => account.username.trim().toLowerCase() === normalizedUsername)
      : undefined

  // 用户名未命中时若配置包含 scrypt 账号则执行一次兜底 scrypt 比对，保持未知用户与错密码的耗时特征一致。
  const hasScryptAccount = accounts.some((account) => account.password.startsWith(SCRYPT_PREFIX))
  const fallbackStored = hasScryptAccount
    ? DUMMY_SCRYPT_HASH
    : 'dummy-fallback-credential-for-constant-time-check'
  const verified = verifyPassword(password, matched?.password ?? fallbackStored)
  if (!matched || !verified) return null

  return {
    username: matched.username,
    displayName: matched.displayName,
  }
}

/**
 * 签发基于 HMAC-SHA256 的无状态会话令牌（格式：base64url(payload).base64url(signature)）。
 */
export function createSessionToken(
  user: PublicUser,
  secret: string,
  ttlSeconds: number,
  nowMs: number = Date.now(),
): string {
  if (!secret || secret.length === 0) {
    throw new Error('会话签名密钥不能为空')
  }
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error('会话有效期必须为正数秒')
  }

  const payload: SessionPayload = {
    username: user.username,
    displayName: user.displayName,
    exp: Math.floor(nowMs / 1000) + Math.floor(ttlSeconds),
  }
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = createHmac('sha256', secret).update(encodedPayload).digest('base64url')
  return `${encodedPayload}.${signature}`
}

const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/

/**
 * 校验 HMAC-SHA256 签名并检查会话过期时间；任何畸形、篡改、密钥不匹配或过期均返回 null。
 */
export function verifySessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): SessionPayload | null {
  if (!token || !secret) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null

  const [encodedPayload, encodedSig] = parts
  if (!BASE64URL_SEGMENT.test(encodedPayload) || !BASE64URL_SEGMENT.test(encodedSig)) {
    return null
  }

  // 比对规范的 base64url 签名串字节，避免末字符未用填充位导致签名可延展。
  const expectedSigB64 = createHmac('sha256', secret).update(encodedPayload).digest('base64url')
  const expectedSig = Buffer.from(expectedSigB64, 'utf8')
  const actualSig = Buffer.from(encodedSig, 'utf8')
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'))
  } catch {
    return null
  }

  if (typeof parsed !== 'object' || parsed === null) return null
  const candidate = parsed as Record<string, unknown>
  if (
    typeof candidate.username !== 'string' ||
    candidate.username.trim().length === 0 ||
    typeof candidate.displayName !== 'string' ||
    candidate.displayName.trim().length === 0 ||
    typeof candidate.exp !== 'number' ||
    !Number.isInteger(candidate.exp) ||
    candidate.exp <= 0
  ) {
    return null
  }

  if (nowMs >= candidate.exp * 1000) {
    return null
  }

  return {
    username: candidate.username,
    displayName: candidate.displayName,
    exp: candidate.exp,
  }
}

export interface SessionCookieOptions {
  secure: boolean
  maxAgeSeconds: number
}

/**
 * 构造登录成功后的 Set-Cookie 头，强制 HttpOnly、SameSite=Lax 与 Path=/；安全模式下附带 Secure 且满足 __Host- 约束。
 */
export function buildSessionCookieHeader(token: string, options: SessionCookieOptions): string {
  const maxAge = Math.max(0, Math.floor(options.maxAgeSeconds))
  const parts = [
    `${sessionCookieName(options.secure)}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

/**
 * 构造登出时清除会话 Cookie 的 Set-Cookie 头。
 */
export function buildClearSessionCookieHeader(options: { secure: boolean }): string {
  const parts = [
    `${sessionCookieName(options.secure)}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}
