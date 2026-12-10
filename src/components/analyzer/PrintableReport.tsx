// 1:1 复刻原推文的多页 A4 浅色白纸报告视图：
// 修复打印隐藏页眉页脚（P0-3）、补全 improvements 待改进表（P0-4）、移动端 7 列表横向滚动提示（P0-5）、
// 嵌入正/侧代表性关键帧快照（P2-3）、教练错误重试闭环（P1-7）与 WCAG 2.2 AA 色盲/对比度加固（P1-9）。

import { AlertTriangle, Dumbbell, Printer, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  CameraView,
  FusedReport,
  LocaleCode,
  ViewAnalysisResult,
} from '#/core/biomechanics/types'
import { renderVideoOverlayStage } from '#/core/renderer/hud-canvas'
import { loadVideoElement, seekVideoElement } from '#/core/vision/video-media'
import type { CoachAnalyzeResponse, CoachStatusResponse } from '#/shared/contracts'
import { StatusGlyph } from './StatusGlyph'

function formatSourceLabel(raw: string, locale: LocaleCode): string {
  if (raw === 'DEMO_FRONT') return locale === 'zh' ? '内置正面示例' : 'Built-in Front Demo'
  if (raw === 'DEMO_SIDE') return locale === 'zh' ? '内置侧面示例' : 'Built-in Side Demo'
  if (raw.length <= 44) return raw
  return `${raw.slice(0, 26)}…${raw.slice(-14)}`
}

interface PrintableReportProps {
  report: FusedReport
  locale: LocaleCode
  videoUrlsByView: Partial<Record<CameraView, string | null>>
  coachResponse: CoachAnalyzeResponse | null
  coachStatus: CoachStatusResponse | null
  coachLoading: boolean
  coachError: string | null
  onRunCoach: () => void
  /** 非 0 时在关键帧快照就绪后自动触发一次打印，避免快捷导出 PDF 时快照尚未渲染完。 */
  printRequestId?: number
  onPrintHandled?: () => void
}

export function PrintableReport({
  report,
  locale,
  videoUrlsByView,
  coachResponse,
  coachStatus,
  coachLoading,
  coachError,
  onRunCoach,
  printRequestId = 0,
  onPrintHandled,
}: PrintableReportProps) {
  const { profile } = report
  const front = report.views.front
  const side = report.views.side
  const allViews = [front, side].filter((v): v is ViewAnalysisResult => Boolean(v))
  const loadText = profile.loadLabel?.trim() || `${profile.loadKg} kg`
  const dateText = new Date(report.generatedAt).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US')

  const [snapshots, setSnapshots] = useState<Partial<Record<CameraView, string>>>({})
  const [snapshotsReady, setSnapshotsReady] = useState(false)

  // 按需为正/侧各生成一张代表性最低点关键帧快照（含蓝幽灵与骨架），复用共享视频加载与跳帧工具并支持 Abort 清理
  useEffect(() => {
    const controller = new AbortController()
    setSnapshotsReady(false)

    async function captureViewSnapshot(viewResult: ViewAnalysisResult): Promise<string | null> {
      const targetRep = viewResult.reps[Math.min(1, Math.max(0, viewResult.reps.length - 1))]
      const frame =
        viewResult.frames[targetRep ? targetRep.bottomFrame : 0] ?? viewResult.frames[0]
      if (!frame) return null

      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 690
      const ctx = canvas.getContext('2d')
      if (!ctx) return null

      const url = videoUrlsByView[viewResult.view] ?? null
      let videoEl: HTMLVideoElement | null = null
      try {
        if (url) {
          videoEl = document.createElement('video')
          videoEl.muted = true
          videoEl.playsInline = true
          videoEl.preload = 'auto'
          videoEl.crossOrigin = 'anonymous'
          await loadVideoElement(videoEl, url, {
            timeoutMs: 4000,
            signal: controller.signal,
            createError: () => new Error('snapshot_load_failed'),
          })
          await seekVideoElement(videoEl, frame.timeSec, {
            timeoutMs: 2000,
            signal: controller.signal,
            createError: () => new Error('snapshot_seek_failed'),
          })
        }
        renderVideoOverlayStage(
          ctx,
          { x: 0, y: 0, w: canvas.width, h: canvas.height },
          videoEl && videoEl.readyState >= 2 ? videoEl : null,
          frame,
          {
            showSkeleton: true,
            showGhost: true,
            showGuidesAndLabels: true,
            showLumbarMask: viewResult.supportsLumbarMask,
          },
          locale,
          viewResult.view,
          targetRep?.avgConcentricVelocityMs,
        )
        return canvas.toDataURL('image/jpeg', 0.86)
      } catch {
        return null
      } finally {
        if (videoEl) {
          videoEl.src = ''
          videoEl.load()
        }
      }
    }

    void (async () => {
      const next: Partial<Record<CameraView, string>> = {}
      for (const v of [report.views.front, report.views.side]) {
        if (!v || controller.signal.aborted) continue
        const dataUrl = await captureViewSnapshot(v)
        if (dataUrl && !controller.signal.aborted) next[v.view] = dataUrl
      }
      if (!controller.signal.aborted) {
        setSnapshots(next)
        setSnapshotsReady(true)
      }
    })()

    return () => {
      controller.abort()
    }
  }, [report, locale, videoUrlsByView.front, videoUrlsByView.side])

  // 快捷导出 PDF 时等待关键帧快照就绪后再唤起浏览器打印，消除图片空白竞态
  useEffect(() => {
    if (printRequestId <= 0 || !snapshotsReady) return
    const raf = window.requestAnimationFrame(() => {
      window.print()
      onPrintHandled?.()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [printRequestId, snapshotsReady, onPrintHandled])

  const scoreSummary = !report.hasValidReps
    ? '—'
    : report.frontScore !== null && report.sideScore !== null
      ? `${report.frontScore} · ${report.sideScore}`
      : `${report.overallScore ?? '—'}`

  const coachEngineBadge = coachStatus
    ? coachStatus.externalLlmConfigured
      ? locale === 'zh'
        ? `AI 教练：${coachStatus.activeProvider}`
        : `AI Coach: ${coachStatus.activeProvider}`
      : locale === 'zh'
        ? '教练引擎：本地离线生物力学规则'
        : 'Coach: Local deterministic engine'
    : null

  return (
    <div className="min-w-0 max-w-full space-y-4">
      {/* 非打印态顶部动作栏（方位无关文案，触控热区 ≥ 44px） */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-card px-4 py-3">
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-muted">
            {locale === 'zh'
              ? '白纸 A4 排版已就绪：点击「打印 / 导出 PDF 报告」即可通过浏览器保存矢量多页 PDF。'
              : 'Print-ready A4 layout: click "Print / Save PDF Report" to export a crisp vector multi-page PDF.'}
          </p>
          {coachEngineBadge ? (
            <span className="inline-flex items-center rounded-full border border-line bg-bg-soft px-2.5 py-0.5 text-[11px] font-medium text-muted">
              {coachEngineBadge}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={coachLoading}
            onClick={onRunCoach}
            className="btn-ghost min-h-11 px-3.5 py-2 text-xs lg:min-h-9"
            data-testid="report-run-coach"
          >
            <Sparkles className="size-3.5" />
            {coachLoading
              ? locale === 'zh'
                ? '生成教练点评中…'
                : 'Generating coach verdict…'
              : locale === 'zh'
                ? '刷新教练接口点评'
                : 'Refresh Coach Summary'}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="btn-primary min-h-11 px-4 py-2 text-xs lg:min-h-9"
            data-testid="report-print-pdf"
          >
            <Printer className="size-3.5" />
            {locale === 'zh' ? '打印 / 导出 PDF 报告' : 'Print / Save PDF Report'}
          </button>
        </div>
      </div>

      {/* 教练接口失败显式可重试告警（绝不静默吞错） */}
      {coachError ? (
        <div
          role="alert"
          data-testid="coach-error-banner"
          className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-400/50 bg-red-500/10 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
        >
          <span>{coachError}</span>
          <button
            type="button"
            onClick={onRunCoach}
            className="min-h-8 rounded-md border border-red-400/60 px-2.5 font-semibold hover:bg-red-500/15"
          >
            {locale === 'zh' ? '重试' : 'Retry'}
          </button>
        </div>
      ) : null}

      {/* A4 报告主纸面（固定浅色白底，完整保留 <header> 与 <footer> 供打印输出） */}
      <article
        className="print-sheet mx-auto min-w-0 max-w-[920px] space-y-7 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-lg sm:p-10"
        data-testid="printable-report"
      >
        {/* 头部标题区（使用 h2 避免与页面 h1 冲突） */}
        <header className="flex items-start gap-4 border-b border-slate-200 pb-5">
          <div className="grid size-12 shrink-0 place-items-center rounded-full bg-blue-600 text-white shadow-sm sm:size-14">
            <Dumbbell className="size-6 sm:size-7" aria-hidden />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
              {locale === 'zh'
                ? `动作技术分析：${report.exerciseTitle}`
                : `Technique Analysis: ${report.exerciseTitle}`}
            </h2>
            <p className="break-words text-xs text-slate-600 sm:text-sm">
              {front
                ? `${locale === 'zh' ? '正面' : 'Front'}（${formatSourceLabel(front.sourceLabel, locale)}，${front.reps.length} ${locale === 'zh' ? '次' : 'reps'}）`
                : ''}
              {front && side ? ' + ' : ''}
              {side
                ? `${locale === 'zh' ? '侧面' : 'Side'}（${formatSourceLabel(side.sourceLabel, locale)}，${side.reps.length} ${locale === 'zh' ? '次' : 'reps'}）`
                : ''}
              {' · '}
              {locale === 'zh' ? '档案' : 'profile'}: {profile.heightCm} cm, {profile.weightKg} kg, {loadText}
            </p>
            <p className="text-xs font-medium text-blue-700">{report.muscleGroups}</p>
          </div>
        </header>

        {!report.hasValidReps ? (
          <section className="flex items-start gap-3 rounded-lg border-l-4 border-amber-500 bg-amber-50 px-4 py-3.5 text-sm text-amber-950">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" aria-hidden />
            <p>{report.verdict}</p>
          </section>
        ) : null}

        {/* 5 张核心 KPI 卡片 */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="min-w-0 rounded-lg bg-slate-50 px-3.5 py-3">
            <p className="font-mono text-2xl font-extrabold text-slate-900">{report.totalRepsLabel}</p>
            <p className="mt-0.5 text-[11px] leading-tight text-slate-600">
              {front && side
                ? locale === 'zh'
                  ? '总次数（正面 + 侧面）'
                  : 'reps: front + side'
                : locale === 'zh'
                  ? '有效重复次数'
                  : 'detected reps'}
            </p>
          </div>
          <div className="min-w-0 rounded-lg bg-slate-50 px-3.5 py-3">
            <p className="font-mono text-2xl font-extrabold text-blue-700">{scoreSummary}</p>
            <p className="mt-0.5 text-[11px] leading-tight text-slate-600">
              {locale === 'zh' ? '综合评分 /100' : 'avg score /100'}
            </p>
          </div>
          <div className="min-w-0 rounded-lg bg-slate-50 px-3.5 py-3">
            <p className="font-mono text-2xl font-extrabold text-blue-700">{report.detectedVariantsShort}</p>
            <p className="mt-0.5 text-[11px] leading-tight text-slate-600">
              {locale === 'zh' ? '已识别合法变体' : 'detected valid variants'}
            </p>
          </div>
          <div className="min-w-0 rounded-lg bg-slate-50 px-3.5 py-3">
            <p className="font-mono text-2xl font-extrabold text-red-700">
              {report.errorCount} + {report.warningCount}
            </p>
            <p className="mt-0.5 text-[11px] leading-tight text-slate-600">
              {locale === 'zh' ? '待修正错误 + 临界项' : 'errors + borderline cues'}
            </p>
          </div>
          <div className="col-span-2 min-w-0 rounded-lg bg-slate-50 px-3.5 py-3 sm:col-span-1">
            <p className="font-mono text-xl font-extrabold text-slate-900">{report.avgVelocityLabel}</p>
            <p className="mt-0.5 text-[11px] leading-tight text-slate-600">
              {locale === 'zh'
                ? `均速 · 组内衰减 ${report.velocityLossLabel}`
                : `avg speed · drop ${report.velocityLossLabel}`}
            </p>
          </div>
        </section>

        {/* 绿色结论盒（净化掉开发者 BYOK 广告语，仅呈现面向训练者的专业结论） */}
        <section className="rounded-lg border-l-4 border-emerald-600 bg-emerald-50/90 px-4 py-3.5 text-sm leading-6 text-slate-800">
          <strong className="font-bold text-slate-900">
            {locale === 'zh' ? '综合结论：' : 'Verdict: '}
          </strong>
          {coachResponse?.verdict ?? report.verdict}
        </section>

        {/* 蓝色变体说明盒 */}
        <section className="rounded-lg border-l-4 border-blue-600 bg-blue-50/90 px-4 py-3.5 text-sm leading-6 text-slate-800">
          <p className="mb-1 font-bold text-blue-800">
            {locale === 'zh'
              ? `已识别动作变体：${report.detectedVariantsShort} — 均属正确技术`
              : `Detected variants: ${report.detectedVariantsShort} — valid technique`}
          </p>
          <p>{report.variantNarrative}</p>
        </section>

        {/* 测量方法说明 */}
        <section className="space-y-1.5">
          <h3 className="text-lg font-extrabold text-slate-900">
            {locale === 'zh' ? '测量方法与标定说明' : 'How it was measured'}
          </h3>
          <p className="text-sm leading-6 text-slate-700">{report.methodologyNote}</p>
        </section>

        {/* 下次训练 3 件事 */}
        <section className="rounded-lg border-l-4 border-blue-600 bg-slate-50 px-5 py-4">
          <h3 className="mb-2 text-base font-extrabold text-slate-900">
            {locale === 'zh' ? '下次训练重点 — 3 件事' : 'For your next workout — 3 priorities'}
          </h3>
          <ol className="space-y-1.5 text-sm leading-6 text-slate-800">
            {(coachResponse?.priorities ?? report.nextSessionCues).map((cue, idx) => (
              <li key={idx}>
                <span className="font-bold text-blue-700">{idx + 1}. </span>
                {cue}
              </li>
            ))}
          </ol>
        </section>

        {/* 关键帧快照对比（嵌入正/侧最低点带蓝色幽灵快照） */}
        {Object.keys(snapshots).length > 0 ? (
          <section className="print-break-before space-y-3 pt-2">
            <h3 className="text-xl font-extrabold text-slate-900">
              {locale === 'zh' ? '代表性关键帧快照（含蓝色标准幽灵）' : 'Representative Keyframes (with Blue Ghost)'}
            </h3>
            <div className="grid gap-4 sm:grid-cols-2">
              {allViews.map((v) => {
                const src = snapshots[v.view]
                if (!src) return null
                return (
                  <figure
                    key={v.view}
                    className="min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-950"
                  >
                    <img
                      src={src}
                      alt={
                        v.view === 'front'
                          ? locale === 'zh'
                            ? '正面最低点关键帧'
                            : 'Front view bottom keyframe'
                          : locale === 'zh'
                            ? '侧面最低点关键帧'
                            : 'Side view bottom keyframe'
                      }
                      className="block w-full max-w-full object-contain"
                    />
                    <figcaption className="bg-slate-900 px-3 py-2 text-xs text-slate-200">
                      {v.view === 'front'
                        ? locale === 'zh'
                          ? `正面视角 · 评分 ${v.overallScore ?? '—'}/100 · ${v.detectedVariantLabel}`
                          : `Front view · score ${v.overallScore ?? '—'}/100 · ${v.detectedVariantLabel}`
                        : locale === 'zh'
                          ? `侧面视角 · 评分 ${v.overallScore ?? '—'}/100 · ${v.detectedVariantLabel}`
                          : `Side view · score ${v.overallScore ?? '—'}/100 · ${v.detectedVariantLabel}`}
                    </figcaption>
                  </figure>
                )
              })}
            </div>
          </section>
        ) : null}

        {/* 各视角核心对比表 */}
        <section className="print-break-before space-y-3 pt-2">
          <div>
            <h3 className="text-xl font-extrabold text-slate-900">
              {locale === 'zh' ? '各视角核心对比' : 'What each view showed'}
            </h3>
            <p className="text-xs text-slate-600">
              {allViews
                .map(
                  (v) =>
                    `${v.view === 'front' ? (locale === 'zh' ? '正面' : 'Front') : locale === 'zh' ? '侧面' : 'Side'} ${v.calibration.pxPerCm.toFixed(2)} px/cm`,
                )
                .join(' · ')}{' '}
              —{' '}
              {locale === 'zh'
                ? '已统一换算为真实厘米与角度，消除站距误差'
                : 'normalized to cm and degrees to remove camera distance variance'}
            </p>
          </div>
          <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="bg-blue-700 text-white">
                  <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '指标' : 'Parameter'}</th>
                  <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '正面视角' : 'Front view'}</th>
                  <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '侧面视角' : 'Side view'}</th>
                  <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '综合结论' : 'Conclusion'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {report.viewComparisonRows.map((row) => (
                  <tr key={row.parameter} className="odd:bg-white even:bg-slate-50/70">
                    <td className="px-3.5 py-2.5 font-semibold text-slate-900">{row.parameter}</td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-700">{row.frontValue}</td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-700">{row.sideValue}</td>
                    <td className="px-3.5 py-2.5 text-slate-800">
                      <span className="inline-flex items-center gap-2">
                        <StatusGlyph surface="light" tone={row.tone} locale={locale} />
                        <span>{row.conclusion}</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* P0-4 补全：需要改进的地方（红/琥珀表头，严格对齐 KPI 错误 + 临界项数字） */}
        <section className="space-y-3" data-testid="report-improvements-section">
          <h3 className="text-xl font-extrabold text-slate-900">
            {locale === 'zh' ? '需要改进的地方' : 'To improve'}
          </h3>
          {report.improvements.length > 0 ? (
            <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[500px] border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="bg-red-700 text-white">
                    <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '待改进项' : 'Item'}</th>
                    <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '实测数值' : 'Measured'}</th>
                    <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '纠正建议' : 'How to fix'}</th>
                    <th className="w-12 px-3 py-2.5 text-center">{locale === 'zh' ? '级别' : 'Level'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {report.improvements.map((row, idx) => (
                    <tr key={`${row.element}-${idx}`} className="odd:bg-white even:bg-red-50/40">
                      <td className="px-3.5 py-2.5 font-semibold text-slate-900">{row.element}</td>
                      <td className="px-3.5 py-2.5 font-mono font-semibold text-red-700">{row.result}</td>
                      <td className="px-3.5 py-2.5 text-slate-700">{row.standard}</td>
                      <td className="px-3 py-2.5 text-center">
                        <StatusGlyph surface="light" tone={row.tone} locale={locale} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              {locale === 'zh'
                ? '本组未检测到需立即修正的高风险错误项，继续保持当前动作质量。'
                : 'No high-risk technical faults detected in this set. Keep up the consistent execution.'}
            </div>
          )}
        </section>

        {/* 做得好的点（绿色表头） */}
        <section className="space-y-3">
          <h3 className="text-xl font-extrabold text-slate-900">
            {locale === 'zh' ? '你做得很好的地方' : 'What you do well'}
          </h3>
          <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[500px] border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="bg-emerald-700 text-white">
                  <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '动作要素' : 'Element'}</th>
                  <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '实测表现' : 'Your result'}</th>
                  <th className="px-3.5 py-2.5 font-semibold">{locale === 'zh' ? '标准 / 建议' : 'Standard / note'}</th>
                  <th className="w-12 px-3 py-2.5 text-center">{locale === 'zh' ? '状态' : 'Status'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {report.strengths.map((row, idx) => (
                  <tr key={`${row.element}-${idx}`} className="odd:bg-white even:bg-slate-50/70">
                    <td className="px-3.5 py-2.5 font-semibold text-slate-900">{row.element}</td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-700">{row.result}</td>
                    <td className="px-3.5 py-2.5 text-slate-700">{row.standard}</td>
                    <td className="px-3 py-2.5 text-center">
                      <StatusGlyph surface="light" tone={row.tone} locale={locale} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 每次重复明细表 + 速度趋势 SVG 折线图（移动端带横向滚动与滑动提示） */}
        {allViews.map((v) => (
          <section key={v.view} className="print-break-before space-y-3 pt-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-lg font-extrabold text-slate-900">
                {v.view === 'front'
                  ? locale === 'zh'
                    ? '正面组：每次重复明细与速度趋势'
                    : 'Front Set: Per-Rep Breakdown & Velocity Trend'
                  : locale === 'zh'
                    ? '侧面组：每次重复明细与速度趋势'
                    : 'Side Set: Per-Rep Breakdown & Velocity Trend'}
              </h3>
              <span className="font-mono text-xs text-slate-600">
                {v.reps.length} {locale === 'zh' ? '次' : 'reps'} · avg {v.avgConcentricVelocityMs.toFixed(2)} m/s ·{' '}
                {Math.round(v.avgPowerWatts)} W
              </span>
            </div>

            {v.reps.length >= 2 ? (
              <div className="min-w-0 max-w-full rounded-lg border border-slate-200 bg-slate-50 p-3">
                <svg
                  viewBox="0 0 600 120"
                  role="img"
                  aria-label={
                    locale === 'zh'
                      ? `${v.view === 'front' ? '正面' : '侧面'}组每次重复向心平均速度折线图`
                      : `${v.view} set per-rep concentric velocity chart`
                  }
                  className="block h-28 w-full max-w-full"
                >
                  {(() => {
                    const maxV = Math.max(...v.reps.map((r) => r.avgConcentricVelocityMs), 0.8)
                    const pts = v.reps.map((r, idx) => {
                      const x = 40 + (idx / Math.max(1, v.reps.length - 1)) * 520
                      const y = 95 - (r.avgConcentricVelocityMs / maxV) * 72
                      return { x, y, r }
                    })
                    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
                    return (
                      <>
                        <line x1="36" y1="96" x2="570" y2="96" stroke="#cbd5e1" strokeWidth="1" />
                        <path d={d} fill="none" stroke="#2563eb" strokeWidth="2.5" />
                        {pts.map((p) => (
                          <g key={p.r.repNumber}>
                            <circle cx={p.x} cy={p.y} r="4.5" fill="#2563eb" />
                            <text x={p.x} y={p.y - 9} textAnchor="middle" fontSize="10" fill="#0f172a" fontFamily="monospace">
                              {p.r.avgConcentricVelocityMs.toFixed(2)}
                            </text>
                            <text x={p.x} y="112" textAnchor="middle" fontSize="10" fill="#475569">
                              R{p.r.repNumber}
                            </text>
                          </g>
                        ))}
                      </>
                    )
                  })()}
                </svg>
              </div>
            ) : null}

            <p className="no-print text-[11px] text-slate-500 sm:hidden">
              {locale === 'zh' ? '← 左右滑动查看完整 7 列重复明细 →' : '← Swipe horizontally for all 7 columns →'}
            </p>
            <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-slate-800 text-white">
                    <th className="px-3 py-2 whitespace-nowrap">#</th>
                    <th className="px-3 py-2 whitespace-nowrap">{locale === 'zh' ? '评分' : 'Score'}</th>
                    <th className="px-3 py-2 whitespace-nowrap">{locale === 'zh' ? '变体' : 'Variant'}</th>
                    <th className="px-3 py-2 whitespace-nowrap">{locale === 'zh' ? '节奏 (上/顶/下)' : 'Tempo (up/top/down)'}</th>
                    <th className="px-3 py-2 whitespace-nowrap">{locale === 'zh' ? '均速' : 'Avg Speed'}</th>
                    <th className="px-3 py-2 whitespace-nowrap">{locale === 'zh' ? '功率' : 'Power'}</th>
                    <th className="px-3 py-2 whitespace-nowrap">{locale === 'zh' ? '速度衰减' : 'Vel Drop'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono">
                  {v.reps.map((rep) => (
                    <tr key={rep.repNumber} className="odd:bg-white even:bg-slate-50/70">
                      <td className="px-3 py-2 font-bold">R{rep.repNumber}</td>
                      <td className="px-3 py-2 font-bold text-blue-700">{rep.score}/100</td>
                      <td className="px-3 py-2 font-sans">{rep.variantId}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {rep.concentricSec.toFixed(1)}s / {rep.topHoldSec.toFixed(1)}s / {rep.eccentricSec.toFixed(1)}s
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{rep.avgConcentricVelocityMs.toFixed(2)} m/s</td>
                      <td className="px-3 py-2 whitespace-nowrap">{Math.round(rep.avgPowerWatts)} W</td>
                      <td className="px-3 py-2 whitespace-nowrap">{Math.round(rep.velocityDropPct)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}

        {/* 报告页脚（高对比度 text-slate-600 ≥ 5.7:1，打印时完整保留） */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4 text-xs text-slate-600">
          <span>
            SpotMyRep · {report.exerciseTitle} · {dateText}
          </span>
          <span>
            {locale === 'zh'
              ? '100% 本地浏览器视觉分析 · 零视频上传'
              : '100% Local Browser Pose Analysis · Zero Video Upload'}
          </span>
        </footer>
      </article>
    </div>
  )
}
