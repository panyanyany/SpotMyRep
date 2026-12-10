// 双语账密登录页：校验安全回跳参数、已登录自动跳转工作区、内联展示统一登录与限流错误提示。
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Lock } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ErrorText, LogoMark, Spinner } from '#/components/ui'
import { useContent, useLocale } from '#/lib/i18n'
import { useSession } from '#/lib/session'
import { resolvePostLoginRedirect, resolveSignInErrorCode } from '../-helpers'

type SignInSearch = {
  redirect?: string
}

export const Route = createFileRoute('/{-$locale}/sign-in')({
  validateSearch: (search: Record<string, unknown>): SignInSearch => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
  component: SignInPage,
})

/** 按会话代次隔离表单状态，避免账号切换后旧请求错误残留到新会话。 */
function SignInPage() {
  const { user, identityEpoch } = useSession()
  const identity = JSON.stringify([user?.username ?? null, identityEpoch])
  const current = useRef(identity)
  current.current = identity
  return <SignInForm key={identity} isCurrent={() => current.current === identity} />
}

function SignInForm({ isCurrent }: { isCurrent: () => boolean }) {
  const c = useContent()
  const t = c.signIn
  const locale = useLocale()
  const search = Route.useSearch()
  const navigate = useNavigate()
  const { user, config, status, stale, refreshing, refresh, login } = useSession()

  const redirectTarget = resolvePostLoginRedirect(search.redirect, locale)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)

  // 已认证用户直接访问登录页时自动安全跳转目标页（默认工作区）。
  useEffect(() => {
    if (status === 'authenticated' && user && !stale && !refreshing) {
      void navigate({ href: redirectTarget, replace: true })
    }
  }, [status, user, stale, refreshing, redirectTarget, navigate])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmedUsername = username.trim()
    if (!trimmedUsername || !password || inFlight.current || !isCurrent()) return
    inFlight.current = true
    setPending(true)
    setError(null)
    try {
      await login(trimmedUsername, password)
      if (!isCurrent()) return
      await navigate({ href: redirectTarget, replace: true })
    } catch (err) {
      console.error('sign in failed', err)
      if (isCurrent()) {
        setError(resolveSignInErrorCode(err))
      }
    } finally {
      inFlight.current = false
      if (isCurrent()) setPending(false)
    }
  }

  return (
    <section className="container-page grid max-w-md place-items-center py-16 sm:py-24">
      <div className="card w-full space-y-6 p-7 sm:p-8">
        <div className="space-y-2 text-center">
          <LogoMark className="mx-auto size-12 text-base" />
          <h1 className="pt-2 font-display text-3xl">{t.title}</h1>
          <p className="text-sm text-muted">{t.body}</p>
        </div>

        {config?.authRequireAll ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-line bg-bg-soft px-3.5 py-3 text-xs leading-5 text-muted">
            <Lock className="mt-0.5 size-4 shrink-0 text-accent-text" aria-hidden />
            <span>{t.lockNotice}</span>
          </div>
        ) : null}

        {status === 'error' ? (
          <div
            role="alert"
            data-testid="sign-in-session-error"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50/70 px-3.5 py-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
          >
            <span>{c.common.loadFailed}</span>
            <button
              type="button"
              className="font-semibold underline disabled:opacity-50"
              disabled={refreshing}
              onClick={() => {
                void refresh().catch((err) => console.error('sign-in session retry failed', err))
              }}
            >
              {c.common.retry}
            </button>
          </div>
        ) : null}

        {status === 'loading' ? (
          <div className="grid place-items-center py-4" data-testid="sign-in-loading">
            <Spinner className="size-5" />
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4" noValidate={false}>
            <label className="block space-y-1.5 text-sm">
              <span className="font-medium">{t.usernameLabel}</span>
              <input
                className="input"
                type="text"
                name="username"
                autoComplete="username"
                required
                disabled={pending}
                placeholder={t.usernamePlaceholder}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                data-testid="sign-in-username"
              />
            </label>

            <label className="block space-y-1.5 text-sm">
              <span className="font-medium">{t.passwordLabel}</span>
              <input
                className="input"
                type="password"
                name="password"
                autoComplete="current-password"
                required
                disabled={pending}
                placeholder={t.passwordPlaceholder}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                data-testid="sign-in-password"
              />
            </label>

            <ErrorText code={error} />

            <button
              type="submit"
              className="btn-primary w-full"
              disabled={pending || !username.trim() || !password}
              data-testid="sign-in-submit"
            >
              {pending ? <Spinner /> : null}
              {pending ? t.submitting : t.submit}
            </button>
          </form>
        )}

        <p className="border-t border-line pt-4 text-center text-xs leading-5 text-muted">{t.envHint}</p>
      </div>
    </section>
  )
}
