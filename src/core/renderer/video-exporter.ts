// 纯浏览器端 1080×1566 竖版标注视频导出器：优先使用 WebCodecs + mp4-muxer 输出原生 H.264 MP4，兼容环境回退 MediaRecorder。
// 增加 seekVideo 错误监听与超时防死锁、事件循环让帧以及结构化错误码。

import { ArrayBufferTarget, Muxer } from 'mp4-muxer'
import type { LocaleCode, ViewAnalysisResult } from '../biomechanics/types.ts'
import { loadVideoElement, seekVideoElement } from '../vision/video-media.ts'
import { renderFullExportFrame, type OverlayRenderOptions } from './hud-canvas.ts'

export const EXPORT_WIDTH = 1080
export const EXPORT_HEIGHT = 1566

export type VideoExportErrorCode =
  | 'CANVAS_UNSUPPORTED'
  | 'SOURCE_LOAD_FAILED'
  | 'SEEK_FAILED'
  | 'ENCODE_FAILED'

export class VideoExportError extends Error {
  readonly code: VideoExportErrorCode
  constructor(code: VideoExportErrorCode) {
    super(code)
    this.name = 'VideoExportError'
    this.code = code
  }
}

/** 快速探测当前浏览器是否具备原生 WebCodecs MP4 导出能力，便于 UI 准确标示 MP4 / WebM。 */
export function isWebCodecsMp4LikelySupported(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined'
}

/**
 * 将分析结果逐帧渲染为 1080×1566 竖版标注视频并返回 Blob 与扩展名（mp4 / webm）。
 */
export async function exportAnnotatedVideo(params: {
  analysis: ViewAnalysisResult
  videoUrl: string | null
  locale: LocaleCode
  options: OverlayRenderOptions
  profileSummary: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}): Promise<{ blob: Blob; extension: 'mp4' | 'webm' }> {
  const { analysis, videoUrl, locale, options, profileSummary, onProgress, signal } = params
  const total = analysis.frames.length
  if (total === 0) throw new VideoExportError('ENCODE_FAILED')
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

  const canvas = document.createElement('canvas')
  canvas.width = EXPORT_WIDTH
  canvas.height = EXPORT_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new VideoExportError('CANVAS_UNSUPPORTED')

  let hiddenVideo: HTMLVideoElement | null = null
  try {
    if (videoUrl) {
      hiddenVideo = document.createElement('video')
      hiddenVideo.muted = true
      hiddenVideo.playsInline = true
      hiddenVideo.preload = 'auto'
      hiddenVideo.crossOrigin = 'anonymous'
      await loadVideoElement(hiddenVideo, videoUrl, {
        timeoutMs: 10000,
        signal,
        createError: () => new VideoExportError('SOURCE_LOAD_FAILED'),
      })
    }

    const fps = Math.max(12, Math.min(30, Math.round(analysis.fps || 20)))

    if (isWebCodecsMp4LikelySupported()) {
      try {
        const codec = 'avc1.4d002a'
        const support = await VideoEncoder.isConfigSupported({
          codec,
          width: EXPORT_WIDTH,
          height: EXPORT_HEIGHT,
          bitrate: 6_500_000,
          framerate: fps,
        })

        if (support.supported) {
          const target = new ArrayBufferTarget()
          const muxer = new Muxer({
            target,
            video: {
              codec: 'avc',
              width: EXPORT_WIDTH,
              height: EXPORT_HEIGHT,
            },
            fastStart: 'in-memory',
          })

          let encoderFailed = false
          const encoder = new VideoEncoder({
            output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
            error: () => {
              encoderFailed = true
            },
          })
          encoder.configure({
            codec,
            width: EXPORT_WIDTH,
            height: EXPORT_HEIGHT,
            bitrate: 6_500_000,
            framerate: fps,
          })

          try {
            for (let i = 0; i < total; i++) {
              if (signal?.aborted) {
                throw new DOMException('Aborted', 'AbortError')
              }
              if (encoderFailed) {
                throw new VideoExportError('ENCODE_FAILED')
              }
              const frame = analysis.frames[i]
              if (hiddenVideo) {
                await seekVideoElement(hiddenVideo, frame.timeSec, {
                  timeoutMs: 5000,
                  signal,
                  createError: () => new VideoExportError('SEEK_FAILED'),
                })
              }
              renderFullExportFrame({
                ctx,
                width: EXPORT_WIDTH,
                height: EXPORT_HEIGHT,
                videoSource: hiddenVideo,
                analysis,
                frameIndex: i,
                locale,
                options,
                profileSummary,
              })

              const vf = new VideoFrame(canvas, {
                timestamp: Math.round((i / fps) * 1_000_000),
                duration: Math.round((1 / fps) * 1_000_000),
              })
              try {
                encoder.encode(vf, { keyFrame: i % (fps * 2) === 0 })
              } finally {
                vf.close()
              }

              if (encoder.encodeQueueSize > 8) {
                await encoder.flush()
              }
              onProgress?.(Math.round(((i + 1) / total) * 95))
              if (i % 4 === 3) {
                await new Promise((r) => setTimeout(r, 0))
              }
            }

            await encoder.flush()
            if (encoderFailed) {
              throw new VideoExportError('ENCODE_FAILED')
            }
            muxer.finalize()
            onProgress?.(100)
            return {
              blob: new Blob([target.buffer], { type: 'video/mp4' }),
              extension: 'mp4',
            }
          } finally {
            try {
              encoder.close()
            } catch {
              // ignore already closed
            }
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        if (error instanceof VideoExportError && error.code === 'SEEK_FAILED') throw error
        console.warn('WebCodecs MP4 export unavailable, falling back to MediaRecorder', error)
      }
    }

    if (typeof MediaRecorder === 'undefined') {
      throw new VideoExportError('ENCODE_FAILED')
    }
    const mimeType = MediaRecorder.isTypeSupported('video/mp4')
      ? 'video/mp4'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm'
    const stream = canvas.captureStream(fps)
    const chunks: BlobPart[] = []
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 })
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data)
    }

    const donePromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }))
      recorder.onerror = () => reject(new VideoExportError('ENCODE_FAILED'))
    })

    recorder.start()
    const frameIntervalMs = Math.max(16, Math.round(1000 / fps))
    try {
      try {
        for (let i = 0; i < total; i++) {
          if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError')
          }
          const frame = analysis.frames[i]
          if (hiddenVideo) {
            await seekVideoElement(hiddenVideo, frame.timeSec, {
              timeoutMs: 5000,
              signal,
              createError: () => new VideoExportError('SEEK_FAILED'),
            })
          }
          renderFullExportFrame({
            ctx,
            width: EXPORT_WIDTH,
            height: EXPORT_HEIGHT,
            videoSource: hiddenVideo,
            analysis,
            frameIndex: i,
            locale,
            options,
            profileSummary,
          })
          onProgress?.(Math.round(((i + 1) / total) * 95))
          await new Promise((r) => setTimeout(r, frameIntervalMs))
        }
      } finally {
        if (recorder.state !== 'inactive') {
          recorder.stop()
        }
      }

      const blob = await donePromise
      onProgress?.(100)
      return {
        blob,
        extension: mimeType.includes('mp4') ? 'mp4' : 'webm',
      }
    } finally {
      for (const track of stream.getTracks()) {
        track.stop()
      }
    }
  } finally {
    if (hiddenVideo) {
      hiddenVideo.src = ''
      hiddenVideo.load()
    }
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
