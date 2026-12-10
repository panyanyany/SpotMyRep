// 高清 Canvas 2D 渲染引擎：
// 1) computeVideoCoverTransform + mapNormToStage 保证任意纵横比真实上传视频（16:9 / 9:16 等）在 cover 裁切下与骨架/蓝幽灵/腰椎掩码像素级贴合
// 2) renderVideoOverlayStage 负责网页端实时叠加 + AABB 浮签防重叠避让 + 侧面右下速度徽章
// 3) renderFullExportFrame 负责 1:1 合成原视频同款 1080×1566 竖版完整画面（含卡 2 标题/行程白线与 maxWidth 溢出防护）

import { clamp } from '../biomechanics/math.ts'
import {
  POSE,
  type AnalyzedFrame,
  type CameraView,
  type GhostFrame,
  type LocaleCode,
  type Point2D,
  type SeverityTone,
  type TrajectoryPlotSpec,
  type VerticalGaugeSpec,
  type ViewAnalysisResult,
} from '../biomechanics/types.ts'

export interface OverlayRenderOptions {
  showSkeleton: boolean
  showGhost: boolean
  showGuidesAndLabels: boolean
  showLumbarMask: boolean
}

export interface StageRect {
  x: number
  y: number
  w: number
  h: number
}

export interface VideoCoverTransform {
  srcW: number
  srcH: number
  sx: number
  sy: number
  sw: number
  sh: number
}

export const TONE_COLORS: Record<SeverityTone | 'guide' | 'target', string> = {
  good: '#22c55e',
  warning: '#f59e0b',
  error: '#ef4444',
  variant: '#3b82f6',
  neutral: '#cbd5e1',
  guide: 'rgba(255, 255, 255, 0.58)',
  target: 'rgba(56, 189, 248, 0.72)',
}

const CARD_BG = '#1a1d24'
const STAGE_BG = '#111318'
const CARD_BORDER = '#2a2f3a'
const TEXT_MAIN = '#f1f5f9'
const TEXT_MUTED = '#94a3b8'

/**
 * 计算源视频以 cover 模式铺满目标画布时的裁切源矩形，供视频绘制与叠加层逆变换共用。
 */
export function computeVideoCoverTransform(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
): VideoCoverTransform {
  if (srcW <= 0 || srcH <= 0 || targetW <= 0 || targetH <= 0) {
    return { srcW: 1, srcH: 1, sx: 0, sy: 0, sw: 1, sh: 1 }
  }
  const targetRatio = targetW / targetH
  const srcRatio = srcW / srcH
  let sx = 0
  let sy = 0
  let sw = srcW
  let sh = srcH
  if (srcRatio > targetRatio) {
    sw = srcH * targetRatio
    sx = (srcW - sw) / 2
  } else {
    sh = srcW / targetRatio
    sy = (srcH - sh) / 2
  }
  return { srcW, srcH, sx, sy, sw, sh }
}

/**
 * 将 MediaPipe 原始整帧归一化坐标（0..1）映射到经 cover 裁切后的画布屏幕像素坐标。
 */
export function mapNormToStage(
  pt: Point2D,
  rect: StageRect,
  transform: VideoCoverTransform | null,
): Point2D {
  if (!transform) {
    return { x: rect.x + pt.x * rect.w, y: rect.y + pt.y * rect.h }
  }
  const nx = (pt.x * transform.srcW - transform.sx) / transform.sw
  const ny = (pt.y * transform.srcH - transform.sy) / transform.sh
  return { x: rect.x + nx * rect.w, y: rect.y + ny * rect.h }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function drawCapsuleLimb(
  ctx: CanvasRenderingContext2D,
  a: Point2D,
  b: Point2D,
  thickness: number,
  fillStyle: string,
  strokeStyle: string,
): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = fillStyle
  ctx.lineWidth = thickness
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(b.x, b.y)
  ctx.stroke()

  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = 1.5
  ctx.setLineDash([5, 4])
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(b.x, b.y)
  ctx.stroke()
  ctx.restore()
}

/** 绘制半透明蓝色等比例标准幽灵（与真实视频使用同一 cover 逆变换映射）。 */
function drawBlueGhost(
  ctx: CanvasRenderingContext2D,
  ghost: GhostFrame,
  rect: StageRect,
  transform: VideoCoverTransform | null,
): void {
  const toScreen = (p?: Point2D): Point2D | null =>
    p ? mapNormToStage(p, rect, transform) : null

  const fill = 'rgba(59, 130, 246, 0.28)'
  const outline = 'rgba(96, 165, 250, 0.8)'
  const scale = rect.w / 720

  const j = ghost.joints
  const ls = toScreen(j[POSE.LEFT_SHOULDER])
  const rs = toScreen(j[POSE.RIGHT_SHOULDER])
  const lh = toScreen(j[POSE.LEFT_HIP])
  const rh = toScreen(j[POSE.RIGHT_HIP])
  const le = toScreen(j[POSE.LEFT_ELBOW])
  const re = toScreen(j[POSE.RIGHT_ELBOW])
  const lw = toScreen(j[POSE.LEFT_WRIST])
  const rw = toScreen(j[POSE.RIGHT_WRIST])
  const lk = toScreen(j[POSE.LEFT_KNEE])
  const rk = toScreen(j[POSE.RIGHT_KNEE])
  const la = toScreen(j[POSE.LEFT_ANKLE])
  const ra = toScreen(j[POSE.RIGHT_ANKLE])

  ctx.save()

  if (ls && rs && lh && rh) {
    ctx.fillStyle = fill
    ctx.strokeStyle = outline
    ctx.lineWidth = 1.6 * scale
    ctx.beginPath()
    ctx.moveTo(rs.x, rs.y)
    ctx.lineTo(ls.x, ls.y)
    ctx.lineTo(lh.x, lh.y)
    ctx.lineTo(rh.x, rh.y)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
  } else if (ls && lh) {
    drawCapsuleLimb(ctx, ls, lh, 44 * scale, fill, outline)
  }

  const pairs: Array<[Point2D | null, Point2D | null, number]> = [
    [ls, le, 22 * scale],
    [le, lw, 18 * scale],
    [rs, re, 22 * scale],
    [re, rw, 18 * scale],
    [lh, lk, 30 * scale],
    [lk, la, 22 * scale],
    [rh, rk, 30 * scale],
    [rk, ra, 22 * scale],
  ]
  for (const [a, b, thickness] of pairs) {
    if (a && b) drawCapsuleLimb(ctx, a, b, thickness, fill, outline)
  }

  if (ghost.headCenter && ghost.headRadiusNorm) {
    const hc = toScreen(ghost.headCenter)
    if (hc) {
      const rScale = transform ? transform.srcW / transform.sw : 1
      const r = ghost.headRadiusNorm * rect.w * rScale
      ctx.fillStyle = fill
      ctx.strokeStyle = outline
      ctx.lineWidth = 1.6 * scale
      ctx.beginPath()
      ctx.ellipse(hc.x, hc.y, r * 0.85, r * 1.15, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
  }

  ctx.restore()
}

/** 示例模式下无真实视频时绘制极简深色健身房背景与柔和人物轮廓。 */
function drawDemoStudioBackdrop(
  ctx: CanvasRenderingContext2D,
  rect: StageRect,
  frame: AnalyzedFrame,
): void {
  const grad = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h)
  grad.addColorStop(0, '#1e222b')
  grad.addColorStop(0.68, '#171a22')
  grad.addColorStop(0.69, '#23201d')
  grad.addColorStop(1, '#181614')
  ctx.fillStyle = grad
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h)

  ctx.save()
  ctx.strokeStyle = 'rgba(255,255,255,0.05)'
  ctx.lineWidth = 1
  const horizonY = rect.y + rect.h * 0.69
  for (let i = 1; i <= 6; i++) {
    const y = horizonY + ((rect.h * 0.31) * i) / 6
    ctx.beginPath()
    ctx.moveTo(rect.x, y)
    ctx.lineTo(rect.x + rect.w, y)
    ctx.stroke()
  }
  ctx.restore()

  ctx.save()
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.14)'
  ctx.lineCap = 'round'
  for (const seg of frame.overlaySegments) {
    if (seg.dashed) continue
    ctx.lineWidth = Math.max(14, (seg.width ?? 3) * 5.2)
    ctx.beginPath()
    ctx.moveTo(rect.x + seg.from.x * rect.w, rect.y + seg.from.y * rect.h)
    ctx.lineTo(rect.x + seg.to.x * rect.w, rect.y + seg.to.y * rect.h)
    ctx.stroke()
  }
  ctx.restore()
}

/**
 * 渲染左侧标注视频画布（被网页播放器、离线报告快照与 MP4 导出器共用）。
 */
export function renderVideoOverlayStage(
  ctx: CanvasRenderingContext2D,
  rect: StageRect,
  videoSource: HTMLVideoElement | HTMLCanvasElement | ImageBitmap | null,
  frame: AnalyzedFrame,
  options: OverlayRenderOptions,
  locale: LocaleCode,
  view: CameraView = 'front',
  repAvgVelocityMs?: number,
): void {
  const scale = rect.w / 620
  let coverTransform: VideoCoverTransform | null = null

  ctx.save()
  drawRoundedRect(ctx, rect.x, rect.y, rect.w, rect.h, 12 * scale)
  ctx.clip()

  if (videoSource) {
    const srcW =
      videoSource instanceof HTMLVideoElement ? videoSource.videoWidth : videoSource.width
    const srcH =
      videoSource instanceof HTMLVideoElement ? videoSource.videoHeight : videoSource.height
    if (srcW > 0 && srcH > 0) {
      coverTransform = computeVideoCoverTransform(srcW, srcH, rect.w, rect.h)
      ctx.drawImage(
        videoSource,
        coverTransform.sx,
        coverTransform.sy,
        coverTransform.sw,
        coverTransform.sh,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
      )
    } else {
      drawDemoStudioBackdrop(ctx, rect, frame)
    }
  } else {
    drawDemoStudioBackdrop(ctx, rect, frame)
  }

  const pt = (p: Point2D) => mapNormToStage(p, rect, coverTransform)

  const vignette = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h)
  vignette.addColorStop(0, 'rgba(0,0,0,0.22)')
  vignette.addColorStop(0.18, 'rgba(0,0,0,0)')
  vignette.addColorStop(0.84, 'rgba(0,0,0,0)')
  vignette.addColorStop(1, 'rgba(0,0,0,0.34)')
  ctx.fillStyle = vignette
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h)

  // 1) 半透明蓝色标准幽灵
  if (options.showGhost && frame.ghost) {
    drawBlueGhost(ctx, frame.ghost, rect, coverTransform)
  }

  // 2) 轨迹拖尾
  if (options.showGuidesAndLabels && frame.barTrail.length > 1) {
    ctx.save()
    for (let i = 1; i < frame.barTrail.length; i++) {
      const alpha = (i / frame.barTrail.length) * 0.75
      ctx.strokeStyle = `rgba(250, 204, 21, ${alpha.toFixed(2)})`
      ctx.lineWidth = 2.2 * scale
      const a = pt(frame.barTrail[i - 1])
      const b = pt(frame.barTrail[i])
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
    ctx.restore()
  }

  // 3) 辅助虚线与彩色骨架
  for (const seg of frame.overlaySegments) {
    if (seg.dashed && !options.showGuidesAndLabels) continue
    if (!seg.dashed && !options.showSkeleton) continue
    const a = pt(seg.from)
    const b = pt(seg.to)
    ctx.save()
    ctx.strokeStyle = TONE_COLORS[seg.tone]
    ctx.lineWidth = (seg.width ?? 2.5) * scale
    ctx.lineCap = 'round'
    if (seg.dashed) {
      ctx.setLineDash([6 * scale, 5 * scale])
    }
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
    ctx.restore()
  }

  // 4) 侧面背部腰椎实时掩码曲线
  if (options.showLumbarMask && frame.lumbarPolyline.length > 2) {
    ctx.save()
    ctx.strokeStyle = TONE_COLORS[frame.lumbarTone]
    ctx.lineWidth = 4 * scale
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    frame.lumbarPolyline.forEach((rawPt, idx) => {
      const p = pt(rawPt)
      if (idx === 0) ctx.moveTo(p.x, p.y)
      else ctx.lineTo(p.x, p.y)
    })
    ctx.stroke()
    ctx.restore()
  }

  // 5) 侧面足底足中目标条
  if (options.showGuidesAndLabels && frame.footTargetBar) {
    const left = pt(frame.footTargetBar.left)
    const right = pt(frame.footTargetBar.right)
    const mid = pt(frame.footTargetBar.midfoot)
    const lx = Math.min(left.x, right.x)
    const rx = Math.max(left.x, right.x)
    const fy = mid.y + 4 * scale
    const w = Math.max(rx - lx, 24 * scale)
    ctx.save()
    ctx.fillStyle = 'rgba(255,255,255,0.75)'
    ctx.fillRect(lx, fy, w, 5 * scale)
    ctx.fillStyle = TONE_COLORS.good
    ctx.fillRect(lx + w * 0.25, fy, w * 0.5, 5 * scale)
    ctx.restore()
  }

  // 6) 关节白点
  if (options.showSkeleton) {
    for (const joint of frame.overlayJoints) {
      const j = pt(joint.point)
      ctx.save()
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = '#0f172a'
      ctx.lineWidth = 2 * scale
      ctx.beginPath()
      ctx.arc(j.x, j.y, 4.5 * scale, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
  }

  // 7) 顶部居中蓝色变体胶囊
  if (options.showGuidesAndLabels) {
    ctx.save()
    ctx.font = `600 ${Math.round(13 * scale)}px Inter, system-ui, sans-serif`
    const badgeW = Math.min(rect.w - 24 * scale, ctx.measureText(frame.variantBadge).width + 24 * scale)
    const badgeH = 26 * scale
    const bx = rect.x + (rect.w - badgeW) / 2
    const by = rect.y + 14 * scale
    drawRoundedRect(ctx, bx, by, badgeW, badgeH, 6 * scale)
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)'
    ctx.fill()
    ctx.strokeStyle = TONE_COLORS.variant
    ctx.lineWidth = 1.6 * scale
    ctx.stroke()
    ctx.fillStyle = '#93c5fd'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(frame.variantBadge, bx + badgeW / 2, by + badgeH / 2, badgeW - 14 * scale)
    ctx.restore()
  }

  // 8) 身体周围数据浮签（AABB 垂直防重叠避让 + 1px 细引线指向关节锚点）
  if (options.showGuidesAndLabels) {
    interface PlacedChip {
      chip: AnalyzedFrame['overlayCallouts'][number]
      anchorScreen: Point2D
      x: number
      y: number
      w: number
      h: number
      fontSize: number
    }

    const placed: PlacedChip[] = []
    const minY = rect.y + 48 * scale
    const maxY = rect.y + rect.h - 86 * scale
    const padGap = 6 * scale

    for (const chip of frame.overlayCallouts) {
      const fontSize = Math.round((chip.emphasize ? 13 : 11.5) * scale)
      ctx.font = `${chip.emphasize ? 700 : 600} ${fontSize}px Inter, system-ui, sans-serif`
      const textW = ctx.measureText(chip.text).width
      const padX = 9 * scale
      const chipW = Math.min(rect.w * 0.48, textW + padX * 2)
      const chipH = (chip.emphasize ? 24 : 21) * scale

      const anchorScreen = pt(chip.anchor)
      const rawX = anchorScreen.x + chip.offset.x * rect.w - chipW / 2
      const rawY = anchorScreen.y + chip.offset.y * rect.h - chipH / 2
      const cx = clamp(rawX, rect.x + 8 * scale, rect.x + rect.w - chipW - 8 * scale)
      let cy = clamp(rawY, minY, Math.max(minY, maxY - chipH))

      // 简单的 AABB 碰撞推开循环（最多 8 次），彻底杜绝 RDL/OHP 浮签互相遮挡
      for (let attempt = 0; attempt < 8; attempt++) {
        const hit = placed.find(
          (other) =>
            cx < other.x + other.w + padGap &&
            cx + chipW + padGap > other.x &&
            cy < other.y + other.h + padGap &&
            cy + chipH + padGap > other.y,
        )
        if (!hit) break
        const tryDown = hit.y + hit.h + padGap
        if (tryDown + chipH <= maxY) {
          cy = tryDown
        } else {
          cy = Math.max(minY, hit.y - chipH - padGap)
          break
        }
      }

      placed.push({ chip, anchorScreen, x: cx, y: cy, w: chipW, h: chipH, fontSize })
    }

    for (const item of placed) {
      const { chip, anchorScreen, x, y, w, h, fontSize } = item
      const boxCenterX = x + w / 2
      const boxCenterY = y + h / 2
      const dist = Math.hypot(boxCenterX - anchorScreen.x, boxCenterY - anchorScreen.y)

      ctx.save()
      // 距离锚点较远时画 1px 半透明引线，确保视觉归属清晰
      if (dist > 28 * scale) {
        ctx.strokeStyle = chip.emphasize ? 'rgba(255,255,255,0.45)' : `${TONE_COLORS[chip.tone]}88`
        ctx.lineWidth = 1.2 * scale
        ctx.beginPath()
        ctx.moveTo(anchorScreen.x, anchorScreen.y)
        ctx.lineTo(clamp(anchorScreen.x, x, x + w), clamp(anchorScreen.y, y, y + h))
        ctx.stroke()
      }

      drawRoundedRect(ctx, x, y, w, h, 5 * scale)
      ctx.fillStyle = chip.emphasize ? 'rgba(15, 23, 42, 0.94)' : 'rgba(17, 24, 39, 0.88)'
      ctx.fill()
      ctx.strokeStyle = chip.emphasize ? 'rgba(255,255,255,0.65)' : TONE_COLORS[chip.tone]
      ctx.lineWidth = 1.4 * scale
      ctx.stroke()

      ctx.font = `${chip.emphasize ? 700 : 600} ${fontSize}px Inter, system-ui, sans-serif`
      ctx.fillStyle = chip.emphasize ? '#ffffff' : TONE_COLORS[chip.tone]
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(chip.text, x + w / 2, y + h / 2, w - 10 * scale)
      ctx.restore()
    }
  }

  // 9) 实时速度悬浮卡（正面左下，侧面移至右下避让脚底足中靶条）
  ctx.save()
  const velW = 176 * scale
  const velH = 62 * scale
  const vx = view === 'side' ? rect.x + rect.w - velW - 12 * scale : rect.x + 12 * scale
  const vy = rect.y + rect.h - velH - 12 * scale
  const velAccent =
    frame.velocityDirection === 'up'
      ? '#38bdf8'
      : frame.velocityDirection === 'down'
        ? '#c084fc'
        : '#94a3b8'

  drawRoundedRect(ctx, vx, vy, velW, velH, 8 * scale)
  ctx.fillStyle = 'rgba(15, 18, 26, 0.9)'
  ctx.fill()
  ctx.strokeStyle = velAccent
  ctx.lineWidth = 1.6 * scale
  ctx.stroke()

  ctx.fillStyle = TEXT_MUTED
  ctx.font = `600 ${Math.round(10 * scale)}px Inter, system-ui, sans-serif`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText(
    locale === 'zh' ? '实时移动速度' : 'LOAD VELOCITY',
    vx + 11 * scale,
    vy + 7 * scale,
    velW - 22 * scale,
  )

  const arrow = frame.velocityDirection === 'up' ? '↑' : frame.velocityDirection === 'down' ? '↓' : '·'
  ctx.fillStyle = velAccent
  ctx.font = `700 ${Math.round(20 * scale)}px ui-monospace, SFMono-Regular, monospace`
  ctx.fillText(
    `${arrow} ${Math.abs(frame.velocityMs).toFixed(2)} m/s`,
    vx + 11 * scale,
    vy + 21 * scale,
    velW - 22 * scale,
  )

  if (repAvgVelocityMs !== undefined && repAvgVelocityMs > 0) {
    ctx.fillStyle = '#94a3b8'
    ctx.font = `500 ${Math.round(9.5 * scale)}px ui-monospace, monospace`
    ctx.fillText(
      `${locale === 'zh' ? '本次向心均速' : 'rep avg'} ${repAvgVelocityMs.toFixed(2)} m/s`,
      vx + 11 * scale,
      vy + 45 * scale,
      velW - 22 * scale,
    )
  }
  ctx.restore()

  ctx.restore()
}

function drawCardBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  drawRoundedRect(ctx, x, y, w, h, 10)
  ctx.fillStyle = CARD_BG
  ctx.fill()
  ctx.strokeStyle = CARD_BORDER
  ctx.lineWidth = 1
  ctx.stroke()
}

function drawExportGauge(
  ctx: CanvasRenderingContext2D,
  gauge: VerticalGaugeSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.save()
  const barW = 14
  const barX = x + w / 2 - barW / 2
  const barTop = y + 10
  const barH = h - 30
  const span = Math.max(gauge.max - gauge.min, 1)
  const valToY = (v: number) => barTop + barH - (clamp(v - gauge.min, 0, span) / span) * barH

  ctx.fillStyle = '#0f172a'
  ctx.fillRect(barX, barTop, barW, barH)

  for (const zone of gauge.zones) {
    const y1 = valToY(zone.to)
    const y2 = valToY(zone.from)
    ctx.fillStyle = zone.tone === 'neutral' ? '#334155' : TONE_COLORS[zone.tone]
    ctx.fillRect(barX, y1, barW, Math.max(2, y2 - y1))
  }

  // 本次重复实际行程白色细竖线（对齐原视频标杆）
  if (gauge.repMinValue !== undefined && gauge.repMaxValue !== undefined) {
    const yTop = valToY(gauge.repMaxValue)
    const yBot = valToY(gauge.repMinValue)
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(barX + barW + 4, yTop)
    ctx.lineTo(barX + barW + 4, yBot)
    ctx.stroke()
  }

  if (gauge.baselineValue !== undefined) {
    const by = valToY(gauge.baselineValue)
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(barX - 5, by)
    ctx.lineTo(barX + barW + 5, by)
    ctx.stroke()
  }

  if (gauge.ghostValue !== undefined) {
    const gy = valToY(gauge.ghostValue)
    ctx.fillStyle = '#38bdf8'
    ctx.beginPath()
    ctx.moveTo(barX + barW + 2, gy)
    ctx.lineTo(barX + barW + 10, gy - 4)
    ctx.lineTo(barX + barW + 10, gy + 4)
    ctx.closePath()
    ctx.fill()
  }

  const uy = valToY(gauge.userValue)
  ctx.fillStyle = '#facc15'
  ctx.beginPath()
  ctx.moveTo(barX - 2, uy)
  ctx.lineTo(barX - 10, uy - 5)
  ctx.lineTo(barX - 10, uy + 5)
  ctx.closePath()
  ctx.fill()

  ctx.fillStyle = '#facc15'
  ctx.font = '700 11.5px ui-monospace, monospace'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.fillText(gauge.valueLabel, barX - 13, uy, Math.max(24, barX - x - 14))

  ctx.fillStyle = TEXT_MAIN
  ctx.font = '700 11.5px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'
  ctx.fillText(gauge.title, x + w / 2, y + h - 2, w - 6)
  ctx.restore()
}

function drawExportTrajectory(
  ctx: CanvasRenderingContext2D,
  plot: TrajectoryPlotSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.save()
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '700 12px Inter, system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText(plot.title, x + 12, y + 10, w - 24)

  const px = x + 14
  const py = y + 32
  const pw = w - 28
  const ph = h - 46

  if (plot.kind === 'height-band') {
    const cmToY = (cm: number) => py + ph - ((clamp(cm, -5, 55) + 5) / 60) * ph
    const bandTop = cmToY(plot.targetBandCm?.[1] ?? 50)
    const bandBot = cmToY(plot.targetBandCm?.[0] ?? 40)
    ctx.fillStyle = 'rgba(34, 197, 94, 0.28)'
    ctx.fillRect(px + 36, bandTop, pw - 72, Math.max(8, bandBot - bandTop))

    ctx.font = '600 9px ui-monospace, monospace'
    ctx.textBaseline = 'middle'
    for (const ref of plot.referenceLines ?? []) {
      const ry = cmToY(ref.valueCm)
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)'
      ctx.lineWidth = 1
      ctx.setLineDash(ref.valueCm > 0 ? [4, 4] : [])
      ctx.beginPath()
      ctx.moveTo(px + 36, ry)
      ctx.lineTo(px + pw - 36, ry)
      ctx.stroke()
      ctx.setLineDash([])

      ctx.fillStyle = TEXT_MUTED
      ctx.textAlign = 'left'
      ctx.fillText(ref.label, px, ry, 34)
      if (ref.valueCm > 0) {
        ctx.textAlign = 'right'
        ctx.fillText(`+${ref.valueCm}cm`, px + pw, ry, 34)
      }
    }

    const items: Array<[number | undefined, string, number]> = [
      [plot.currentRightCm, '#f97316', 0.32],
      [plot.currentLeftCm, '#a855f7', 0.5],
      [plot.ghostCm, '#38bdf8', 0.68],
    ]
    for (const [val, color, frac] of items) {
      if (val === undefined) continue
      const cx = px + pw * frac
      const cy = cmToY(val)
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(cx, cy, 5.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#0f172a'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
  } else {
    const midX = px + pw / 2
    const toX = (offsetCm: number) => midX + clamp(offsetCm, -20, 20) * (pw / 44)
    const toY = (heightCm: number) => py + ph - 6 - ((clamp(heightCm, -10, 90) + 10) / 100) * (ph - 10)

    ctx.strokeStyle = 'rgba(255,255,255,0.45)'
    ctx.lineWidth = 1.2
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(midX, py)
    ctx.lineTo(midX, py + ph - 4)
    ctx.stroke()
    ctx.setLineDash([])

    ctx.fillStyle = 'rgba(255,255,255,0.4)'
    ctx.fillRect(midX - 48, py + ph - 4, 96, 4)
    ctx.fillStyle = TONE_COLORS.good
    ctx.fillRect(midX - 24, py + ph - 4, 48, 4)

    // 对齐网页驾驶舱：绘制幽灵参考虚线与历史轨迹折线
    if (plot.ghostTrailPoints && plot.ghostTrailPoints.length >= 2) {
      ctx.save()
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)'
      ctx.lineWidth = 2
      ctx.setLineDash([4, 3])
      ctx.beginPath()
      ctx.moveTo(toX(plot.ghostTrailPoints[0].offsetCm), toY(plot.ghostTrailPoints[0].heightCm))
      ctx.lineTo(toX(plot.ghostTrailPoints[1].offsetCm), toY(plot.ghostTrailPoints[1].heightCm))
      ctx.stroke()
      ctx.restore()
    }

    if (plot.trailPoints && plot.trailPoints.length >= 2) {
      ctx.save()
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.88)'
      ctx.lineWidth = 1.8
      ctx.beginPath()
      plot.trailPoints.forEach((pt, idx) => {
        const tx = toX(pt.offsetCm)
        const ty = toY(pt.heightCm)
        if (idx === 0) ctx.moveTo(tx, ty)
        else ctx.lineTo(tx, ty)
      })
      ctx.stroke()
      ctx.restore()
    }

    if (plot.currentOffsetCm !== undefined && plot.currentHeightCm !== undefined) {
      const cx = toX(plot.currentOffsetCm)
      const cy = toY(plot.currentHeightCm)
      ctx.fillStyle = '#facc15'
      ctx.beginPath()
      ctx.arc(cx, cy, 5.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#0f172a'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
  }
  ctx.restore()
}

/**
 * 1:1 合成原视频同款 1080×1566 竖版完整分析视频帧，供 MP4 导出器直接写入编码器。
 */
export function renderFullExportFrame(params: {
  ctx: CanvasRenderingContext2D
  width: number
  height: number
  videoSource: HTMLVideoElement | HTMLCanvasElement | ImageBitmap | null
  analysis: ViewAnalysisResult
  frameIndex: number
  locale: LocaleCode
  options: OverlayRenderOptions
  profileSummary: string
}): void {
  const { ctx, width, height, videoSource, analysis, frameIndex, locale, options, profileSummary } =
    params
  const frame = analysis.frames[clamp(frameIndex, 0, analysis.frames.length - 1)]
  if (!frame) return

  const pad = 16
  const gap = 14
  const headerH = 196
  const footerH = 74
  const mainY = pad + headerH + gap
  const mainH = height - mainY - footerH - gap - pad
  const leftW = Math.round((width - pad * 2 - gap) * 0.59)
  const rightX = pad + leftW + gap
  const rightW = width - rightX - pad

  ctx.fillStyle = STAGE_BG
  ctx.fillRect(0, 0, width, height)

  // 1) 左上图例卡
  drawCardBox(ctx, pad, pad, leftW, headerH)
  ctx.save()
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '700 15px Inter, system-ui, sans-serif'
  ctx.fillText(locale === 'zh' ? '图例 (LEGEND)' : 'LEGEND', pad + 16, pad + 26)
  ctx.fillStyle = TEXT_MUTED
  ctx.font = '500 11.5px Inter, system-ui, sans-serif'
  ctx.textAlign = 'right'
  ctx.fillText(analysis.legendNote, pad + leftW - 14, pad + 26, leftW - 150)
  ctx.textAlign = 'left'

  const legendItems: Array<[string, string, boolean]> = [
    [TONE_COLORS.good, locale === 'zh' ? '绿色 = 达标 / 正确' : 'Green = correct', false],
    [TONE_COLORS.warning, locale === 'zh' ? '黄色 = 临界 / 节奏提示' : 'Yellow = borderline / cue', false],
    [TONE_COLORS.error, locale === 'zh' ? '红色 = 需纠正错误' : 'Red = needs fix', false],
    [TONE_COLORS.variant, locale === 'zh' ? '蓝色 = 动作变体（不扣分）' : 'Blue = technique variant (valid)', false],
    ['rgba(59,130,246,0.45)', locale === 'zh' ? '半透明蓝 = 你的比例标准幽灵' : 'Blue ghost = ideal form (your proportions)', false],
    ['#e2e8f0', locale === 'zh' ? '白/青虚线 = 铅垂线与目标线' : 'Dashed = plumb & target guides', true],
  ]
  legendItems.forEach(([color, label, dashed], idx) => {
    const ly = pad + 52 + idx * 23
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = idx === 4 ? 10 : 3
    if (dashed) ctx.setLineDash([5, 4])
    ctx.beginPath()
    ctx.moveTo(pad + 18, ly)
    ctx.lineTo(pad + 54, ly)
    ctx.stroke()
    ctx.restore()

    ctx.fillStyle = '#cbd5e1'
    ctx.font = '500 13.5px Inter, system-ui, sans-serif'
    ctx.fillText(label, pad + 66, ly + 5, leftW - 80)
  })
  ctx.restore()

  // 2) 右上动作标题与变体胶囊（全部传入 maxWidth 防超长溢出）
  ctx.save()
  ctx.textAlign = 'right'
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '800 21px Inter, system-ui, sans-serif'
  ctx.fillText(analysis.exerciseTitle.toUpperCase(), rightX + rightW, pad + 28, rightW)
  ctx.fillStyle = TEXT_MUTED
  ctx.font = '500 12.5px Inter, system-ui, sans-serif'
  ctx.fillText(analysis.exerciseSubtitle, rightX + rightW, pad + 50, rightW)
  ctx.fillText(analysis.muscleGroups, rightX + rightW, pad + 70, rightW)
  const displayTimeSec = Math.max(0, frame.timeSec - (analysis.frames[0]?.timeSec ?? 0))
  ctx.fillText(
    `${locale === 'zh' ? '时间' : 'time'} ${displayTimeSec.toFixed(1)} s · ${locale === 'zh' ? '帧' : 'frame'} ${frame.frameIndex}`,
    rightX + rightW,
    pad + 90,
    rightW,
  )

  const pillW = Math.min(rightW, 310)
  const pillX = rightX + rightW - pillW
  const pillY = pad + 104
  drawRoundedRect(ctx, pillX, pillY, pillW, 34, 8)
  ctx.fillStyle = 'rgba(59, 130, 246, 0.16)'
  ctx.fill()
  ctx.strokeStyle = TONE_COLORS.variant
  ctx.lineWidth = 1.6
  ctx.stroke()
  ctx.fillStyle = '#93c5fd'
  ctx.font = '700 14.5px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(analysis.detectedVariantLabel, pillX + pillW / 2, pillY + 22, pillW - 16)

  ctx.textAlign = 'right'
  ctx.fillStyle = TEXT_MUTED
  ctx.font = '500 12px Inter, system-ui, sans-serif'
  ctx.fillText(analysis.detectedVariantNote, rightX + rightW, pad + 160, rightW)
  ctx.restore()

  // 3) 左侧标注视频舞台
  const activeRepObj = analysis.reps.find((r) => r.repNumber === frame.repNumber)
  renderVideoOverlayStage(
    ctx,
    { x: pad, y: mainY, w: leftW, h: mainH },
    videoSource,
    frame,
    options,
    locale,
    analysis.view,
    activeRepObj?.avgConcentricVelocityMs,
  )

  // 4) 右侧 6 卡遥测栏
  const cardGap = 10
  const heights = [96, 212, 130, 228, 186, mainH - (96 + 212 + 130 + 228 + 186 + cardGap * 5)]
  let cy = mainY

  // 卡 1：重复次与阶段
  drawCardBox(ctx, rightX, cy, rightW, heights[0])
  ctx.save()
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '800 18px Inter, system-ui, sans-serif'
  const repHeader = analysis.hasValidReps
    ? locale === 'zh'
      ? `第 ${frame.repNumber ?? 1} / ${analysis.reps.length} 次`
      : `REP ${frame.repNumber ?? 1} OF ${analysis.reps.length}`
    : locale === 'zh'
      ? '0 次重复'
      : '0 REPS'
  ctx.fillText(repHeader, rightX + 14, cy + 28, rightW * 0.55)
  const scoreVal = frame.repScore ?? analysis.overallScore
  ctx.textAlign = 'right'
  ctx.fillStyle =
    scoreVal === null
      ? TEXT_MUTED
      : scoreVal >= 85
        ? TONE_COLORS.good
        : scoreVal >= 70
          ? TONE_COLORS.warning
          : TONE_COLORS.error
  ctx.fillText(
    scoreVal === null
      ? `${locale === 'zh' ? '评分' : 'score'} —`
      : `${locale === 'zh' ? '评分' : 'score'} ${scoreVal}/100`,
    rightX + rightW - 14,
    cy + 28,
    rightW * 0.44,
  )
  ctx.textAlign = 'left'
  ctx.fillStyle = TEXT_MUTED
  ctx.font = '600 13.5px Inter, system-ui, sans-serif'
  ctx.fillText(`${locale === 'zh' ? '阶段' : 'phase'}: `, rightX + 14, cy + 54)
  ctx.fillStyle = TONE_COLORS.warning
  ctx.fillText(frame.phaseLabel, rightX + 70, cy + 54, rightW - 84)
  ctx.fillStyle = TEXT_MUTED
  ctx.font = '500 12.5px Inter, system-ui, sans-serif'
  ctx.fillText(frame.tempoSummary, rightX + 14, cy + 78, rightW - 28)
  ctx.restore()
  cy += heights[0] + cardGap

  // 卡 2：垂直区间仪表（含插件专属标题与图例）
  drawCardBox(ctx, rightX, cy, rightW, heights[1])
  ctx.save()
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '700 11.5px Inter, system-ui, sans-serif'
  ctx.fillText(analysis.gaugeCardTitle, rightX + 12, cy + 20, rightW - 96)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#facc15'
  ctx.font = '600 10.5px Inter, system-ui, sans-serif'
  ctx.fillText(locale === 'zh' ? '▸ 你 · ◂ 幽灵' : '▸ You · ◂ Ghost', rightX + rightW - 12, cy + 20, 90)
  ctx.restore()
  const gCount = Math.max(1, frame.gauges.length)
  const gW = (rightW - 24) / gCount
  frame.gauges.forEach((g, idx) => {
    drawExportGauge(ctx, g, rightX + 12 + idx * gW, cy + 28, gW, heights[1] - 34)
  })
  cy += heights[1] + cardGap

  // 卡 3：轨迹/高度迷你图
  drawCardBox(ctx, rightX, cy, rightW, heights[2])
  drawExportTrajectory(ctx, frame.trajectoryPlot, rightX, cy, rightW, heights[2])
  cy += heights[2] + cardGap

  // 卡 4：实时测量
  drawCardBox(ctx, rightX, cy, rightW, heights[3])
  ctx.save()
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '700 13px Inter, system-ui, sans-serif'
  ctx.fillText(locale === 'zh' ? '实时测量' : 'LIVE TELEMETRY', rightX + 14, cy + 22)
  ctx.textAlign = 'right'
  ctx.fillStyle = TEXT_MUTED
  ctx.font = '500 11px Inter, system-ui, sans-serif'
  ctx.fillText(analysis.liveTelemetryHint, rightX + rightW - 14, cy + 22, rightW * 0.5)
  frame.liveMetrics.slice(0, 6).forEach((row, idx) => {
    const ry = cy + 48 + idx * 29
    ctx.fillStyle = TONE_COLORS[row.tone]
    ctx.beginPath()
    ctx.arc(rightX + 20, ry - 4, 4.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#cbd5e1'
    ctx.font = '500 12.5px Inter, system-ui, sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(row.label, rightX + 32, ry, rightW * 0.56)
    ctx.fillStyle = TONE_COLORS[row.tone] === TONE_COLORS.neutral ? TEXT_MAIN : TONE_COLORS[row.tone]
    ctx.font = '700 13px ui-monospace, monospace'
    ctx.textAlign = 'right'
    ctx.fillText(row.value, rightX + rightW - 14, ry, rightW * 0.36)
  })
  ctx.restore()
  cy += heights[3] + cardGap

  // 卡 5：物理量（cm / m/s / W）
  drawCardBox(ctx, rightX, cy, rightW, heights[4])
  ctx.save()
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '700 13px Inter, system-ui, sans-serif'
  ctx.fillText(locale === 'zh' ? '真实物理量（CM 与 M/S）' : 'IN CM & M/S', rightX + 14, cy + 22, rightW * 0.48)
  ctx.fillStyle = TEXT_MUTED
  ctx.font = '500 11px ui-monospace, monospace'
  ctx.textAlign = 'right'
  ctx.fillText(profileSummary, rightX + rightW - 14, cy + 22, rightW * 0.48)
  frame.physicalMetrics.slice(0, 5).forEach((row, idx) => {
    const ry = cy + 48 + idx * 27
    ctx.fillStyle = TONE_COLORS[row.tone]
    ctx.beginPath()
    ctx.arc(rightX + 20, ry - 4, 4.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#cbd5e1'
    ctx.font = '500 12.5px Inter, system-ui, sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(row.label, rightX + 32, ry, rightW * 0.56)
    ctx.fillStyle = TEXT_MAIN
    ctx.font = '700 12.5px ui-monospace, monospace'
    ctx.textAlign = 'right'
    ctx.fillText(row.value, rightX + rightW - 14, ry, rightW * 0.36)
  })
  ctx.restore()
  cy += heights[4] + cardGap

  // 卡 6：当前次评分细项
  drawCardBox(ctx, rightX, cy, rightW, heights[5])
  ctx.save()
  ctx.fillStyle = TEXT_MAIN
  ctx.font = '700 13px Inter, system-ui, sans-serif'
  ctx.fillText(
    analysis.hasValidReps
      ? locale === 'zh'
        ? `第 ${frame.repNumber ?? 1} 次评分细项`
        : `REP ${frame.repNumber ?? 1} SCORE BREAKDOWN`
      : locale === 'zh'
        ? '评分细项（无有效次数）'
        : 'SCORE BREAKDOWN (NO REPS)',
    rightX + 14,
    cy + 22,
    rightW - 28,
  )
  frame.repBreakdown.slice(0, 6).forEach((rule, idx) => {
    const ry = cy + 48 + idx * 27
    if (ry > cy + heights[5] - 8) return
    ctx.fillStyle = TONE_COLORS[rule.tone]
    ctx.beginPath()
    ctx.arc(rightX + 20, ry - 4, 4.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#cbd5e1'
    ctx.font = '500 12.5px Inter, system-ui, sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(rule.label, rightX + 32, ry, rightW * 0.56)
    ctx.fillStyle = TONE_COLORS[rule.tone]
    ctx.font = '700 12.5px ui-monospace, monospace'
    ctx.textAlign = 'right'
    ctx.fillText(rule.value, rightX + rightW - 14, ry, rightW * 0.36)
  })
  ctx.restore()

  // 5) 底部通栏实时纠错横幅
  const footerY = height - footerH - pad
  drawCardBox(ctx, pad, footerY, width - pad * 2, footerH)
  ctx.save()
  frame.bottomBanners.slice(0, 2).forEach((banner, idx) => {
    const by = footerY + 26 + idx * 28
    ctx.fillStyle = TONE_COLORS[banner.tone]
    ctx.beginPath()
    ctx.arc(pad + 22, by - 4, 5.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = TEXT_MAIN
    ctx.font = '600 14px Inter, system-ui, sans-serif'
    ctx.fillText(`${banner.prefix}: ${banner.text}`, pad + 36, by, width - pad * 2 - 52)
  })
  ctx.restore()
}
