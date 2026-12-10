// 纯浏览器超长视频选段裁剪弹窗：上传时长超过单次上限（45s）时自动弹出，
// 允许用户拖选真正开始动作的训练片段，无需转码或上传服务器即可精准分析。

import { Pause, Play, Scissors, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { clamp } from '#/core/biomechanics/math'
import type { CameraView, LocaleCode } from '#/core/biomechanics/types'

export const CLIP_MAX_WINDOW_SEC = 45
const CLIP_MIN_WINDOW_SEC = 1

function adaptiveFpsPreview(clipDurationSec: number): number {
  if (clipDurationSec <= 20) return 20
  if (clipDurationSec <= 35) return 15
  return 12
}

/** 将秒数格式化为 mm:ss.s，便于定位长视频起止点。 */
export function formatClipTime(seconds: number): string {
  const safe = Math.max(0, seconds)
  const mins = Math.floor(safe / 60)
  const secs = safe - mins * 60
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`
}

export interface PendingTrimClip {
  view: CameraView
  file: File
  videoUrl: string
  durationSec: number
  width: number
  height: number
}

interface VideoClipTrimmerModalProps {
  clip: PendingTrimClip
  locale: LocaleCode
  onConfirm: (range: { startSec: number; endSec: number }) => void
  onCancel: () => void
}

export function VideoClipTrimmerModal({
  clip,
  locale,
  onConfirm,
  onCancel,
}: VideoClipTrimmerModalProps) {
  const maxDuration = Math.max(CLIP_MIN_WINDOW_SEC, clip.durationSec)
  const [startSec, setStartSec] = useState(0)
  const [endSec, setEndSec] = useState(() => Math.min(maxDuration, CLIP_MAX_WINDOW_SEC))
  const [currentSec, setCurrentSec] = useState(0)
  const [playing, setPlaying] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const selectedDuration = Math.max(0.5, endSec - startSec)
  const sampleFps = adaptiveFpsPreview(selectedDuration)
  const estFrames = Math.max(1, Math.floor(selectedDuration * sampleFps))
  const isHighRes = Math.min(clip.width, clip.height) > 720

  // Esc 快捷取消
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  // 监听预览视频播放进度，到达所选终点自动暂停
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const onTimeUpdate = () => {
      setCurrentSec(v.currentTime)
      if (!v.paused && v.currentTime >= endSec) {
        v.pause()
        setPlaying(false)
      }
    }
    const onPause = () => setPlaying(false)
    const onPlay = () => setPlaying(true)
    v.addEventListener('timeupdate', onTimeUpdate)
    v.addEventListener('pause', onPause)
    v.addEventListener('play', onPlay)
    return () => {
      v.removeEventListener('timeupdate', onTimeUpdate)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('play', onPlay)
    }
  }, [endSec])

  function seekPreview(time: number) {
    const v = videoRef.current
    if (!v) return
    const clamped = clamp(time, 0, Math.max(0, maxDuration - 0.05))
    v.currentTime = clamped
    setCurrentSec(clamped)
  }

  function updateStart(rawNext: number) {
    const nextStart = clamp(rawNext, 0, Math.max(0, maxDuration - CLIP_MIN_WINDOW_SEC))
    let nextEnd = endSec
    if (nextEnd < nextStart + CLIP_MIN_WINDOW_SEC) {
      nextEnd = Math.min(maxDuration, nextStart + CLIP_MIN_WINDOW_SEC)
    } else if (nextEnd - nextStart > CLIP_MAX_WINDOW_SEC) {
      nextEnd = Math.min(maxDuration, nextStart + CLIP_MAX_WINDOW_SEC)
    }
    setStartSec(Number(nextStart.toFixed(1)))
    setEndSec(Number(nextEnd.toFixed(1)))
    seekPreview(nextStart)
  }

  function updateEnd(rawNext: number) {
    const nextEnd = clamp(rawNext, CLIP_MIN_WINDOW_SEC, maxDuration)
    let nextStart = startSec
    if (nextStart > nextEnd - CLIP_MIN_WINDOW_SEC) {
      nextStart = Math.max(0, nextEnd - CLIP_MIN_WINDOW_SEC)
    } else if (nextEnd - nextStart > CLIP_MAX_WINDOW_SEC) {
      nextStart = Math.max(0, nextEnd - CLIP_MAX_WINDOW_SEC)
    }
    setStartSec(Number(nextStart.toFixed(1)))
    setEndSec(Number(nextEnd.toFixed(1)))
    seekPreview(nextEnd)
  }

  function togglePreviewPlayback() {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      if (v.currentTime < startSec || v.currentTime >= endSec - 0.1) {
        v.currentTime = startSec
      }
      void v.play().catch(() => setPlaying(false))
    } else {
      v.pause()
    }
  }

  const startPct = (startSec / maxDuration) * 100
  const widthPct = Math.max(1, ((endSec - startSec) / maxDuration) * 100)
  const cursorPct = clamp((currentSec / maxDuration) * 100, 0, 100)

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="clip-trimmer-title"
      data-testid="clip-trimmer-modal"
      className="no-print fixed inset-0 z-50 grid place-items-center bg-slate-950/80 p-3 backdrop-blur-xs sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#2a2f3a] bg-[#14171f] text-slate-100 shadow-2xl">
        {/* 标题栏 */}
        <div className="flex items-start justify-between gap-3 border-b border-[#2a2f3a] px-4 py-3">
          <div className="min-w-0">
            <h2
              id="clip-trimmer-title"
              className="flex items-center gap-2 text-sm font-bold text-white sm:text-base"
            >
              <Scissors className="size-4 text-blue-400" aria-hidden />
              {locale === 'zh' ? '选择要分析的训练片段' : 'Select Workout Clip to Analyze'}
            </h2>
            <p className="mt-0.5 truncate text-xs text-slate-400">
              {clip.file.name} · {formatClipTime(clip.durationSec)} · {clip.width}×{clip.height}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={locale === 'zh' ? '关闭选段弹窗' : 'Close clip trimmer'}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 主内容：视频预览 + 起止滑块 */}
        <div className="space-y-3 overflow-y-auto px-4 py-3">
          <p className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs leading-relaxed text-blue-100">
            {locale === 'zh'
              ? `视频总长 ${formatClipTime(clip.durationSec)}，超过单次推荐上限 ${CLIP_MAX_WINDOW_SEC} 秒。请拖选真正开始发力的一组动作（最多 ${CLIP_MAX_WINDOW_SEC} 秒），跳过开头架手机与准备时间。`
              : `This video is ${formatClipTime(clip.durationSec)} long (over the ${CLIP_MAX_WINDOW_SEC}s single-set window). Trim to your active lifting set (up to ${CLIP_MAX_WINDOW_SEC}s) to skip setup time.`}
          </p>

          {/* 视频预览区 */}
          <div className="relative flex max-h-[38dvh] items-center justify-center overflow-hidden rounded-xl border border-[#2a2f3a] bg-black">
            <video
              ref={videoRef}
              src={clip.videoUrl}
              muted
              playsInline
              preload="auto"
              className="max-h-[38dvh] w-full object-contain"
            />
          </div>

          {/* 播放与区间可视化进度带 */}
          <div className="space-y-2 rounded-xl border border-[#2a2f3a] bg-[#1a1d24] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={togglePreviewPlayback}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-500"
              >
                {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                {playing
                  ? locale === 'zh'
                    ? '暂停预览'
                    : 'Pause'
                  : locale === 'zh'
                    ? '预览选段'
                    : 'Preview clip'}
              </button>
              <span className="font-mono text-xs text-slate-300">
                {locale === 'zh' ? '当前位置' : 'Playhead'}: {formatClipTime(currentSec)}
              </span>
            </div>

            {/* 选段区间可视化条 */}
            <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="absolute top-0 bottom-0 rounded-full bg-blue-500/80"
                style={{ left: `${startPct}%`, width: `${widthPct}%` }}
              />
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-amber-300"
                style={{ left: `${cursorPct}%` }}
              />
            </div>

            {/* 起点控制 */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="trim-start" className="font-semibold text-slate-200">
                  {locale === 'zh' ? '开始时间' : 'Start'}:{' '}
                  <span className="font-mono text-blue-300">{formatClipTime(startSec)}</span>
                </label>
                <button
                  type="button"
                  onClick={() => updateStart(currentSec)}
                  className="rounded border border-[#2a2f3a] bg-[#111318] px-2 py-0.5 text-[11px] text-slate-300 hover:border-blue-400 hover:text-white"
                >
                  {locale === 'zh' ? '设为当前位置' : 'Set to playhead'}
                </button>
              </div>
              <input
                id="trim-start"
                type="range"
                min={0}
                max={Number(Math.max(0, maxDuration - CLIP_MIN_WINDOW_SEC).toFixed(1))}
                step={0.1}
                value={startSec}
                onChange={(e) => updateStart(Number(e.target.value))}
                className="h-2 w-full accent-blue-500"
              />
            </div>

            {/* 终点控制 */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="trim-end" className="font-semibold text-slate-200">
                  {locale === 'zh' ? '结束时间' : 'End'}:{' '}
                  <span className="font-mono text-emerald-300">{formatClipTime(endSec)}</span>
                </label>
                <button
                  type="button"
                  onClick={() => updateEnd(currentSec)}
                  className="rounded border border-[#2a2f3a] bg-[#111318] px-2 py-0.5 text-[11px] text-slate-300 hover:border-emerald-400 hover:text-white"
                >
                  {locale === 'zh' ? '设为当前位置' : 'Set to playhead'}
                </button>
              </div>
              <input
                id="trim-end"
                type="range"
                min={CLIP_MIN_WINDOW_SEC}
                max={Number(maxDuration.toFixed(1))}
                step={0.1}
                value={endSec}
                onChange={(e) => updateEnd(Number(e.target.value))}
                className="h-2 w-full accent-emerald-500"
              />
            </div>

            {/* 选中片段摘要 */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2a2f3a] pt-2 text-[11px] text-slate-300">
              <span>
                {locale === 'zh'
                  ? `已选片段：${selectedDuration.toFixed(1)} 秒 · 自适应 ${sampleFps} fps（约 ${estFrames} 帧）`
                  : `Selected: ${selectedDuration.toFixed(1)}s · Adaptive ${sampleFps} fps (~${estFrames} frames)`}
              </span>
              {isHighRes ? (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-200">
                  {locale === 'zh' ? '高分辨率已开启 CPU 推理缩放' : 'Auto CPU downscale enabled'}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* 底部操作栏 */}
        <div className="flex items-center justify-end gap-2 border-t border-[#2a2f3a] px-4 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-10 rounded-lg border border-[#2a2f3a] bg-[#1a1d24] px-4 text-xs font-semibold text-slate-200 hover:bg-slate-800 sm:min-h-9"
          >
            {locale === 'zh' ? '取消' : 'Cancel'}
          </button>
          <button
            type="button"
            onClick={() => onConfirm({ startSec, endSec })}
            data-testid="clip-trimmer-confirm"
            className="min-h-10 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500 sm:min-h-9"
          >
            {locale === 'zh'
              ? `分析所选 ${selectedDuration.toFixed(1)} 秒片段`
              : `Analyze ${selectedDuration.toFixed(1)}s Clip`}
          </button>
        </div>
      </div>
    </div>
  )
}
