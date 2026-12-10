// 轻量站点品牌与语言配置：派生新开源项目时优先修改此文件与 src/content/*。
import type { ThemeName } from '#/lib/theme'

export const LOCALES = ['en', 'zh'] as const
export type Locale = (typeof LOCALES)[number]
export const DEFAULT_LOCALE: Locale = 'en'

/** 每种语言的 BCP 47 标签、OpenGraph 语言标识及切换器自称。 */
export const LOCALE_META: Record<Locale, { tag: string; ogLocale: string; name: string }> = {
  en: { tag: 'en', ogLocale: 'en_US', name: 'English' },
  zh: { tag: 'zh-CN', ogLocale: 'zh_CN', name: '简体中文' },
}

/** 站点通用品牌与默认皮肤设置（不含具体业务参数）。 */
export const site = {
  brandName: 'SpotMyRep',
  logoMark: 'SR',
  tagline: 'Local-first Node.js + TypeScript gym form analyzer with MediaPipe pose, blue ghost overlay, and printable reports.',
  repositoryUrl: 'https://github.com/panyanyany/SpotMyRep',
  theme: 'classic' as ThemeName,
} as const

/** 判断字符串是否为已登记的语言码。 */
export function isLocale(value: string | undefined): value is Locale {
  return !!value && (LOCALES as readonly string[]).includes(value)
}

/** 为站内路径补全语言前缀；默认语言不带前缀。 */
export function localePath(locale: Locale, path: string): string {
  const clean = path.startsWith('/') ? path : `/${path}`
  if (locale === DEFAULT_LOCALE) return clean
  return clean === '/' ? `/${locale}` : `/${locale}${clean}`
}
