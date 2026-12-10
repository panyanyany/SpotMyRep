// 同源 /api/* 请求封装：强制 same-origin 凭证、严格 JSON 校验与统一错误码映射。
export type { ClientConfig, PublicUser, SessionResponse, WorkspaceSummary } from '#/shared/contracts'

/** 服务端返回非 2xx HTTP 状态时的结构化错误，保留状态码与业务错误码。 */
export class ApiRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code)
    this.name = 'ApiRequestError'
  }
}

/** 响应虽为 2xx 但不满足约定格式（如反向代理返回 HTML 或 JSON 损坏）时抛出。 */
export class ApiProtocolError extends Error {
  readonly code = 'invalid_response'

  constructor(
    public status: number,
    cause?: unknown,
  ) {
    super('invalid_response', { cause })
    this.name = 'ApiProtocolError'
  }
}

type ApiOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  json?: unknown
  signal?: AbortSignal
}

const JSON_CONTENT_TYPE = /^application\/(?:[\w!#$&^_.+-]+\+)?json$/i

/** 发起同源 API 请求；无正文响应必须显式声明 response: 'empty'。 */
export function api(path: string, options: ApiOptions & { response: 'empty' }): Promise<void>
export function api<T>(path: string, options?: ApiOptions & { response?: 'json' }): Promise<T>
export async function api<T>(
  path: string,
  options: ApiOptions & { response?: 'json' | 'empty' } = {},
): Promise<T | void> {
  const init: RequestInit = {
    method: options.method ?? (options.json !== undefined ? 'POST' : 'GET'),
    credentials: 'same-origin',
    signal: options.signal,
  }

  if (options.json !== undefined) {
    init.body = JSON.stringify(options.json)
    init.headers = { 'Content-Type': 'application/json' }
  }

  const response = await fetch(path, init)
  const contentType = response.headers.get('Content-Type')?.split(';')[0]?.trim() ?? ''
  const isJson = JSON_CONTENT_TYPE.test(contentType)

  // HTTP 失败优先保留真实状态码；代理 HTML 或损坏 JSON 不能覆盖 503/401 等失败语义。
  if (!response.ok) {
    let data: unknown
    if (isJson) {
      try {
        data = await response.json()
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    const fields =
      typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
    throw new ApiRequestError(
      response.status,
      typeof fields.error === 'string' ? fields.error : `http_${response.status}`,
      typeof fields.message === 'string' ? fields.message : undefined,
    )
  }

  if (options.response === 'empty') {
    if ((await response.text()).length !== 0) throw new ApiProtocolError(response.status)
    return
  }

  if (!isJson || response.status === 204) throw new ApiProtocolError(response.status)
  try {
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiProtocolError(response.status, error)
    throw error
  }
}

/** 将请求/协议/中止/网络异常归并为前端文案表可识别的错误码。 */
export function errorCode(error: unknown): string {
  if (error instanceof ApiRequestError || error instanceof ApiProtocolError) return error.code
  if (error instanceof DOMException && error.name === 'AbortError') return 'aborted'
  return 'network_error'
}
