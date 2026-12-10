// 根路由（纯 SPA）：按当前路径预加载双语文案、挂载会话提供器、同步文档语言与标题并提供 404/错误兜底。
import {
  Outlet,
  createRootRoute,
  notFound,
  useRouterState,
  type ErrorComponentProps,
} from '@tanstack/react-router'
import { useEffect } from 'react'
import { SiteFrame } from '#/components/SiteFrame'
import { LocalLink } from '#/components/ui'
import {
  getContent,
  htmlLang,
  loadContent,
  localeFromPathname,
  useContent,
  useLocale,
} from '#/lib/i18n'
import { SessionProvider } from '#/lib/session'
import { isKnownAppPath } from '#/shared/contracts'
import { resolvePageTitle } from './-helpers'

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    await loadContent(localeFromPathname(location.pathname))
    // 与服务端白名单保持一致：/en/... 及任意未知路径直接落到根 404，避免匹配空壳布局。
    if (!isKnownAppPath(location.pathname)) throw notFound()
  },
  component: RootLayout,
  notFoundComponent: NotFoundPage,
  errorComponent: RootErrorPage,
})

/** 根级布局：包裹会话上下文并随路由变化同步 html[lang] 与 document.title。 */
function RootLayout() {
  return (
    <SessionProvider>
      <DocumentMetadataSync />
      <Outlet />
    </SessionProvider>
  )
}

function DocumentMetadataSync() {
  const locale = useLocale()
  const content = useContent()
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  useEffect(() => {
    document.documentElement.lang = htmlLang(locale)
    document.title = resolvePageTitle(pathname, content)
  }, [locale, pathname, content])

  return null
}

/** 未知路径与非法语言前缀（如 /en/...）的统一 404 页面。 */
function NotFoundPage() {
  const c = useContent()
  return (
    <SiteFrame>
      <section className="container-page max-w-xl py-24 text-center" data-testid="not-found-page">
        <p className="eyebrow text-muted">404</p>
        <h1 className="mt-3 font-display text-4xl sm:text-5xl">{c.common.notFoundTitle}</h1>
        <p className="mt-4 text-sm leading-6 text-muted">{c.common.notFoundBody}</p>
        <div className="mt-8 flex justify-center">
          <LocalLink to="/" className="btn-primary">
            {c.common.backHome}
          </LocalLink>
        </div>
      </section>
    </SiteFrame>
  )
}

/** 顶层错误边界：脱离 SessionProvider 独立渲染，防止二次崩溃导致白屏。 */
function RootErrorPage({ error, reset }: ErrorComponentProps) {
  useEffect(() => {
    console.error('Unhandled route error', error)
  }, [error])

  let title = 'Something went wrong'
  let body = 'An unexpected error occurred while rendering this page. Please try again.'
  let retryLabel = 'Try again'
  let backHomeLabel = 'Back to home'

  if (typeof window !== 'undefined') {
    const locale = localeFromPathname(window.location.pathname)
    try {
      const c = getContent(locale)
      title = c.common.statusError
      body = c.errors.internal_error
      retryLabel = c.common.retry
      backHomeLabel = c.common.backHome
    } catch {
      if (locale === 'zh') {
        title = '页面出现异常'
        body = '渲染当前页面时发生意外错误，请重试或返回首页。'
        retryLabel = '重试'
        backHomeLabel = '返回首页'
      }
    }
  }

  return (
    <main className="container-page grid min-h-screen max-w-xl place-items-center py-20 text-center">
      <div className="card w-full space-y-5 p-8" role="alert" data-testid="root-error-page">
        <h1 className="font-display text-3xl">{title}</h1>
        <p className="text-sm leading-6 text-muted">{body}</p>
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <button type="button" className="btn-primary" onClick={reset}>
            {retryLabel}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              if (typeof window !== 'undefined') window.location.reload()
            }}
          >
            {backHomeLabel === '返回首页' ? '刷新页面' : 'Reload page'}
          </button>
          <a href="/" className="btn-ghost">
            {backHomeLabel}
          </a>
        </div>
      </div>
    </main>
  )
}
