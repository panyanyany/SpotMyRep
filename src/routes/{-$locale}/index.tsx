// 双语脚手架首页：支持公开展示与 AUTH_REQUIRE_ALL 全站锁自动跳转登录页。
import { createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import { ArrowRight, Lock, ShieldCheck, Terminal } from 'lucide-react'
import { useEffect } from 'react'
import { LocalLink, Spinner, StatusPill } from '#/components/ui'
import { useContent, useLocale } from '#/lib/i18n'
import { useSession } from '#/lib/session'
import { buildSignInRedirectHref, resolveHomeGateState } from '../-helpers'

export const Route = createFileRoute('/{-$locale}/')({
  component: HomePage,
})

function HomePage() {
  const c = useContent()
  const h = c.home
  const locale = useLocale()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const searchStr = useRouterState({ select: (s) => s.location.searchStr })
  const session = useSession()
  const gate = resolveHomeGateState(session)
  const signInHref = buildSignInRedirectHref(locale, pathname, searchStr)

  useEffect(() => {
    if (gate === 'redirect') {
      void navigate({ href: signInHref, replace: true })
    }
  }, [gate, signInHref, navigate])

  // 全站锁模式下未登录：自动跳转对应语言登录页，同时提供显式回退入口防止白屏。
  if (gate === 'redirect') {
    return (
      <section className="container-page max-w-md py-24 text-center" data-testid="home-auth-redirect">
        <Spinner className="mx-auto size-6" />
        <p className="mt-4 text-sm text-muted">{c.signIn.lockNotice}</p>
        <a href={signInHref} className="btn-primary mt-6">
          {c.nav.signIn}
        </a>
      </section>
    )
  }

  // 全站锁模式下会话尚未确认：展示加载占位。
  if (gate === 'loading') {
    return (
      <section className="container-page grid place-items-center py-28 text-center" data-testid="home-loading">
        <Spinner className="size-6" />
        <p className="mt-3 text-sm text-muted">{c.common.loading}</p>
      </section>
    )
  }

  // 全站锁模式下会话检查失败：显式展示可重试错误，绝不伪装成匿名或静默放行。
  if (gate === 'error') {
    return (
      <section className="container-page max-w-md py-24 text-center" role="alert" data-testid="home-session-error">
        <div className="card space-y-4 p-8">
          <p className="text-sm text-muted">{c.common.loadFailed}</p>
          <button
            type="button"
            className="btn-primary"
            disabled={session.refreshing}
            onClick={() => {
              void session.refresh().catch((error) => console.error('home session retry failed', error))
            }}
          >
            {session.refreshing ? <Spinner /> : null} {c.common.retry}
          </button>
        </div>
      </section>
    )
  }

  return (
    <div className="hero-glow">
      {gate === 'allow-with-error' ? (
        <div className="border-b border-line bg-bg-soft/80" role="alert" data-testid="home-session-banner">
          <div className="container-page flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <span className="text-muted">{c.common.loadFailed}</span>
            <button
              type="button"
              className="font-medium underline hover:text-fg disabled:opacity-50"
              disabled={session.refreshing}
              onClick={() => {
                void session.refresh().catch((error) => console.error('home session retry failed', error))
              }}
            >
              {c.common.retry}
            </button>
          </div>
        </div>
      ) : null}

      <section className="container-page py-16 sm:py-24">
        <div className="max-w-3xl space-y-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className="eyebrow text-accent-text">{h.eyebrow}</span>
            {session.config ? (
              <StatusPill tone={session.config.authRequireAll ? 'warn' : 'ok'}>
                {session.config.authRequireAll ? (
                  <>
                    <Lock className="size-3.5" aria-hidden />
                    {c.common.statusLocked}
                  </>
                ) : (
                  <>
                    <ShieldCheck className="size-3.5" aria-hidden />
                    {c.common.statusPublic}
                  </>
                )}
              </StatusPill>
            ) : null}
          </div>

          <h1 className="font-display text-4xl leading-tight text-balance sm:text-5xl lg:text-6xl">{h.title}</h1>
          <p className="max-w-2xl text-base leading-7 text-muted sm:text-lg">{h.subtitle}</p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <LocalLink to="/dashboard" className="btn-primary" data-testid="home-primary-cta">
              {h.primaryCta} <ArrowRight className="size-4" aria-hidden />
            </LocalLink>
            {session.user ? (
              <LocalLink to="/dashboard/settings" className="btn-ghost" data-testid="home-settings-cta">
                {c.nav.settings}
              </LocalLink>
            ) : (
              <LocalLink to="/sign-in" className="btn-ghost" data-testid="home-secondary-cta">
                {h.secondaryCta}
              </LocalLink>
            )}
          </div>
        </div>
      </section>

      <section className="container-page border-t border-line py-16">
        <div className="max-w-2xl space-y-2">
          <h2 className="font-display text-3xl">{h.featuresTitle}</h2>
          <p className="text-sm leading-6 text-muted">{h.featuresSubtitle}</p>
        </div>
        <div className="mt-8 grid gap-5 sm:grid-cols-2">
          {h.features.map((feature) => (
            <article key={feature.title} className="card space-y-2.5 p-6">
              <h3 className="font-display text-xl">{feature.title}</h3>
              <p className="text-sm leading-6 text-muted">{feature.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="container-page border-t border-line py-16">
        <div className="max-w-2xl space-y-2">
          <h2 className="font-display text-3xl">{h.quickStartTitle}</h2>
          <p className="text-sm leading-6 text-muted">{h.quickStartSubtitle}</p>
        </div>
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {h.commands.map((item) => (
            <div key={item.command} className="card flex min-w-0 max-w-full flex-col justify-between gap-2.5 p-5">
              <span className="flex items-center gap-2 text-xs font-medium text-muted">
                <Terminal className="size-3.5 shrink-0" aria-hidden />
                {item.label}
              </span>
              <code className="block max-w-full overflow-x-auto rounded-lg bg-bg-soft px-3.5 py-2.5 font-mono text-xs text-fg">
                {item.command}
              </code>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
