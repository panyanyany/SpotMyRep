const { createHash } = require('node:crypto')
const { realpathSync } = require('node:fs')
const { resolve } = require('node:path')

const root = realpathSync(resolve(__dirname, '..'))
// 基于真实项目目录路径计算短哈希，避免同机多个 checkout 在 PM2 中进程名冲突。
const checkout = createHash('sha256').update(root).digest('hex').slice(0, 16)
const { name } = require('../package.json')

// 仅白名单保留基础系统环境变量，绝不在 PM2 配置或 pm2 jlist 中保存任何应用密码与密钥。
const systemKeys = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TZ',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
]
const systemEnvironment = Object.fromEntries(
  systemKeys
    .filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]),
)

/**
 * 单进程同源 Node 应用 PM2 模板：
 * - Node 直接通过 `--env-file` 读取私有 `.env`，PM2 不缓存业务凭据；
 * - 关闭 `pmx` 避免额外 IPC 句柄阻滞优雅停机。
 */
module.exports = {
  apps: [
    {
      name: `${name}-${checkout}`,
      cwd: root,
      script: resolve(root, 'dist/server/main.mjs'),
      node_args: [`--env-file=${resolve(root, '.env')}`],
      interpreter: process.execPath,
      // 先过滤启动终端里的所有变量，再只回填白名单系统变量，防止覆盖 .env 中的应用配置。
      filter_env: Object.keys(process.env),
      env: { ...systemEnvironment, NODE_ENV: 'production' },
      pmx: false,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      restart_delay: 5000,
      min_uptime: 10000,
      max_restarts: 5,
      kill_timeout: 30000,
      time: true,
    },
  ],
}
