// 1:1 复刻原视频的深色高对比遥测驾驶舱：
// 含插件自驱动标题/图例、0 次重复诚实提醒、串行 seeked 防卡帧播放、桌面快捷键、底/顶双相位跳转、色盲形状双编码与全容器 Safari 防撑开保护。

import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, Pause, Play, Repeat } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { clamp } from '#/core/biomechanics/math'
import type {
  AthleteProfile,
  LocaleCode,
  SeverityTone,
  ViewAnalysisResult,
} from '#/core/biomechanics/types'
import {
  renderVideoOverlayStage,
  type OverlayRenderOptions,
} from '#/core/renderer/hud-canvas'
import { StatusGlyph } from './StatusGlyph'
import { TrajectoryMiniChart, VerticalGaugeCard } from './TelemetryWidgets'

const VALUE_CLASS: Record<SeverityTone, string> = {
  good: 'text-emerald-300',
  warning: 'text-amber-300',
  error: 'text-red-300',
  variant: 'text-blue-300',
  neutral: 'text-slate-100',
}

interface CockpitStageProps {
  analysis: ViewAnalysisResult
  videoUrl: string | null
  profile: AthleteProfile
  locale: LocaleCode
  overlayOptions: OverlayRenderOptions
  onOverlayOptionsChange: (next: OverlayRenderOptions) => void
}

export function CockpitStage({
  analysis,
  videoUrl,
  profile,
  locale,
  overlayOptions,
  onOverlayOptionsChange,
}: CockpitStageProps) {
  const [frameIndex, setFrameIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [playbackRate, setPlaybackRate] = useState<0.25 | 0.5 | 1>(1)
  const [repJumpPhase, setRepJumpPhase] = useState<'bottom' | 'top'>('bottom')
  const [loopActiveRep, setLoopActiveRep] = useState(false)
  const [legendExpandedMobile, setLegendExpandedMobile] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const lastDrawnVideoUrlRef = useRef<string | null>(null)

  const totalFrames = Math.max(1, analysis.frames.length)
  const safeFrameIndex = clamp(frameIndex, 0, totalFrames - 1)
  const frame = analysis.frames[safeFrameIndex] ?? analysis.frames[0]
  const activeRepObj = analysis.reps.find((r) => r.repNumber === frame?.repNumber) ?? null

  // 切换动作或视角时默认定位到第 1/2 次最低点关键帧
  useEffect(() => {
    const targetRep = analysis.reps[Math.min(1, Math.max(0, analysis.reps.length - 1))]
    setFrameIndex(targetRep ? targetRep.bottomFrame : 0)
    setPlaying(false)
    setLoopActiveRep(false)
  }, [analysis])

  // 桌面快捷键：Space 播停、←/→ 逐帧、Home/End 首末帧（输入框聚焦时自动忽略）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key === ' ') {
        event.preventDefault()
        setPlaying((p) => !p)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        setPlaying(false)
        setFrameIndex((i) => Math.max(0, i - 1))
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        setPlaying(false)
        setFrameIndex((i) => Math.min(totalFrames - 1, i + 1))
      } else if (event.key === 'Home') {
        event.preventDefault()
        setPlaying(false)
        setFrameIndex(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        setPlaying(false)
        setFrameIndex(totalFrames - 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [totalFrames])

  // 将当前帧同步绘制到左侧视频叠加 Canvas，并在播放态以串行节拍推进下一帧（避免真实视频 seeked 竞态卡帧）
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !frame) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let cancelled = false
    let nextTimer: number | null = null
    let seekFallbackTimer: number | null = null
    let activeSeekHandler: (() => void) | null = null
    let activeLoadedHandler: (() => void) | null = null
    let activeLoadedErrorHandler: (() => void) | null = null
    const videoEl = videoRef.current

    const clearPendingMediaHandlers = () => {
      if (seekFallbackTimer !== null) {
        window.clearTimeout(seekFallbackTimer)
        seekFallbackTimer = null
      }
      if (videoEl && activeSeekHandler) {
        videoEl.removeEventListener('seeked', activeSeekHandler)
        videoEl.removeEventListener('error', activeSeekHandler)
        activeSeekHandler = null
      }
      if (videoEl && activeLoadedHandler) {
        videoEl.removeEventListener('loadeddata', activeLoadedHandler)
        activeLoadedHandler = null
      }
      if (videoEl && activeLoadedErrorHandler) {
        videoEl.removeEventListener('error', activeLoadedErrorHandler)
        activeLoadedErrorHandler = null
      }
    }

    const scheduleNextFrame = () => {
      if (cancelled || !playing || totalFrames <= 1) return
      const fps = Math.max(10, Math.min(30, analysis.fps || 24))
      const intervalMs = Math.max(20, Math.round(1000 / (fps * playbackRate)))
      nextTimer = window.setTimeout(() => {
        if (cancelled) return
        setFrameIndex((prev) => {
          if (loopActiveRep && activeRepObj) {
            return prev >= activeRepObj.endFrame ? activeRepObj.startFrame : prev + 1
          }
          return prev + 1 >= totalFrames ? 0 : prev + 1
        })
      }, intervalMs)
    }

    const draw = (allowAdvance: boolean) => {
      if (cancelled) return
      const targetW = 640
      const targetH = 920
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      const usableVideo = videoUrl && videoEl && videoEl.readyState >= 2 ? videoEl : null
      // 真人视频已绘制过首帧后，在 seek 瞬态 readyState 短暂回落至 1 时保留上一帧画面，杜绝黑/蓝闪屏
      if (videoUrl && !usableVideo && lastDrawnVideoUrlRef.current === videoUrl) {
        if (allowAdvance) scheduleNextFrame()
        return
      }
      ctx.clearRect(0, 0, targetW, targetH)
      renderVideoOverlayStage(
        ctx,
        { x: 0, y: 0, w: targetW, h: targetH },
        usableVideo,
        frame,
        {
          ...overlayOptions,
          showLumbarMask: analysis.supportsLumbarMask && overlayOptions.showLumbarMask,
        },
        locale,
        analysis.view,
        activeRepObj?.avgConcentricVelocityMs,
      )
      if (usableVideo) {
        lastDrawnVideoUrlRef.current = videoUrl
      } else if (!videoUrl) {
        lastDrawnVideoUrlRef.current = null
      }
      if (allowAdvance) scheduleNextFrame()
    }

    if (videoUrl && videoEl) {
      const syncAndDraw = () => {
        if (cancelled) return
        clearPendingMediaHandlers()
        const targetTime = Math.min(
          Math.max(0, frame.timeSec),
          Math.max(0, (videoEl.duration || frame.timeSec) - 0.01),
        )
        if (Math.abs(videoEl.currentTime - targetTime) > 0.025 || videoEl.readyState < 2) {
          const finishSeek = () => {
            clearPendingMediaHandlers()
            draw(true)
          }
          activeSeekHandler = finishSeek
          videoEl.addEventListener('seeked', finishSeek, { once: true })
          videoEl.addEventListener('error', finishSeek, { once: true })
          // 防止个别视频关键帧 seek 异常时静默停播，超过 600ms 兜底推进（若仍无解码帧则保留上一帧不闪屏）
          seekFallbackTimer = window.setTimeout(finishSeek, 600)
          if (Math.abs(videoEl.currentTime - targetTime) > 0.001) {
            videoEl.currentTime = targetTime
          } else if (videoEl.readyState >= 2) {
            finishSeek()
          }
          return
        }
        draw(true)
      }

      if (videoEl.readyState >= 1) {
        syncAndDraw()
        return () => {
          cancelled = true
          if (nextTimer !== null) window.clearTimeout(nextTimer)
          clearPendingMediaHandlers()
        }
      }

      // 视频元数据尚未到达（readyState === 0）时仅在首次绘制骨架底图，待 loadeddata 到达后立即同步真人帧
      if (lastDrawnVideoUrlRef.current !== videoUrl) {
        draw(false)
      }
      const onLoadFail = () => {
        clearPendingMediaHandlers()
        draw(true)
      }
      activeLoadedHandler = syncAndDraw
      activeLoadedErrorHandler = onLoadFail
      videoEl.addEventListener('loadeddata', syncAndDraw, { once: true })
      videoEl.addEventListener('error', onLoadFail, { once: true })
      return () => {
        cancelled = true
        if (nextTimer !== null) window.clearTimeout(nextTimer)
        clearPendingMediaHandlers()
      }
    }

    draw(true)
    return () => {
      cancelled = true
      if (nextTimer !== null) window.clearTimeout(nextTimer)
      clearPendingMediaHandlers()
    }
  }, [
    frame,
    videoUrl,
    overlayOptions,
    locale,
    analysis.view,
    analysis.supportsLumbarMask,
    analysis.fps,
    playing,
    playbackRate,
    totalFrames,
    loopActiveRep,
    activeRepObj,
  ])

  if (!frame) return null

  const scoreVal = frame.repScore ?? analysis.overallScore
  const clipOffsetSec = analysis.frames[0]?.timeSec ?? 0
  const displayTimeSec = Math.max(0, frame.timeSec - clipOffsetSec)
  const scoreColor =
    scoreVal === null
      ? 'text-slate-400'
      : scoreVal >= 85
        ? 'text-emerald-300'
        : scoreVal >= 70
          ? 'text-amber-300'
          : 'text-red-300'
  const profileSummary = `${profile.heightCm} cm · ${profile.weightKg} kg · ${profile.loadLabel?.trim() || `${profile.loadKg} kg`}`

  return (
    <div
      className="min-w-0 max-w-full rounded-2xl border border-[#2a2f3a] bg-[#111318] p-2.5 text-slate-100 shadow-2xl sm:p-3"
      data-testid="analyzer-cockpit"
    >
      {videoUrl ? (
        <video
          key={videoUrl}
          ref={videoRef}
          src={videoUrl}
          muted
          playsInline
          preload="auto"
          className="hidden"
        />
      ) : null}

      {/* 0 次重复诚实告警（绝不给出伪高分或静默忽略） */}
      {!analysis.hasValidReps ? (
        <div
          role="alert"
          data-testid="zero-reps-warning"
          className="mb-2 flex items-start gap-2.5 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-xs leading-5 text-amber-100"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" aria-hidden />
          <div>
            <strong className="font-bold">
              {locale === 'zh' ? '未检测到完整动作周期（0 次重复）' : 'No complete repetitions detected (0 reps)'}
            </strong>
            <span className="ml-1.5 text-amber-200/90">
              {locale === 'zh'
                ? '请确认已选择匹配的动作插件、视频包含至少 1 次完整起落并保持全身完整入镜。'
                : 'Check that the selected exercise plugin matches your video and that at least one full rep with full body visible is recorded.'}
            </span>
          </div>
        </div>
      ) : null}

      {/* 1. 单带紧凑顶部抬头：动作标题 + 变体状态 + 内联色彩图例（移动端可折叠图例） */}
      <div className="mb-2 flex min-w-0 flex-col gap-1.5 rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="truncate text-sm font-extrabold tracking-tight text-white uppercase sm:text-base">
            {analysis.exerciseTitle}
          </h2>
          <span className="inline-flex shrink-0 items-center rounded-md border border-blue-500 bg-blue-500/20 px-2 py-0.5 text-[11px] font-bold text-blue-200">
            {analysis.detectedVariantLabel}
          </span>
          <span className="font-mono text-[11px] whitespace-nowrap text-slate-400">
            {locale === 'zh' ? '时间' : 'time'} {displayTimeSec.toFixed(1)} s ·{' '}
            {locale === 'zh' ? '帧' : 'frame'} {frame.frameIndex}/{totalFrames - 1}
          </span>
          <span className="hidden truncate text-[11px] text-slate-400 xl:inline">
            · {analysis.exerciseSubtitle}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-1 lg:items-end">
          <button
            type="button"
            onClick={() => setLegendExpandedMobile((v) => !v)}
            aria-expanded={legendExpandedMobile}
            className="flex min-h-7 items-center gap-1.5 text-left text-[11px] font-bold tracking-wider text-slate-200 uppercase lg:hidden"
          >
            <span>{locale === 'zh' ? '图例 (LEGEND)' : 'LEGEND'}</span>
            <ChevronDown
              className={`size-3.5 text-slate-400 transition ${legendExpandedMobile ? 'rotate-180' : ''}`}
            />
          </button>
          <div
            className={`${legendExpandedMobile ? 'flex' : 'hidden lg:flex'} flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300`}
          >
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="h-0.5 w-3.5 rounded bg-emerald-500" />
              {locale === 'zh' ? '达标' : 'Good'}
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="h-0.5 w-3.5 rounded bg-amber-400" />
              {locale === 'zh' ? '临界' : 'Cue'}
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="h-0.5 w-3.5 rounded bg-red-500" />
              {locale === 'zh' ? '纠错' : 'Fix'}
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="h-0.5 w-3.5 rounded bg-blue-500" />
              {locale === 'zh' ? '变体' : 'Variant'}
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="h-2 w-3.5 rounded-xs border border-blue-400/70 bg-blue-500/35" />
              {locale === 'zh' ? '蓝色幽灵' : 'Ghost'}
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className="w-3.5 border-t-2 border-dashed border-sky-400" />
              {locale === 'zh' ? '基准虚线' : 'Guides'}
            </span>
          </div>
        </div>
      </div>

      {/* 2. 主双栏单屏驾驶舱舞台：左侧竖屏画布按视口高度自适应，右侧双列网格平铺全部遥测卡 */}
      <div className="grid min-w-0 items-stretch gap-2.5 lg:grid-cols-[auto_minmax(0,1fr)]">
        {/* 左栏：视口自适应竖屏视频画布（桌面单屏完整可见头到脚） */}
        <div className="flex min-w-0 justify-center lg:justify-start">
          <div className="relative aspect-[640/920] w-full max-w-[440px] overflow-hidden rounded-xl border border-[#2a2f3a] bg-[#0b0d12] lg:h-[clamp(440px,calc(100dvh-185px),660px)] lg:w-auto lg:max-w-none">
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={
                locale === 'zh'
                  ? `${analysis.exerciseTitle} 实时骨架与蓝色幽灵分析画布`
                  : `${analysis.exerciseTitle} live skeleton and Blue Ghost overlay canvas`
              }
              className="block h-full w-full object-contain"
              data-testid="analyzer-canvas"
            />
          </div>
        </div>

        {/* 右栏：单行总览 + 双列遥测卡（在普通桌面显示器上一屏展示完整信息，无需上下翻页） */}
        <div className="flex min-w-0 max-w-full flex-col gap-2">
          {/* 卡 1：重复次数、阶段、节奏与评分（单行紧凑总览） */}
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="text-sm font-extrabold tracking-tight text-white sm:text-base">
                {!analysis.hasValidReps
                  ? locale === 'zh'
                    ? '0 次重复'
                    : '0 REPS'
                  : frame.repNumber !== null
                    ? locale === 'zh'
                      ? `第 ${frame.repNumber} / ${analysis.reps.length} 次`
                      : `REP ${frame.repNumber} OF ${analysis.reps.length}`
                    : locale === 'zh'
                      ? '准备 / 过渡'
                      : 'SETUP / REST'}
              </span>
              <span className="inline-flex items-center gap-1 text-xs">
                <span className="text-slate-400">{locale === 'zh' ? '阶段：' : 'phase:'}</span>
                <span className="font-bold tracking-wide text-amber-300 uppercase">{frame.phaseLabel}</span>
              </span>
              <span className="truncate font-mono text-[11px] text-slate-400">{frame.tempoSummary}</span>
            </div>
            <span className={`font-mono text-sm font-bold whitespace-nowrap ${scoreColor}`}>
              {scoreVal === null
                ? `${locale === 'zh' ? '评分' : 'score'} —`
                : `${locale === 'zh' ? '评分' : 'score'} ${scoreVal}/100`}
            </span>
          </div>

          {/* 其余遥测卡双列布局（中大屏并排，移动端自动折单列） */}
          <div className="grid min-w-0 flex-1 gap-2 md:grid-cols-2">
            {/* 右内左列：垂直区间仪表 + 实时测量 + 真实物理量 */}
            <div className="flex min-w-0 flex-col gap-2">
              <VerticalGaugeCard gauges={frame.gauges} locale={locale} title={analysis.gaugeCardTitle} />

              {/* 卡 4：实时测量 */}
              <div className="min-w-0 max-w-full rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-bold tracking-wider text-slate-100 uppercase">
                    {locale === 'zh' ? '实时测量' : 'LIVE TELEMETRY'}
                  </h3>
                  <span className="truncate text-[10px] text-slate-400">{analysis.liveTelemetryHint}</span>
                </div>
                <dl className="space-y-1 text-[11px] sm:text-xs">
                  {frame.liveMetrics.map((row) => (
                    <div key={row.id} className="flex min-w-0 items-center justify-between gap-2">
                      <dt className="flex min-w-0 items-center gap-1.5 text-slate-300">
                        <StatusGlyph tone={row.tone} locale={locale} />
                        <span className="truncate">{row.label}</span>
                      </dt>
                      <dd className={`shrink-0 font-mono font-bold whitespace-nowrap tabular-nums ${VALUE_CLASS[row.tone]}`}>
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              {/* 卡 5：真实物理量（CM 与 M/S） */}
              <div className="min-w-0 max-w-full flex-1 rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                  <h3 className="text-[11px] font-bold tracking-wider text-slate-100 uppercase">
                    {locale === 'zh' ? '真实物理量（CM 与 M/S）' : 'IN CM & M/S'}
                  </h3>
                  <span className="font-mono text-[10px] whitespace-nowrap text-slate-300">{profileSummary}</span>
                </div>
                <dl className="space-y-1 text-[11px] sm:text-xs">
                  {frame.physicalMetrics.map((row) => (
                    <div key={row.id} className="flex min-w-0 items-center justify-between gap-2">
                      <dt className="flex min-w-0 items-center gap-1.5 text-slate-300">
                        <StatusGlyph tone={row.tone} locale={locale} />
                        <span className="truncate">{row.label}</span>
                      </dt>
                      <dd className={`shrink-0 font-mono font-bold whitespace-nowrap tabular-nums ${VALUE_CLASS[row.tone]}`}>
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>

            {/* 右内右列：轨迹迷你图 + 评分细项 + 实时动作提示与纠错 */}
            <div className="flex min-w-0 flex-col gap-2">
              <TrajectoryMiniChart plot={frame.trajectoryPlot} locale={locale} />

              {/* 卡 6：当前次评分细项 */}
              <div className="min-w-0 max-w-full rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
                <h3 className="mb-1.5 text-[11px] font-bold tracking-wider text-slate-100 uppercase">
                  {!analysis.hasValidReps
                    ? locale === 'zh'
                      ? '评分细项（暂无完整重复）'
                      : 'SCORE BREAKDOWN (NO REPS)'
                    : frame.repNumber !== null
                      ? locale === 'zh'
                        ? `第 ${frame.repNumber} 次评分细项`
                        : `REP ${frame.repNumber} SCORE BREAKDOWN`
                      : locale === 'zh'
                        ? '评分细项（准备 / 过渡帧）'
                        : 'SCORE BREAKDOWN (SETUP)'}
                </h3>
                {frame.repBreakdown.length > 0 ? (
                  <dl className="space-y-1 text-[11px] sm:text-xs">
                    {frame.repBreakdown.map((rule) => (
                      <div key={rule.id} className="flex min-w-0 items-center justify-between gap-2">
                        <dt className="flex min-w-0 items-center gap-1.5 text-slate-300">
                          <StatusGlyph tone={rule.tone} locale={locale} />
                          <span className="truncate">{rule.label}</span>
                        </dt>
                        <dd className={`shrink-0 font-mono font-bold whitespace-nowrap tabular-nums ${VALUE_CLASS[rule.tone]}`}>
                          {rule.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="text-xs text-slate-400">
                    {locale === 'zh'
                      ? '完成至少 1 次完整起落后将在此展示每项生物力学规则评分。'
                      : 'Complete at least one full repetition to view per-rule scores.'}
                  </p>
                )}
              </div>

              {/* 卡 7：实时动作提示与纠错横幅 */}
              <div className="min-w-0 max-w-full flex-1 space-y-1.5 rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2 text-xs">
                <h3 className="text-[11px] font-bold tracking-wider text-slate-100 uppercase">
                  {locale === 'zh' ? '实时动作提示' : 'LIVE FORM CUES'}
                </h3>
                {frame.bottomBanners.map((item, idx) => (
                  <div key={idx} className="flex min-w-0 items-start gap-2 leading-snug">
                    <span className="mt-0.5 shrink-0">
                      <StatusGlyph tone={item.tone} locale={locale} />
                    </span>
                    <p className="min-w-0 break-words text-slate-200">
                      <strong className="font-bold text-white">{item.prefix}:</strong> {item.text}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 3. 通栏紧凑播放控制条：播停/逐帧/倍速/进度条 + 次数与底顶跳转 + 图层开关 */}
      <div className="mt-2.5 min-w-0 max-w-full space-y-2 rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? (locale === 'zh' ? '暂停播放' : 'Pause playback') : locale === 'zh' ? '播放视频' : 'Play video'}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-500 lg:min-h-7 lg:px-2.5"
            data-testid="cockpit-play-toggle"
          >
            {playing ? <Pause className="size-4 lg:size-3.5" /> : <Play className="size-4 lg:size-3.5" />}
            {playing ? (locale === 'zh' ? '暂停' : 'Pause') : locale === 'zh' ? '播放' : 'Play'}
          </button>
          <button
            type="button"
            aria-label={locale === 'zh' ? '上一帧' : 'Previous frame'}
            onClick={() => {
              setPlaying(false)
              setFrameIndex((i) => Math.max(0, i - 1))
            }}
            className="grid size-11 place-items-center rounded-md border border-[#2a2f3a] bg-[#111318] text-slate-200 hover:bg-slate-800 lg:size-7"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            aria-label={locale === 'zh' ? '下一帧' : 'Next frame'}
            onClick={() => {
              setPlaying(false)
              setFrameIndex((i) => Math.min(totalFrames - 1, i + 1))
            }}
            className="grid size-11 place-items-center rounded-md border border-[#2a2f3a] bg-[#111318] text-slate-200 hover:bg-slate-800 lg:size-7"
          >
            <ChevronRight className="size-4" />
          </button>

          <div
            className="flex items-center rounded-md border border-[#2a2f3a] bg-[#111318] p-0.5 font-mono text-xs"
            role="group"
            aria-label={locale === 'zh' ? '播放倍速' : 'Playback speed'}
          >
            {([0.25, 0.5, 1] as const).map((rate) => (
              <button
                key={rate}
                type="button"
                aria-pressed={playbackRate === rate}
                onClick={() => setPlaybackRate(rate)}
                className={`min-h-10 rounded px-2.5 lg:min-h-6 lg:px-1.5 ${
                  playbackRate === rate ? 'bg-slate-700 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                {rate}x
              </button>
            ))}
          </div>

          <input
            type="range"
            min={0}
            max={Math.max(0, totalFrames - 1)}
            value={safeFrameIndex}
            onChange={(e) => {
              setPlaying(false)
              setFrameIndex(Number(e.target.value))
            }}
            className="h-2 min-w-28 flex-1 accent-blue-500"
            aria-label={locale === 'zh' ? '进度时间轴' : 'Frame scrubber'}
          />

          <span className="font-mono text-[11px] whitespace-nowrap text-slate-300">
            {displayTimeSec.toFixed(1)}s / {analysis.durationSec.toFixed(1)}s
          </span>

          {/* 重复次数跳转 + 底/顶双相位 + 单次循环 */}
          {analysis.reps.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 lg:border-l lg:border-[#2a2f3a] lg:pl-2.5">
              <span className="text-[11px] font-medium text-slate-400">
                {locale === 'zh' ? '重复：' : 'Rep:'}
              </span>
              {analysis.reps.map((rep) => {
                const active = frame.repNumber === rep.repNumber
                return (
                  <button
                    key={rep.repNumber}
                    type="button"
                    aria-pressed={active}
                    aria-label={
                      locale === 'zh'
                        ? `跳至第 ${rep.repNumber} 次重复，评分 ${rep.score} 分`
                        : `Jump to rep ${rep.repNumber}, score ${rep.score}`
                    }
                    onClick={() => {
                      setPlaying(false)
                      setFrameIndex(repJumpPhase === 'top' ? rep.topFrame : rep.bottomFrame)
                    }}
                    className={`inline-flex min-h-10 items-center gap-1 rounded px-2 font-mono text-xs font-semibold transition lg:min-h-6 lg:px-1.5 lg:text-[11px] ${
                      active
                        ? 'bg-blue-700 text-white ring-1 ring-blue-300'
                        : 'border border-[#2a2f3a] bg-[#111318] text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    <span>R{rep.repNumber}</span>
                    <span
                      className={
                        active
                          ? 'rounded bg-slate-950/60 px-1 text-white'
                          : rep.score >= 85
                            ? 'text-emerald-300'
                            : rep.score >= 70
                              ? 'text-amber-300'
                              : 'text-red-300'
                      }
                    >
                      {rep.score}
                    </span>
                  </button>
                )
              })}

              <div
                className="inline-flex rounded border border-[#2a2f3a] bg-[#111318] p-0.5 text-[11px]"
                role="group"
                aria-label={locale === 'zh' ? '跳转关键相位' : 'Jump keyframe phase'}
              >
                <button
                  type="button"
                  aria-pressed={repJumpPhase === 'bottom'}
                  onClick={() => {
                    setRepJumpPhase('bottom')
                    if (activeRepObj) {
                      setPlaying(false)
                      setFrameIndex(activeRepObj.bottomFrame)
                    }
                  }}
                  className={`min-h-8 rounded px-2 lg:min-h-5 lg:px-1.5 ${
                    repJumpPhase === 'bottom' ? 'bg-slate-700 text-white' : 'text-slate-300'
                  }`}
                >
                  {locale === 'zh' ? '底部' : 'Bottom'}
                </button>
                <button
                  type="button"
                  aria-pressed={repJumpPhase === 'top'}
                  onClick={() => {
                    setRepJumpPhase('top')
                    if (activeRepObj) {
                      setPlaying(false)
                      setFrameIndex(activeRepObj.topFrame)
                    }
                  }}
                  className={`min-h-8 rounded px-2 lg:min-h-5 lg:px-1.5 ${
                    repJumpPhase === 'top' ? 'bg-slate-700 text-white' : 'text-slate-300'
                  }`}
                >
                  {locale === 'zh' ? '顶部' : 'Top'}
                </button>
              </div>

              <button
                type="button"
                aria-pressed={loopActiveRep}
                onClick={() => setLoopActiveRep((v) => !v)}
                className={`inline-flex min-h-8 items-center gap-1 rounded border px-2 text-[11px] lg:min-h-6 ${
                  loopActiveRep
                    ? 'border-blue-400 bg-blue-600/30 text-blue-200'
                    : 'border-[#2a2f3a] bg-[#111318] text-slate-300 hover:border-slate-500'
                }`}
                title={locale === 'zh' ? '仅循环当前重复周期' : 'Loop current rep only'}
              >
                <Repeat className="size-3" />
                <span className="hidden sm:inline">{locale === 'zh' ? '单次循环' : 'Loop rep'}</span>
              </button>
            </div>
          ) : null}
        </div>

        {/* 叠加图层开关 + 桌面快捷键提示 */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[#2a2f3a] pt-1.5 text-xs text-slate-200">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {(
              [
                ['showSkeleton', locale === 'zh' ? '彩色骨架' : 'Skeleton', true],
                ['showGhost', locale === 'zh' ? '蓝色比例幽灵' : 'Blue Ghost', true],
                ['showGuidesAndLabels', locale === 'zh' ? '基准虚线与浮签' : 'Guides & Callouts', true],
                [
                  'showLumbarMask',
                  analysis.supportsLumbarMask
                    ? locale === 'zh'
                      ? '腰椎掩码曲线'
                      : 'Lumbar Mask'
                    : locale === 'zh'
                      ? '腰椎掩码（仅侧面）'
                      : 'Lumbar (side only)',
                  analysis.supportsLumbarMask,
                ],
              ] as const
            ).map(([key, label, enabled]) => (
              <label
                key={key}
                className={`inline-flex min-h-8 items-center gap-1.5 lg:min-h-5 ${
                  enabled ? 'cursor-pointer' : 'cursor-not-allowed opacity-45'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!enabled}
                  checked={enabled ? overlayOptions[key] : false}
                  onChange={(e) =>
                    onOverlayOptionsChange({ ...overlayOptions, [key]: e.target.checked })
                  }
                  className="size-3.5 accent-blue-500"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <span className="hidden font-mono text-[10px] text-slate-400 lg:inline">
            {locale === 'zh' ? '快捷键：Space 播停 · ←/→ 逐帧 · Home/End 首尾' : 'Keys: Space play · ←/→ step · Home/End'}
          </span>
        </div>
      </div>
    </div>
  )
}
