# 环境变量与主机身份

每个项目实例只使用根目录 `.env`（不入库），字段示例统一维护在 `.env.example`。不要并存 `.env.local` 或按环境拆分的多个 dotenv 文件，避免加载顺序混乱。

## 初始化 `.env`

首次配置且 `.env` 不存在时再复制示例文件，并收紧文件权限：

```bash
test -e .env || cp .env.example .env
chmod 600 .env
```

不要对已有 `.env` 直接执行 `cp .env.example .env`，以免覆盖已有密钥和主机身份。

## 主机身份

在根目录 `.env` 中声明当前机器角色：

```dotenv
HOST_KIND=development-vps
```

| 值 | 操作上下文 |
| --- | --- |
| `development-vps` | 开发 VPS；可核对本机域名、端口与进程后配置公网预览 |
| `production-vps` | 生产 VPS；按生产维护流程操作，不自动建立开发预览 |
| `personal-computer` | 个人电脑；仅走本地开发入口，不套用 VPS 的 NGINX 或 PM2 配置；在回环开发且未配置鉴权/代理开关时自动启用本地免登录模式 |

Agent 开始任务前只读取 `.env` 中的 `HOST_KIND` 确认主机身份，不输出其它环境变量。缺失时视为未知，不得按路径或操作系统猜测。本机实际端口、域名和进程记录放在不入库的 `.local/devdocs/index.md`。

### 本地免登录模式安全前提

仅当以下条件**全部同时满足**时，服务端才会启用 `authMode=none`（免登录本地模式）：
- `HOST_KIND=personal-computer`（本地无 `.env` 直接运行 `pnpm dev` 时由 `scripts/dev.ts` 自动注入）；
- `APP_ENV=development` 且 `HOST` 为回环地址（`127.0.0.1` / `localhost` / `::1`）；
- `AUTH_REQUIRE_ALL=false`、`TRUSTED_PROXY=false` 且 `SITE_URL` 为空或指向回环地址；
- 未设置任何 `SESSION_SECRET` / `AUTH_*` 凭据变量。

只要部署在 `development-vps` / `production-vps`、或暴露非回环地址、或启用代理/非开发环境，服务端一律保持 fail-closed 会话鉴权。

## 应用环境变量清单

项目统一使用 Node 原生 `--env-file-if-exists=.env` 或 `node:util` 的 `parseEnv` 读取变量；**进程环境变量优先于 `.env`**。修改 `.env` 后重启服务进程生效。

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `APP_ENV` | 否 | `development` | 运行环境：`development`、`staging` 或 `production` |
| `HOST` | 否 | `127.0.0.1` | 单进程 Node 监听地址 |
| `PORT` | 否 | `3000` | 单进程 Node 监听端口（1–65535） |
| `SITE_URL` | 建议 | 无 | 对外访问完整地址（如 `https://demo.example.com`）；`staging`/`production` 下严格用于 CSRF 同源校验与 HTTPS Cookie 判断 |
| `SESSION_SECRET` | **是** | 无 | HMAC-SHA256 会话签名密钥；必须 ≥ 32 字符且不能使用占位串或低熵字符。轮换该值可一键作废所有历史登录态 |
| `SESSION_TTL_DAYS` | 否 | `7` | 会话 Cookie 有效天数（1–90） |
| `AUTH_USERNAME` | 与 `AUTH_USERS` 二选一或共用 | 无 | 单账号登录用户名（与 `AUTH_PASSWORD` 成对填写） |
| `AUTH_PASSWORD` | 与 `AUTH_USERS` 二选一或共用 | 无 | 单账号密码；支持明文或 `pnpm hash-password` 生成的 `scrypt:<saltHex>:<hashHex>` 哈希 |
| `AUTH_DISPLAY_NAME` | 否 | 同 `AUTH_USERNAME` | 单账号在界面显示的昵称 |
| `AUTH_USERS` | 否 | 无 | 多账号 JSON 数组，例如 `[{"username":"alice","password":"scrypt:<saltHex>:<hashHex>","displayName":"Alice"}]`；与单账号同设时禁止重名 |
| `AUTH_REQUIRE_ALL` | 否 | `false` | `true` 时锁全站，未登录访问首页和业务页均跳转 `/sign-in`（放行登录页、`/api/health` 与静态资源） |
| `TRUSTED_PROXY` | 否 | `false` | 位于可信 NGINX 反代后时设为 `true`，采信单值 `X-Real-IP` 做登录限流键及 `X-Forwarded-Proto` 判断 HTTPS |

## 配置校验与安全约定

- 生成强随机 `SESSION_SECRET`：

  ```bash
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
  ```

- 生成 `scrypt` 密码哈希：

  ```bash
  pnpm hash-password
  ```

- 运行配置体检（注意使用 `pnpm run doctor`，避免被 pnpm 10 内置命令遮蔽）：

  ```bash
  pnpm run doctor
  ```

- `src/server/config.ts` 的 `validateServerEnv` 被服务启动与 `pnpm run doctor` 共用：缺失账号或 `SESSION_SECRET` 不合格时立即报错退出，且绝不在任何输出、日志或前端产物中回显密码或密钥原文。
