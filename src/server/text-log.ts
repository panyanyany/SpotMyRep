// 服务端纯文本脱敏日志工具：仅保留安全源码栈帧与已知系统错误码，绝不记录原始 error.message 或敏感凭据。

import { randomUUID } from 'node:crypto'

export const REQUEST_ID_HEADER = 'X-Request-Id'

/**
 * 由服务端生成唯一请求编号，避免直接把客户端传入头写入日志引发日志注入。
 */
export function newRequestId(): string {
  return `req_${randomUUID()}`
}

const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
])

const SAFE_STACK_FRAME_PATTERN =
  /^\s+at (?:[^()\n]* \()?(?:(?:file:\/\/)?[a-zA-Z0-9_./-]*\/)?((?:(?:src|tests|dist)\/[a-zA-Z0-9_./-]+\.[cm]?[jt]sx?|main\.mjs|index\.js|node:internal\/[a-zA-Z0-9_./-]+):\d+:\d+)\)?$/

/**
 * 提取脱敏错误堆栈：只保留文件与行列位置，剥离异常消息、函数名、URL、查询参数及潜在密钥。
 */
export function safeErrorStack(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  const frames =
    error.stack?.split('\n').flatMap((line) => {
      const location = SAFE_STACK_FRAME_PATTERN.exec(line)?.[1]
      return location ? [`    at ${location}`] : []
    }) ?? []
  return frames.length > 0 ? frames.join('\n') : undefined
}

/**
 * 只提取已知系统错误码与脱敏位置，确保原始 error.message 与 cause 文本绝不进入日志。
 */
function sanitizeErrorLines(error: unknown): string[] {
  if (error === undefined || error === null) return []
  const cause = error instanceof Error ? error.cause : undefined
  for (const failure of [error, cause]) {
    const code =
      failure instanceof Error && 'code' in failure
        ? (failure as NodeJS.ErrnoException).code
        : undefined
    if (code === 'EADDRINUSE') return ['原因：监听地址已被占用（EADDRINUSE）']
    if (code === 'EACCES') return ['原因：端口或文件权限不足（EACCES）']
    if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) {
      return [`原因：网络连接失败（${code}）`]
    }
    if (failure instanceof DOMException && failure.name === 'TimeoutError') {
      return ['原因：操作超时']
    }
  }
  const stack = safeErrorStack(error)
  return stack ? ['位置：', ...stack.split('\n').slice(0, 6)] : []
}

export type LogLevel = 'INFO' | 'WARN' | 'ERROR'
export type LogArea = 'server' | 'api' | 'auth'

export interface WriteTextLogOptions {
  reference?: string
  details?: readonly string[]
  error?: unknown
}

/**
 * 输出单条结构化纯文本日志；调用方只应传入固定文案与已脱敏的字段。
 */
export function writeTextLog(
  level: LogLevel,
  area: LogArea,
  event: string,
  message: string,
  options: WriteTextLogOptions = {},
): void {
  const reference = options.reference ? ` ${options.reference}` : ''
  const lines = [
    `${new Date().toISOString()} ${level.padEnd(5)} [${area}] ${event}${reference} ${message}`,
    ...[...(options.details ?? []), ...sanitizeErrorLines(options.error)].map(
      (line) => `  ${line}`,
    ),
  ]
  const output = lines.join('\n')
  if (level === 'ERROR') {
    console.error(output)
  } else if (level === 'WARN') {
    console.warn(output)
  } else {
    console.info(output)
  }
}
