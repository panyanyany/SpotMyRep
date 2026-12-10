// 账号与偏好设置页：展示当前账号与签名会话说明、亮暗与双皮肤切换、语言链接及安全退出登录。
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Languages, LogOut, Moon, Palette, ShieldCheck, Sun } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { useLocaleLinks } from '#/components/Nav'
import { ErrorText, Spinner } from '#/components/ui'
import { site } from '#/config/site'
import { useContent, useLocalePath } from '#/lib/i18n'
import { useSession } from '#/lib/session'
import {
  COLOR_MODES,
  THEMES,
  applyColorMode,
  applySkin,
  readColorMode,
  readSkin,
  subscribeAppearance,
  type ColorMode,
} from '#/lib/theme'
import { resolveSignInErrorCode } from '../../-helpers'

export const Route = createFileRoute('/{-$locale}/dashboard/settings')({
  component: SettingsPage,
})

function SettingsPage() {
  const c = useContent()
  const s = c.settings
  const d = c.dashboard
  const lp = useLocalePath()
  const navigate = useNavigate()
  const localeLinks = useLocaleLinks()
  const { user, config, status, stale, refreshing, logout } = useSession()

  const colorMode = useSyncExternalStore<ColorMode>(subscribeAppearance, readColorMode, () => 'light')
  const skin = useSyncExternalStore(
    subscribeAppearance,
    () => readSkin(site.theme),
    () => site.theme,
  )

  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const inFlight = useRef(false)

  if (!user) return null
  const isLocalNoAuth = config?.authMode === 'none'

  const blocked = status !== 'authenticated' || stale || refreshing || signingOut

  async function handleSignOut() {
    if (blocked || inFlight.current) return
    inFlight.current = true
    setSigningOut(true)
    setLogoutError(null)
    try {
      const outcome = await logout()
      if (outcome !== 'signed-out') return
      const target = config?.authRequireAll ? lp('/sign-in') : lp('/')
      await navigate({ href: target, replace: true })
    } catch (err) {
      console.error('settings sign out failed', err)
      setLogoutError(resolveSignInErrorCode(err))
    } finally {
      inFlight.current = false
      setSigningOut(false)
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div className="space-y-1">
        <h2 className="font-display text-2xl">{s.title}</h2>
        <p className="text-sm text-muted">{s.subtitle}</p>
      </div>

      <section className="card space-y-4 p-6" data-testid="settings-profile-card">
        <h3 className="font-display text-xl">{s.profileTitle}</h3>
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-[140px_1fr]">
          <dt className="text-muted">{s.username}</dt>
          <dd className="font-mono" data-testid="settings-username">
            @{user.username}
          </dd>
          <dt className="text-muted">{s.displayName}</dt>
          <dd className="font-medium" data-testid="settings-display-name">
            {user.displayName}
          </dd>
        </dl>
      </section>

      <section className="card space-y-4 p-6" data-testid="settings-session-card">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-accent-text" aria-hidden />
          <h3 className="font-display text-xl">{s.sessionTitle}</h3>
        </div>
        <p className="text-sm leading-6 text-muted">{s.sessionBody}</p>
        <dl className="grid grid-cols-1 gap-3 border-t border-line pt-4 text-sm sm:grid-cols-[140px_1fr]">
          <dt className="text-muted">{s.sessionModeLabel}</dt>
          <dd>
            {isLocalNoAuth
              ? d.accessModes.localNoAuth
              : config?.authRequireAll
                ? d.accessModes.locked
                : d.accessModes.public}
          </dd>
        </dl>
      </section>

      <section className="card space-y-5 p-6" data-testid="settings-appearance-card">
        <div className="space-y-1">
          <h3 className="font-display text-xl">{s.appearanceTitle}</h3>
          <p className="text-sm text-muted">{s.appearanceBody}</p>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-medium tracking-wide text-muted uppercase">{s.themeLabel}</span>
          <div className="flex flex-wrap gap-2" role="group" aria-label={s.themeLabel}>
            {COLOR_MODES.map((mode) => {
              const active = colorMode === mode
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  data-testid={`settings-theme-${mode}`}
                  className={active ? 'btn-primary px-4 py-2' : 'btn-ghost px-4 py-2'}
                  onClick={() => applyColorMode(mode)}
                >
                  {mode === 'dark' ? <Moon className="size-4" aria-hidden /> : <Sun className="size-4" aria-hidden />}
                  {c.nav.themeLabel[mode]}
                </button>
              )
            })}
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-medium tracking-wide text-muted uppercase">{s.skinLabel}</span>
          <div className="flex flex-wrap gap-2" role="group" aria-label={s.skinLabel}>
            {THEMES.map((name) => {
              const active = skin === name
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={active}
                  data-testid={`settings-skin-${name}`}
                  className={active ? 'btn-primary px-4 py-2' : 'btn-ghost px-4 py-2'}
                  onClick={() => applySkin(name)}
                >
                  <Palette className="size-4" aria-hidden />
                  {c.nav.skinLabel[name]}
                </button>
              )
            })}
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-medium tracking-wide text-muted uppercase">{s.languageLabel}</span>
          <nav aria-label={s.languageLabel} className="flex flex-wrap gap-2">
            {localeLinks.map((link) => (
              <a
                key={link.locale}
                href={link.href}
                hrefLang={link.locale}
                lang={link.tag}
                aria-current={link.current ? 'page' : undefined}
                className={link.current ? 'btn-primary px-4 py-2' : 'btn-ghost px-4 py-2'}
              >
                <Languages className="size-4" aria-hidden />
                {link.name}
              </a>
            ))}
          </nav>
        </div>
      </section>

      {!isLocalNoAuth ? (
        <section className="card space-y-3 p-6">
          <ErrorText code={logoutError} />
          <button
            type="button"
            className="btn-ghost"
            disabled={blocked}
            data-testid="settings-sign-out"
            onClick={() => {
              void handleSignOut()
            }}
          >
            {signingOut ? <Spinner /> : <LogOut className="size-4" aria-hidden />}
            {signingOut ? s.signingOut : s.signOut}
          </button>
        </section>
      ) : null}
    </div>
  )
}
