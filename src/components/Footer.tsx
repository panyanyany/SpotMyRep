// 简洁页脚：仅保留品牌声明、语言链接与版权底栏，无营销/法务/悬浮客服残留。
import { site } from '#/config/site'
import { useContent } from '#/lib/i18n'
import { LanguageLinks } from './Nav'
import { LogoMark } from './ui'

/** 站点通用页脚，亮/暗色模式下均采用深色背景变量。 */
export function Footer() {
  const c = useContent()
  return (
    <footer className="no-print bg-footer text-footer-fg">
      <div className="container-page flex flex-col gap-6 py-12 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-4">
          <div className="flex items-center gap-2.5">
            <LogoMark />
            <span className="brand-name">{site.brandName}</span>
          </div>
          <p className="max-w-md font-display text-base leading-relaxed text-footer-fg/80">{c.footer.statement}</p>
        </div>
        <LanguageLinks />
      </div>
      <div className="border-t border-white/10">
        <div className="container-page flex flex-col gap-2 py-5 text-xs text-footer-fg/60 sm:flex-row sm:items-center sm:justify-between">
          <span>{c.footer.rights}</span>
          {site.repositoryUrl ? (
            <a
              href={site.repositoryUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-footer-fg"
            >
              {c.footer.repository}
            </a>
          ) : null}
        </div>
      </div>
    </footer>
  )
}
