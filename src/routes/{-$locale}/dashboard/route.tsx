// 工作区布局路由：四态会话守卫（loading / error / anonymous / authenticated）与顶栏标签导航。
import { Outlet, createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import { ShieldCheck } from 'lucide-react'
import { useEffect } from 'react'
import { LocalLink, Spinner, StatusPill } from '#/components/ui'
import { stripLocale, useContent, useLocale } from '#/lib/i18n'
import { useSession } from '#/lib/session'
import { buildSignInRedirectHref, resolveDashboardGuardState } from '../../-helpers'

export const Route = createFileRoute('/{-$locale}/dashboard')({
  component: DashboardLayout,
})

function DashboardLayout() {
  const c = useContent()
  const d = c.dashboard
  const locale = useLocale()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const searchStr = useRouterState({ select: (s) => s.location.searchStr })
  const { user, config, status, stale, refreshing, refresh, identityEpoch } = useSession()
  const isLocalNoAuth = config?.authMode === 'none'

  const guard = resolveDashboardGuardState(status)
  const signInHref = buildSignInRedirectHref(locale, pathname, searchStr)

  useEffect(() => {
    if (guard === 'anonymous') {
      void navigate({ href: signInHref, replace: true })
    }
  }, [guard, signInHref, navigate])

  if (guard === 'loading') {
    return (
      <section className="container-page grid place-items-center py-28 text-center" data-testid="dashboard-loading">
        <Spinner className="size-6" />
        <p className="mt-3 text-sm text-muted">{c.common.loading}</p>
      </section>
    )
  }

  // 会话查询故障时显式报错并提供重试，绝不将后端异常伪装成未登录跳登录页。
  if (guard === 'error') {
    return (
      <section
        role="alert"
        data-testid="dashboard-session-failure"
        className="container-page max-w-md py-24 text-center"
      >
        <div className="card space-y-4 p-8">
          <p className="text-sm text-muted">{c.common.loadFailed}</p>
          <button
            type="button"
            className="btn-primary"
            disabled={refreshing}
            onClick={() => {
              void refresh().catch((error) => console.error('dashboard session retry failed', error))
            }}
          >
            {refreshing ? <Spinner /> : null} {c.common.retry}
          </button>
        </div>
      </section>
    )
  }

  if (guard === 'anonymous' || !user) {
    return (
      <section className="container-page max-w-md py-24 text-center" data-testid="dashboard-anonymous">
        <div className="card space-y-4 p-8">
          <p className="text-sm text-muted">{c.common.signInRequired}</p>
          <a href={signInHref} className="btn-primary">
            {c.nav.signIn}
          </a>
        </div>
      </section>
    )
  }

  const displayName = user.displayName || user.username
  const current = stripLocale(pathname).replace(/\/$/, '') || '/'
  const tabs = [
    { to: '/dashboard', label: d.tabs.overview },
    { to: '/dashboard/settings', label: d.tabs.settings },
  ]

  return (
    <div className="mx-auto w-full max-w-[1440px] min-w-0 px-3 py-2 sm:px-5 sm:py-2.5">
      {stale ? (
        <div
          role="alert"
          data-testid="dashboard-session-stale"
          className="no-print mb-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50/70 px-4 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <span>{c.common.refreshFailed}</span>
          <button
            type="button"
            className="font-semibold underline disabled:opacity-50"
            disabled={refreshing}
            onClick={() => {
              void refresh().catch((error) => console.error('dashboard stale retry failed', error))
            }}
          >
            {c.common.retry}
          </button>
        </div>
      ) : null}

      {/* 单行紧凑工作台抬头与标签栏：尽量释放纵向视野给核心遥测驾驶舱 */}
      <div className="no-print mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="font-display text-base font-bold tracking-tight sm:text-lg">{d.title}</h1>
          <nav aria-label={d.title} className="flex items-center gap-1">
            {tabs.map((tab) => {
              const active = current === tab.to
              return (
                <LocalLink
                  key={tab.to}
                  to={tab.to}
                  aria-current={active ? 'page' : undefined}
                  className={`inline-flex min-h-8 items-center rounded-lg px-2.5 text-xs font-semibold transition sm:text-sm ${
                    active ? 'bg-bg-soft text-fg' : 'text-muted hover:text-fg'
                  }`}
                >
                  {tab.label}
                </LocalLink>
              )
            })}
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden text-xs text-muted md:inline">
            {displayName} <span className="font-mono">@{user.username}</span>
          </span>
          <StatusPill tone="ok">
            <ShieldCheck className="size-3.5" aria-hidden />
            {isLocalNoAuth ? d.localModeActive : d.sessionActive}
          </StatusPill>
        </div>
      </div>

      <div className="min-w-0 max-w-full pb-4" key={`${user.username}:${identityEpoch}`}>
        <Outlet />
      </div>
    </div>
  )
}
