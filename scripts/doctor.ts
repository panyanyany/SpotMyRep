#!/usr/bin/env node
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, parseEnv } from 'node:util'
import { validateServerEnv } from '../src/server/config.ts'

export interface DoctorItem {
  level: 'pass' | 'warn' | 'error'
  key: string
  message: string
}

export interface DoctorOptions {
  /** 指定环境文件路径；未提供时默认读取 cwd 下的 `.env`（缺失仅警告）；传 `null` 跳过文件读取 */
  envFile?: string | null
  cwd?: string
  env?: Record<string, string | undefined>
  /** 可选服务根地址，自动探测 `<url>/api/health` */
  url?: string
  nodeVersion?: string
  fetcher?: typeof fetch
}

export interface DoctorResult {
  ok: boolean
  exitCode: 0 | 1
  items: DoctorItem[]
  output: string
}

const MIN_NODE_MAJOR = 22
const HEALTH_TIMEOUT_MS = 8000
const ENV_ASSIGNMENT_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/
const SENSITIVE_KEY_PATTERN = /(?:SECRET|PASSWORD|TOKEN|KEY|AUTH_USERS)/i

/**
 * 扫描 `.env` 原文并找出重复声明的变量名（按首次重复顺序去重返回）。
 * 跳过空行、注释行以及跨行双引号值内部，避免误报。
 */
export function findDuplicateEnvKeys(raw: string): string[] {
  const seen = new Set<string>()
  const duplicates: string[] = []
  const recorded = new Set<string>()
  let inMultilineDoubleQuote = false

  for (const line of raw.split(/\r?\n/)) {
    if (inMultilineDoubleQuote) {
      if (hasUnescapedQuote(line, '"')) {
        inMultilineDoubleQuote = false
      }
      continue
    }

    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue
    }

    const match = ENV_ASSIGNMENT_PATTERN.exec(line)
    if (!match) continue

    const [, key, rawValue] = match
    if (seen.has(key)) {
      if (!recorded.has(key)) {
        recorded.add(key)
        duplicates.push(key)
      }
    } else {
      seen.add(key)
    }

    const valueStart = rawValue.trimStart()
    if (valueStart.startsWith('"') && !hasUnescapedQuote(valueStart.slice(1), '"')) {
      inMultilineDoubleQuote = true
    }
  }

  return duplicates
}

function hasUnescapedQuote(text: string, quote: string): boolean {
  let escaped = false
  for (const char of text) {
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === quote) {
      return true
    }
  }
  return false
}

/**
 * 收集环境变量中的敏感值并对输出文本执行兜底脱敏，确保绝不回显密码或密钥原文。
 */
function sanitizeDoctorOutput(text: string, env: Record<string, string | undefined>): string {
  const secrets = new Set<string>()

  for (const [key, value] of Object.entries(env)) {
    if (!value || !SENSITIVE_KEY_PATTERN.test(key)) continue
    secrets.add(value)
    if (key === 'AUTH_USERS') {
      try {
        const parsed = JSON.parse(value)
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (entry && typeof entry === 'object' && typeof entry.password === 'string') {
              secrets.add(entry.password)
            }
          }
        }
      } catch {
        // AUTH_USERS 解析失败时已收集整串值，不暴露原始内容。
      }
    }
  }

  let sanitized = text
  const ordered = [...secrets].filter((item) => item.length > 0).sort((a, b) => b.length - a.length)
  for (const secret of ordered) {
    sanitized = sanitized.split(secret).join('[REDACTED]')
  }
  return sanitized
}

function checkNodeRuntime(nodeVersion: string): DoctorItem {
  const major = Number(nodeVersion.split('.')[0])
  if (!Number.isInteger(major) || major < MIN_NODE_MAJOR) {
    return {
      level: 'error',
      key: 'node',
      message: `需要 Node.js ${MIN_NODE_MAJOR} 或更新版本（当前 v${nodeVersion}）`,
    }
  }
  return {
    level: 'pass',
    key: 'node',
    message: `Node.js 运行时满足要求（v${nodeVersion}）`,
  }
}

/**
 * 探测远端或本机 `/api/health`：禁止重定向、8 秒超时、不回显远端正文或 URL 凭据。
 */
async function probeHealthUrl(rawUrl: string, fetcher: typeof fetch): Promise<DoctorItem> {
  let target: URL
  try {
    target = new URL(rawUrl)
  } catch {
    return { level: 'error', key: 'health', message: '--url 必须是合法的 http:// 或 https:// 地址' }
  }

  if (
    (target.protocol !== 'http:' && target.protocol !== 'https:') ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  ) {
    return {
      level: 'error',
      key: 'health',
      message: '--url 仅允许无凭据、无查询参数的 http/https 站点根地址',
    }
  }

  if (target.pathname !== '/' && target.pathname !== '/api/health') {
    return {
      level: 'error',
      key: 'health',
      message: '--url 应指向站点根地址或 /api/health',
    }
  }

  target.pathname = '/api/health'

  let response: Response
  try {
    response = await fetcher(target.toString(), {
      redirect: 'error',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    })
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return { level: 'error', key: 'health', message: '请求 /api/health 超时（8 秒）' }
    }
    return {
      level: 'error',
      key: 'health',
      message: '请求 /api/health 失败（检查服务进程、网络与反向代理，禁止重定向）',
    }
  }

  if (!response.ok) {
    return {
      level: 'error',
      key: 'health',
      message: `/api/health 返回非成功状态码 HTTP ${response.status}`,
    }
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    return { level: 'error', key: 'health', message: '/api/health 响应不是合法 JSON' }
  }

  if (!body || typeof body !== 'object' || (body as Record<string, unknown>).ok !== true) {
    return { level: 'error', key: 'health', message: '/api/health 返回的状态未通过（缺少 ok: true）' }
  }

  return { level: 'pass', key: 'health', message: '/api/health 健康探针通过' }
}

function mergeProcessEnv(
  fromFile: Record<string, string | undefined>,
  processEnv: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...fromFile }
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined) {
      merged[key] = value
    }
  }
  return merged
}

/**
 * 执行环境变量、`.env` 重复键、Node 运行时与可选健康接口体检。
 * 所有输出均严格脱敏，绝不打印任何密码或会话密钥值。
 */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorResult> {
  const cwd = options.cwd ?? process.cwd()
  const processEnv = options.env ?? process.env
  const nodeVersion = options.nodeVersion ?? process.versions.node
  const fetcher = options.fetcher ?? fetch
  const items: DoctorItem[] = []

  items.push(checkNodeRuntime(nodeVersion))

  let fileEnv: Record<string, string | undefined> = {}
  if (options.envFile !== null) {
    const explicit = options.envFile !== undefined
    const targetFile = resolve(cwd, options.envFile ?? '.env')
    let fileReadable = false

    try {
      const stat = statSync(targetFile)
      if (!stat.isFile()) {
        items.push({ level: 'error', key: 'envFile', message: '环境配置路径不是普通文件' })
      } else {
        accessSync(targetFile, constants.R_OK)
        fileReadable = true
        if ((stat.mode & 0o077) !== 0) {
          items.push({
            level: 'warn',
            key: 'envFile',
            message: '环境文件对组或其他用户可读，生产环境建议执行 chmod 600',
          })
        }
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' && !explicit) {
        items.push({
          level: 'warn',
          key: 'envFile',
          message: '未找到默认 .env 文件，仅检查当前进程环境变量',
        })
      } else {
        items.push({
          level: 'error',
          key: 'envFile',
          message: `无法读取环境文件（${code ?? 'UNKNOWN'}）`,
        })
      }
    }

    if (fileReadable) {
      const raw = readFileSync(targetFile, 'utf8')
      const duplicates = findDuplicateEnvKeys(raw)
      if (duplicates.length > 0) {
        for (const dupKey of duplicates) {
          items.push({
            level: 'error',
            key: dupKey,
            message: '在环境文件中重复声明，请合并为唯一定义',
          })
        }
      } else {
        items.push({ level: 'pass', key: 'envFile', message: '环境文件读取正常且无重复键' })
      }

      fileEnv = parseEnv(raw) as Record<string, string | undefined>
    }
  }

  const mergedEnv = mergeProcessEnv(fileEnv, processEnv)
  const validation = validateServerEnv(mergedEnv)
  if (!validation.ok) {
    for (const issue of validation.issues) {
      items.push({
        level: 'error',
        key: issue.variable,
        message: issue.message,
      })
    }
  } else {
    const { appEnv, authMode, accounts, authRequireAll, trustedProxy } = validation.config
    items.push({
      level: 'pass',
      key: 'config',
      message:
        authMode === 'none'
          ? `环境变量校验通过（环境: ${appEnv}，模式: 本机免登录，全站锁: 关闭，可信代理: 关闭）`
          : `环境变量校验通过（环境: ${appEnv}，账号数: ${accounts.length}，全站锁: ${authRequireAll ? '开启' : '关闭'}，可信代理: ${trustedProxy ? '开启' : '关闭'}）`,
    })
  }

  if (options.url !== undefined) {
    items.push(await probeHealthUrl(options.url, fetcher))
  }

  const errorCount = items.filter((item) => item.level === 'error').length
  const warnCount = items.filter((item) => item.level === 'warn').length
  const lines = [
    '服务配置与运行时体检（进程环境变量优先于 .env，零密钥回显）',
    ...items.map((item) => {
      const symbol = item.level === 'pass' ? '✓' : item.level === 'warn' ? '!' : '✗'
      return `${symbol} ${item.key}: ${item.message}`
    }),
    '',
    errorCount === 0
      ? `体检通过：0 个错误，${warnCount} 个提醒。`
      : `体检失败：${errorCount} 个错误，${warnCount} 个提醒。请修复上述变量后重试。`,
  ]

  // 同时对文件原值和合并后环境值做脱敏，防止弱密钥被进程环境覆盖后发生任何意外回显。
  const allEnvForRedaction: Record<string, string | undefined> = { ...fileEnv, ...mergedEnv }
  const output = sanitizeDoctorOutput(lines.join('\n'), allEnvForRedaction)

  return {
    ok: errorCount === 0,
    exitCode: errorCount === 0 ? 0 : 1,
    items,
    output,
  }
}

async function runCli(argv: string[]): Promise<number> {
  const normalizedArgv = argv[0] === '--' ? argv.slice(1) : argv
  let values: { 'env-file'?: string; url?: string; help?: boolean }
  try {
    const parsed = parseArgs({
      args: normalizedArgv,
      options: {
        'env-file': { type: 'string' },
        url: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    })
    values = parsed.values
  } catch {
    console.error('参数无效；用法：pnpm run doctor [--env-file .env] [--url https://example.com]')
    return 1
  }

  if (values.help) {
    console.log(
      '用法：pnpm run doctor [--env-file .env] [--url https://example.com]\n' +
        '检查 Node 运行时、.env 重复键、必需环境变量与 SESSION_SECRET 强度；可选探测 /api/health。绝不输出密码或密钥值。',
    )
    return 0
  }

  const result = await runDoctor({
    envFile: values['env-file'],
    url: values.url,
  })
  console.log(result.output)
  return result.exitCode
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      console.error(`doctor 执行异常${code ? `（${code}）` : ''}`)
      process.exitCode = 1
    })
}
