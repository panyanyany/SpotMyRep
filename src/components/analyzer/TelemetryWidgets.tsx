// 驾驶舱右侧遥测可视化微件：垂直区间仪表（含本次行程白线、防碰撞留白与移动端紧凑图例）与轨迹/高度迷你图。

import { clamp } from '#/core/biomechanics/math'
import type {
  LocaleCode,
  SeverityTone,
  TrajectoryPlotSpec,
  VerticalGaugeSpec,
} from '#/core/biomechanics/types'

const TONE_HEX: Record<SeverityTone, string> = {
  good: '#22c55e',
  warning: '#f59e0b',
  error: '#ef4444',
  variant: '#3b82f6',
  neutral: '#334155',
}

function SingleVerticalGauge({ gauge }: { gauge: VerticalGaugeSpec }) {
  const span = Math.max(gauge.max - gauge.min, 1)
  const toPct = (v: number) => 100 - (clamp(v - gauge.min, 0, span) / span) * 100
  const userTopPct = toPct(gauge.userValue)
  const ghostTopPct = gauge.ghostValue !== undefined ? toPct(gauge.ghostValue) : null
  const baselineTopPct = gauge.baselineValue !== undefined ? toPct(gauge.baselineValue) : null
  const repTopPct = gauge.repMaxValue !== undefined ? toPct(gauge.repMaxValue) : null
  const repBottomPct = gauge.repMinValue !== undefined ? toPct(gauge.repMinValue) : null

  return (
    <div className="flex min-w-0 flex-col items-center gap-1">
      <div className="relative flex h-28 w-24 items-center justify-center">
        {/* 左侧黄色实测值（保留防碰撞留白，避免 +0.3% 贴蹭色带） */}
        <span
          className="absolute right-[calc(50%+16px)] -translate-y-1/2 font-mono text-[11px] font-bold whitespace-nowrap text-amber-300"
          style={{ top: `${userTopPct}%` }}
        >
          {gauge.valueLabel}
        </span>

        {/* 竖向色带槽 */}
        <div className="relative h-full w-3.5 overflow-hidden rounded-sm bg-slate-900 ring-1 ring-slate-700/70">
          {gauge.zones.map((zone, idx) => {
            const top = toPct(zone.to)
            const bottom = toPct(zone.from)
            return (
              <div
                key={`${gauge.id}-z-${idx}`}
                className="absolute right-0 left-0"
                style={{
                  top: `${top}%`,
                  height: `${Math.max(2, bottom - top)}%`,
                  backgroundColor: TONE_HEX[zone.tone],
                }}
              />
            )
          })}
        </div>

        {/* 白色本次重复实际行程竖线（对齐原视频标杆） */}
        {repTopPct !== null && repBottomPct !== null ? (
          <div
            className="pointer-events-none absolute left-[calc(50%+10px)] w-0.5 rounded-full bg-white/90"
            style={{
              top: `${Math.min(repTopPct, repBottomPct)}%`,
              height: `${Math.max(3, Math.abs(repBottomPct - repTopPct))}%`,
            }}
          />
        ) : null}

        {/* 起始白基线 */}
        {baselineTopPct !== null ? (
          <div
            className="pointer-events-none absolute left-[calc(50%-11px)] flex items-center"
            style={{ top: `${baselineTopPct}%`, transform: 'translateY(-50%)' }}
          >
            <span className="block h-0.5 w-[22px] bg-white" />
            {gauge.baselineLabel ? (
              <span className="ml-1.5 text-[10px] font-medium whitespace-nowrap text-slate-300">
                {gauge.baselineLabel}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* 黄色“你”三角形指针 */}
        <div
          className="pointer-events-none absolute right-[calc(50%+9px)] -translate-y-1/2"
          style={{ top: `${userTopPct}%` }}
        >
          <div className="h-0 w-0 border-y-[5px] border-l-[7px] border-y-transparent border-l-amber-400" />
        </div>

        {/* 青色“标准幽灵”三角形指针 */}
        {ghostTopPct !== null ? (
          <div
            className="pointer-events-none absolute left-[calc(50%+13px)] -translate-y-1/2"
            style={{ top: `${ghostTopPct}%` }}
          >
            <div className="h-0 w-0 border-y-[4px] border-r-[6px] border-y-transparent border-r-sky-400" />
          </div>
        ) : null}
      </div>

      <span className="text-[11px] font-bold tracking-wide text-slate-200">{gauge.title}</span>
    </div>
  )
}

/** 右侧卡 2：垂直幅度/腰椎双联仪表卡。 */
export function VerticalGaugeCard({
  gauges,
  locale,
  title,
}: {
  gauges: readonly VerticalGaugeSpec[]
  locale: LocaleCode
  title: string
}) {
  const legendZones = (gauges[0]?.zones ?? []).filter((z) => z.label).slice().reverse()

  return (
    <div className="min-w-0 max-w-full rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
        <h3 className="min-w-0 truncate text-[11px] font-bold tracking-wider text-slate-100 uppercase">
          {title}
        </h3>
        <span className="shrink-0 whitespace-nowrap text-[10px] text-slate-300">
          <span className="text-amber-300">▸ {locale === 'zh' ? '你' : 'You'}</span>
          <span className="mx-1 text-slate-600">·</span>
          <span className="text-sky-300">◂ {locale === 'zh' ? '幽灵' : 'Ghost'}</span>
          <span className="mx-1 text-slate-600">·</span>
          <span className="text-white">│ {locale === 'zh' ? '行程' : 'Rep'}</span>
        </span>
      </div>

      <div className="flex min-w-0 items-center justify-around gap-2">
        {gauges.map((g) => (
          <SingleVerticalGauge key={g.id} gauge={g} />
        ))}
      </div>
      {legendZones.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap justify-center gap-x-3 gap-y-0.5 border-t border-[#2a2f3a]/80 pt-1.5 text-[10px] leading-tight text-slate-300">
          {legendZones.map((z, idx) => (
            <div key={idx} className="flex items-center gap-1 whitespace-nowrap">
              <span
                className="inline-block size-2 shrink-0 rounded-full"
                style={{ backgroundColor: TONE_HEX[z.tone] }}
              />
              <span>{z.label}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 右侧卡 3：哑铃高度带（正面）或侧面路径散点图（侧面）。 */
export function TrajectoryMiniChart({
  plot,
  locale,
}: {
  plot: TrajectoryPlotSpec
  locale: LocaleCode
}) {
  if (plot.kind === 'height-band') {
    const cmToY = (cm: number) => 78 - ((clamp(cm, -5, 55) + 5) / 60) * 68
    const targetTop = cmToY(plot.targetBandCm?.[1] ?? 50)
    const targetBot = cmToY(plot.targetBandCm?.[0] ?? 40)

    return (
      <div className="flex min-w-0 max-w-full flex-col justify-between rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-bold tracking-wider text-slate-100 uppercase">{plot.title}</h3>
          <div className="flex shrink-0 items-center gap-2 text-[10px] whitespace-nowrap text-slate-300">
            <span className="flex items-center gap-1">
              <span className="inline-block size-2 rounded-sm bg-orange-400" />R
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block size-2 rounded-sm bg-purple-400" />L
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block size-2 rounded-sm bg-sky-400" />
              {locale === 'zh' ? '幽灵' : 'Ghost'}
            </span>
          </div>
        </div>
        <svg
          viewBox="0 0 280 90"
          role="img"
          aria-label={plot.title}
          className="block h-[84px] w-full max-w-full"
        >
          <rect
            x="38"
            y={targetTop}
            width="204"
            height={Math.max(8, targetBot - targetTop)}
            rx="3"
            fill="rgba(34, 197, 94, 0.25)"
          />
          <text x="6" y={targetTop + 10} fill="#4ade80" fontSize="9">
            {locale === 'zh' ? '顶部' : 'top'}
          </text>
          <text x="246" y={targetTop + 10} fill="#94a3b8" fontSize="9" fontFamily="monospace">
            +40cm
          </text>

          {(plot.referenceLines ?? []).map((ref) => {
            const ry = cmToY(ref.valueCm)
            return (
              <g key={ref.label}>
                <line
                  x1="38"
                  y1={ry}
                  x2="242"
                  y2={ry}
                  stroke="rgba(148,163,184,0.35)"
                  strokeDasharray={ref.valueCm > 0 ? '4 4' : undefined}
                  strokeWidth="1"
                />
                <text x="4" y={ry + 3} fill="#94a3b8" fontSize="9">
                  {ref.label}
                </text>
                {ref.valueCm > 0 ? (
                  <text x="246" y={ry + 3} fill="#94a3b8" fontSize="9" fontFamily="monospace">
                    +{ref.valueCm}cm
                  </text>
                ) : null}
              </g>
            )
          })}

          {plot.currentRightCm !== undefined ? (
            <circle cx="96" cy={cmToY(plot.currentRightCm)} r="5" fill="#fb923c" stroke="#0f172a" strokeWidth="1.5" />
          ) : null}
          {plot.currentLeftCm !== undefined ? (
            <circle cx="144" cy={cmToY(plot.currentLeftCm)} r="5" fill="#c084fc" stroke="#0f172a" strokeWidth="1.5" />
          ) : null}
          {plot.ghostCm !== undefined ? (
            <circle cx="192" cy={cmToY(plot.ghostCm)} r="5" fill="#38bdf8" stroke="#0f172a" strokeWidth="1.5" />
          ) : null}
        </svg>
      </div>
    )
  }

  const toX = (offsetCm: number) => 140 + clamp(offsetCm, -20, 20) * 5.2
  const toY = (heightCm: number) => 74 - ((clamp(heightCm, -10, 90) + 10) / 100) * 62
  const trailPath = (plot.trailPoints ?? [])
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(p.offsetCm).toFixed(1)} ${toY(p.heightCm).toFixed(1)}`)
    .join(' ')

  return (
    <div className="flex min-w-0 max-w-full flex-col justify-between rounded-[10px] border border-[#2a2f3a] bg-[#1a1d24] px-3 py-2">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[11px] font-bold tracking-wider text-slate-100 uppercase">{plot.title}</h3>
          <span className="flex items-center gap-1.5 text-[10px] whitespace-nowrap text-slate-300">
            <span className="inline-flex items-center gap-1">
              <span className="inline-block size-2 rounded-sm bg-amber-400" />
              {locale === 'zh' ? '你' : 'You'}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block size-2 rounded-sm bg-sky-400" />
              {locale === 'zh' ? '幽灵' : 'Ghost'}
            </span>
          </span>
        </div>
        <span className="text-[10px] whitespace-nowrap text-slate-400">{plot.subtitle}</span>
      </div>
      <svg
        viewBox="0 0 280 92"
        role="img"
        aria-label={plot.title}
        className="block h-[86px] w-full max-w-full"
      >
        <line x1="140" y1="8" x2="140" y2="78" stroke="rgba(255,255,255,0.45)" strokeDasharray="3 3" strokeWidth="1.2" />
        <text x="145" y="16" fill="#94a3b8" fontSize="9">
          {locale === 'zh' ? '足中垂线' : 'plumb: midfoot'}
        </text>

        <rect x="92" y="76" width="96" height="3.5" rx="2" fill="rgba(255,255,255,0.45)" />
        <rect x="116" y="76" width="48" height="3.5" rx="2" fill="#22c55e" />
        <text x="72" y="88" fill="#94a3b8" fontSize="9">
          {locale === 'zh' ? '脚尖' : 'toes'}
        </text>
        <text x="192" y="88" fill="#94a3b8" fontSize="9">
          {locale === 'zh' ? '脚跟' : 'heel'}
        </text>

        {plot.ghostTrailPoints && plot.ghostTrailPoints.length >= 2 ? (
          <line
            x1={toX(plot.ghostTrailPoints[0].offsetCm)}
            y1={toY(plot.ghostTrailPoints[0].heightCm)}
            x2={toX(plot.ghostTrailPoints[1].offsetCm)}
            y2={toY(plot.ghostTrailPoints[1].heightCm)}
            stroke="#38bdf8"
            strokeWidth="2"
            strokeDasharray="4 3"
            opacity="0.75"
          />
        ) : null}

        {trailPath ? (
          <path d={trailPath} fill="none" stroke="#facc15" strokeWidth="1.8" opacity="0.88" />
        ) : null}

        {plot.currentOffsetCm !== undefined && plot.currentHeightCm !== undefined ? (
          <circle
            cx={toX(plot.currentOffsetCm)}
            cy={toY(plot.currentHeightCm)}
            r="5"
            fill="#facc15"
            stroke="#0f172a"
            strokeWidth="1.5"
          />
        ) : null}
      </svg>
    </div>
  )
}
