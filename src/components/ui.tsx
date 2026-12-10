// 通用基础 UI 原语：站内双语链接、品牌标志、加载指示、错误文案、状态标签与日期格式化。
import { Link } from '@tanstack/react-router'
import { LoaderCircle } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { LOCALE_META, site, type Locale } from '#/config/site'
import { useContent, useLocalePath } from '#/lib/i18n'

/** 站内链接：自动补全当前语言前缀并走客户端路由。 */
export function LocalLink({
  to,
  children,
  ...rest
}: Omit<ComponentProps<'a'>, 'href'> & { to: string; children: ReactNode }) {
  const lp = useLocalePath()
  return (
    <Link to={lp(to) as never} params={{} as never} {...rest}>
      {children}
    </Link>
  )
}

/** 品牌方形缩写徽标，渐变背景由当前皮肤 CSS 变量驱动。 */
export function LogoMark({ className = 'size-9 text-sm' }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-xl bg-(image:--logo-bg) font-bold tracking-tight text-(--logo-fg) shadow-sm ${className}`}
    >
      {site.logoMark}
    </span>
  )
}

/** 品牌 Logo 与名称链接，点击返回当前语言首页。 */
export function Logo() {
  return (
    <LocalLink to="/" className="flex items-center gap-2.5">
      <LogoMark />
      <span className="brand-name">{site.brandName}</span>
    </LocalLink>
  )
}

/** 旋转加载图标。 */
export function Spinner({ className = 'size-4' }: { className?: string }) {
  return <LoaderCircle className={`animate-spin ${className}`} aria-hidden />
}

/** 将服务端或客户端错误码安全映射为当前语言提示，防止原型键访问。 */
export function ErrorText({ code }: { code: string | null }) {
  const errors: Record<string, string> = useContent().errors
  if (!code) return null
  const message = Object.hasOwn(errors, code) ? errors[code] : errors.internal_error
  return (
    <p role="alert" className="text-sm text-red-600 dark:text-red-400">
      {message}
    </p>
  )
}

/** 语义状态胶囊标签。 */
export function StatusPill({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'muted'; children: ReactNode }) {
  const tones = {
    ok: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
    warn: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
    bad: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
    muted: 'bg-bg-soft text-muted',
  }
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${tones[tone]}`}>
      {children}
    </span>
  )
}

/** 按当前语言格式化 ISO 时间戳；空值或非法时间返回破折号。 */
export function formatDate(value: string | null | undefined, locale: Locale): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(LOCALE_META[locale].tag, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}
