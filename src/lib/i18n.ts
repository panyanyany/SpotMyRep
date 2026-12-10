// 中英文双语分包加载、路径语言解析与 React 路由 Hooks（纯 SPA，无 SSR/SEO 耦合）。
import { useRouterState } from '@tanstack/react-router'
import { DEFAULT_LOCALE, LOCALE_META, isLocale, localePath, site, type Locale } from '#/config/site'
import type { Content } from '#/content/en'

const loaders: Record<Locale, () => Promise<(s: typeof site) => Content>> = {
  en: () => import('#/content/en').then((m) => m.en),
  zh: () => import('#/content/zh').then((m) => m.zh),
}

const cache = new Map<Locale, Content>()
const pending = new Map<Locale, Promise<Content>>()

/** 按需加载并缓存目标语言文案；加载失败时清理在途缓存以便重试。 */
export function loadContent(locale: Locale): Promise<Content> {
  const loaded = cache.get(locale)
  if (loaded) return Promise.resolve(loaded)
  let promise = pending.get(locale)
  if (!promise) {
    promise = loaders[locale]().then((factory) => {
      const content = factory(site)
      cache.set(locale, content)
      return content
    })
    promise.catch(() => pending.delete(locale))
    pending.set(locale, promise)
  }
  return promise
}

/** 同步读取已加载的文案；切换语言期间新分包尚未就绪时临时回退已缓存语言避免渲染崩溃。 */
export function getContent(locale: Locale): Content {
  const content = cache.get(locale)
  if (content) return content
  const fallback = cache.values().next().value
  if (fallback) return fallback
  throw new Error(`Content for "${locale}" is not loaded yet; await loadContent() first`)
}

/** 从路由参数解析语言，未知或空值回退默认语言。 */
export function localeFromParam(param: string | undefined): Locale {
  return isLocale(param) ? param : DEFAULT_LOCALE
}

/** 从 URL 路径首段解析语言；默认语言（en）不带前缀。 */
export function localeFromPathname(pathname: string): Locale {
  const first = pathname.split('/')[1]
  return isLocale(first) && first !== DEFAULT_LOCALE ? first : DEFAULT_LOCALE
}

/** 去掉路径中的非默认语言前缀，返回规范站内路径。 */
export function stripLocale(pathname: string): string {
  const locale = localeFromPathname(pathname)
  if (locale === DEFAULT_LOCALE) return pathname || '/'
  const rest = pathname.slice(locale.length + 1)
  return rest || '/'
}

/** 将当前路径切换到目标语言对应的等价路径。 */
export function switchLocalePath(pathname: string, target: Locale): string {
  return localePath(target, stripLocale(pathname))
}

/** 返回语言对应的 BCP 47 标签（用于 <html lang> 与日期格式化）。 */
export function htmlLang(locale: Locale): string {
  return LOCALE_META[locale].tag
}

/** 读取当前路由对应的语言。 */
export function useLocale(): Locale {
  return useRouterState({ select: (s) => localeFromPathname(s.location.pathname) })
}

/** 读取当前路由语言对应的文案对象。 */
export function useContent(): Content {
  return getContent(useLocale())
}

/** 返回自动附带当前语言前缀的路径构造函数。 */
export function useLocalePath(): (path: string) => string {
  const locale = useLocale()
  return (path: string) => localePath(locale, path)
}
