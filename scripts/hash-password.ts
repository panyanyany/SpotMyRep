#!/usr/bin/env node
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashPassword } from '../src/server/auth.ts'

export interface PasswordHashResult {
  plain: string
  hash: string
}

/**
 * 按优先级（CLI 参数 > 环境变量 `PASSWORD` > stdin）解析明文密码并生成 scrypt 哈希。
 * 绝不在异常信息中回显密码原文。
 */
export function resolvePasswordInput(
  args: string[],
  env: Record<string, string | undefined>,
  stdinText: string,
): PasswordHashResult {
  const positional = args.filter((arg) => !arg.startsWith('-'))
  const plain =
    positional.length > 0
      ? positional[0]
      : typeof env.PASSWORD === 'string' && env.PASSWORD.length > 0
        ? env.PASSWORD
        : stdinText.replace(/\r?\n$/, '')

  if (plain.trim().length === 0) {
    throw new Error('缺少非空密码输入（请通过 stdin、PASSWORD 环境变量或命令参数提供）')
  }

  return {
    plain,
    hash: hashPassword(plain),
  }
}

async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) {
    return ''
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function runCli(argv: string[]): Promise<number> {
  const normalizedArgv = argv[0] === '--' ? argv.slice(1) : argv
  if (normalizedArgv.includes('--help') || normalizedArgv.includes('-h')) {
    console.log(
      '用法：echo -n "your-password" | pnpm -s hash-password\n' +
        '  或：PASSWORD="your-password" pnpm -s hash-password\n' +
        '  或：pnpm -s hash-password "your-password"\n' +
        '输出 scrypt:<saltHex>:<hashHex>，可直接填入 .env 的 AUTH_PASSWORD 或 AUTH_USERS。',
    )
    return 0
  }

  const stdinText =
    normalizedArgv.length === 0 && !process.env.PASSWORD ? await readStdinText() : ''
  const { hash } = resolvePasswordInput(normalizedArgv, process.env, stdinText)
  process.stdout.write(`${hash}\n`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : '密码哈希生成失败')
      process.exitCode = 1
    })
}
