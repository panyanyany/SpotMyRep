import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiPort = process.env.API_PORT || process.env.PORT || '3000'

// 客户端 SPA 构建配置：TanStack Router 插件必须位于 React 插件之前以生成路由树并启用代码分割。
export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
    }),
    viteReact(),
    tailwindcss(),
  ],
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
  },
  server: {
    watch: {
      ignored: ['**/.tmp/**'],
    },
    proxy: {
      // 保留原始 Host 头（changeOrigin: false），让开发态后端的同源 Origin/Host CSRF 校验与生产保持一致。
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: false,
      },
    },
  },
})
