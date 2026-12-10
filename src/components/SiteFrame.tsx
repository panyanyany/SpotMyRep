// 页面共享外壳：组合 Skip Link、顶部导航栏、主内容区与简洁页脚。
import type { ReactNode } from 'react'
import { useLocale } from '#/lib/i18n'
import { Footer } from './Footer'
import { Nav } from './Nav'

/** 全站统一页面外壳。 */
export function SiteFrame({ children }: { children: ReactNode }) {
  const locale = useLocale()
  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="no-print sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-ink-fg"
      >
        {locale === 'zh' ? '跳至主内容' : 'Skip to main content'}
      </a>
      <Nav />
      <main id="main-content" className="min-w-0 max-w-full flex-1">
        {children}
      </main>
      <Footer />
    </div>
  )
}
