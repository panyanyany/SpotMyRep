#!/usr/bin/env node
// 同步本地 MediaPipe WASM 运行时并按需下载 Pose Landmarker 模型文件，保证断网或弱网环境也能同源加载。

import { cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const MODEL_URLS = {
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  heavy:
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task',
} as const

export type ModelVariant = keyof typeof MODEL_URLS

export interface SetupModelsCliArgs {
  variant: ModelVariant
  force: boolean
  help: boolean
}

/** 解析命令行参数，兼容 pnpm run setup:models -- --heavy 传入的前导 '--'。 */
export function parseSetupModelsArgs(argv: string[]): SetupModelsCliArgs {
  const normalized = argv[0] === '--' ? argv.slice(1) : argv
  const { values } = parseArgs({
    args: normalized,
    options: {
      heavy: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  })
  return {
    variant: values.heavy ? 'heavy' : 'full',
    force: values.force,
    help: values.help,
  }
}

/** 原子下载文件：先写同目录临时文件并校验非空，再 rename 到目标路径，避免中断残留半截损坏模型。 */
async function downloadFileAtomic(
  url: string,
  targetPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) {
    throw new Error(`下载模型失败（HTTP ${response.status}）：${url}`)
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength === 0) {
    throw new Error(`下载模型内容为空：${url}`)
  }
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(tmpPath, buffer)
    renameSync(tmpPath, targetPath)
  } catch (error) {
    rmSync(tmpPath, { force: true })
    throw error
  }
}

export async function setupModels(options: {
  root?: string
  variant?: ModelVariant
  force?: boolean
  fetchImpl?: typeof fetch
} = {}): Promise<{ skippedDownload: boolean; modelTargetPath: string }> {
  const root = options.root ?? process.cwd()
  const variant = options.variant ?? 'full'
  const modelsDir = resolve(root, 'public/models')
  const wasmTargetDir = resolve(modelsDir, 'wasm')
  const wasmSourceDir = resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm')

  mkdirSync(wasmTargetDir, { recursive: true })

  if (existsSync(wasmSourceDir)) {
    cpSync(wasmSourceDir, wasmTargetDir, { recursive: true })
    console.log(`[setup:models] 已同步 MediaPipe WASM 到 ${wasmTargetDir}`)
  } else {
    throw new Error('未找到 node_modules/@mediapipe/tasks-vision/wasm，请先运行 pnpm install')
  }

  const fileName = `pose_landmarker_${variant}.task`
  const modelTargetPath = resolve(modelsDir, fileName)
  if (!options.force && existsSync(modelTargetPath) && statSync(modelTargetPath).size > 0) {
    console.log(`[setup:models] 模型已存在，跳过下载：${modelTargetPath}`)
    return { skippedDownload: true, modelTargetPath }
  }

  console.log(`[setup:models] 正在下载 ${fileName}...`)
  await downloadFileAtomic(MODEL_URLS[variant], modelTargetPath, options.fetchImpl)
  console.log(`[setup:models] 下载完成：${modelTargetPath}`)
  return { skippedDownload: false, modelTargetPath }
}

async function runCli(argv: string[]): Promise<void> {
  const parsed = parseSetupModelsArgs(argv)
  if (parsed.help) {
    console.log(
      '用法: pnpm run setup:models [-- --heavy] [-- --force]\n  --heavy  下载精度更高的 pose_landmarker_heavy.task\n  --force  强制重新下载覆盖已有模型文件',
    )
    return
  }
  await setupModels({
    variant: parsed.variant,
    force: parsed.force,
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runCli(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`[setup:models] 失败：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
