// 单进程同源 Node 服务入口：加载校验环境变量、装配 Hono 应用并托管前端构建产物与 /api/* 接口。

import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getRequestListener } from '@hono/node-server'
import { createApp } from './app.ts'
import { ConfigValidationError, loadServerConfig, type ServerConfig } from './config.ts'
import { applySecurityHeaders } from './security.ts'
import { newRequestId, REQUEST_ID_HEADER, writeTextLog } from './text-log.ts'

const HTTP_REQUEST_TIMEOUT_MS = 30_000
const HTTP_HEADERS_TIMEOUT_MS = 15_000
const SHUTDOWN_DRAIN_TIMEOUT_MS = 10_000

export interface RunningServer {
  host: string
  port: number
  close: () => Promise<void>
}

export interface StartServerOptions {
  config: ServerConfig
  clientDistDir?: string
  shutdownTimeoutMs?: number
}

/**
 * 启动单进程 Node HTTP 服务器并返回受控关闭句柄（供主入口与集成验收复用）。
 */
export async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const { config } = options
  const clientDistDir = path.resolve(options.clientDistDir ?? path.join(process.cwd(), 'dist/client'))
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? SHUTDOWN_DRAIN_TIMEOUT_MS
  const remoteAddresses = new WeakMap<Request, string | null>()

  const app = createApp({
    config,
    clientDistDir,
    getRemoteAddress: (request) => remoteAddresses.get(request) ?? null,
  })

  const listener = getRequestListener(
    (request, bindings) => {
      remoteAddresses.set(request, bindings.incoming.socket.remoteAddress ?? null)
      return app.fetch(request)
    },
    {
      overrideGlobalObjects: false,
      errorHandler(error) {
        const requestId = newRequestId()
        writeTextLog('ERROR', 'server', 'http.unhandled', 'HTTP 监听层捕获未处理异常', {
          reference: requestId,
          error,
        })
        const headers = new Headers({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          [REQUEST_ID_HEADER]: requestId,
        })
        applySecurityHeaders(headers)
        return new Response(JSON.stringify({ error: 'internal_error' }), {
          status: 500,
          headers,
        })
      },
    },
  )

  const server = createServer(
    {
      requestTimeout: HTTP_REQUEST_TIMEOUT_MS,
      headersTimeout: HTTP_HEADERS_TIMEOUT_MS,
    },
    listener,
  )

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(config.port, config.host)
  })

  server.on('error', (error) => {
    writeTextLog('ERROR', 'server', 'http.server_error', 'HTTP 服务器运行异常', { error })
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('未能获取 HTTP 服务器监听地址')
  }

  let closing: Promise<void> | null = null
  const close = (): Promise<void> => {
    if (!closing) {
      closing = new Promise<void>((resolve, reject) => {
        // 先拒绝新连接并排空在途请求；超时后强断并报告失败，避免假装优雅退出。
        const timer = setTimeout(() => {
          server.closeAllConnections()
          reject(new Error('HTTP 停机排空超时'))
        }, shutdownTimeoutMs)
        timer.unref()

        server.close((error) => {
          clearTimeout(timer)
          if (error) reject(error)
          else resolve()
        })
        server.closeIdleConnections()
      })
    }
    return closing
  }

  const hasClientBundle = existsSync(path.join(clientDistDir, 'index.html'))
  writeTextLog('INFO', 'server', 'startup.ready', '单进程 HTTP 服务已启动', {
    details: [
      `监听：http://${config.host}:${address.port}`,
      `环境：${config.appEnv}，全站锁：${config.authRequireAll ? '开启' : '关闭'}，可信代理：${config.trustedProxy ? '开启' : '关闭'}`,
      `账号数：${config.accounts.length}，前端静态目录：${hasClientBundle ? '已就绪' : '未构建（仅 API 模式）'}`,
    ],
  })

  return {
    host: config.host,
    port: address.port,
    close,
  }
}

/**
 * 进程主入口：fail-closed 校验配置并注册 SIGINT/SIGTERM 优雅停机排空。
 */
async function main(): Promise<void> {
  let config: ServerConfig
  try {
    config = loadServerConfig(process.env)
  } catch (error) {
    if (error instanceof ConfigValidationError) {
      // ConfigValidationError 仅包含变量名与原因，不含任何密钥或密码原文。
      writeTextLog('ERROR', 'server', 'startup.config_invalid', '环境变量校验失败，服务拒绝启动', {
        details: error.issues.map((issue) => `${issue.variable}: ${issue.message}`),
      })
    } else {
      writeTextLog('ERROR', 'server', 'startup.config_failed', '加载服务端配置时发生未知错误', {
        error,
      })
    }
    process.exit(1)
  }

  let running: RunningServer
  try {
    running = await startServer({ config })
  } catch (error) {
    writeTextLog('ERROR', 'server', 'startup.listen_failed', 'HTTP 服务启动监听失败', { error })
    process.exit(1)
  }

  let shuttingDown = false
  const handleShutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return
    shuttingDown = true
    writeTextLog('INFO', 'server', 'shutdown.begin', `收到 ${signal}，开始排空连接并退出`)
    void running
      .close()
      .then(() => {
        writeTextLog('INFO', 'server', 'shutdown.complete', 'HTTP 服务已完成优雅停机')
        process.exit(0)
      })
      .catch((error) => {
        writeTextLog('ERROR', 'server', 'shutdown.failed', 'HTTP 服务优雅停机失败', { error })
        process.exit(1)
      })
  }

  process.once('SIGINT', () => handleShutdown('SIGINT'))
  process.once('SIGTERM', () => handleShutdown('SIGTERM'))
}

const currentFilePath = fileURLToPath(import.meta.url)
const isDirectEntry =
  (typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === currentFilePath) ||
  (typeof process.env.pm_exec_path === 'string' && path.resolve(process.env.pm_exec_path) === currentFilePath)

if (isDirectEntry) {
  void main()
}
