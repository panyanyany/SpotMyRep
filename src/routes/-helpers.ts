// 路由层纯逻辑辅助函数：语言参数校验、登录安全回跳、错误码映射、首页/工作区守卫状态与标题解析。
import { DEFAULT_LOCALE, isLocale, localePath, type Locale } from '#/config/site'
import type { Content } from '#/content/en'
import { errorCode } from '#/lib/api'
import { stripLocale } from '#/lib/i18n'
import { safeRedirectPath } from '#/lib/redirect'
import type { SessionSnapshot } from '#/lib/session-state'
import { isKnownAppPath } from '#/shared/contracts'

export type ErrorMessageKey = keyof Content['errors']

export type HomeGateState = 'allow' | 'allow-with-error' | 'loading' | 'error' | 'redirect'

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<ErrorMessageKey>([
  'invalid_credentials',
  'unauthorized',
  'rate_limited',
  'bad_origin',
  'network_error',
  'invalid_response',
  'not_found',
  'internal_error',
  'aborted',
])

/** 校验 {-$locale} 路径参数：仅放行默认语言（空）与已注册非默认语言（如 zh），拒绝 /en 与未知语言。 */
export function isValidLocaleParam(raw: string | undefined): boolean {
  return raw === undefined || (isLocale(raw) && raw !== DEFAULT_LOCALE)
}

/** 规范化去掉末尾单斜杠的路径（保留根路径 /）。 */
function normalizeRoutePath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
}

/**
 * 解析登录成功后的站内回跳地址：
 * - 经 safeRedirectPath 阻断开放重定向；
 * - 默认回退到当前语言的工作区；
 * - 拒绝回跳至登录页本身，避免循环跳转。
 */
export function resolvePostLoginRedirect(redirect: string | undefined, locale: Locale): string {
  const fallback = localePath(locale, '/dashboard')
  const safe = safeRedirectPath(redirect, fallback)
  const pathnameOnly = safe.split(/[?#]/, 1)[0] ?? '/'
  const canonical = normalizeRoutePath(stripLocale(pathnameOnly))
  if (canonical === '/sign-in') return fallback
  return safe
}

/**
 * 将登录表单捕获的任意异常归并为文案表中存在的错误键，
 * 避免向用户展示未定义键或原始服务端异常详情。
 */
export function resolveSignInErrorCode(error: unknown): ErrorMessageKey {
  const code = errorCode(error)
  if (KNOWN_ERROR_CODES.has(code)) {
    return code as ErrorMessageKey
  }
  return 'internal_error'
}

/**
 * 计算首页访问门禁状态：
 * - AUTH_REQUIRE_ALL=true 时，未登录跳登录、加载中占位、故障显式报错不伪装未登录；
 * - 公开模式下首页正常展示，仅首次会话故障时附带可重试提示条。
 */
export function resolveHomeGateState(
  session: Pick<SessionSnapshot, 'status' | 'config'>,
): HomeGateState {
  if (session.config?.authRequireAll) {
    if (session.status === 'anonymous') return 'redirect'
    if (session.status === 'loading') return 'loading'
    if (session.status === 'error') return 'error'
    return 'allow'
  }
  if (session.status === 'error') return 'allow-with-error'
  return 'allow'
}

/**
 * 计算工作区四态守卫状态，保持 loading / error / anonymous / authenticated 严格分离。
 */
export function resolveDashboardGuardState(status: SessionSnapshot['status']): SessionSnapshot['status'] {
  return status
}

/** 构造携带当前路径与查询参数的双语登录跳转链接。 */
export function buildSignInRedirectHref(locale: Locale, pathname: string, searchStr = ''): string {
  const target = `${pathname}${searchStr}`
  return `${localePath(locale, '/sign-in')}?redirect=${encodeURIComponent(target)}`
}

/** 根据当前路径和已加载的双语文案推导浏览器文档标题。 */
export function resolvePageTitle(pathname: string, content: Content): string {
  if (!isKnownAppPath(pathname)) {
    return content.meta.notFoundTitle
  }
  const canonical = normalizeRoutePath(stripLocale(pathname))
  switch (canonical) {
    case '/':
      return content.meta.homeTitle
    case '/sign-in':
      return content.meta.signInTitle
    case '/dashboard':
      return content.meta.dashboardTitle
    case '/dashboard/settings':
      return content.meta.settingsTitle
    default:
      return content.meta.notFoundTitle
  }
}
