#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

export interface DevPorts {
  apiPort: string
  clientPort: string
}

const DEFAULT_API_PORT = '3000'
const DEFAULT_CLIENT_PORT = '5173'
const FORCE_KILL_TIMEOUT_MS = 5000

/**
 * 解析开发态后端与前端端口：进程环境（API_PORT / PORT）优先于 `.env` 中的 PORT，确保 Vite `/api` 代理目标一致。
 */
export function resolveDevPorts(
  env: Record<string, string | undefined> = process.env,
  envFileText?: string,
): DevPorts {
  let filePort: string | undefined
  if (envFileText) {
    const parsed = parseEnv(envFileText) as Record<string, string | undefined>
    filePort = parsed.PORT?.trim() || undefined
  }

  const apiPort = env.API_PORT?.trim() || env.PORT?.trim() || filePort || DEFAULT_API_PORT
  const clientPort = env.CLIENT_PORT?.trim() || DEFAULT_CLIENT_PORT
  return { apiPort, clientPort }
}

function resolveLocalBinary(root: string, binName: string): string {
  const localBin = resolve(root, 'node_modules/.bin', binName)
  return existsSync(localBin) ? localBin : binName
}

function isProcessAlive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null
}

/**
 * 一条命令同时启动后端（tsx watch）与前端（Vite），统一处理 SIGINT/SIGTERM 并在任一子进程异常退出时优雅回收另一进程。
 */
export function startDevServers(root = process.cwd()): void {
  const envFilePath = resolve(root, '.env')
  const hasEnvFile = existsSync(envFilePath)
  const envFileText = hasEnvFile ? readFileSync(envFilePath, 'utf8') : undefined
  const { apiPort, clientPort } = resolveDevPorts(process.env, envFileText)

  const tsxBin = resolveLocalBinary(root, 'tsx')
  const viteBin = resolveLocalBinary(root, 'vite')
  const serverArgs = hasEnvFile
    ? ['watch', `--env-file=${envFilePath}`, 'src/server/main.ts']
    : ['watch', 'src/server/main.ts']

  const hasExternalAuthEnv = Boolean(
    process.env.HOST_KIND?.trim() ||
      process.env.SESSION_SECRET?.trim() ||
      process.env.AUTH_USERNAME?.trim() ||
      process.env.AUTH_PASSWORD?.length ||
      process.env.AUTH_USERS?.trim(),
  )
  // 开源用户在本机直接 clone 后无 `.env` 运行 `pnpm dev` 时，自动以 personal-computer 本地免登录模式启动。
  const serverEnv: NodeJS.ProcessEnv = { ...process.env, PORT: apiPort }
  if (!hasEnvFile && !hasExternalAuthEnv) {
    serverEnv.HOST_KIND = 'personal-computer'
    console.log('[dev] 未检测到 .env，已启用本机 personal-computer 免登录开发模式（仅监听 127.0.0.1）。')
  }

  const serverChild = spawn(tsxBin, serverArgs, {
    cwd: root,
    stdio: 'inherit',
    env: serverEnv,
  })
  const clientChild = spawn(viteBin, ['--port', clientPort], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, API_PORT: apiPort },
  })

  const children = [
    { name: 'server', process: serverChild },
    { name: 'client', process: clientChild },
  ]

  let shuttingDown = false
  let finalExitCode = 0
  let exitedCount = 0
  let forceKillTimer: NodeJS.Timeout | undefined

  const shutdown = (exitCode: number, signal: NodeJS.Signals = 'SIGTERM') => {
    if (shuttingDown) return
    shuttingDown = true
    finalExitCode = exitCode

    for (const child of children) {
      if (isProcessAlive(child.process)) {
        child.process.kill(signal)
      }
    }

    forceKillTimer = setTimeout(() => {
      for (const child of children) {
        if (isProcessAlive(child.process)) {
          child.process.kill('SIGKILL')
        }
      }
    }, FORCE_KILL_TIMEOUT_MS)
    forceKillTimer.unref()
  }

  for (const child of children) {
    child.process.on('error', (error) => {
      console.error(`[dev] 启动 ${child.name} 失败：${error.message}`)
      shutdown(1)
    })

    child.process.on('exit', (code, signal) => {
      exitedCount += 1
      if (!shuttingDown) {
        const abnormalCode = typeof code === 'number' && code !== 0 ? code : 1
        console.error(
          `[dev] ${child.name} 进程意外退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}），正在停止其余开发进程...`,
        )
        shutdown(abnormalCode)
      }

      if (exitedCount === children.length) {
        if (forceKillTimer) clearTimeout(forceKillTimer)
        process.exitCode = finalExitCode
      }
    })
  }

  process.once('SIGINT', () => shutdown(0, 'SIGINT'))
  process.once('SIGTERM', () => shutdown(0, 'SIGTERM'))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  startDevServers()
}
