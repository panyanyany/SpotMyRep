import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyPassword } from '../../src/server/auth.ts'
import { resolveDevPorts } from '../../scripts/dev.ts'
import { findDuplicateEnvKeys, runDoctor } from '../../scripts/doctor.ts'
import { resolvePasswordInput } from '../../scripts/hash-password.ts'
import {
  renderNginxConfig,
  validateDomain,
  writeFileAtomically,
} from '../../scripts/nginx-generate.ts'
import { parseSetupModelsArgs, setupModels } from '../../scripts/setup-models.ts'

const STRONG_SECRET = 'k9X2pQ7mW4vL8nR5tY1bC6fH3jD0zA9eK4uP2wM7sN8xV6cB'
const SECRET_PASSWORD = 'UltraSecretPassword!987654321'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'scaffold-ops-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('ops: doctor 环境变量与运行体检', () => {
  it('能检测 .env 文件中的重复键并忽略注释与空行', () => {
    const raw = [
      '# 注释行',
      'PORT=3000',
      'export SESSION_SECRET=abc',
      '',
      'PORT=4000',
      'AUTH_USERNAME=admin',
      'SESSION_SECRET=def',
      'PORT=5000',
    ].join('\n')

    expect(findDuplicateEnvKeys(raw)).toEqual(['PORT', 'SESSION_SECRET'])
  })

  it('缺少必填变量或 SESSION_SECRET 过弱时返回非 0 且绝不回显密码与密钥原文', async () => {
    const dir = await createTempDir()
    const envPath = join(dir, '.env')
    const weakSecret = 'weak-secret-should-never-echo'
    await writeFile(
      envPath,
      [
        `SESSION_SECRET=${weakSecret}`,
        'AUTH_USERNAME=admin',
        `AUTH_PASSWORD=${SECRET_PASSWORD}`,
      ].join('\n'),
      'utf8',
    )

    const result = await runDoctor({
      envFile: envPath,
      env: {},
      nodeVersion: '24.15.0',
    })

    expect(result.ok).toBe(false)
    expect(result.exitCode).toBe(1)
    expect(result.items.some((item) => item.level === 'error' && item.key === 'SESSION_SECRET')).toBe(
      true,
    )
    expect(result.output).toContain('SESSION_SECRET')
    expect(result.output).not.toContain(weakSecret)
    expect(result.output).not.toContain(SECRET_PASSWORD)
  })

  it('检测到 .env 重复键时返回非 0 并明确报告重复变量名', async () => {
    const dir = await createTempDir()
    const envPath = join(dir, '.env')
    await writeFile(
      envPath,
      [
        `SESSION_SECRET=${STRONG_SECRET}`,
        'AUTH_USERNAME=admin',
        `AUTH_PASSWORD=${SECRET_PASSWORD}`,
        'PORT=3000',
        'PORT=3001',
      ].join('\n'),
      'utf8',
    )

    const result = await runDoctor({
      envFile: envPath,
      env: {},
      nodeVersion: '24.15.0',
    })

    expect(result.ok).toBe(false)
    expect(result.exitCode).toBe(1)
    expect(result.items.some((item) => item.level === 'error' && item.key === 'PORT')).toBe(true)
    expect(result.output).not.toContain(STRONG_SECRET)
    expect(result.output).not.toContain(SECRET_PASSWORD)
  })

  it('合法配置通过体检且进程环境变量优先覆盖 .env，同时零密钥泄露', async () => {
    const dir = await createTempDir()
    const envPath = join(dir, '.env')
    await writeFile(
      envPath,
      [
        'SESSION_SECRET=replace-with-a-random-secret-at-least-32-chars-long',
        'AUTH_USERNAME=admin',
        `AUTH_PASSWORD=${SECRET_PASSWORD}`,
      ].join('\n'),
      'utf8',
    )

    const result = await runDoctor({
      envFile: envPath,
      env: { SESSION_SECRET: STRONG_SECRET },
      nodeVersion: '24.15.0',
    })

    expect(result.ok).toBe(true)
    expect(result.exitCode).toBe(0)
    expect(result.output).not.toContain(STRONG_SECRET)
    expect(result.output).not.toContain(SECRET_PASSWORD)
  })

  it('支持通过 --url 探测 /api/health 并在非 200 或 Node 低于 22 时报错', async () => {
    const dir = await createTempDir()
    const envPath = join(dir, '.env')
    await writeFile(
      envPath,
      [
        `SESSION_SECRET=${STRONG_SECRET}`,
        'AUTH_USERNAME=admin',
        `AUTH_PASSWORD=${SECRET_PASSWORD}`,
      ].join('\n'),
      'utf8',
    )

    let requestedUrl = ''
    let requestedRedirect: RequestRedirect | undefined
    const okResult = await runDoctor({
      envFile: envPath,
      env: {},
      nodeVersion: '24.15.0',
      url: 'https://preview.example.com',
      fetcher: async (input, init) => {
        requestedUrl = String(input)
        requestedRedirect = init?.redirect
        return new Response(JSON.stringify({ ok: true, env: 'production' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })

    expect(okResult.ok).toBe(true)
    expect(requestedUrl).toBe('https://preview.example.com/api/health')
    expect(requestedRedirect).toBe('error')

    const oldNodeResult = await runDoctor({
      envFile: envPath,
      env: {},
      nodeVersion: '18.20.0',
    })
    expect(oldNodeResult.ok).toBe(false)
    expect(oldNodeResult.items.some((item) => item.level === 'error' && item.key === 'node')).toBe(
      true,
    )

    const node20Result = await runDoctor({
      envFile: envPath,
      env: {},
      nodeVersion: '20.19.0',
    })
    expect(node20Result.ok).toBe(false)
    expect(node20Result.items.some((item) => item.level === 'error' && item.key === 'node')).toBe(
      true,
    )
  })
})

describe('ops: nginx:generate 单域名安全反代配置生成', () => {
  it('严格拒绝包含空白、分号、换行、斜杠或控制字符的恶意域名', () => {
    const malicious = [
      '',
      'example.com; root /etc;',
      'app.example.com\nadd_header X-Evil 1;',
      'app.example.com\r\nreturn 200;',
      'app example.com',
      'app.example.com/admin',
      'app.example.com\x00.evil.com',
      '-bad.example.com',
      'bad-.example.com',
      '127.0.0.1',
      'localhost',
    ]

    for (const input of malicious) {
      expect(() => validateDomain(input), `应当拒绝非法域名: ${JSON.stringify(input)}`).toThrow()
    }

    expect(validateDomain('App.Example.COM')).toBe('app.example.com')
    expect(validateDomain('sub-1.my-site.io')).toBe('sub-1.my-site.io')
  })

  it('正常渲染单域名 upstream、安全指令、隐藏文件拦截与单向反代头', () => {
    const conf = renderNginxConfig({
      domain: 'demo.example.com',
      port: 3100,
      upstreamName: 'scaffold_demo',
    })

    expect(conf).toContain('upstream scaffold_demo {')
    expect(conf).toContain('server 127.0.0.1:3100;')
    expect(conf).toContain('keepalive 16;')
    expect(conf).toContain('server_name demo.example.com;')
    expect(conf).toContain('server_tokens off;')
    expect(conf).toContain('autoindex off;')
    expect(conf).toContain('disable_symlinks on;')
    expect(conf).toContain('absolute_redirect off;')
    expect(conf).toContain('location ~ (^|/)\\. { return 404; }')
    expect(conf).toContain('add_header X-Frame-Options "SAMEORIGIN" always;')
    expect(conf).not.toContain('add_header X-Frame-Options "DENY"')
    expect(conf).toContain('proxy_hide_header X-Frame-Options;')
    expect(conf).toContain('proxy_hide_header X-Content-Type-Options;')
    expect(conf).toContain('proxy_hide_header Referrer-Policy;')
    expect(conf).toContain('proxy_pass http://scaffold_demo;')
    expect(conf).toContain('proxy_http_version 1.1;')
    expect(conf).toContain('proxy_set_header Connection "";')
    expect(conf).toContain('proxy_set_header Host $host;')
    expect(conf).toContain('proxy_set_header X-Real-IP $remote_addr;')
    expect(conf).toContain('proxy_set_header X-Forwarded-For "";')
    expect(conf).toContain('proxy_set_header X-Forwarded-Proto $scheme;')
    expect(conf).toContain('proxy_connect_timeout 2s;')
    expect(conf).toContain('proxy_read_timeout 60s;')
    expect(conf).toContain('error_page 502 503 504 =503 @unavailable;')
    expect(conf).not.toContain('X-Robots-Tag')
  })

  it('开启 noindex 时在 server 与子 location 块均输出 X-Robots-Tag noindex, nofollow', () => {
    const conf = renderNginxConfig({
      domain: 'preview.example.com',
      port: 3000,
      noindex: true,
    })

    const matches = conf.match(/add_header X-Robots-Tag "noindex, nofollow" always;/g) ?? []
    expect(matches.length).toBeGreaterThanOrEqual(3)
    expect(conf).toContain('location @unavailable {')
  })

  it('支持原子写盘并覆盖旧文件，且不残留临时文件', async () => {
    const dir = await createTempDir()
    const target = join(dir, 'nested', 'site.conf')

    await writeFileAtomically(target, '# v1\n')
    expect(await readFile(target, 'utf8')).toBe('# v1\n')

    await writeFileAtomically(target, '# v2\n')
    expect(await readFile(target, 'utf8')).toBe('# v2\n')

    const entries = await readdir(join(dir, 'nested'))
    expect(entries).toEqual(['site.conf'])
  })
})

describe('ops: ecosystem.config.cjs、hash-password 与 dev 启动配置', () => {
  it('PM2 模板导出单进程配置、不内嵌凭据并启用 --env-file 与 pmx: false', () => {
    const previousSecret = process.env.SESSION_SECRET
    const previousPassword = process.env.AUTH_PASSWORD
    process.env.SESSION_SECRET = STRONG_SECRET
    process.env.AUTH_PASSWORD = SECRET_PASSWORD

    try {
      const require = createRequire(import.meta.url)
      const configPath = resolve(import.meta.dirname, '../../ops/ecosystem.config.cjs')
      delete require.cache[configPath]
      const ecosystem = require(configPath) as { apps: Array<Record<string, unknown>> }

      expect(Array.isArray(ecosystem.apps)).toBe(true)
      expect(ecosystem.apps).toHaveLength(1)

      const app = ecosystem.apps[0]
      expect(String(app.script)).toMatch(/dist\/server\/main\.mjs$/)
      expect(app.pmx).toBe(false)
      expect(app.exec_mode).toBe('fork')
      expect(app.instances).toBe(1)
      expect(app.kill_timeout).toBe(30000)

      const nodeArgs = app.node_args as string[]
      expect(Array.isArray(nodeArgs)).toBe(true)
      expect(nodeArgs.some((arg) => arg.startsWith('--env-file=') && arg.endsWith('.env'))).toBe(
        true,
      )

      const env = app.env as Record<string, string | undefined>
      expect(env.NODE_ENV).toBe('production')
      expect(env.SESSION_SECRET).toBeUndefined()
      expect(env.AUTH_PASSWORD).toBeUndefined()
      expect(env.AUTH_USERS).toBeUndefined()
      expect(env.AUTH_USERNAME).toBeUndefined()

      const filterEnv = app.filter_env as string[]
      expect(filterEnv).toContain('SESSION_SECRET')
      expect(filterEnv).toContain('AUTH_PASSWORD')
    } finally {
      if (previousSecret === undefined) delete process.env.SESSION_SECRET
      else process.env.SESSION_SECRET = previousSecret
      if (previousPassword === undefined) delete process.env.AUTH_PASSWORD
      else process.env.AUTH_PASSWORD = previousPassword
    }
  })

  it('hash-password 支持从 CLI 参数、环境变量或 stdin 解析明文并可生成合法 scrypt 哈希', () => {
    const fromArg = resolvePasswordInput([SECRET_PASSWORD], {}, '')
    expect(fromArg.plain).toBe(SECRET_PASSWORD)
    expect(fromArg.hash.startsWith('scrypt:')).toBe(true)
    expect(verifyPassword(SECRET_PASSWORD, fromArg.hash)).toBe(true)
    expect(fromArg.hash).not.toContain(SECRET_PASSWORD)

    const fromEnv = resolvePasswordInput([], { PASSWORD: 'EnvPassword#123' }, '')
    expect(verifyPassword('EnvPassword#123', fromEnv.hash)).toBe(true)

    const fromStdin = resolvePasswordInput([], {}, 'StdinPassword#456\n')
    expect(verifyPassword('StdinPassword#456', fromStdin.hash)).toBe(true)

    expect(() => resolvePasswordInput([], {}, '   \n')).toThrow()
  })

  it('dev 脚本按优先级解析前后端端口供 Vite /api 代理使用', () => {
    expect(resolveDevPorts({}, 'PORT=3100\n')).toEqual({ apiPort: '3100', clientPort: '5173' })
    expect(resolveDevPorts({ PORT: '3200' }, 'PORT=3100\n')).toEqual({
      apiPort: '3200',
      clientPort: '5173',
    })
    expect(resolveDevPorts({ API_PORT: '3300', CLIENT_PORT: '5174' }, 'PORT=3100\n')).toEqual({
      apiPort: '3300',
      clientPort: '5174',
    })
    expect(resolveDevPorts({})).toEqual({ apiPort: '3000', clientPort: '5173' })
  })

  it('doctor 在 personal-computer 零 .env 模式下体检通过并正确标记免登录模式', async () => {
    const dir = await createTempDir()
    const res = await runDoctor({
      cwd: dir,
      env: { HOST_KIND: 'personal-computer', APP_ENV: 'development', HOST: '127.0.0.1' },
      nodeVersion: '24.15.0',
    })
    expect(res.ok).toBe(true)
    expect(
      res.items.some((i) => i.key === 'config' && i.level === 'pass' && i.message.includes('本机免登录')),
    ).toBe(true)
  })

  it('setup:models 兼容前导 -- 参数、原子写入并拒绝空响应体', async () => {
    expect(parseSetupModelsArgs(['--', '--heavy', '--force'])).toEqual({
      variant: 'heavy',
      force: true,
      help: false,
    })
    expect(parseSetupModelsArgs(['-h'])).toEqual({
      variant: 'full',
      force: false,
      help: true,
    })

    const root = await createTempDir()
    const wasmDir = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm')
    await mkdir(wasmDir, { recursive: true })
    await writeFile(join(wasmDir, 'vision_wasm_internal.wasm'), 'wasm-bytes', 'utf8')

    // 首次原子下载成功
    const first = await setupModels({
      root,
      variant: 'full',
      fetchImpl: async () => new Response('fake-model-payload', { status: 200 }),
    })
    expect(first.skippedDownload).toBe(false)
    expect(await readFile(first.modelTargetPath, 'utf8')).toBe('fake-model-payload')

    // 已存在非空文件时跳过下载
    let called = false
    const second = await setupModels({
      root,
      variant: 'full',
      fetchImpl: async () => {
        called = true
        return new Response('should-not-fetch', { status: 200 })
      },
    })
    expect(second.skippedDownload).toBe(true)
    expect(called).toBe(false)

    // 强制更新遇空响应体抛错且不破坏既有模型文件
    await expect(
      setupModels({
        root,
        variant: 'full',
        force: true,
        fetchImpl: async () => new Response('', { status: 200 }),
      }),
    ).rejects.toThrow('下载模型内容为空')
    expect(await readFile(first.modelTargetPath, 'utf8')).toBe('fake-model-payload')
  })
})


