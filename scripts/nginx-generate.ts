#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export interface RenderNginxOptions {
  domain: string
  port: number
  upstreamName?: string
  noindex?: boolean
  clientMaxBodySize?: string
  listenPort?: number
  ownershipHash?: string
}

const DOMAIN_ALLOWED_CHARS = /^[A-Za-z0-9.-]+$/
const DOMAIN_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const UPSTREAM_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const BODY_SIZE_PATTERN = /^\d+[kKmMgG]?$/
const HASH_PATTERN = /^[a-f0-9]{8,64}$/i

/**
 * 严格校验域名格式以防 NGINX 指令注入：
 * 仅允许标准多段 ASCII 域名，拒绝空白、分号、换行、斜杠、控制字符、纯数字 TLD 及裸主机名。
 */
export function validateDomain(domain: string): string {
  if (typeof domain !== 'string' || domain.length === 0 || domain.length > 253) {
    throw new Error('domain 必须为 1–253 字符的合法域名')
  }
  if (!DOMAIN_ALLOWED_CHARS.test(domain)) {
    throw new Error('domain 仅允许字母、数字、短横线与点号，禁止空白、分号、换行或斜杠')
  }

  const labels = domain.split('.')
  if (labels.length < 2) {
    throw new Error('domain 必须包含至少两段域名标签（例如 app.example.com）')
  }
  for (const label of labels) {
    if (!DOMAIN_LABEL_PATTERN.test(label)) {
      throw new Error('domain 包含非法标签（不能以短横线开头/结尾或超过 63 字符）')
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1])) {
    throw new Error('domain 顶级域不能为纯数字（请使用域名而非 IPv4 地址）')
  }

  return domain.toLowerCase()
}

function validatePort(value: number, fieldName: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${fieldName} 必须是 1–65535 之间的整数`)
  }
  return value
}

function defaultUpstreamName(domain: string): string {
  const slug = domain.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)
  const suffix = createHash('sha256').update(domain).digest('hex').slice(0, 8)
  return `scaffold_${slug}_${suffix}`
}

function securityHeaderDirectives(indent: string, noindex: boolean): string[] {
  const lines = [
    `${indent}add_header X-Content-Type-Options "nosniff" always;`,
    `${indent}add_header X-Frame-Options "SAMEORIGIN" always;`,
    `${indent}add_header Referrer-Policy "strict-origin-when-cross-origin" always;`,
  ]
  if (noindex) {
    lines.push(`${indent}add_header X-Robots-Tag "noindex, nofollow" always;`)
  }
  return lines
}

/**
 * 渲染单域名、单进程 Node 应用的安全 NGINX 反向代理配置。
 * 当 `noindex: true` 时在 `server` 及所有带 `add_header` 的子 `location` 稳定输出禁收录头，避免 NGINX 继承覆盖丢头。
 */
export function renderNginxConfig(options: RenderNginxOptions): string {
  const domain = validateDomain(options.domain)
  const port = validatePort(options.port, 'port')
  const listenDirective =
    options.listenPort !== undefined
      ? `127.0.0.1:${validatePort(options.listenPort, 'listenPort')}`
      : '80'

  const upstream = options.upstreamName ?? defaultUpstreamName(domain)
  if (!UPSTREAM_NAME_PATTERN.test(upstream)) {
    throw new Error('upstreamName 仅允许字母、数字与下划线且以字母或下划线开头')
  }

  const clientMaxBodySize = options.clientMaxBodySize ?? '10m'
  if (!BODY_SIZE_PATTERN.test(clientMaxBodySize)) {
    throw new Error('clientMaxBodySize 格式无效（例如 10m、20m）')
  }

  const ownershipHash =
    options.ownershipHash ?? createHash('sha256').update(domain).digest('hex').slice(0, 16)
  if (!HASH_PATTERN.test(ownershipHash)) {
    throw new Error('ownershipHash 必须为 8–64 位十六进制字符串')
  }

  const noindex = options.noindex === true
  const serverHeaders = securityHeaderDirectives('    ', noindex).join('\n')
  const locationHeaders = securityHeaderDirectives('        ', noindex).join('\n')

  return [
    `# ui-scaffold managed nginx vhost (${ownershipHash})`,
    `# 由 pnpm nginx:generate 生成；HTTPS 可通过 Certbot 或外层 TLS 终止接入。`,
    `upstream ${upstream} {`,
    `    server 127.0.0.1:${port};`,
    `    keepalive 16;`,
    `}`,
    ``,
    `server {`,
    `    listen ${listenDirective};`,
    `    server_name ${domain};`,
    `    server_tokens off;`,
    `    autoindex off;`,
    `    disable_symlinks on;`,
    `    absolute_redirect off;`,
    `    client_max_body_size ${clientMaxBodySize};`,
    serverHeaders,
    ``,
    `    # 拦截 .env / .git 等隐藏文件探测`,
    `    location ~ (^|/)\\. { return 404; }`,
    ``,
    `    location / {`,
    locationHeaders,
    `        # 隐藏上游已附带的同名安全头，由反代统一输出避免重复叠加`,
    `        proxy_hide_header X-Frame-Options;`,
    `        proxy_hide_header X-Content-Type-Options;`,
    `        proxy_hide_header Referrer-Policy;`,
    `        proxy_pass http://${upstream};`,
    `        proxy_http_version 1.1;`,
    `        proxy_set_header Connection "";`,
    `        proxy_set_header Host $host;`,
    `        # 仅传递 NGINX 实际看到的客户端地址并清空外部 X-Forwarded-For，防止伪造限流 IP`,
    `        proxy_set_header X-Real-IP $remote_addr;`,
    `        proxy_set_header X-Forwarded-For "";`,
    `        proxy_set_header X-Forwarded-Proto $scheme;`,
    `        proxy_connect_timeout 2s;`,
    `        proxy_read_timeout 60s;`,
    `        error_page 502 503 504 =503 @unavailable;`,
    `    }`,
    ``,
    `    location @unavailable {`,
    locationHeaders,
    `        add_header Cache-Control "no-store" always;`,
    `        return 503;`,
    `    }`,
    `}`,
    ``,
  ].join('\n')
}

/**
 * 原子写入文件：先以独占临时文件落盘，再通过 rename 替换目标路径，避免半写入损坏配置。
 */
export async function writeFileAtomically(filePath: string, content: string): Promise<void> {
  const resolved = resolve(filePath)
  await mkdir(dirname(resolved), { recursive: true })
  const tempPath = `${resolved}.${randomUUID()}.tmp`
  let created = false

  try {
    await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' })
    created = true
    await rename(tempPath, resolved)
  } catch (error) {
    if (created || (error as NodeJS.ErrnoException | undefined)?.code !== 'EEXIST') {
      await rm(tempPath, { force: true }).catch(() => {})
    }
    throw error
  }
}

function parsePortArg(raw: string | undefined, flag: string): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error(`${flag} 必须是有效端口号（1–65535）`)
  }
  return validatePort(Number(raw), flag)
}

async function runCli(argv: string[]): Promise<number> {
  const normalizedArgv = argv[0] === '--' ? argv.slice(1) : argv
  const { values } = parseArgs({
    args: normalizedArgv,
    options: {
      domain: { type: 'string' },
      port: { type: 'string' },
      'listen-port': { type: 'string' },
      'client-max-body-size': { type: 'string' },
      noindex: { type: 'boolean', default: false },
      output: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  })

  if (values.help) {
    console.log(
      '用法：pnpm nginx:generate --domain <域名> --port <应用端口> [--listen-port <监听端口>] [--noindex] [--output <路径>]\n' +
        '生成单域名反向代理与安全响应头配置；指定 --output 时原子写入文件，否则输出到标准输出。',
    )
    return 0
  }

  if (!values.domain) {
    throw new Error('缺少必填参数 --domain')
  }
  const port = parsePortArg(values.port, '--port')
  const listenPort =
    values['listen-port'] !== undefined
      ? parsePortArg(values['listen-port'], '--listen-port')
      : undefined

  const content = renderNginxConfig({
    domain: values.domain,
    port,
    listenPort,
    noindex: values.noindex,
    clientMaxBodySize: values['client-max-body-size'],
  })

  if (values.output) {
    await writeFileAtomically(values.output, content)
    console.log(`已原子生成 NGINX 配置：${resolve(values.output)}`)
  } else {
    process.stdout.write(content)
  }

  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : '生成 NGINX 配置失败')
      process.exitCode = 1
    })
}
