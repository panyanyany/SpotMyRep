// 皮肤（data-skin）与亮/暗色（data-theme）的正交外观工具。
// classic：暖白纸张 + 品红强调、衬线标题、胶囊按钮
// acid：锌黑 / 奶白 + 黄绿强调、无衬线粗标题、小圆角按钮
export const THEMES = ['classic', 'acid'] as const
export type ThemeName = (typeof THEMES)[number]

export const COLOR_MODES = ['light', 'dark'] as const
export type ColorMode = (typeof COLOR_MODES)[number]

// 手机浏览器地址栏 theme-color（取各皮肤亮色模式背景）
export const THEME_COLOR: Record<ThemeName, string> = {
  classic: '#f7f4ee',
  acid: '#f5f3ee',
}

const listeners = new Set<() => void>()

/** 订阅外观变更事件，确保顶栏与设置页的切换控件保持同步。 */
export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function notifyAppearance() {
  for (const listener of listeners) listener()
}

export function isThemeName(value: unknown): value is ThemeName {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
}

export function isColorMode(value: unknown): value is ColorMode {
  return typeof value === 'string' && (COLOR_MODES as readonly string[]).includes(value)
}

/** 读取当前亮/暗色模式；依次回退 dataset、localStorage、系统偏好与 light。 */
export function readColorMode(): ColorMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement?.dataset?.theme
    if (isColorMode(attr)) return attr
  }
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('theme') : null
    if (isColorMode(stored)) return stored
  } catch {}
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark'
  }
  return 'light'
}

/** 写入亮/暗色模式到 documentElement.dataset 与 localStorage，并通知订阅者。 */
export function applyColorMode(mode: ColorMode): ColorMode {
  if (typeof document !== 'undefined' && document.documentElement?.dataset) {
    document.documentElement.dataset.theme = mode
  }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem('theme', mode)
  } catch {}
  notifyAppearance()
  return mode
}

/** 在亮色与暗色之间切换。 */
export function toggleColorMode(): ColorMode {
  return applyColorMode(readColorMode() === 'dark' ? 'light' : 'dark')
}

/** 读取当前皮肤；依次回退 dataset、localStorage 与默认皮肤。 */
export function readSkin(fallback: ThemeName = 'classic'): ThemeName {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement?.dataset?.skin
    if (isThemeName(attr)) return attr
  }
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('skin') : null
    if (isThemeName(stored)) return stored
  } catch {}
  return fallback
}

/** 写入皮肤到 documentElement.dataset 与 localStorage，并通知订阅者。 */
export function applySkin(skin: ThemeName): ThemeName {
  if (typeof document !== 'undefined' && document.documentElement?.dataset) {
    document.documentElement.dataset.skin = skin
  }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem('skin', skin)
  } catch {}
  notifyAppearance()
  return skin
}

/** 在 classic 与 acid 两套皮肤间循环切换。 */
export function toggleSkin(fallback: ThemeName = 'classic'): ThemeName {
  const current = readSkin(fallback)
  const nextIndex = (THEMES.indexOf(current) + 1) % THEMES.length
  return applySkin(THEMES[nextIndex] ?? 'classic')
}
