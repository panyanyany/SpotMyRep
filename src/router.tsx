// 纯 SPA TanStack Router 装配入口：绑定自动生成的 routeTree，无任何 TanStack Start / SSR 依赖。
import { createRouter, type RouterHistory } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

/** 创建应用路由器实例；测试环境可传入 memoryHistory 以便无浏览器校验路由匹配。 */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    notFoundMode: 'root',
    // 保留尾斜杠交由根路由白名单与语言布局统一裁决，防止 /en/ 等非法前缀路径在匹配前被重定向而跳过 404。
    trailingSlash: 'preserve',
    scrollRestoration: true,
    defaultPreload: 'intent',
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
