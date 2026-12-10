import { defineConfig } from 'vite'

// 单进程 Node 服务构建配置：将 Hono 入口打包为独立 ESM 产物，不清理 dist/client。
export default defineConfig({
  resolve: { tsconfigPaths: true },
  build: {
    ssr: 'src/server/main.ts',
    target: 'node24',
    outDir: 'dist/server',
    emptyOutDir: true,
    sourcemap: true,
    rolldownOptions: {
      output: {
        entryFileNames: 'main.mjs',
        format: 'es',
      },
    },
  },
})
