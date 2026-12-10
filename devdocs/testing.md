# 测试与交付验证

测试重点覆盖实际业务行为、关键失败分支与高回归风险的安全/配置逻辑，不机械测试文档约定或内部实现细节。

## 交付前标准命令

每次代码改动交付前依次运行：

```bash
pnpm lint && pnpm check && pnpm test && pnpm build
```

| 命令 | 验证内容 |
| --- | --- |
| `pnpm lint` | ESLint 10 严格检查（`--max-warnings 0`） |
| `pnpm check` | TypeScript 严格类型检查（`tsc --noEmit`；`pnpm typecheck` 为兼容别名） |
| `pnpm test` | Vitest 运行 `tests/unit/**/*.test.ts` 全套测试 |
| `pnpm build` | 完整构建客户端 `dist/client` 与服务端 `dist/server/main.mjs` |

## 现有测试套件分布

| 测试文件 | 覆盖边界 |
| --- | --- |
| `tests/unit/auth-core.test.ts` | 环境变量解析、`personal-computer` 免登录 vs VPS fail-closed 校验与零回显、明文与 `scrypt` 常量时间比对、HMAC-SHA256 会话签名/过期/密钥轮换、滑动窗口登录限流 |
| `tests/unit/biomechanics.test.ts` | 生物力学数学、身高自校准、腰椎掩码曲率与纵横比不变性、OHP/RDL 周期切分/准备帧归属/缺陷动态融合报告、长视频选段/自适应帧率/4K 缩放、示例场景预设与 `hud-canvas` 坐标映射 |
| `tests/unit/server-app.test.ts` | Hono 全部 API（健康检查、登录/登出、`/api/workspace/summary`、`/api/coach/*` 鉴权/CSRF/400/413 流式限流）、静态 Range（206/416/HEAD/ETag/304）、`/favicon.ico` 回落、防路径穿越与真实 `404` |
| `tests/unit/frontend-core.test.ts` | `isKnownAppPath` 路由白名单、`safeRedirectPath` 防开放重定向、双语路由切换与 EN/ZH 文案对称、严格 JSON API 客户端、四态会话状态机并发与故障保持 |
| `tests/unit/routes-smoke.test.ts` | TanStack Router 路由树与白名单对齐、`/en/` 与未知路径真实 `notFound` 裁决、登录错误码映射与全站锁辅助判定 |
| `tests/unit/ops-scripts.test.ts` | `scripts/doctor.ts`（含本机免登录模式与零泄密）、`scripts/setup-models.ts`（CLI 参数与原子写盘）、`scripts/nginx-generate.ts` 与 `ops/ecosystem.config.cjs` 结构检查 |

## 聚焦迭代与端到端核验

- 开发过程中可单独运行受影响的测试文件以加快反馈，例如：

  ```bash
  pnpm exec vitest run tests/unit/server-app.test.ts
  ```

- 改动服务端启动入口、构建配置、Cookie/HTTPS 安全策略或 NGINX/PM2 运维脚本后，建议额外执行一次真实单进程启动冒烟验证：
  1. 运行 `pnpm build`。
  2. 使用临时空闲端口启动 `node dist/server/main.mjs`。
  3. 验证 `GET /api/health`、`GET /`、`GET /missing-page`（`404`）、登录签发 Cookie、受保护接口鉴权与优雅停机。
- 纯文档改动无需补测试、构建或重启，只需检查路径、链接、命令与文案一致性。
