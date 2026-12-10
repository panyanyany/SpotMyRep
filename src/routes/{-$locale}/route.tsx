// 双语路由外壳：/ 与 /zh 共用；拒绝 /en 与未知语言前缀，未命中直接落到根 404。
import { Outlet, createFileRoute } from '@tanstack/react-router'
import { SiteFrame } from '#/components/SiteFrame'
import { isValidLocaleParam } from '../-helpers'

export const Route = createFileRoute('/{-$locale}')({
  params: {
    parse: (raw) => (isValidLocaleParam(raw.locale) ? raw : false),
  },
  component: LocaleLayout,
})

function LocaleLayout() {
  return (
    <SiteFrame>
      <Outlet />
    </SiteFrame>
  )
}
