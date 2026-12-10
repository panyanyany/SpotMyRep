// 共享无障碍状态徽标（WCAG 1.4.1 颜色 + 形状字符 + 屏幕阅读器语义词）：
// 将 aria-hidden="true" 严格限定在符号字符上，sr-only 语义文本作为兄弟节点暴露给读屏软件。

import type { LocaleCode, SeverityTone } from '#/core/biomechanics/types'

const DARK_CLASSES: Record<SeverityTone, string> = {
  good: 'bg-emerald-500/90 text-slate-950',
  warning: 'bg-amber-400 text-slate-950',
  error: 'bg-red-500 text-white',
  variant: 'bg-blue-500 text-white',
  neutral: 'bg-slate-500 text-white',
}

const LIGHT_CLASSES: Record<SeverityTone, string> = {
  good: 'bg-emerald-600 text-white',
  warning: 'bg-amber-500 text-slate-950',
  error: 'bg-red-600 text-white',
  variant: 'bg-blue-600 text-white',
  neutral: 'bg-slate-500 text-white',
}

const SYMBOLS: Record<SeverityTone, string> = {
  good: '✓',
  warning: '!',
  error: '✕',
  variant: 'i',
  neutral: '·',
}

function srLabel(tone: SeverityTone, locale: LocaleCode): string {
  switch (tone) {
    case 'good':
      return locale === 'zh' ? '达标' : 'Good'
    case 'warning':
      return locale === 'zh' ? '临界提示' : 'Caution'
    case 'error':
      return locale === 'zh' ? '需纠正' : 'Error'
    case 'variant':
      return locale === 'zh' ? '合法变体' : 'Variant'
    default:
      return locale === 'zh' ? '测量值' : 'Info'
  }
}

export function StatusGlyph({
  tone,
  locale,
  surface = 'dark',
}: {
  tone: SeverityTone
  locale: LocaleCode
  surface?: 'dark' | 'light'
}) {
  const palette = surface === 'light' ? LIGHT_CLASSES[tone] : DARK_CLASSES[tone]
  return (
    <span className="inline-flex shrink-0 items-center">
      <span
        className={`inline-grid size-4 place-items-center rounded-full text-[10px] leading-none font-black ${palette}`}
        aria-hidden="true"
      >
        {SYMBOLS[tone]}
      </span>
      <span className="sr-only">{srLabel(tone, locale)}</span>
    </span>
  )
}
