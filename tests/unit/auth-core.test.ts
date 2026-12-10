import { describe, expect, it } from 'vitest'
import { ConfigValidationError, loadServerConfig, validateServerEnv } from '#/server/config'
import {
  authenticateCredentials,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createSessionToken,
  hashPassword,
  sessionCookieName,
  verifyPassword,
  verifySessionToken,
} from '#/server/auth'
import { createLoginRateLimiter } from '#/server/rate-limit'

const VALID_SECRET = '9f4c2a8e7b1d6f0a3c5e8b2d4f7a9c1e3b5d7f9a1c3e5b7d9f1a3c5e7b9d1f3a'

describe('认证与会话内核（B1：单账号配置、凭据校验与签名 Cookie）', () => {
  it('调用者使用合法单账号环境变量可加载配置、校验凭据并完成会话签发与验签', () => {
    const config = loadServerConfig({
      APP_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: '3100',
      SITE_URL: 'http://localhost:3100/',
      SESSION_SECRET: VALID_SECRET,
      SESSION_TTL_DAYS: '7',
      AUTH_USERNAME: 'admin',
      AUTH_PASSWORD: 'StrongPassword!2026',
      AUTH_DISPLAY_NAME: 'Site Owner',
      AUTH_REQUIRE_ALL: 'true',
      TRUSTED_PROXY: 'true',
    })

    expect(config.appEnv).toBe('development')
    expect(config.host).toBe('127.0.0.1')
    expect(config.port).toBe(3100)
    expect(config.siteUrl).toBe('http://localhost:3100')
    expect(config.sessionTtlDays).toBe(7)
    expect(config.authRequireAll).toBe(true)
    expect(config.trustedProxy).toBe(true)
    expect(config.accounts).toHaveLength(1)
    expect(config.accounts[0]).toMatchObject({
      username: 'admin',
      displayName: 'Site Owner',
    })

    const authed = authenticateCredentials(config.accounts, 'admin', 'StrongPassword!2026')
    expect(authed).toEqual({ username: 'admin', displayName: 'Site Owner' })

    const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0)
    const token = createSessionToken(authed!, config.sessionSecret, 3600, nowMs)
    const session = verifySessionToken(token, config.sessionSecret, nowMs + 1000)

    expect(session).toEqual({
      username: 'admin',
      displayName: 'Site Owner',
      exp: Math.floor(nowMs / 1000) + 3600,
    })
  })

  it('会话 Cookie 头在 HTTP 开发与 HTTPS 生产环境下分别使用 sid 与 __Host-sid 及安全属性', () => {
    expect(sessionCookieName(false)).toBe('sid')
    expect(sessionCookieName(true)).toBe('__Host-sid')

    const devHeader = buildSessionCookieHeader('payload.signature', {
      secure: false,
      maxAgeSeconds: 3600,
    })
    expect(devHeader).toContain('sid=payload.signature')
    expect(devHeader).toContain('HttpOnly')
    expect(devHeader).toContain('SameSite=Lax')
    expect(devHeader).toContain('Path=/')
    expect(devHeader).toContain('Max-Age=3600')
    expect(devHeader).not.toContain('; Secure')

    const prodHeader = buildSessionCookieHeader('payload.signature', {
      secure: true,
      maxAgeSeconds: 3600,
    })
    expect(prodHeader).toContain('__Host-sid=payload.signature')
    expect(prodHeader).toContain('HttpOnly')
    expect(prodHeader).toContain('SameSite=Lax')
    expect(prodHeader).toContain('Path=/')
    expect(prodHeader).toContain('Secure')
    expect(prodHeader).not.toContain('Domain=')

    const clearProd = buildClearSessionCookieHeader({ secure: true })
    expect(clearProd).toContain('__Host-sid=')
    expect(clearProd).toContain('Max-Age=0')
    expect(clearProd).toContain('HttpOnly')
    expect(clearProd).toContain('Secure')
  })
})

describe('多账号与 scrypt 哈希校验（B2）', () => {
  it('调用者可将密码编码为 scrypt:<saltHex>:<hashHex> 并在多账号配置下正常登录', () => {
    const hashedAlice = hashPassword('AliceSecret#99')
    expect(hashedAlice).toMatch(/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/)
    expect(verifyPassword('AliceSecret#99', hashedAlice)).toBe(true)
    expect(verifyPassword('wrong-password', hashedAlice)).toBe(false)

    // 同一明文两次哈希必须使用不同随机盐，避免彩虹表与相同密码暴露
    const hashedAliceAgain = hashPassword('AliceSecret#99')
    expect(hashedAliceAgain).not.toBe(hashedAlice)

    const config = loadServerConfig({
      SESSION_SECRET: VALID_SECRET,
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD: 'OwnerPlainPassword!1',
      AUTH_USERS: JSON.stringify([
        { username: 'alice', password: hashedAlice, displayName: 'Alice Chen' },
        { username: 'bob', password: 'BobPlainPassword!2' },
      ]),
    })

    expect(config.accounts).toHaveLength(3)
    expect(authenticateCredentials(config.accounts, 'owner', 'OwnerPlainPassword!1')).toEqual({
      username: 'owner',
      displayName: 'owner',
    })
    expect(authenticateCredentials(config.accounts, 'ALICE', 'AliceSecret#99')).toEqual({
      username: 'alice',
      displayName: 'Alice Chen',
    })
    expect(authenticateCredentials(config.accounts, 'bob', 'BobPlainPassword!2')).toEqual({
      username: 'bob',
      displayName: 'bob',
    })
  })

  it('单账号与 AUTH_USERS 存在忽略大小写重复用户名时拒绝启动', () => {
    const result = validateServerEnv({
      SESSION_SECRET: VALID_SECRET,
      AUTH_USERNAME: 'Admin',
      AUTH_PASSWORD: 'PasswordOne!123',
      AUTH_USERS: JSON.stringify([{ username: ' admin ', password: 'PasswordTwo!456' }]),
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.variable === 'AUTH_USERS')).toBe(true)
    }
  })
})

describe('fail-closed 环境变量校验与零密钥泄露（B3）', () => {
  it('缺少账号、半残单账号或空密码时拒绝启动并指出具体变量名', () => {
    const noAccount = validateServerEnv({ SESSION_SECRET: VALID_SECRET })
    expect(noAccount.ok).toBe(false)
    if (!noAccount.ok) {
      expect(noAccount.issues.some((i) => i.variable === 'AUTH_USERNAME')).toBe(true)
    }

    const emptyPassword = validateServerEnv({
      SESSION_SECRET: VALID_SECRET,
      AUTH_USERNAME: 'admin',
      AUTH_PASSWORD: '   ',
    })
    expect(emptyPassword.ok).toBe(false)
    if (!emptyPassword.ok) {
      expect(emptyPassword.issues.some((i) => i.variable === 'AUTH_PASSWORD')).toBe(true)
    }

    const onlyPassword = validateServerEnv({
      SESSION_SECRET: VALID_SECRET,
      AUTH_PASSWORD: 'TopSecretPassword!98765',
    })
    expect(onlyPassword.ok).toBe(false)
    if (!onlyPassword.ok) {
      expect(onlyPassword.issues.some((i) => i.variable === 'AUTH_USERNAME')).toBe(true)
      const serialized = JSON.stringify(onlyPassword.issues)
      expect(serialized).not.toContain('TopSecretPassword!98765')
    }
  })

  it('缺失、短于 32 位或占位值 SESSION_SECRET 均失败，且报错绝不回显密钥或密码原文', () => {
    const weakSecrets = [
      '',
      'short-secret-1234567890',
      'replace-with-a-random-secret-at-least-32-chars-long',
      'changeme-super-secret-0123456789abcdef',
      'example-secret-value-0123456789abcdef',
      'your-secret-key-0123456789abcdef01234',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ]
    const canaryPassword = 'CanaryPassword#DoNotEcho999'

    for (const secret of weakSecrets) {
      let thrown: unknown = null
      try {
        loadServerConfig({
          SESSION_SECRET: secret,
          AUTH_USERNAME: 'admin',
          AUTH_PASSWORD: canaryPassword,
          AUTH_USERS: `[{"username":"bad","password":"${canaryPassword}"`,
        })
      } catch (error) {
        thrown = error
      }

      expect(thrown).toBeInstanceOf(ConfigValidationError)
      const err = thrown as ConfigValidationError
      expect(err.issues.some((issue) => issue.variable === 'SESSION_SECRET')).toBe(true)

      const combinedText = `${err.message} ${JSON.stringify(err.issues)}`
      if (secret.length > 0) {
        expect(combinedText).not.toContain(secret)
      }
      expect(combinedText).not.toContain(canaryPassword)
    }
  })

  it('非法 PORT、APP_ENV、SITE_URL、SESSION_TTL_DAYS 与布尔开关均返回明确变量错误', () => {
    const result = validateServerEnv({
      SESSION_SECRET: VALID_SECRET,
      AUTH_USERNAME: 'admin',
      AUTH_PASSWORD: 'ValidPassword!123',
      APP_ENV: 'local',
      PORT: '70000',
      SITE_URL: 'ftp://example.com',
      SESSION_TTL_DAYS: '120',
      AUTH_REQUIRE_ALL: 'yes',
      TRUSTED_PROXY: '1',
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      const vars = new Set(result.issues.map((issue) => issue.variable))
      expect(vars.has('APP_ENV')).toBe(true)
      expect(vars.has('PORT')).toBe(true)
      expect(vars.has('SITE_URL')).toBe(true)
      expect(vars.has('SESSION_TTL_DAYS')).toBe(true)
      expect(vars.has('AUTH_REQUIRE_ALL')).toBe(true)
      expect(vars.has('TRUSTED_PROXY')).toBe(true)
    }
  })
})

describe('无效凭据与拒签安全边界（B4）', () => {
  it('错误密码、未知用户与畸形 scrypt 存储一律拒绝且绝不回退明文比对', () => {
    const accounts = [
      { username: 'admin', displayName: 'Admin', password: hashPassword('RealPass!2026') },
      { username: 'broken', displayName: 'Broken', password: 'scrypt:not-valid-hex' },
    ]

    expect(authenticateCredentials(accounts, 'admin', 'WrongPass!2026')).toBeNull()
    expect(authenticateCredentials(accounts, 'ghost', 'RealPass!2026')).toBeNull()
    expect(authenticateCredentials(accounts, 'admin', '')).toBeNull()
    // 即使输入与畸形 scrypt 字符串完全相同，也不得回退为明文相等通过
    expect(verifyPassword('scrypt:not-valid-hex', 'scrypt:not-valid-hex')).toBe(false)
    expect(authenticateCredentials(accounts, 'broken', 'scrypt:not-valid-hex')).toBeNull()
  })

  it('篡改 payload、篡改签名、过期或轮换 SESSION_SECRET 后均验签返回 null', () => {
    const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0)
    const token = createSessionToken(
      { username: 'admin', displayName: 'Admin' },
      VALID_SECRET,
      600,
      nowMs,
    )
    const [payloadB64, sigB64] = token.split('.')

    // 1. 篡改 payload（伪造更高权限用户名）
    const forgedPayload = Buffer.from(
      JSON.stringify({ username: 'root', displayName: 'Root', exp: Math.floor(nowMs / 1000) + 600 }),
      'utf8',
    ).toString('base64url')
    expect(verifySessionToken(`${forgedPayload}.${sigB64}`, VALID_SECRET, nowMs + 1000)).toBeNull()

    // 2. 篡改签名首字符与尾字符（包含 base64url 末字符 2bit 填充位不可延展校验）
    const mutatedFirst = `${sigB64[0] === 'A' ? 'B' : 'A'}${sigB64.slice(1)}`
    expect(verifySessionToken(`${payloadB64}.${mutatedFirst}`, VALID_SECRET, nowMs + 1000)).toBeNull()

    const base64urlAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const lastIdx = base64urlAlphabet.indexOf(sigB64[sigB64.length - 1])
    // 翻转最低 1 bit：在仅比对解码字节的宽松实现下可能被误接受，严格规范编码校验必须拒绝
    const malleableLast = base64urlAlphabet[lastIdx ^ 1]
    const mutatedLast = `${sigB64.slice(0, -1)}${malleableLast}`
    expect(verifySessionToken(`${payloadB64}.${mutatedLast}`, VALID_SECRET, nowMs + 1000)).toBeNull()

    // 3. 到达或超过过期时间
    expect(verifySessionToken(token, VALID_SECRET, nowMs + 600_000)).toBeNull()
    expect(verifySessionToken(token, VALID_SECRET, nowMs + 601_000)).toBeNull()

    // 4. 轮换 SESSION_SECRET 后旧会话立即失效
    const rotatedSecret = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b'
    expect(verifySessionToken(token, rotatedSecret, nowMs + 1000)).toBeNull()
  })
})

describe('登录滑动窗口限流器（B5）', () => {
  it('连续失败达到阈值后触发限流并返回剩余等待秒数，窗口过期后自动恢复', () => {
    const limiter = createLoginRateLimiter({ maxAttempts: 3, windowMs: 60_000 })
    const start = 1_700_000_000_000

    expect(limiter.check('203.0.113.10', start)).toEqual({
      allowed: true,
      remaining: 3,
      retryAfterSeconds: 0,
    })

    expect(limiter.recordFailure('203.0.113.10', start)).toEqual({
      allowed: true,
      remaining: 2,
      retryAfterSeconds: 0,
    })
    expect(limiter.recordFailure('203.0.113.10', start + 5_000)).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    })

    const blocked = limiter.recordFailure('203.0.113.10', start + 10_000)
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
    // 最早一次失败在 start，60s 窗口在 start + 60_000 过期，此时还剩 50 秒
    expect(blocked.retryAfterSeconds).toBe(50)

    const checkedWhileBlocked = limiter.check('203.0.113.10', start + 25_000)
    expect(checkedWhileBlocked.allowed).toBe(false)
    expect(checkedWhileBlocked.retryAfterSeconds).toBe(35)

    // 其他客户端 IP 不受影响
    expect(limiter.check('203.0.113.99', start + 25_000).allowed).toBe(true)

    // 首个失败滑出窗口后，客户端恢复放行
    const recovered = limiter.check('203.0.113.10', start + 60_000)
    expect(recovered).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    })
  })

  it('登录成功调用 reset 立即清除失败计数，且过期键会被清理防止内存无限增长', () => {
    const limiter = createLoginRateLimiter({ maxAttempts: 2, windowMs: 30_000, maxKeys: 3 })
    const start = 1_700_000_000_000

    limiter.recordFailure('198.51.100.1', start)
    limiter.recordFailure('198.51.100.1', start + 1_000)
    expect(limiter.check('198.51.100.1', start + 2_000).allowed).toBe(false)

    limiter.reset('198.51.100.1')
    expect(limiter.check('198.51.100.1', start + 2_000)).toEqual({
      allowed: true,
      remaining: 2,
      retryAfterSeconds: 0,
    })

    // 写入多组不同 IP 并推进时间，确认惰性清理回收过期键并限制表大小
    limiter.recordFailure('198.51.100.2', start)
    limiter.recordFailure('198.51.100.3', start)
    limiter.recordFailure('198.51.100.4', start)
    limiter.recordFailure('198.51.100.5', start + 35_000)
    expect(limiter.size).toBeLessThanOrEqual(3)
    expect(limiter.size).toBe(1)
  })
})

describe('主机身份与本机免登录安全边界（personal-computer vs VPS）', () => {
  it('仅当 HOST_KIND=personal-computer 且为本机回环开发模式、无代理/无全站锁时启用免登录', () => {
    const local = loadServerConfig({
      HOST_KIND: 'personal-computer',
      APP_ENV: 'development',
      HOST: '127.0.0.1',
    })
    expect(local.authMode).toBe('none')
    expect(local.hostKind).toBe('personal-computer')
    expect(local.accounts).toHaveLength(0)

    // development-vps / production-vps 缺少凭据时必须 fail-closed
    expect(validateServerEnv({ HOST_KIND: 'development-vps' }).ok).toBe(false)
    expect(validateServerEnv({ HOST_KIND: 'production-vps' }).ok).toBe(false)

    // personal-computer 若暴露非回环地址、启用可信代理或 production，仍必须 fail-closed
    expect(validateServerEnv({ HOST_KIND: 'personal-computer', HOST: '0.0.0.0' }).ok).toBe(false)
    expect(validateServerEnv({ HOST_KIND: 'personal-computer', TRUSTED_PROXY: 'true' }).ok).toBe(false)
    expect(validateServerEnv({ HOST_KIND: 'personal-computer', APP_ENV: 'production' }).ok).toBe(false)
    expect(
      validateServerEnv({
        HOST_KIND: 'personal-computer',
        SITE_URL: 'https://spotmyrep.example.com',
      }).ok,
    ).toBe(false)
  })
})
