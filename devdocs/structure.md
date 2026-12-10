# 项目结构

本文件记录当前脚手架的目录与文件职责。增删目录或核心模块时，同步更新本文件。

## 顶层目录

```text
.
├── AGENTS.md                 # Agent 与开发者协作约定、文档索引
├── README.md                 # 项目简介、快速上手与常用命令
├── .env.example              # 环境变量示例（不含真实密钥）
├── index.html                # SPA 入口 HTML 与亮暗/皮肤防闪屏脚本
├── package.json              # 依赖、脚本与 pnpm 10.33.0 声明
├── pnpm-lock.yaml            # 锁文件（只维护这一份）
├── tsconfig.json             # TypeScript 严格配置与 #/* 路径别名
├── eslint.config.ts          # ESLint 10 flat config
├── vite.config.ts            # 前端 SPA 构建配置（输出 dist/client）
├── vite.server.config.ts     # 单进程 Node 后端构建配置（输出 dist/server/main.mjs）
├── vitest.config.ts          # Vitest 单元测试配置
├── devdocs/                  # 项目开发与运维文档
├── docs/assets/              # README 演示 GIF、报告预览图与 Social 封面
├── ops/                      # VPS 自托管运维模板（PM2 与 NGINX 示例）
├── public/
│   ├── favicon.svg           # 站点向量图标
│   ├── models/               # 本地 MediaPipe WASM 与 .task 模型（.gitignore，pnpm run setup:models 同步）
│   └── samples/              # 内置真人示例视频（MP4）与真实 MediaPipe 逐帧姿态/腰椎掩码边车（.poses.json）
├── scripts/                  # 本地开发与运维 CLI 脚本
├── src/
│   ├── core/
│   │   ├── biomechanics/     # 纯 TS 生物力学数学、身高自校准、腰椎掩码曲率与统一管线
│   │   ├── exercises/        # 声明式动作插件注册表（overhead-press、rdl）与真人示例清单（samples.ts）
│   │   ├── vision/           # 浏览器端 @mediapipe/tasks-vision 逐帧姿态提取与共享视频跳帧工具（video-media.ts）
│   │   └── renderer/         # Canvas 2D 实时 HUD 渲染器与 WebCodecs MP4 导出器
│   ├── components/
│   │   ├── analyzer/         # 1:1 遥测驾驶舱、可视化仪表、A4 打印报告与工作台容器
└── tests/                    # 单元测试与边界集成测试
```

## `src/` 应用源码

```text
src/
├── main.tsx                  # 浏览器挂载入口（预加载当前语言文案）
├── router.tsx                # TanStack Router 装配（trailingSlash: 'preserve'）
├── routeTree.gen.ts          # TanStack Router 插件自动生成的路由树（勿手改）
├── styles.css                # Tailwind v4 主题变量、classic/acid 双皮肤与通用组件类
├── config/
│   └── site.ts               # 品牌名称、语言列表、默认皮肤与路径工具
├── content/
│   ├── en.ts                 # 英文页面文案（导出 Content 基准类型）
│   └── zh.ts                 # 中文页面文案（受 Content 类型编译期对称约束）
├── shared/
│   └── contracts.ts          # 前后端共享数据类型与合法路由白名单（isKnownAppPath）
├── lib/
│   ├── api.ts                # 同源 fetch 封装、严格 JSON 校验与统一错误类
│   ├── i18n.ts               # 双语动态分包加载、路径解析与语言切换 Hook
│   ├── redirect.ts           # safeRedirectPath（防开放重定向）
│   ├── session-state.ts      # 四态会话状态机（loading/authenticated/anonymous/error）
│   ├── session.tsx           # React SessionProvider 与 useSession Hook
│   └── theme.ts              # 亮/暗色与 classic/acid 皮肤读写及同步订阅
├── components/
│   ├── SiteFrame.tsx         # 公开与工作区共享页面外壳（Nav + main + Footer）
│   ├── Nav.tsx               # 导航栏、主题/皮肤切换、语言切换与登录/账号菜单
│   ├── Footer.tsx            # 简洁页脚与语言链接
│   └── ui.tsx                # 通用 UI 基础件（LocalLink、Logo、Spinner、ErrorText 等）
├── routes/
│   ├── -helpers.ts           # 登录错误码映射、登录后跳转与全站锁判定辅助函数
│   ├── __root.tsx            # 根路由、SessionProvider 装配、404 与全局错误页
│   └── {-$locale}/
│       ├── route.tsx         # 双语前缀校验（拒绝 /en 与未知语言）与外壳布局
│       ├── index.tsx         # 公开首页（AUTH_REQUIRE_ALL=true 时自动跳转登录页）
│       ├── sign-in.tsx       # 账号密码登录页（内联错密/限流/网络异常提示）
│       └── dashboard/
│           ├── route.tsx     # 受保护工作区四态守卫与顶部导航标签
│           ├── index.tsx     # SpotMyRep 动作分析台入口（挂载 SpotMyRepStudio）
│           └── settings.tsx  # 账号设置页（账号信息、外观/语言偏好、退出登录）
├── server/
│   ├── main.ts               # 单进程 Node 启动入口（加载配置、监听端口、优雅停机）
│   ├── app.ts                # Hono HTTP 工厂（API、预留 /api/coach/*、CSRF、Range 静态托管与真实 404）
│   ├── coach.ts              # 预留 AI 教练提供方抽象与离线确定性教练实现
│   ├── config.ts             # 环境变量解析、personal-computer 本地免登录与 VPS fail-closed 校验
│   ├── auth.ts               # scrypt/明文常量时间校验、HMAC-SHA256 会话 Cookie 编解码
│   ├── rate-limit.ts         # 内存滑动窗口登录限流器（含定期清理与容量上限）
│   ├── security.ts           # 安全响应头、同源 Origin 校验、代理 IP 提取与 HTTPS 判断
│   └── text-log.ts           # 脱敏纯文本结构化日志与安全错误栈提取
```

## `scripts/`、`ops/` 与 `tests/`

```text
scripts/
├── dev.ts                    # pnpm dev 统一启动前后端开发进程并联动回收
├── doctor.ts                 # pnpm run doctor 环境变量体检与可选 /api/health 探针
├── setup-models.ts           # pnpm run setup:models 同步本地 MediaPipe WASM 与模型文件
├── hash-password.ts          # pnpm hash-password 生成 scrypt 密码哈希
└── nginx-generate.ts         # pnpm nginx:generate 生成单域名安全反代配置

devdocs/
├── env.md                    # 环境变量清单、HOST_KIND 主机身份与配置校验
├── operations.md             # 本地开发、单进程构建启动与 PM2/NGINX 维护
├── structure.md              # 本文件：项目文件树与扩展归属
├── testing.md                # 交付检查命令与单元测试边界
└── writing.md                # 文档组织、清晰表达与双语文案规范

ops/
├── ecosystem.config.cjs      # PM2 单进程模板（--env-file 加载 .env，不落盘凭据）
└── nginx.conf.example        # 单域名 NGINX 反向代理参考示例

tests/unit/
├── auth-core.test.ts         # 配置校验、本机免登录 vs VPS fail-closed、签名 Cookie 与限流单测
├── biomechanics.test.ts      # 生物力学数学、身高校准、腰椎掩码与 OHP/RDL 插件单测
├── frontend-core.test.ts     # 路由白名单、安全跳转、双语、API 客户端与会话状态机单测
├── ops-scripts.test.ts       # doctor、setup:models、nginx:generate 与 PM2 模板单测
├── routes-smoke.test.ts      # 路由树与白名单对齐、404 裁决与辅助函数单测
└── server-app.test.ts        # 完整 Hono API、CSRF、限流、Range 托管、全站锁与防目录穿越单测
```

## 扩展业务时的归属建议

- **新增页面**：放在 `src/routes/{-$locale}/`（公开页）或 `src/routes/{-$locale}/dashboard/`（登录后页面），并同步更新 `src/shared/contracts.ts` 的 `isKnownAppPath`（避免被服务端误判 404）。
- **新增接口**：挂载在 `src/server/app.ts` 的 `/api/*` 下；受保护接口复用 `readAuthenticatedUser` 校验服务端签名 Cookie，并在 `src/shared/contracts.ts` 声明前后端共享类型。
- **新增文案**：同步修改 `src/content/en.ts` 与 `src/content/zh.ts`，由 TypeScript `Content` 类型保证双语键完整对齐。
