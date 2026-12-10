// 浏览器端纯 TS 视觉管线：使用官方 @mediapipe/tasks-vision (WASM + GPU) 逐帧提取 33 关键点与侧面人体分割掩码。
// 抛出结构化错误码供 UI 按当前语言呈现可操作建议；支持 AbortSignal 随时取消并定期让出主线程防卡顿。

import { FilesetResolver, PoseLandmarker, type PoseLandmarkerOptions } from '@mediapipe/tasks-vision'
import { extractLumbarContourFromMask } from '../biomechanics/lumbar.ts'
import type { CameraView, Landmark, RawPoseFrame } from '../biomechanics/types.ts'
import { loadVideoElement, seekVideoElement } from './video-media.ts'

const LOCAL_WASM_ROOT = '/models/wasm'
const CDN_WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm'
const LOCAL_FULL_MODEL = '/models/pose_landmarker_full.task'
const CDN_FULL_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task'

export const MAX_CLIP_WINDOW_SEC = 45

export type PoseExtractionErrorCode =
  | 'MODEL_LOAD_FAILED'
  | 'VIDEO_LOAD_FAILED'
  | 'VIDEO_SEEK_FAILED'
  | 'VIDEO_TOO_SHORT'
  | 'POSE_NOT_DETECTED'

/** 根据片段时长自适应降低采样帧率，兼顾动作精度与浏览器推理/导出速度。 */
export function computeAdaptiveSampleFps(clipDurationSec: number): number {
  if (clipDurationSec <= 20) return 20
  if (clipDurationSec <= 35) return 15
  return 12
}

/** CPU 回退路径将 4K/高分视频按原纵横比缩放至短边 ≤ maxShortSide，避免 getImageData 白耗 CPU。 */
export function computeInferenceDimensions(
  videoWidth: number,
  videoHeight: number,
  maxShortSide = 720,
): { width: number; height: number; downscaled: boolean } {
  const w = Math.max(1, Math.round(videoWidth))
  const h = Math.max(1, Math.round(videoHeight))
  const shortSide = Math.min(w, h)
  if (shortSide <= maxShortSide) {
    return { width: w, height: h, downscaled: false }
  }
  const scale = maxShortSide / shortSide
  return {
    width: Math.max(2, Math.round(w * scale)),
    height: Math.max(2, Math.round(h * scale)),
    downscaled: true,
  }
}

/** 规范化用户选定的分析时间区间，并限制单次窗口不超过 maxWindowSec。 */
export function normalizeClipRange(
  rawDurationSec: number,
  startSec?: number,
  endSec?: number,
  maxWindowSec = MAX_CLIP_WINDOW_SEC,
): { startSec: number; endSec: number; clipped: boolean } {
  const safeDuration = Math.max(0, rawDurationSec)
  const clampedStart = Math.min(Math.max(0, startSec ?? 0), Math.max(0, safeDuration - 0.25))
  const requestedEnd =
    endSec !== undefined && Number.isFinite(endSec)
      ? Math.min(safeDuration, Math.max(clampedStart + 0.25, endSec))
      : safeDuration
  const maxEnd = Math.min(safeDuration, clampedStart + maxWindowSec)
  const finalEnd = Math.min(requestedEnd, maxEnd)
  const clipped = requestedEnd > maxEnd + 0.5
  return {
    startSec: clampedStart,
    endSec: finalEnd,
    clipped,
  }
}

export class PoseExtractionError extends Error {
  readonly code: PoseExtractionErrorCode
  constructor(code: PoseExtractionErrorCode) {
    super(code)
    this.name = 'PoseExtractionError'
    this.code = code
  }
}

export interface ExtractionProgress {
  stage: 'loading-model' | 'decoding' | 'done'
  percent: number
  currentFrame: number
  totalFrames: number
}

export interface ExtractionResult {
  frames: RawPoseFrame[]
  truncatedAtSec: number | null
  modelSource: 'local' | 'cdn'
  effectiveSampleFps: number
  clipStartSec: number
  clipEndSec: number
}

interface CachedLandmarker {
  landmarker: PoseLandmarker
  modelSource: 'local' | 'cdn'
  delegate: 'GPU' | 'CPU'
}

let cachedLandmarkerPromise: Promise<CachedLandmarker> | null = null
/** 全局单调递增时间戳（毫秒）：复用同一个 MediaPipe VIDEO 图处理多段连续视频（正面→侧面）时防止时间戳倒退报错。 */
let globalMonotonicTimestampMs = 0
/** 串行队列尾：确保取消并立刻重新上传视频时，不会并发重入同一个 PoseLandmarker 实例。 */
let extractionChain: Promise<void> = Promise.resolve()

function buildLandmarkerOptions(
  modelAssetPath: string,
  delegate: 'GPU' | 'CPU',
): PoseLandmarkerOptions {
  return {
    baseOptions: { modelAssetPath, delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
    outputSegmentationMasks: true,
    minPoseDetectionConfidence: 0.45,
    minPosePresenceConfidence: 0.45,
    minTrackingConfidence: 0.45,
  }
}

async function assetExists(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD' })
    return res.ok
  } catch {
    return false
  }
}

function hasWebGL2Support(): boolean {
  try {
    const testCanvas = document.createElement('canvas')
    return Boolean(testCanvas.getContext('webgl2'))
  } catch {
    return false
  }
}

/** 懒加载并复用单一 PoseLandmarker 实例：优先使用同源本地 WASM 与模型，未下载时回退官方 CDN 并上报来源。 */
async function getPoseLandmarker(): Promise<CachedLandmarker> {
  if (cachedLandmarkerPromise) return cachedLandmarkerPromise

  const promise: Promise<CachedLandmarker> = (async (): Promise<CachedLandmarker> => {
    const [hasLocalWasm, hasLocalModel] = await Promise.all([
      assetExists(`${LOCAL_WASM_ROOT}/vision_wasm_internal.wasm`),
      assetExists(LOCAL_FULL_MODEL),
    ])
    const modelSource: 'local' | 'cdn' = hasLocalWasm && hasLocalModel ? 'local' : 'cdn'
    try {
      const vision = await FilesetResolver.forVisionTasks(
        hasLocalWasm ? LOCAL_WASM_ROOT : CDN_WASM_ROOT,
      )
      const modelAssetPath = hasLocalModel ? LOCAL_FULL_MODEL : CDN_FULL_MODEL
      const preferredDelegate: 'GPU' | 'CPU' = hasWebGL2Support() ? 'GPU' : 'CPU'
      try {
        const landmarker = await PoseLandmarker.createFromOptions(
          vision,
          buildLandmarkerOptions(modelAssetPath, preferredDelegate),
        )
        return { landmarker, modelSource, delegate: preferredDelegate }
      } catch (gpuError) {
        if (preferredDelegate !== 'GPU') throw gpuError
        console.warn('[pose-extractor] GPU delegate initialization failed, falling back to CPU', gpuError)
        const landmarker = await PoseLandmarker.createFromOptions(
          vision,
          buildLandmarkerOptions(modelAssetPath, 'CPU'),
        )
        return { landmarker, modelSource, delegate: 'CPU' }
      }
    } catch (initError) {
      console.error('[pose-extractor] Failed to initialize MediaPipe PoseLandmarker', initError)
      throw new PoseExtractionError('MODEL_LOAD_FAILED')
    }
  })().catch((error) => {
    cachedLandmarkerPromise = null
    throw error
  })

  cachedLandmarkerPromise = promise
  return promise
}

/**
 * 在浏览器本地逐帧提取视频的 33 关键点与侧面腰椎分割轮廓。
 * 全程零视频上传；支持 startSec/endSec 区间选段、自适应降采样、4K CPU 缩放与串行防重入。
 */
export function extractPoseFramesFromVideo(params: {
  videoUrl: string
  view: CameraView
  sampleFps?: number
  startSec?: number
  endSec?: number
  maxDurationSec?: number
  onProgress?: (progress: ExtractionProgress) => void
  signal?: AbortSignal
}): Promise<ExtractionResult> {
  const run = async (): Promise<ExtractionResult> => runExtractionExclusive(params)
  const next = extractionChain.then(run, run)
  extractionChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

async function runExtractionExclusive(params: {
  videoUrl: string
  view: CameraView
  sampleFps?: number
  startSec?: number
  endSec?: number
  maxDurationSec?: number
  onProgress?: (progress: ExtractionProgress) => void
  signal?: AbortSignal
}): Promise<ExtractionResult> {
  const {
    videoUrl,
    view,
    sampleFps,
    startSec,
    endSec,
    maxDurationSec = MAX_CLIP_WINDOW_SEC,
    onProgress,
    signal,
  } = params

  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  onProgress?.({ stage: 'loading-model', percent: 5, currentFrame: 0, totalFrames: 0 })
  const { landmarker, modelSource, delegate } = await getPoseLandmarker()
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.crossOrigin = 'anonymous'

  // 无 WebGL2 环境下通过 2D Canvas 导出缩放后 ImageData 送入 MediaPipe CPU 推理，避免 4K 原图拖慢推理
  let cpuCtx: CanvasRenderingContext2D | null = null
  let inferWidth = 720
  let inferHeight = 1280

  try {
    await loadVideoElement(video, videoUrl, {
      timeoutMs: 10000,
      signal,
      createError: () => new PoseExtractionError('VIDEO_LOAD_FAILED'),
    })

    const rawDuration = video.duration || 0
    if (!Number.isFinite(rawDuration) || rawDuration <= 0.25) {
      throw new PoseExtractionError('VIDEO_TOO_SHORT')
    }
    const range = normalizeClipRange(rawDuration, startSec, endSec, maxDurationSec)
    const clipDuration = range.endSec - range.startSec
    if (clipDuration <= 0.25) {
      throw new PoseExtractionError('VIDEO_TOO_SHORT')
    }
    const truncatedAtSec = range.clipped ? maxDurationSec : null
    const effectiveSampleFps = sampleFps ?? computeAdaptiveSampleFps(clipDuration)

    const width = video.videoWidth || 720
    const height = video.videoHeight || 1280
    if (delegate === 'CPU') {
      const scaled = computeInferenceDimensions(width, height, 720)
      inferWidth = scaled.width
      inferHeight = scaled.height
      const cpuCanvas = document.createElement('canvas')
      cpuCanvas.width = inferWidth
      cpuCanvas.height = inferHeight
      cpuCtx = cpuCanvas.getContext('2d', { willReadFrequently: true })
    }
    const totalFrames = Math.max(1, Math.floor(clipDuration * effectiveSampleFps))
    const frames: RawPoseFrame[] = []
    // 新视频起始基准严格高于历史最大时间戳，确保跨视频复用 PoseLandmarker 不触发 Packet timestamp mismatch
    const baseTimestampMs = globalMonotonicTimestampMs + 100

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const relativeSec = i / effectiveSampleFps
      const timeSec = range.startSec + relativeSec
      await seekVideoElement(video, timeSec, {
        timeoutMs: 5000,
        signal,
        createError: () => new PoseExtractionError('VIDEO_SEEK_FAILED'),
      })

      const timestampMs = Math.max(
        globalMonotonicTimestampMs + 1,
        baseTimestampMs + Math.round(relativeSec * 1000),
      )
      globalMonotonicTimestampMs = timestampMs

      let inputFrame: HTMLVideoElement | ImageData = video
      if (delegate === 'CPU' && cpuCtx) {
        cpuCtx.drawImage(video, 0, 0, inferWidth, inferHeight)
        inputFrame = cpuCtx.getImageData(0, 0, inferWidth, inferHeight)
      }
      const result = landmarker.detectForVideo(inputFrame, timestampMs)
      const rawPose = result.landmarks?.[0]

      let lumbarContour = null
      const mask = result.segmentationMasks?.[0]
      try {
        if (rawPose && rawPose.length >= 33) {
          const landmarks: Landmark[] = rawPose.map((p) => ({
            x: p.x,
            y: p.y,
            z: p.z,
            visibility: p.visibility ?? 0.9,
          }))

          if (view === 'side' && mask) {
            const floatMask = mask.getAsFloat32Array()
            lumbarContour = extractLumbarContourFromMask(
              floatMask,
              mask.width,
              mask.height,
              landmarks,
            )
          }

          frames.push({
            frameIndex: frames.length,
            timeSec,
            width,
            height,
            landmarks,
            lumbarContour,
          })
        }
      } finally {
        mask?.close()
      }

      onProgress?.({
        stage: 'decoding',
        percent: Math.round(15 + ((i + 1) / totalFrames) * 80),
        currentFrame: i + 1,
        totalFrames,
      })

      // 每 2 帧主动让出一次事件循环，保持取消按钮与进度条响应流畅
      if (i % 2 === 1) {
        await new Promise((r) => setTimeout(r, 0))
      }
    }

    if (frames.length < 8) {
      throw new PoseExtractionError('POSE_NOT_DETECTED')
    }

    onProgress?.({ stage: 'done', percent: 100, currentFrame: totalFrames, totalFrames })
    return {
      frames,
      truncatedAtSec,
      modelSource,
      effectiveSampleFps,
      clipStartSec: range.startSec,
      clipEndSec: range.endSec,
    }
  } finally {
    video.src = ''
    video.load()
  }
}
