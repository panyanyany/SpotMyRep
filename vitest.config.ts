import { defineConfig } from 'vitest/config'

// 单元测试运行在纯 Node 环境，覆盖认证内核、HTTP 接口边界、前端纯逻辑与运维脚本。
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
})
