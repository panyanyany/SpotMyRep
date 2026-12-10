// 内存滑动窗口登录限流器：零外部存储依赖，按客户端键记录近期失败时间戳并惰性清理过期记录防止内存无限增长。

export interface LoginRateLimiterOptions {
  /** 滑动窗口内允许的最大失败次数（达到该次数即触发限流） */
  maxAttempts: number
  /** 滑动窗口时长（毫秒） */
  windowMs: number
  /** 内存表允许保留的最大客户端键数量上限（默认 10000），超出时优先回收过期项再按最旧访问淘汰 */
  maxKeys?: number
}

export interface RateLimitDecision {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export interface LoginRateLimiter {
  check(key: string, nowMs?: number): RateLimitDecision
  recordFailure(key: string, nowMs?: number): RateLimitDecision
  reset(key: string): void
  readonly size: number
}

const DEFAULT_MAX_KEYS = 10_000
const SWEEP_INTERVAL_CALLS = 64

function normalizeKey(key: string): string {
  const trimmed = key.trim()
  return trimmed.length > 0 ? trimmed : 'unknown'
}

/**
 * 创建内存滑动窗口登录限流器。
 */
export function createLoginRateLimiter(options: LoginRateLimiterOptions): LoginRateLimiter {
  const maxAttempts = Math.floor(options.maxAttempts)
  const windowMs = Math.floor(options.windowMs)
  const maxKeys = Math.max(1, Math.floor(options.maxKeys ?? DEFAULT_MAX_KEYS))

  if (!Number.isFinite(maxAttempts) || maxAttempts < 1) {
    throw new Error('maxAttempts 必须为大于等于 1 的整数')
  }
  if (!Number.isFinite(windowMs) || windowMs < 1) {
    throw new Error('windowMs 必须为大于 0 的毫秒数')
  }

  const attemptsByKey = new Map<string, number[]>()
  let writeCount = 0

  function pruneExpiredForKey(key: string, nowMs: number): number[] {
    const existing = attemptsByKey.get(key)
    if (!existing || existing.length === 0) return []
    const cutoff = nowMs - windowMs
    const active = existing.filter((timestamp) => timestamp > cutoff)
    if (active.length === 0) {
      attemptsByKey.delete(key)
    } else if (active.length !== existing.length) {
      attemptsByKey.set(key, active)
    }
    return active
  }

  function sweepExpired(nowMs: number): void {
    const cutoff = nowMs - windowMs
    for (const [key, timestamps] of attemptsByKey) {
      const active = timestamps.filter((timestamp) => timestamp > cutoff)
      if (active.length === 0) {
        attemptsByKey.delete(key)
      } else if (active.length !== timestamps.length) {
        attemptsByKey.set(key, active)
      }
    }
  }

  function evictIfNeeded(nowMs: number, incomingKey: string): void {
    const needsCapacity = !attemptsByKey.has(incomingKey) && attemptsByKey.size >= maxKeys
    if (!needsCapacity && writeCount % SWEEP_INTERVAL_CALLS !== 0) {
      return
    }
    sweepExpired(nowMs)
    // 清理过期项后若仍超上限，按 Map 插入顺序淘汰最久未更新的键，防止恶意伪造大量键耗尽内存。
    while (!attemptsByKey.has(incomingKey) && attemptsByKey.size >= maxKeys) {
      const oldestKey = attemptsByKey.keys().next().value
      if (oldestKey === undefined) break
      attemptsByKey.delete(oldestKey)
    }
  }

  function buildDecision(active: readonly number[], nowMs: number): RateLimitDecision {
    if (active.length >= maxAttempts) {
      const oldest = active[0]
      const retryAfterMs = Math.max(0, oldest + windowMs - nowMs)
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      }
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxAttempts - active.length),
      retryAfterSeconds: 0,
    }
  }

  return {
    check(rawKey: string, nowMs: number = Date.now()): RateLimitDecision {
      const key = normalizeKey(rawKey)
      const active = pruneExpiredForKey(key, nowMs)
      return buildDecision(active, nowMs)
    },

    recordFailure(rawKey: string, nowMs: number = Date.now()): RateLimitDecision {
      const key = normalizeKey(rawKey)
      writeCount += 1
      evictIfNeeded(nowMs, key)

      const active = pruneExpiredForKey(key, nowMs)
      active.push(nowMs)
      // 删除后重插，保证 Map 迭代顺序反映最近活跃度（LRU）。
      attemptsByKey.delete(key)
      attemptsByKey.set(key, active)
      return buildDecision(active, nowMs)
    },

    reset(rawKey: string): void {
      attemptsByKey.delete(normalizeKey(rawKey))
    },

    get size(): number {
      return attemptsByKey.size
    },
  }
}
