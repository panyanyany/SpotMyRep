// SpotMyRep 主分析工作台：
// 整合插件选择、字符串草稿态防回弹参数校准、拖拽/粘贴上传、单视角与 Demo 隔离、取消与防竞态、
// 惰性初始化零 CLS、动态懒加载视觉/导出模块、1:1 遥测驾驶舱、1080×1566 视频导出与 A4 多页报告。

import {
  CheckCircle2,
  Download,
  FileText,
  Film,
  Info,
  Pencil,
  PlayCircle,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clamp } from '#/core/biomechanics/math'
import { buildFusedReport, runViewAnalysis } from '#/core/biomechanics/pipeline'
import type {
  AthleteProfile,
  CameraView,
  LocaleCode,
  LocalizedText,
  RawPoseFrame,
  ViewAnalysisResult,
} from '#/core/biomechanics/types'
import { getExercisePlugin, listExercisePlugins } from '#/core/exercises/registry'
import {
  BUILTIN_SAMPLE_PRESETS,
  fetchSamplePoseFrames,
  getBuiltinSamplePreset,
  resolvePresetProfile,
  type SampleSceneId,
} from '#/core/exercises/samples'
import type { OverlayRenderOptions } from '#/core/renderer/hud-canvas'
import type { ExtractionProgress, PoseExtractionErrorCode } from '#/core/vision/pose-extractor'
import { probeVideoMetadata } from '#/core/vision/video-media'
import { api } from '#/lib/api'
import { useLocale } from '#/lib/i18n'
import type {
  CoachAnalyzeRequest,
  CoachAnalyzeResponse,
  CoachStatusResponse,
} from '#/shared/contracts'
import { CockpitStage } from './CockpitStage'
import { PrintableReport } from './PrintableReport'
import {
  CLIP_MAX_WINDOW_SEC,
  formatClipTime,
  VideoClipTrimmerModal,
  type PendingTrimClip,
} from './VideoClipTrimmerModal'

type StudioTab = 'front' | 'side' | 'report'

interface ViewMediaState {
  rawFrames: RawPoseFrame[]
  videoUrl: string | null
  sourceLabel: string | LocalizedText
  isDemo: boolean
}

function resolveMediaSourceLabel(label: string | LocalizedText, locale: LocaleCode): string {
  return typeof label === 'string' ? label : label[locale]
}

function buildDemoMediaMap(exerciseId: string): Partial<Record<CameraView, ViewMediaState>> {
  const p = getExercisePlugin(exerciseId)
  const next: Partial<Record<CameraView, ViewMediaState>> = {}
  for (const view of p.supportedViews) {
    next[view] = {
      rawFrames: p.generateDemoFrames(view, p.defaultProfile),
      videoUrl: null,
      sourceLabel: view === 'front' ? 'DEMO_FRONT' : 'DEMO_SIDE',
      isDemo: true,
    }
  }
  return next
}

function defaultProfileForLocale(exerciseId: string, locale: LocaleCode): AthleteProfile {
  const p = getExercisePlugin(exerciseId)
  return {
    ...p.defaultProfile,
    loadLabel: p.defaultLoadLabel[locale],
  }
}

function mapExtractionError(error: unknown, locale: LocaleCode): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: PoseExtractionErrorCode }).code
      : undefined
  switch (code) {
    case 'MODEL_LOAD_FAILED':
      return locale === 'zh'
        ? '无法加载 MediaPipe 模型（请检查网络，或在项目根目录运行 pnpm run setup:models 同步离线模型）。'
        : 'Could not load the MediaPipe model. Check your network or run `pnpm run setup:models` for offline assets.'
    case 'VIDEO_LOAD_FAILED':
    case 'VIDEO_SEEK_FAILED':
      return locale === 'zh'
        ? '视频解码失败：请使用浏览器支持的 MP4（H.264）或 WebM 文件重试。'
        : 'Could not decode this video. Please retry with a standard H.264 MP4 or WebM clip.'
    case 'VIDEO_TOO_SHORT':
      return locale === 'zh'
        ? '视频过短，请上传包含至少 1 次完整动作的训练录像。'
        : 'Video clip is too short. Please upload a clip with at least one full repetition.'
    case 'POSE_NOT_DETECTED':
      return locale === 'zh'
        ? '未能稳定检测到完整人体姿态：请确保光线充足且全身入镜。'
        : 'Could not reliably detect a full-body pose. Ensure good lighting with head-to-toe visibility.'
    default:
      return locale === 'zh'
        ? '视频姿态提取失败，请更换 MP4/WebM 视频后重试。'
        : 'Pose extraction failed. Please try another MP4/WebM clip.'
  }
}

function mapExportError(error: unknown, locale: LocaleCode): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : ''
  if (code === 'SEEK_FAILED' || code === 'SOURCE_LOAD_FAILED') {
    return locale === 'zh'
      ? '导出时读取原视频帧超时，请重新上传视频或刷新后重试。'
      : 'Timed out seeking source video frames during export. Re-upload the video and retry.'
  }
  return locale === 'zh'
    ? '浏览器视频导出失败，建议使用新版 Chrome 或 Edge 重试。'
    : 'Video export failed in this browser. Please try again in Chrome or Edge.'
}

export function SpotMyRepStudio() {
  const locale = useLocale()
  const plugins = useMemo(() => listExercisePlugins(), [])
  const [exerciseId, setExerciseId] = useState<string>(plugins[0].id)
  const [sampleSceneId, setSampleSceneId] = useState<SampleSceneId>('home')
  const plugin = useMemo(() => getExercisePlugin(exerciseId), [exerciseId])
  const availablePresets = useMemo(() => BUILTIN_SAMPLE_PRESETS[exerciseId] ?? [], [exerciseId])

  // 惰性初始化默认 Demo，消除 useEffect 延后渲染带来的首屏空白与 CLS
  const [profile, setProfile] = useState<AthleteProfile>(() => {
    const preset = getBuiltinSamplePreset(plugins[0].id, 'home')
    return preset ? resolvePresetProfile(preset, locale) : defaultProfileForLocale(plugins[0].id, locale)
  })
  const [draftHeight, setDraftHeight] = useState(() => {
    const preset = getBuiltinSamplePreset(plugins[0].id, 'home')
    return String(preset?.profile.heightCm ?? plugins[0].defaultProfile.heightCm)
  })
  const [draftWeight, setDraftWeight] = useState(() => {
    const preset = getBuiltinSamplePreset(plugins[0].id, 'home')
    return String(preset?.profile.weightKg ?? plugins[0].defaultProfile.weightKg)
  })
  const [draftLoad, setDraftLoad] = useState(() => {
    const preset = getBuiltinSamplePreset(plugins[0].id, 'home')
    return String(preset?.profile.loadKg ?? plugins[0].defaultProfile.loadKg)
  })
  const [profileExpandedMobile, setProfileExpandedMobile] = useState(false)

  const [activeTab, setActiveTab] = useState<StudioTab>(plugins[0].supportedViews[0] ?? 'front')
  const [mediaByView, setMediaByView] = useState<Partial<Record<CameraView, ViewMediaState>>>(() =>
    buildDemoMediaMap(plugins[0].id),
  )
  const [overlayOptions, setOverlayOptions] = useState<OverlayRenderOptions>({
    showSkeleton: true,
    showGhost: true,
    showGuidesAndLabels: true,
    showLumbarMask: true,
  })

  const [isDraggingFile, setIsDraggingFile] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  const [extractingView, setExtractingView] = useState<CameraView | null>(null)
  const [extractProgress, setExtractProgress] = useState<ExtractionProgress | null>(null)
  const [extractError, setExtractError] = useState<string | null>(null)

  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [exportError, setExportError] = useState<string | null>(null)
  const [supportsNativeMp4] = useState(
    () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined',
  )

  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [printRequestId, setPrintRequestId] = useState(0)
  const [pendingTrimClip, setPendingTrimClip] = useState<PendingTrimClip | null>(null)
  const pendingTrimRef = useRef<PendingTrimClip | null>(null)
  pendingTrimRef.current = pendingTrimClip
  const [coachStatus, setCoachStatus] = useState<CoachStatusResponse | null>(null)
  const [coachResponse, setCoachResponse] = useState<CoachAnalyzeResponse | null>(null)
  const [coachLoading, setCoachLoading] = useState(false)
  const [coachError, setCoachError] = useState<string | null>(null)

  const frontInputRef = useRef<HTMLInputElement | null>(null)
  const sideInputRef = useRef<HTMLInputElement | null>(null)
  const extractAbortRef = useRef<AbortController | null>(null)
  const exportAbortRef = useRef<AbortController | null>(null)
  const coachSeqRef = useRef(0)
  const noticeTimerRef = useRef<number | null>(null)
  const mediaByViewRef = useRef(mediaByView)
  mediaByViewRef.current = mediaByView
  const sampleAbortRef = useRef<AbortController | null>(null)

  const isBusy = extractingView !== null || exporting

  const revokeBlobUrl = useCallback((url: string | null | undefined) => {
    if (url && url.startsWith('blob:')) URL.revokeObjectURL(url)
  }, [])

  /** 递增教练请求代次并清空旧点评，彻底阻断切动作/切场景/切语言/上传后在途响应串写。 */
  const invalidateCoach = useCallback(() => {
    coachSeqRef.current += 1
    setCoachResponse(null)
    setCoachError(null)
    setCoachLoading(false)
  }, [])

  /** 异步载入当前动作与所选场景的内置真人示例 MP4 与真实 MediaPipe 关键点（不依赖 locale，切换语言不重复拉网）。 */
  const hydrateBuiltinSampleVideos = useCallback(
    (targetExerciseId: string, targetSceneId: SampleSceneId) => {
      sampleAbortRef.current?.abort()
      const preset = getBuiltinSamplePreset(targetExerciseId, targetSceneId)
      if (!preset) return
      const controller = new AbortController()
      sampleAbortRef.current = controller

      void (async () => {
        const loadedEntries: Array<[CameraView, ViewMediaState]> = []
        for (const view of ['front', 'side'] as const) {
          const asset = preset.views[view]
          if (!asset) continue
          const frames = await fetchSamplePoseFrames(asset.posesUrl, controller.signal)
          if (controller.signal.aborted) return
          if (frames) {
            loadedEntries.push([
              view,
              {
                rawFrames: frames,
                videoUrl: asset.videoUrl,
                sourceLabel: asset.sourceLabel,
                isDemo: true,
              },
            ])
          }
        }
        if (controller.signal.aborted || loadedEntries.length === 0) return
        setMediaByView((prev) => {
          // 若期间用户已上传真实视频，绝不覆盖
          if (Object.values(prev).some((m) => m && !m.isDemo)) return prev
          const next: Partial<Record<CameraView, ViewMediaState>> = { ...prev }
          for (const [v, media] of loadedEntries) {
            next[v] = media
          }
          return next
        })
      })()
    },
    [],
  )

  useEffect(() => {
    hydrateBuiltinSampleVideos(exerciseId, sampleSceneId)
    return () => sampleAbortRef.current?.abort()
  }, [exerciseId, sampleSceneId, hydrateBuiltinSampleVideos])

  // 切换界面语言时使旧语言教练点评失效，并同步更新内置预设负重文案
  const prevLocaleRef = useRef<LocaleCode>(locale)
  useEffect(() => {
    if (prevLocaleRef.current === locale) return
    prevLocaleRef.current = locale
    invalidateCoach()
    setProfile((prev) => {
      const preset = getBuiltinSamplePreset(exerciseId, sampleSceneId)
      if (preset && prev.loadKg === preset.profile.loadKg) {
        return { ...prev, loadLabel: preset.profile.loadLabel[locale] }
      }
      if (prev.loadKg === plugin.defaultProfile.loadKg) {
        return { ...prev, loadLabel: plugin.defaultLoadLabel[locale] }
      }
      return prev
    })
  }, [locale, exerciseId, sampleSceneId, plugin, invalidateCoach])

  // 全局收尾拖拽遮罩（拖出窗口、松手取消或按 Esc 时确保遮罩关闭不残留）
  useEffect(() => {
    if (!isDraggingFile) return
    const closeDrag = () => setIsDraggingFile(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsDraggingFile(false)
    }
    window.addEventListener('dragend', closeDrag)
    window.addEventListener('drop', closeDrag)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('dragend', closeDrag)
      window.removeEventListener('drop', closeDrag)
      window.removeEventListener('keydown', onKey)
    }
  }, [isDraggingFile])

  const showNotice = useCallback((message: string) => {
    setStatusNotice(message)
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setStatusNotice(null), 5500)
  }, [])

  // 挂载时获取预留教练接口状态（GET /api/coach/status）
  useEffect(() => {
    let active = true
    api<CoachStatusResponse>('/api/coach/status')
      .then((res) => {
        if (active) setCoachStatus(res)
      })
      .catch(() => {
        // 静默容错：不影响纯本地分析
      })
    return () => {
      active = false
    }
  }, [])

  // 组件卸载时释放所有仍存活的 Blob ObjectURL 与在途任务
  useEffect(() => {
    return () => {
      sampleAbortRef.current?.abort()
      extractAbortRef.current?.abort()
      exportAbortRef.current?.abort()
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
      revokeBlobUrl(pendingTrimRef.current?.videoUrl)
      for (const m of Object.values(mediaByViewRef.current)) {
        revokeBlobUrl(m?.videoUrl)
      }
    }
  }, [revokeBlobUrl])

  // 导出或提取进行中防止意外关闭页面
  useEffect(() => {
    if (!exporting && !extractingView) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [exporting, extractingView])

  const hasAnyRealUpload = Boolean(
    (mediaByView.front && !mediaByView.front.isDemo) ||
      (mediaByView.side && !mediaByView.side.isDemo),
  )

  const revokeAllVideoUrls = useCallback(
    (map: Partial<Record<CameraView, ViewMediaState>>) => {
      for (const m of Object.values(map)) {
        revokeBlobUrl(m?.videoUrl)
      }
    },
    [revokeBlobUrl],
  )

  const applyDraftProfile = useCallback(
    (nextH = draftHeight, nextW = draftWeight, nextL = draftLoad) => {
      const hVal = clamp(Math.round(Number(nextH) || profile.heightCm), 120, 230)
      const wVal = clamp(Math.round((Number(nextW) || profile.weightKg) * 10) / 10, 35, 200)
      const lParsed = Number(nextL)
      const lVal = clamp(
        Number.isFinite(lParsed) && nextL.trim() !== '' ? Math.round(lParsed * 10) / 10 : profile.loadKg,
        0,
        400,
      )
      setDraftHeight(String(hVal))
      setDraftWeight(String(wVal))
      setDraftLoad(String(lVal))
      setProfile((prev) => ({
        heightCm: hVal,
        weightKg: wVal,
        loadKg: lVal,
        loadLabel:
          lVal === plugin.defaultProfile.loadKg && prev.loadLabel === plugin.defaultLoadLabel[locale]
            ? plugin.defaultLoadLabel[locale]
            : `${lVal} kg`,
      }))
    },
    [draftHeight, draftWeight, draftLoad, profile.heightCm, profile.weightKg, profile.loadKg, plugin, locale],
  )

  // 草稿输入 300ms 防抖自动提交（合法数字才提交，避免空框清空时强制回弹）
  useEffect(() => {
    const hNum = Number(draftHeight)
    const wNum = Number(draftWeight)
    const lNum = Number(draftLoad)
    if (
      draftHeight.trim() === '' ||
      draftWeight.trim() === '' ||
      draftLoad.trim() === '' ||
      !Number.isFinite(hNum) ||
      !Number.isFinite(wNum) ||
      !Number.isFinite(lNum)
    ) {
      return
    }
    if (hNum < 120 || hNum > 230 || wNum < 35 || wNum > 200 || lNum < 0 || lNum > 400) {
      return
    }
    const timer = window.setTimeout(() => {
      setProfile((prev) =>
        prev.heightCm === Math.round(hNum) &&
        prev.weightKg === Math.round(wNum * 10) / 10 &&
        prev.loadKg === Math.round(lNum * 10) / 10
          ? prev
          : {
              heightCm: Math.round(hNum),
              weightKg: Math.round(wNum * 10) / 10,
              loadKg: Math.round(lNum * 10) / 10,
              loadLabel: `${Math.round(lNum * 10) / 10} kg`,
            },
      )
    }, 300)
    return () => window.clearTimeout(timer)
  }, [draftHeight, draftWeight, draftLoad])

  const handleExerciseChange = useCallback(
    (nextId: string) => {
      if (isBusy) return
      exportAbortRef.current?.abort()
      revokeAllVideoUrls(mediaByViewRef.current)
      const p = getExercisePlugin(nextId)
      const preset = getBuiltinSamplePreset(nextId, sampleSceneId)
      const def = preset ? resolvePresetProfile(preset, locale) : defaultProfileForLocale(nextId, locale)
      setExerciseId(nextId)
      setProfile(def)
      setDraftHeight(String(def.heightCm))
      setDraftWeight(String(def.weightKg))
      setDraftLoad(String(def.loadKg))
      setMediaByView(buildDemoMediaMap(nextId))
      setActiveTab(p.supportedViews[0] ?? 'front')
      setExtractError(null)
      setExportError(null)
      invalidateCoach()
      setConfirmReset(false)
    },
    [isBusy, sampleSceneId, locale, revokeAllVideoUrls, invalidateCoach],
  )

  const handleSampleSceneChange = useCallback(
    (nextScene: SampleSceneId) => {
      if (isBusy || nextScene === sampleSceneId) return
      setSampleSceneId(nextScene)
      const preset = getBuiltinSamplePreset(exerciseId, nextScene)
      if (preset) {
        const nextProfile = resolvePresetProfile(preset, locale)
        setProfile(nextProfile)
        setDraftHeight(String(nextProfile.heightCm))
        setDraftWeight(String(nextProfile.weightKg))
        setDraftLoad(String(nextProfile.loadKg))
      }
      invalidateCoach()
    },
    [isBusy, sampleSceneId, exerciseId, locale, invalidateCoach],
  )

  const handleResetToDemo = useCallback(() => {
    if (isBusy) return
    exportAbortRef.current?.abort()
    revokeAllVideoUrls(mediaByViewRef.current)
    setMediaByView(buildDemoMediaMap(exerciseId))
    hydrateBuiltinSampleVideos(exerciseId, sampleSceneId)
    setActiveTab(plugin.supportedViews[0] ?? 'front')
    setExtractError(null)
    setExportError(null)
    invalidateCoach()
    setConfirmReset(false)
    showNotice(locale === 'zh' ? '已恢复内置真人示例（已保留当前身高/体重/负重设置）' : 'Sample demo restored (your profile values were preserved)')
  }, [isBusy, exerciseId, sampleSceneId, plugin, locale, revokeAllVideoUrls, hydrateBuiltinSampleVideos, invalidateCoach, showNotice])

  const handleResetProfile = useCallback(() => {
    const preset = getBuiltinSamplePreset(exerciseId, sampleSceneId)
    const def =
      !hasAnyRealUpload && preset
        ? resolvePresetProfile(preset, locale)
        : defaultProfileForLocale(exerciseId, locale)
    setProfile(def)
    setDraftHeight(String(def.heightCm))
    setDraftWeight(String(def.weightKg))
    setDraftLoad(String(def.loadKg))
    showNotice(locale === 'zh' ? '已恢复动作默认身高/体重/负重档案' : 'Restored default athlete profile')
  }, [exerciseId, sampleSceneId, hasAnyRealUpload, locale, showNotice])

  const handleRemoveRealView = useCallback(
    (view: CameraView) => {
      if (isBusy) return
      const prev = mediaByViewRef.current
      const removedUrl = prev[view]?.videoUrl
      const next: Partial<Record<CameraView, ViewMediaState>> = { ...prev }
      delete next[view]
      const remainingViews = (['front', 'side'] as const).filter(
        (k) => Boolean(next[k]) && !next[k]?.isDemo,
      )
      revokeBlobUrl(removedUrl)
      if (remainingViews.length === 0) {
        setMediaByView(buildDemoMediaMap(exerciseId))
        hydrateBuiltinSampleVideos(exerciseId, sampleSceneId)
        setActiveTab(plugin.supportedViews[0] ?? 'front')
      } else {
        setMediaByView(next)
        if (activeTab === view) {
          setActiveTab(remainingViews[0])
        }
      }
      invalidateCoach()
      showNotice(
        locale === 'zh'
          ? `已清除${view === 'front' ? '正面' : '侧面'}上传视频`
          : `Removed uploaded ${view} video`,
      )
    },
    [
      isBusy,
      exerciseId,
      sampleSceneId,
      plugin,
      activeTab,
      locale,
      showNotice,
      revokeBlobUrl,
      hydrateBuiltinSampleVideos,
      invalidateCoach,
    ],
  )

  const runVideoExtraction = useCallback(
    async (
      view: CameraView,
      file: File,
      url: string,
      clipRange?: { startSec: number; endSec: number },
    ) => {
      sampleAbortRef.current?.abort()
      extractAbortRef.current?.abort()
      exportAbortRef.current?.abort()
      const controller = new AbortController()
      extractAbortRef.current = controller

      const startedAt = performance.now()
      setExtractingView(view)
      setExtractError(null)
      setConfirmReset(false)
      setExtractProgress({ stage: 'loading-model', percent: 5, currentFrame: 0, totalFrames: 0 })

      try {
        // 动态按需懒加载 MediaPipe 视觉管线，按片段时长自适应帧率并在 CPU 回退下自动缩放 4K 画面
        const { extractPoseFramesFromVideo } = await import('#/core/vision/pose-extractor')
        const result = await extractPoseFramesFromVideo({
          videoUrl: url,
          view,
          startSec: clipRange?.startSec,
          endSec: clipRange?.endSec,
          onProgress: setExtractProgress,
          signal: controller.signal,
        })

        if (controller.signal.aborted) {
          URL.revokeObjectURL(url)
          return
        }

        // 在状态更新器外部统一释放旧 Blob URL，保证 React StrictMode 下状态更新函数纯净
        const currentMap = mediaByViewRef.current
        const replacedUrl = currentMap[view]?.videoUrl
        const prevRealOnly: Partial<Record<CameraView, ViewMediaState>> = {}
        for (const k of ['front', 'side'] as const) {
          const item = currentMap[k]
          if (!item || k === view) continue
          if (!item.isDemo) prevRealOnly[k] = item
        }
        prevRealOnly[view] = {
          rawFrames: result.frames,
          videoUrl: url,
          sourceLabel: file.name.replace(/\.[^.]+$/, ''),
          isDemo: false,
        }
        setMediaByView(prevRealOnly)
        revokeBlobUrl(replacedUrl)
        setActiveTab(view)
        invalidateCoach()

        const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(1)
        const parts: string[] = [
          locale === 'zh'
            ? `本地提取 ${result.frames.length} 帧（${result.effectiveSampleFps} fps，耗时 ${elapsedSec}s）`
            : `Extracted ${result.frames.length} frames locally (${result.effectiveSampleFps} fps, ${elapsedSec}s)`,
        ]
        if (clipRange) {
          parts.unshift(
            locale === 'zh'
              ? `片段 ${formatClipTime(result.clipStartSec)}–${formatClipTime(result.clipEndSec)}`
              : `Clip ${formatClipTime(result.clipStartSec)}–${formatClipTime(result.clipEndSec)}`,
          )
        } else if (result.truncatedAtSec) {
          parts.push(
            locale === 'zh'
              ? `视频超长已自动分析前 ${result.truncatedAtSec} 秒`
              : `Analyzed first ${result.truncatedAtSec}s of long clip`,
          )
        }
        if (result.modelSource === 'cdn') {
          parts.push(
            locale === 'zh'
              ? '当前使用官方 CDN 模型（运行 pnpm run setup:models 可离线缓存）'
              : 'Loaded model via CDN (run pnpm run setup:models for offline cache)',
          )
        }
        showNotice(parts.join(' · '))
      } catch (err) {
        URL.revokeObjectURL(url)
        if (err instanceof DOMException && err.name === 'AbortError') {
          showNotice(locale === 'zh' ? '已取消视频姿态提取' : 'Pose extraction cancelled')
        } else {
          setExtractError(mapExtractionError(err, locale))
        }
      } finally {
        if (extractAbortRef.current === controller) {
          extractAbortRef.current = null
          setExtractingView(null)
          setExtractProgress(null)
        }
      }
    },
    [locale, showNotice, revokeBlobUrl, invalidateCoach],
  )

  const handleVideoUpload = useCallback(
    async (view: CameraView, file: File | undefined) => {
      if (!file || isBusy) return
      if (!plugin.supportedViews.includes(view)) {
        view = plugin.supportedViews[0] ?? 'side'
      }
      if (!file.type.startsWith('video/')) {
        setExtractError(
          locale === 'zh'
            ? '请选择有效的视频文件（推荐 MP4 / WebM）。'
            : 'Please choose a valid video file (MP4 or WebM recommended).',
        )
        return
      }

      setExtractError(null)
      const url = URL.createObjectURL(file)
      try {
        const probe = await probeVideoMetadata(url)
        if (probe.durationSec <= 0.25) {
          URL.revokeObjectURL(url)
          setExtractError(mapExtractionError({ code: 'VIDEO_TOO_SHORT' }, locale))
          return
        }
        // 时长超过单次上限（45s）时自动弹出纯浏览器选段裁剪器，让用户定位真正开始训练的片段
        if (probe.durationSec > CLIP_MAX_WINDOW_SEC + 0.5) {
          revokeBlobUrl(pendingTrimRef.current?.videoUrl)
          setPendingTrimClip({
            view,
            file,
            videoUrl: url,
            durationSec: probe.durationSec,
            width: probe.width,
            height: probe.height,
          })
          return
        }
      } catch {
        // 探测失败时继续走提取主流程，由提取器给出标准错误提示
      }
      await runVideoExtraction(view, file, url)
    },
    [isBusy, plugin, locale, revokeBlobUrl, runVideoExtraction],
  )

  const handleCancelTrim = useCallback(() => {
    const current = pendingTrimRef.current
    if (current) revokeBlobUrl(current.videoUrl)
    setPendingTrimClip(null)
  }, [revokeBlobUrl])

  const handleConfirmTrim = useCallback(
    (range: { startSec: number; endSec: number }) => {
      const current = pendingTrimRef.current
      if (!current) return
      setPendingTrimClip(null)
      void runVideoExtraction(current.view, current.file, current.videoUrl, range)
    },
    [runVideoExtraction],
  )

  const resolveDefaultTargetView = useCallback((): CameraView => {
    if (activeTab === 'front' && plugin.supportedViews.includes('front')) return 'front'
    if (activeTab === 'side' && plugin.supportedViews.includes('side')) return 'side'
    return plugin.supportedViews[0] ?? 'side'
  }, [activeTab, plugin])

  // 全局粘贴视频支持（Ctrl/⌘+V 直接粘贴录像到当前视角或插件首选视角）
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (isBusy) return
      const file = Array.from(event.clipboardData?.files ?? []).find((f) =>
        f.type.startsWith('video/'),
      )
      if (!file) return
      event.preventDefault()
      void handleVideoUpload(resolveDefaultTargetView(), file)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [isBusy, resolveDefaultTargetView, handleVideoUpload])

  // 纯 TS 生物力学即时重算（零重新推理延迟）
  const analysisByView = useMemo(() => {
    const out: Partial<Record<CameraView, ViewAnalysisResult>> = {}
    for (const view of ['front', 'side'] as const) {
      const media = mediaByView[view]
      if (!media || media.rawFrames.length === 0) continue
      out[view] = runViewAnalysis({
        exerciseId,
        frames: media.rawFrames,
        view,
        profile,
        locale,
        sourceLabel: resolveMediaSourceLabel(media.sourceLabel, locale),
      })
    }
    return out
  }, [exerciseId, mediaByView, profile, locale])

  // P1-2：融合报告严格隔离真实视频与假 Demo
  const fusedReport = useMemo(() => {
    const reportViews: Partial<Record<CameraView, ViewAnalysisResult>> = {}
    for (const view of ['front', 'side'] as const) {
      const media = mediaByView[view]
      const res = analysisByView[view]
      if (!media || !res) continue
      if (hasAnyRealUpload && media.isDemo) continue
      reportViews[view] = res
    }
    if (!reportViews.front && !reportViews.side) return null
    return buildFusedReport({
      exerciseId,
      views: reportViews,
      profile,
      locale,
    })
  }, [exerciseId, mediaByView, analysisByView, hasAnyRealUpload, profile, locale])

  const exportTargetView: CameraView =
    activeTab === 'side' && analysisByView.side
      ? 'side'
      : analysisByView.front
        ? 'front'
        : 'side'

  async function handleExportVideo() {
    const analysis = analysisByView[exportTargetView]
    if (!analysis || exporting) return

    exportAbortRef.current?.abort()
    const controller = new AbortController()
    exportAbortRef.current = controller

    setExporting(true)
    setExportProgress(2)
    setExportError(null)
    try {
      const { exportAnnotatedVideo, triggerBlobDownload } = await import(
        '#/core/renderer/video-exporter'
      )
      const profileSummary = `${profile.heightCm} cm · ${profile.weightKg} kg · ${profile.loadLabel?.trim() || `${profile.loadKg} kg`}`
      const { blob, extension } = await exportAnnotatedVideo({
        analysis,
        videoUrl: mediaByView[exportTargetView]?.videoUrl ?? null,
        locale,
        options: overlayOptions,
        profileSummary,
        onProgress: setExportProgress,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      triggerBlobDownload(blob, `spotmyrep-${exerciseId}-${exportTargetView}.${extension}`)
      const sizeMb = (blob.size / (1024 * 1024)).toFixed(2)
      showNotice(
        locale === 'zh'
          ? `已保存 ${sizeMb} MB 标注视频（${extension.toUpperCase()}）`
          : `Saved ${sizeMb} MB annotated video (${extension.toUpperCase()})`,
      )
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        showNotice(locale === 'zh' ? '已取消视频导出' : 'Video export cancelled')
      } else {
        setExportError(mapExportError(err, locale))
      }
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null
        setExporting(false)
      }
    }
  }

  async function handleRunCoachApi() {
    if (!fusedReport || coachLoading) return
    const seq = ++coachSeqRef.current
    setCoachLoading(true)
    setCoachError(null)
    try {
      const primaryView = fusedReport.views.front ?? fusedReport.views.side
      const payload: CoachAnalyzeRequest = {
        locale,
        exerciseId: fusedReport.exerciseId,
        exerciseName: fusedReport.exerciseTitle,
        overallScore: fusedReport.overallScore ?? 0,
        totalReps: fusedReport.totalRepsCount,
        detectedVariants: [fusedReport.detectedVariantsShort],
        strengths: fusedReport.strengths.slice(0, 6).map((s) => `${s.element}: ${s.result}`),
        improvements: fusedReport.improvements.slice(0, 6).map((s) => `${s.element}: ${s.result}`),
        nextSessionCues: fusedReport.nextSessionCues,
        metricsSummary: {
          avgConcentricVelocityMs: primaryView?.avgConcentricVelocityMs ?? null,
          velocityLossPct: primaryView?.velocityLossPct ?? null,
          avgPowerWatts: primaryView?.avgPowerWatts ?? null,
          avgEccentricSeconds: primaryView?.avgEccentricSeconds ?? null,
        },
      }
      const res = await api<CoachAnalyzeResponse>('/api/coach/analyze', { json: payload })
      if (seq !== coachSeqRef.current) return
      setCoachResponse(res)
      showNotice(locale === 'zh' ? '已刷新教练综合点评' : 'Coach summary refreshed')
    } catch {
      if (seq !== coachSeqRef.current) return
      setCoachError(
        locale === 'zh'
          ? '教练接口暂时不可用，当前保留本地确定性报告结论，请稍后重试。'
          : 'Coach endpoint temporarily unavailable. Local deterministic report remains intact—please retry.',
      )
    } finally {
      if (seq === coachSeqRef.current) setCoachLoading(false)
    }
  }

  function handleQuickPrintPdf() {
    setActiveTab('report')
    setPrintRequestId((n) => n + 1)
  }

  const activeAnalysis =
    activeTab === 'front'
      ? analysisByView.front
      : activeTab === 'side'
        ? analysisByView.side
        : null
  const activeVideoUrl =
    activeTab === 'front'
      ? (mediaByView.front?.videoUrl ?? null)
      : activeTab === 'side'
        ? (mediaByView.side?.videoUrl ?? null)
        : null

  const videoUrlsByView: Partial<Record<CameraView, string | null>> = {
    front: mediaByView.front?.videoUrl ?? null,
    side: mediaByView.side?.videoUrl ?? null,
  }

  return (
    <div
      className="relative min-w-0 max-w-full space-y-3"
      onDragOver={(e) => {
        if (!isBusy && Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault()
          setIsDraggingFile(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget || e.currentTarget === e.target) setIsDraggingFile(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setIsDraggingFile(false)
        const file = e.dataTransfer.files?.[0]
        if (!file) return
        void handleVideoUpload(resolveDefaultTargetView(), file)
      }}
    >
      {/* 超长视频（>45s）自动弹出的纯浏览器选段裁剪弹窗 */}
      {pendingTrimClip ? (
        <VideoClipTrimmerModal
          clip={pendingTrimClip}
          locale={locale}
          onConfirm={handleConfirmTrim}
          onCancel={handleCancelTrim}
        />
      ) : null}

      {/* 拖放视频全屏落区遮罩（仅渲染当前动作插件支持的视角落区） */}
      {isDraggingFile ? (
        <div
          className="no-print fixed inset-0 z-50 grid place-items-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={(e) => {
            if (!e.relatedTarget || e.currentTarget === e.target) setIsDraggingFile(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setIsDraggingFile(false)
          }}
        >
          <div
            className={`grid w-full max-w-2xl gap-4 ${plugin.supportedViews.length > 1 ? 'sm:grid-cols-2' : 'max-w-md'}`}
          >
            {plugin.supportedViews.map((dropView) => (
              <div
                key={dropView}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  setIsDraggingFile(false)
                  void handleVideoUpload(dropView, e.dataTransfer.files?.[0])
                }}
                className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-blue-400 bg-slate-900/90 p-6 text-center text-white"
              >
                <Upload className="size-8 text-blue-400" />
                <p className="text-base font-bold">
                  {dropView === 'front'
                    ? locale === 'zh'
                      ? '松手载入：正面视角视频'
                      : 'Drop here: Front View Video'
                    : locale === 'zh'
                      ? '松手载入：侧面视角视频'
                      : 'Drop here: Side View Video'}
                </p>
                <p className="text-xs text-slate-300">
                  {locale === 'zh' ? '仅在浏览器本地解码，不上传服务器' : 'Decoded 100% locally in-browser'}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* 顶部紧凑工具条（移动端折叠档案，桌面端紧凑双行，打印时自动隐藏） */}
      <section className="no-print card min-w-0 max-w-full space-y-2 p-2.5" data-testid="studio-toolbar">
        {/* 行 1：动作插件 + 档案参数（移动端折叠为摘要胶囊）+ 上传按钮 */}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-muted">
              <span className="sr-only sm:not-sr-only">{locale === 'zh' ? '动作' : 'Lift'}</span>
              <select
                value={exerciseId}
                disabled={isBusy}
                onChange={(e) => handleExerciseChange(e.target.value)}
                className="min-h-10 max-w-[205px] truncate rounded-lg border border-line bg-bg px-2.5 py-1 text-xs font-semibold text-fg outline-none focus:border-fg disabled:opacity-50 sm:min-h-8 sm:max-w-[220px] sm:text-sm"
                data-testid="exercise-select"
              >
                {plugins.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name[locale]}
                  </option>
                ))}
              </select>
            </label>

            {/* 移动端折叠参数摘要按钮 */}
            <button
              type="button"
              onClick={() => setProfileExpandedMobile((v) => !v)}
              aria-expanded={profileExpandedMobile}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line bg-bg-soft/80 px-2.5 font-mono text-xs font-semibold text-fg md:hidden"
            >
              <span>
                {profile.heightCm}cm · {profile.weightKg}kg · {profile.loadKg}kg
              </span>
              <Pencil className="size-3 text-muted" />
            </button>

            {/* 桌面常驻 / 移动端点击展开的草稿态参数输入（可自由清空重输，不强制回弹） */}
            <div
              className={`${profileExpandedMobile ? 'flex' : 'hidden md:flex'} flex-wrap items-center gap-1.5 rounded-lg border border-line bg-bg-soft/70 px-2 py-1 text-xs`}
            >
              <label className="flex items-center gap-1">
                <span className="text-muted">{locale === 'zh' ? '身高' : 'H'}</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={120}
                  max={230}
                  value={draftHeight}
                  onChange={(e) => setDraftHeight(e.target.value)}
                  onBlur={() => applyDraftProfile()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyDraftProfile()
                  }}
                  className="min-h-8 w-14 rounded bg-card px-1.5 text-right font-mono font-semibold text-fg md:min-h-7"
                />
                <span className="text-muted">cm</span>
              </label>
              <span className="text-line">·</span>
              <label className="flex items-center gap-1">
                <span className="text-muted">{locale === 'zh' ? '体重' : 'BW'}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={35}
                  max={200}
                  step={0.5}
                  value={draftWeight}
                  onChange={(e) => setDraftWeight(e.target.value)}
                  onBlur={() => applyDraftProfile()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyDraftProfile()
                  }}
                  className="min-h-8 w-14 rounded bg-card px-1.5 text-right font-mono font-semibold text-fg md:min-h-7"
                />
                <span className="text-muted">kg</span>
              </label>
              <span className="text-line">·</span>
              <label className="flex items-center gap-1">
                <span className="text-muted">{locale === 'zh' ? '负重' : 'Load'}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={400}
                  step={0.5}
                  value={draftLoad}
                  onChange={(e) => setDraftLoad(e.target.value)}
                  onBlur={() => applyDraftProfile()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyDraftProfile()
                  }}
                  className="min-h-8 w-14 rounded bg-card px-1.5 text-right font-mono font-semibold text-fg md:min-h-7"
                />
                <span className="text-muted">kg</span>
              </label>
              <button
                type="button"
                onClick={handleResetProfile}
                title={locale === 'zh' ? '恢复默认身高/体重/负重' : 'Reset athlete profile'}
                aria-label={locale === 'zh' ? '恢复默认档案' : 'Reset athlete profile'}
                className="grid size-7 place-items-center rounded text-muted hover:bg-card hover:text-fg"
              >
                <RotateCcw className="size-3.5" />
              </button>
            </div>
          </div>

          {/* 上传正面 / 侧面（支持点击、拖放、粘贴） */}
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={frontInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(e) => {
                void handleVideoUpload('front', e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <input
              ref={sideInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(e) => {
                void handleVideoUpload('side', e.target.files?.[0])
                e.target.value = ''
              }}
            />
            {plugin.supportedViews.includes('front') ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => frontInputRef.current?.click()}
                className="btn-ghost min-h-10 px-3 py-1.5 text-xs sm:min-h-8"
                data-testid="upload-front-btn"
              >
                <Upload className="size-3.5" />
                <span>{locale === 'zh' ? '上传正面' : 'Front Clip'}</span>
              </button>
            ) : null}
            {plugin.supportedViews.includes('side') ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => sideInputRef.current?.click()}
                className="btn-ghost min-h-10 px-3 py-1.5 text-xs sm:min-h-8"
                data-testid="upload-side-btn"
              >
                <Upload className="size-3.5" />
                <span>{locale === 'zh' ? '上传侧面' : 'Side Clip'}</span>
              </button>
            ) : null}
            {hasAnyRealUpload ? (
              confirmReset ? (
                <div className="inline-flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/10 px-2 py-1 text-xs">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleResetToDemo}
                    className="min-h-7 rounded bg-amber-600 px-2 font-semibold text-white disabled:opacity-50"
                  >
                    {locale === 'zh' ? '确认重置' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="min-h-7 px-1.5 text-muted hover:text-fg"
                  >
                    {locale === 'zh' ? '取消' : 'Cancel'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmReset(true)}
                  className="btn-ghost min-h-10 px-2.5 py-1.5 text-xs sm:min-h-8"
                >
                  <PlayCircle className="size-3.5" />
                  <span className="hidden sm:inline">{locale === 'zh' ? '回到示例' : 'Demo'}</span>
                </button>
              )
            ) : null}
          </div>
        </div>

        {/* 行 2：单行横排视角分段条（grid-cols-3 防移动端竖排挤字）+ 导出操作 */}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
          <div
            role="tablist"
            aria-label={locale === 'zh' ? '分析视图切换' : 'Analysis view tabs'}
            className="grid w-full min-w-0 grid-cols-3 rounded-lg border border-line bg-bg-soft p-0.5 text-xs font-semibold sm:inline-flex sm:w-auto"
          >
            {plugin.supportedViews.map((v) => {
              const media = mediaByView[v]
              const ready = Boolean(analysisByView[v])
              const isDemo = media?.isDemo
              const isReal = media && !media.isDemo
              return (
                <div key={v} className="flex min-w-0 items-center">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === v}
                    disabled={!ready}
                    onClick={() => setActiveTab(v)}
                    data-testid={`tab-view-${v}`}
                    className={`flex min-h-10 w-full items-center justify-center gap-1 rounded-md px-2 py-1 whitespace-nowrap transition sm:min-h-8 sm:px-3 ${
                      activeTab === v
                        ? 'bg-ink text-ink-fg shadow-xs'
                        : 'text-muted hover:text-fg disabled:opacity-40'
                    }`}
                  >
                    <Film className="hidden size-3.5 shrink-0 sm:inline" />
                    <span className="sm:hidden">
                      {v === 'front' ? (locale === 'zh' ? '正面' : 'Front') : locale === 'zh' ? '侧面' : 'Side'}
                    </span>
                    <span className="hidden sm:inline">
                      {v === 'front'
                        ? locale === 'zh'
                          ? '正面视角'
                          : 'Front View'
                        : locale === 'zh'
                          ? '侧面视角'
                          : 'Side View'}
                    </span>
                    {isDemo ? (
                      <span className="rounded bg-blue-700 px-1.5 py-0.5 text-[10px] font-bold text-white">
                        DEMO
                      </span>
                    ) : null}
                  </button>
                  {isReal ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleRemoveRealView(v)}
                      aria-label={locale === 'zh' ? `移除${v === 'front' ? '正面' : '侧面'}视频` : `Remove ${v} clip`}
                      className="ml-0.5 grid size-7 shrink-0 place-items-center rounded text-muted hover:bg-card hover:text-red-500 disabled:opacity-40"
                    >
                      <X className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              )
            })}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'report'}
              disabled={!fusedReport}
              onClick={() => setActiveTab('report')}
              data-testid="tab-view-report"
              className={`flex min-h-10 items-center justify-center gap-1 rounded-md px-2 py-1 whitespace-nowrap transition sm:min-h-8 sm:px-3 ${
                activeTab === 'report'
                  ? 'bg-ink text-ink-fg shadow-xs'
                  : 'text-muted hover:text-fg disabled:opacity-40'
              }`}
            >
              <FileText className="hidden size-3.5 shrink-0 sm:inline" />
              <span className="sm:hidden">{locale === 'zh' ? '报告' : 'Report'}</span>
              <span className="hidden sm:inline">
                {locale === 'zh' ? '多页 PDF 报告' : 'Multi-Page Report'}
              </span>
            </button>
          </div>

          {/* 示例场景一键切换（居家客厅 / 真实健身房 / 影棚标准），仅在内置示例态显示 */}
          {!hasAnyRealUpload && availablePresets.length > 1 ? (
            <div
              className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-bg-soft/80 p-0.5 text-xs"
              role="group"
              aria-label={locale === 'zh' ? '示例视频场景' : 'Sample video scene'}
              data-testid="sample-scene-switcher"
            >
              <span className="hidden px-2 text-[11px] font-medium text-muted xl:inline">
                {locale === 'zh' ? '示例场景' : 'Scene'}
              </span>
              {availablePresets.map((preset) => {
                const active = sampleSceneId === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    disabled={isBusy}
                    onClick={() => handleSampleSceneChange(preset.id)}
                    data-testid={`sample-scene-${preset.id}`}
                    className={`min-h-9 rounded-md px-2.5 py-1 font-semibold whitespace-nowrap transition sm:min-h-7 ${
                      active
                        ? 'bg-card text-fg shadow-xs ring-1 ring-line'
                        : 'text-muted hover:text-fg'
                    }`}
                  >
                    {preset.label[locale]}
                  </button>
                )
              })}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            {exporting ? (
              <div className="inline-flex items-center gap-1.5">
                <span className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-ink px-3.5 text-xs font-semibold text-ink-fg sm:min-h-8">
                  <Download className="size-3.5 animate-pulse" />
                  {locale === 'zh' ? `导出中 ${exportProgress}%` : `Exporting ${exportProgress}%`}
                </span>
                <button
                  type="button"
                  onClick={() => exportAbortRef.current?.abort()}
                  className="btn-ghost min-h-10 px-2.5 text-xs sm:min-h-8"
                >
                  {locale === 'zh' ? '取消' : 'Cancel'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={extractingView !== null || (!analysisByView.front && !analysisByView.side)}
                onClick={() => {
                  void handleExportVideo()
                }}
                className="btn-primary min-h-10 px-3.5 py-1.5 text-xs sm:min-h-8"
                data-testid="export-video-btn"
              >
                <Download className="size-3.5" />
                {locale === 'zh'
                  ? `导出${exportTargetView === 'side' ? '侧面' : '正面'}视频 (${supportsNativeMp4 ? 'MP4' : 'WebM'})`
                  : `Export ${exportTargetView === 'side' ? 'Side' : 'Front'} (${supportsNativeMp4 ? 'MP4' : 'WebM'})`}
              </button>
            )}
            {/* 报告 Tab 内已有主打印按钮，工具条仅在非报告 Tab 显示快捷打印避免重复 CTA */}
            {activeTab !== 'report' ? (
              <button
                type="button"
                disabled={!fusedReport}
                onClick={handleQuickPrintPdf}
                className="btn-ghost min-h-10 px-3 py-1.5 text-xs sm:min-h-8"
              >
                <FileText className="size-3.5" />
                {locale === 'zh' ? '导出 PDF' : 'Export PDF'}
              </button>
            ) : null}
          </div>
        </div>

        {/* 演示态清晰提示条（可拖放或粘贴替换） / 单视角真实上传提示 */}
        {!hasAnyRealUpload && !extractProgress ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs text-fg">
            <span className="flex items-center gap-1.5">
              <Info className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
              {locale === 'zh'
                ? '当前为内置演示数据：直接拖入视频、Ctrl/⌘+V 粘贴或点击上方按钮即可本地分析你的训练录像。'
                : 'Viewing built-in demo data: drag & drop a video, press Ctrl/⌘+V, or click upload to analyze locally.'}
            </span>
          </div>
        ) : null}

        {hasAnyRealUpload && (!mediaByView.front || !mediaByView.side) && !extractProgress ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-fg">
            <span>
              {!mediaByView.side
                ? locale === 'zh'
                  ? '已载入正面真实视频（报告仅计入真实视频）。上传侧面视频可解锁腰椎弧度掩码与双视角融合。'
                  : 'Front video loaded (report excludes demo data). Upload a side clip to unlock lumbar mask & dual-view fusion.'
                : locale === 'zh'
                  ? '已载入侧面真实视频（报告仅计入真实视频）。上传正面视频可解锁双肘对称与双视角融合。'
                  : 'Side video loaded (report excludes demo data). Upload a front clip to unlock symmetry & dual-view fusion.'}
            </span>
          </div>
        ) : null}

        {/* 本地 MediaPipe 提取进度条 + 取消按钮 + ARIA progressbar */}
        {extractProgress ? (
          <div className="space-y-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
              <span>
                {extractProgress.stage === 'loading-model'
                  ? locale === 'zh'
                    ? '正在加载本地 MediaPipe Pose 模型与 WASM 运行时…'
                    : 'Loading local MediaPipe Pose model & WASM runtime…'
                  : locale === 'zh'
                    ? `正在本地逐帧提取姿态与掩码（${extractProgress.currentFrame}/${extractProgress.totalFrames}）…`
                    : `Extracting pose landmarks & segmentation masks locally (${extractProgress.currentFrame}/${extractProgress.totalFrames})…`}
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold">{extractProgress.percent}%</span>
                <button
                  type="button"
                  onClick={() => extractAbortRef.current?.abort()}
                  className="rounded border border-blue-500/40 px-2 py-0.5 text-[11px] font-semibold hover:bg-blue-500/20"
                >
                  {locale === 'zh' ? '取消' : 'Cancel'}
                </button>
              </div>
            </div>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={extractProgress.percent}
              className="h-1.5 w-full overflow-hidden rounded-full bg-bg-soft"
            >
              <div
                className="h-full bg-blue-500 transition-all"
                style={{ width: `${extractProgress.percent}%` }}
              />
            </div>
          </div>
        ) : null}

        {/* 成功微反馈提示条 */}
        {statusNotice ? (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200"
          >
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5 shrink-0" />
              {statusNotice}
            </span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              aria-label={locale === 'zh' ? '关闭提示' : 'Dismiss notice'}
              className="grid size-6 place-items-center rounded hover:bg-emerald-500/20"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}

        {/* 可关闭的错误横幅 */}
        {extractError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-red-400/50 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            <span>{extractError}</span>
            <button
              type="button"
              onClick={() => setExtractError(null)}
              aria-label={locale === 'zh' ? '关闭错误提示' : 'Dismiss error'}
              className="grid size-6 shrink-0 place-items-center rounded hover:bg-red-500/20"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}

        {exportError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-red-400/50 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            <span>{exportError}</span>
            <button
              type="button"
              onClick={() => setExportError(null)}
              aria-label={locale === 'zh' ? '关闭错误提示' : 'Dismiss error'}
              className="grid size-6 shrink-0 place-items-center rounded hover:bg-red-500/20"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}
      </section>

      {/* 主区域：1:1 深色遥测驾驶舱 OR 浅色 A4 多页报告 */}
      {activeTab === 'report' && fusedReport ? (
        <PrintableReport
          report={fusedReport}
          locale={locale}
          videoUrlsByView={videoUrlsByView}
          coachResponse={coachResponse}
          coachStatus={coachStatus}
          coachLoading={coachLoading}
          coachError={coachError}
          printRequestId={printRequestId}
          onPrintHandled={() => setPrintRequestId(0)}
          onRunCoach={() => {
            void handleRunCoachApi()
          }}
        />
      ) : activeAnalysis ? (
        <CockpitStage
          analysis={activeAnalysis}
          videoUrl={activeVideoUrl}
          profile={profile}
          locale={locale}
          overlayOptions={overlayOptions}
          onOverlayOptionsChange={setOverlayOptions}
        />
      ) : null}
    </div>
  )
}
