// 前后端共享的轻量化数据契约、已知页面路由白名单与预留 AI 教练接口类型。

/** 主机运行角色：个人电脑支持本地免登录模式，VPS 始终强制会话鉴权。 */
export type HostKind = 'personal-computer' | 'development-vps' | 'production-vps'

/** 服务端认证模式：session 为标准签名 Cookie 鉴权，none 仅用于本机回环开发模式。 */
export type AuthMode = 'session' | 'none'

/** 前端可见的当前登录账号公开信息（不含密码或敏感凭据）。 */
export interface PublicUser {
  username: string
  displayName: string
}

/** 前端行为所需的服务端公开运行配置。 */
export interface ClientConfig {
  authRequireAll: boolean
  authMode?: AuthMode
}

/** GET /api/me 响应体：显式 null 表示匿名，缺省或非法结构视为协议错误。 */
export interface SessionResponse {
  user: PublicUser | null
  config: ClientConfig
}

/** GET /api/workspace/summary 受保护工作区示例接口的响应体。 */
export interface WorkspaceSummary {
  username: string
  displayName: string
  serverTime: string
  environment: string
  authRequireAll: boolean
  authMode?: AuthMode
}

/** 预留 AI 教练提供方标识（当前默认启用本地确定性模板，后续可按需接入 BYOK 大模型）。 */
export type CoachProviderKind = 'deterministic' | 'openai' | 'anthropic' | 'gemini' | 'ollama'

/** GET /api/coach/status 响应体：告知前端当前可用教练提供方与扩展能力。 */
export interface CoachStatusResponse {
  available: boolean
  activeProvider: CoachProviderKind
  supportedProviders: readonly CoachProviderKind[]
  externalLlmConfigured: boolean
}

/** 提交给预留 POST /api/coach/analyze 的结构化动作摘要（只传指标，不上传原视频）。 */
export interface CoachAnalyzeRequest {
  locale: 'en' | 'zh'
  exerciseId: string
  exerciseName: string
  overallScore: number
  totalReps: number
  detectedVariants: readonly string[]
  strengths: readonly string[]
  improvements: readonly string[]
  nextSessionCues: readonly string[]
  metricsSummary: {
    avgConcentricVelocityMs: number | null
    velocityLossPct: number | null
    avgPowerWatts: number | null
    avgEccentricSeconds: number | null
  }
}

/** POST /api/coach/analyze 响应体：统一结构化教练点评。 */
export interface CoachAnalyzeResponse {
  provider: CoachProviderKind
  generatedAt: string
  verdict: string
  priorities: readonly string[]
  note: string
}

/** 前后端共用的已知应用页面路由列表，用于单进程静态托管对未知路径返回真实 HTTP 404。 */
export const KNOWN_APP_ROUTE_PATTERNS = [
  '/',
  '/zh',
  '/sign-in',
  '/zh/sign-in',
  '/dashboard',
  '/zh/dashboard',
  '/dashboard/settings',
  '/zh/dashboard/settings',
] as const

const KNOWN_APP_ROUTE_SET: ReadonlySet<string> = new Set(KNOWN_APP_ROUTE_PATTERNS)

/** 判断请求路径是否命中已知应用页面路由（允许单尾斜杠，拒绝双斜杠、/en 前缀及未知路径）。 */
export function isKnownAppPath(pathname: string): boolean {
  if (!pathname) return false
  if (pathname === '/') return true
  if (pathname.endsWith('/')) {
    if (pathname.endsWith('//')) return false
    return KNOWN_APP_ROUTE_SET.has(pathname.slice(0, -1))
  }
  return KNOWN_APP_ROUTE_SET.has(pathname)
}
