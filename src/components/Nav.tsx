// 顶部导航栏：品牌、首页/工作区入口、皮肤切换、亮/暗色切换、双语切换与四态账号菜单。
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { ChevronDown, Languages, LogOut, Menu, Moon, Palette, Sun, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { LOCALE_META, LOCALES, site } from '#/config/site'
import { errorCode } from '#/lib/api'
import { htmlLang, switchLocalePath, useContent, useLocale, useLocalePath } from '#/lib/i18n'
import { useSession } from '#/lib/session'
import { readColorMode, readSkin, subscribeAppearance, toggleColorMode, toggleSkin, type ColorMode } from '#/lib/theme'
import { ErrorText, LocalLink, Logo } from './ui'

/** 顶部全局导航栏，自适应桌面与移动端折叠菜单。 */
export function Nav() {
  const c = useContent()
  const [open, setOpen] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  useEffect(() => {
    setOpen(false)
  }, [pathname])

  const links = [
    { to: '/', label: c.nav.home },
    { to: '/dashboard', label: c.nav.dashboard },
  ]

  return (
    <header className="no-print relative z-40 border-b border-line bg-bg/95">
      <nav className="container-page flex h-12 items-center justify-between gap-3 sm:h-14 sm:gap-4">
        <Logo />
        <div className="hidden items-center gap-8 md:flex">
          {links.map((link) => (
            <LocalLink key={link.to} to={link.to} className="eyebrow text-fg/80 hover:text-fg">
              {link.label}
            </LocalLink>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <SkinToggle />
          <ThemeToggle />
          <LanguageSwitcher />
          <div className="hidden md:block">
            <AccountButton />
          </div>
          <button
            type="button"
            className="grid size-11 place-items-center rounded-full hover:bg-bg-soft md:hidden"
            aria-label={c.nav.menu}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </nav>
      {open ? (
        <div className="border-t border-line bg-bg md:hidden">
          <div className="container-page flex flex-col gap-4 py-5">
            {links.map((link) => (
              <LocalLink key={link.to} to={link.to} className="eyebrow" onClick={() => setOpen(false)}>
                {link.label}
              </LocalLink>
            ))}
            <AccountButton />
          </div>
        </div>
      ) : null}
    </header>
  )
}

/** 账号操作按钮：以身份代次做 key，隔离旧账号退出异常污染新账号菜单。 */
export function AccountButton() {
  const { user, identityEpoch } = useSession()
  return <IdentityAccountButton key={JSON.stringify([user?.username ?? null, identityEpoch])} />
}

function IdentityAccountButton() {
  const c = useContent()
  const lp = useLocalePath()
  const { user, config, loading, status, stale, refreshing, refresh, logout } = useSession()
  const isLocalNoAuth = config?.authMode === 'none'
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const [signingOut, setSigningOut] = useState(false)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  // 会话首次故障或匿名态刷新失败时明确展示重试入口，避免伪装成正常未登录。
  if (status === 'error' || (stale && !user)) {
    return (
      <div className="max-w-56 text-xs" data-testid="nav-session-failure">
        <p className="text-muted">{stale ? c.common.refreshFailed : c.common.loadFailed}</p>
        <button
          type="button"
          className="underline hover:text-fg"
          disabled={refreshing}
          data-testid="nav-session-retry"
          onClick={() => {
            void refresh().catch((error) => console.error('session retry failed', error))
          }}
        >
          {c.common.retry}
        </button>
      </div>
    )
  }

  if (loading) return <span className="inline-block h-9 w-20" aria-hidden />

  if (!user) {
    return (
      <LocalLink to="/sign-in" className="eyebrow px-2.5 py-2 hover:text-accent-text" data-testid="nav-sign-in">
        {c.nav.signIn}
      </LocalLink>
    )
  }

  const label = user.displayName || user.username
  const initial = label.slice(0, 1).toUpperCase()

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-full border border-line bg-card py-1 pr-3 pl-1 text-sm"
        aria-expanded={open}
        data-testid="account-menu"
      >
        <span className="grid size-7 place-items-center rounded-full bg-ink text-xs font-semibold text-ink-fg">
          {initial}
        </span>
        <span className="max-w-28 truncate font-medium">{label}</span>
        <ChevronDown className="size-4 text-muted" />
      </button>
      {open ? (
        <div className="card absolute right-0 z-50 mt-2 w-56 overflow-hidden p-1.5 shadow-lg">
          <div className="px-3 py-2">
            <p className="truncate text-sm font-medium">{label}</p>
            <p className="truncate font-mono text-xs text-muted">@{user.username}</p>
          </div>
          <LocalLink
            to="/dashboard"
            className="block rounded-lg px-3 py-2 text-sm hover:bg-bg-soft"
            onClick={() => setOpen(false)}
          >
            {c.nav.dashboard}
          </LocalLink>
          <LocalLink
            to="/dashboard/settings"
            className="block rounded-lg px-3 py-2 text-sm hover:bg-bg-soft"
            onClick={() => setOpen(false)}
          >
            {c.nav.settings}
          </LocalLink>
          {!isLocalNoAuth ? (
            <>
              <div className="px-3">
                <ErrorText code={logoutError} />
              </div>
              <button
                type="button"
                disabled={signingOut || stale || refreshing}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-bg-soft disabled:opacity-50"
                data-testid="nav-sign-out"
                onClick={async () => {
                  setSigningOut(true)
                  setLogoutError(null)
                  try {
                    if ((await logout()) !== 'signed-out') return
                    setOpen(false)
                    await navigate({ href: lp('/') })
                  } catch (error) {
                    console.error('sign out failed', error)
                    setLogoutError(errorCode(error))
                  } finally {
                    setSigningOut(false)
                  }
                }}
              >
                <LogOut className="size-4" /> {c.nav.signOut}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** 皮肤切换按钮（classic / acid），同步 dataset.skin 与 localStorage.skin。 */
export function SkinToggle() {
  const c = useContent()
  const skin = useSyncExternalStore(
    subscribeAppearance,
    () => readSkin(site.theme),
    () => site.theme,
  )
  return (
    <button
      type="button"
      onClick={() => toggleSkin(site.theme)}
      aria-label={c.nav.toggleSkin}
      title={`${c.nav.toggleSkin}: ${c.nav.skinLabel[skin]}`}
      data-testid="skin-toggle"
      className="inline-flex h-11 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium hover:bg-bg-soft sm:h-9"
    >
      <Palette className="size-4" aria-hidden />
      <span className="hidden sm:inline">{c.nav.skinLabel[skin]}</span>
    </button>
  )
}

/** 亮/暗色切换按钮，同步 dataset.theme 与 localStorage.theme。 */
export function ThemeToggle() {
  const c = useContent()
  const mode = useSyncExternalStore<ColorMode>(subscribeAppearance, readColorMode, () => 'light')
  return (
    <button
      type="button"
      onClick={() => toggleColorMode()}
      aria-label={c.nav.toggleTheme}
      title={`${c.nav.toggleTheme}: ${c.nav.themeLabel[mode]}`}
      data-testid="theme-toggle"
      className="grid size-11 place-items-center rounded-full hover:bg-bg-soft sm:size-9"
    >
      {mode === 'dark' ? <Moon className="size-4.5" aria-hidden /> : <Sun className="size-4.5" aria-hidden />}
    </button>
  )
}

function subscribeLocation(listener: () => void) {
  window.addEventListener('popstate', listener)
  window.addEventListener('hashchange', listener)
  return () => {
    window.removeEventListener('popstate', listener)
    window.removeEventListener('hashchange', listener)
  }
}

function locationSuffix() {
  return window.location.search + window.location.hash
}

/** 生成当前路径对应的全部语言切换链接，并保留查询参数与锚点。 */
export function useLocaleLinks() {
  const current = useLocale()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const search = useRouterState({ select: (s) => s.location.searchStr })
  const suffix = useSyncExternalStore(subscribeLocation, locationSuffix, () => search ?? '')
  return LOCALES.map((locale) => ({
    locale,
    current: locale === current,
    href: switchLocalePath(pathname, locale) + suffix,
    tag: htmlLang(locale),
    name: LOCALE_META[locale].name,
  }))
}

/** 顶栏语言切换下拉菜单。 */
export function LanguageSwitcher() {
  const c = useContent()
  const links = useLocaleLinks()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('focusin', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('focusin', close)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-label={c.nav.language}
        aria-expanded={open}
        data-testid="language-switcher"
        onClick={() => setOpen((v) => !v)}
        className="grid size-11 place-items-center rounded-full hover:bg-bg-soft sm:size-9"
      >
        <Languages className="size-4.5" aria-hidden />
      </button>
      {open ? (
        <ul className="card absolute right-0 z-50 mt-2 w-40 p-1.5 shadow-lg">
          {links.map((link) => (
            <li key={link.locale}>
              <a
                href={link.href}
                hrefLang={link.locale}
                lang={link.tag}
                aria-current={link.current ? 'page' : undefined}
                className={`block rounded-lg px-3 py-2 text-sm hover:bg-bg-soft ${link.current ? 'font-semibold' : ''}`}
              >
                {link.name}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** 页脚平铺语言链接。 */
export function LanguageLinks() {
  const c = useContent()
  const links = useLocaleLinks()
  return (
    <nav aria-label={c.nav.language} className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <Languages className="size-4" aria-hidden />
      {links.map((link) => (
        <a
          key={link.locale}
          href={link.href}
          hrefLang={link.locale}
          lang={link.tag}
          aria-current={link.current ? 'page' : undefined}
          className={link.current ? 'font-semibold text-footer-fg' : 'text-footer-fg/75 hover:text-footer-fg'}
        >
          {link.name}
        </a>
      ))}
    </nav>
  )
}
