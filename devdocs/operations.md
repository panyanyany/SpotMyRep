# 运行与维护

本脚手架采用**单进程同源 Node 服务**架构：生产环境由 1 个 Node 进程同时托管 `dist/client` 前端构建产物与 `/api/*` 接口，不依赖外部数据库或 Cloudflare Workers。

## 本地开发

前提：已安装 Node 24+ 与 `pnpm@10.33.0`。个人电脑本地开发无需准备 `.env`（缺省自动以 `HOST_KIND=personal-computer` 回环免登录启动）；在 VPS 上则需先按 [环境变量与主机身份](env.md) 准备 `.env` 并执行 `pnpm run doctor`。

1. 安装依赖并同步离线 MediaPipe WASM 与模型文件：

   ```bash
   pnpm install
   pnpm run setup:models
   ```

2. 一条命令同时启动后端热重载 API 与前端 Vite 开发服务：

   ```bash
   pnpm dev
   ```

   默认前端监听 `5173` 并通过 `vite.config.ts` 将 `/api/*` 代理到 `PORT`（默认 `3000`），保留原始 `Host` 以兼容同源 CSRF 校验。按 `Ctrl+C` 统一回收两个子进程。

## 构建与单进程启动

1. 构建前端与后端产物：

   ```bash
   pnpm build
   ```

   产物路径：
   - 前端静态资源：`dist/client/`
   - 单进程 Node 服务：`dist/server/main.mjs`

2. 启动生产服务：

   ```bash
   pnpm start
   ```

3. 核对健康检查接口：

   ```bash
   curl --fail http://127.0.0.1:3000/api/health
   ```

   正常应返回 HTTP `200` 及 `{"ok":true,...}`，且响应头包含 `Cache-Control: no-store`。

## 端口冲突与重启排查

- 启动前如遇 `EADDRINUSE`，先核对占用该端口的进程归属（例如 `ss -ltnp` 或 `pm2 list`），不得随意杀掉其它项目的服务。
- 修改代码或 `.env` 后重启本项目实例，并重新检查 `/api/health` 与受影响页面。

## VPS 预览与部署（PM2 + NGINX）

### 1. 使用 PM2 托管单进程

[ops/ecosystem.config.cjs](../ops/ecosystem.config.cjs) 会基于项目目录路径哈希生成唯一进程名，通过 `node --env-file=.env` 直接由 Node 加载配置，不在 PM2 配置或快照中内嵌业务凭据。

```bash
pnpm build
pnpm run doctor
pm2 start ops/ecosystem.config.cjs
```

更新代码后重启：

```bash
pnpm build
pm2 restart <本项目-pm2-进程名>
```

### 2. 生成单域名 NGINX 反代配置

使用内置生成器生成单域名反向代理配置（公网开发预览建议追加 `--noindex` 禁止搜索引擎收录）：

```bash
pnpm nginx:generate \
  --domain preview.example.com \
  --port 3000 \
  --noindex \
  --output .tmp/preview.example.com.conf
```

生成器已内置以下加固项：
- `server_tokens off`、`autoindex off`、`disable_symlinks on` 与隐藏文件拦截（`location ~ (^|/)\.` 返回 `404`）。
- 统一安全响应头（`X-Frame-Options: SAMEORIGIN`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`）并通过 `proxy_hide_header` 避免与上游重复叠加。
- 单向透传 `X-Real-IP` 并清空客户端可伪造的 `X-Forwarded-For`；后端 `.env` 请同步设置 `TRUSTED_PROXY=true`。
- 传入 `--noindex` 时在 `server`、`location /` 与 `@unavailable` 中均输出 `X-Robots-Tag: noindex, nofollow`。

安装到宿主机 NGINX 前先检查语法再重载：

```bash
sudo nginx -t
sudo systemctl reload nginx
```

### 3. 公网预览安全建议

- 公网预览若不希望对外暴露首页界面，在 `.env` 中设置 `AUTH_REQUIRE_ALL=true` 并重启服务，未登录访问首页和业务路由均自动跳转 `/sign-in`。
- 密码建议使用 `pnpm hash-password` 生成的 `scrypt` 哈希，并配置 HTTPS 与真实 `SITE_URL`（使会话 Cookie 自动升级为 `__Host-sid` + `Secure`）。
- 可通过远端只读探针核对线上健康状态：

  ```bash
  pnpm run doctor -- --url https://preview.example.com
  ```
