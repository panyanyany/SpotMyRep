import type { ESLint } from 'eslint'
import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

// 只检查维护的源码；构建产物、依赖与自动生成的路由树不参与 lint。
export default defineConfig(
  globalIgnores(['node_modules/', 'dist/', '.tmp/', '.local/', 'public/models/', 'src/routeTree.gen.ts']),
  {
    files: ['**/*.{js,mjs,ts,mts,tsx}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: { 'no-empty': ['error', { allowEmptyCatch: true }] },
  },
  {
    files: ['**/*.{ts,mts,tsx}'],
    extends: [tseslint.configs.recommended],
    // 插件携带嵌套预设，旧声明与 ESLint 10 的配置类型不一致。
    plugins: { 'react-hooks': reactHooks as unknown as ESLint.Plugin },
    rules: {
      // 未声明变量、未使用声明由严格模式的 tsc 检查，避免重复诊断。
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      // 允许测试替身等局部场景使用 any；严格类型边界由 tsc 独立保证。
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // 重定向校验必须拒绝控制字符，不能移除对应正则。
    files: ['src/lib/redirect.ts'],
    rules: { 'no-control-regex': 'off' },
  },
)
