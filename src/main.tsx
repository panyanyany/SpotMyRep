// 客户端应用挂载入口：先预加载当前路径对应语言文案，再启动 React 19 与 TanStack Router。
import './styles.css'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { loadContent, localeFromPathname } from '#/lib/i18n'
import { createAppRouter } from './router'

async function bootstrap() {
  const rootEl = document.getElementById('root')
  if (!rootEl) {
    throw new Error('Root element #root not found')
  }

  // 首屏渲染前确保当前语言文案就绪，避免同步读取 useContent() 时抛错。
  await loadContent(localeFromPathname(window.location.pathname))
  const router = createAppRouter()

  createRoot(rootEl).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  )
}

void bootstrap()
