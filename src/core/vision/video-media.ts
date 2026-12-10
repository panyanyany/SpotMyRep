// 共享浏览器视频加载与跳帧工具：统一处理同时间戳短路、AbortSignal 及时中断、错误与超时清理，
// 消除 pose-extractor / video-exporter / PrintableReport 三处重复实现与首末帧 seeked 死等超时问题。

function createAbortError(): DOMException {
  return new DOMException('Aborted', 'AbortError')
}

export interface VideoProbeInfo {
  durationSec: number
  width: number
  height: number
}

/** 快速探测本地视频时长与分辨率（仅加载首帧元数据，通常 < 100ms，用于超长视频选段判定）。 */
export async function probeVideoMetadata(
  src: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<VideoProbeInfo> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'
  video.crossOrigin = 'anonymous'
  try {
    await loadVideoElement(video, src, {
      timeoutMs: options.timeoutMs ?? 10000,
      signal: options.signal,
      createError: () => new Error('VIDEO_PROBE_FAILED'),
    })
    return {
      durationSec: Number.isFinite(video.duration) ? video.duration : 0,
      width: video.videoWidth || 720,
      height: video.videoHeight || 1280,
    }
  } finally {
    video.src = ''
    video.load()
  }
}

/** 加载视频元数据与首帧可用状态，支持超时与 AbortSignal 立即中断。 */
export function loadVideoElement(
  video: HTMLVideoElement,
  src: string,
  options: {
    timeoutMs?: number
    signal?: AbortSignal
    createError: () => Error
  },
): Promise<void> {
  const { timeoutMs = 10000, signal, createError } = options
  if (signal?.aborted) return Promise.reject(createAbortError())

  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup()
      reject(createError())
    }, timeoutMs)

    const onReady = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(createError())
    }
    const onAbort = () => {
      cleanup()
      reject(createAbortError())
    }
    const cleanup = () => {
      window.clearTimeout(timer)
      video.removeEventListener('loadeddata', onReady)
      video.removeEventListener('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }

    video.addEventListener('loadeddata', onReady, { once: true })
    video.addEventListener('error', onError, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })
    video.src = src
    video.load()
  })
}

/**
 * 将视频安全跳帧到指定时间戳：
 * - 当目标时间已与 currentTime 几乎重合且已有解码画面时直接短路，避免浏览器不派发 seeked 导致死等；
 * - 响应 AbortSignal 立即中断并清理全部监听与定时器。
 */
export function seekVideoElement(
  video: HTMLVideoElement,
  timeSec: number,
  options: {
    timeoutMs?: number
    signal?: AbortSignal
    createError: () => Error
  },
): Promise<void> {
  const { timeoutMs = 5000, signal, createError } = options
  if (signal?.aborted) return Promise.reject(createAbortError())

  const maxTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.max(0, video.duration - 0.01) : timeSec
  const targetTime = Math.min(Math.max(0, timeSec), maxTime)

  if (Math.abs(video.currentTime - targetTime) < 1e-4 && video.readyState >= 2) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup()
      reject(createError())
    }, timeoutMs)

    const onSeeked = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(createError())
    }
    const onAbort = () => {
      cleanup()
      reject(createAbortError())
    }
    const cleanup = () => {
      window.clearTimeout(timer)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }

    video.addEventListener('seeked', onSeeked, { once: true })
    video.addEventListener('error', onError, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })
    video.currentTime = targetTime
  })
}
