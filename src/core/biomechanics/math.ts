// 纯 TypeScript 生物力学数学库：替代 Python NumPy/SciPy，覆盖角度、平滑滤波、速度/功率与 de Leva (1996) 节段质量模型。

import type { Landmark, Point2D } from './types.ts'

const GRAVITY_MS2 = 9.80665

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = clamp((p / 100) * (sorted.length - 1), 0, sorted.length - 1)
  const lo = Math.floor(index)
  const hi = Math.ceil(index)
  if (lo === hi) return sorted[lo]
  return lerp(sorted[lo], sorted[hi], index - lo)
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

/** 转为真实像素坐标，确保非正方形画幅下的角度计算不被宽高比拉偏。 */
export function toPixelPoint(point: Point2D, width: number, height: number): Point2D {
  return { x: point.x * width, y: point.y * height }
}

export function midpoint(a: Point2D, b: Point2D): Point2D {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

export function distancePx(a: Point2D, b: Point2D, width: number, height: number): number {
  const dx = (b.x - a.x) * width
  const dy = (b.y - a.y) * height
  return Math.hypot(dx, dy)
}

/**
 * 计算三点 A-B-C 在顶点 B 处的像素空间夹角（0–180°）。
 */
export function jointAngleDeg(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  width: number,
  height: number,
): number {
  const bax = (a.x - b.x) * width
  const bay = (a.y - b.y) * height
  const bcx = (c.x - b.x) * width
  const bcy = (c.y - b.y) * height
  const magBA = Math.hypot(bax, bay)
  const magBC = Math.hypot(bcx, bcy)
  if (magBA < 1e-6 || magBC < 1e-6) return 180
  const cos = clamp((bax * bcx + bay * bcy) / (magBA * magBC), -1, 1)
  return (Math.acos(cos) * 180) / Math.PI
}

/**
 * 计算向量 `from -> to` 相对“垂直向上（0, -1）”的带符号偏离角（度）。
 * 正值表示向右偏，负值表示向左偏。
 */
export function signedAngleFromUpDeg(
  from: Point2D,
  to: Point2D,
  width: number,
  height: number,
): number {
  const dx = (to.x - from.x) * width
  const dy = (to.y - from.y) * height
  // 垂直向上为 (0, -1)，故角度 = atan2(dx, -dy)
  return (Math.atan2(dx, -dy) * 180) / Math.PI
}

/**
 * 计算向量 `from -> to` 相对水平线的仰角（度）：上方为正、下方为负。
 */
export function elevationFromHorizontalDeg(
  from: Point2D,
  to: Point2D,
  width: number,
  height: number,
): number {
  const dx = Math.abs((to.x - from.x) * width)
  const dy = (from.y - to.y) * height // 画面 y 向下增大，故 from.y - to.y > 0 表示向上
  return (Math.atan2(dy, Math.max(dx, 1e-6)) * 180) / Math.PI
}

/**
 * 对时间序列应用对称三角加权平滑（零相位滞后），用于降低 MediaPipe 逐帧微抖动对速度/加速度求导的放大。
 */
export function smoothSeries(values: readonly number[], radius = 2): number[] {
  const n = values.length
  if (n <= 2 || radius <= 0) return [...values]
  const out = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    let weightedSum = 0
    let weightTotal = 0
    for (let offset = -radius; offset <= radius; offset++) {
      const idx = clamp(i + offset, 0, n - 1)
      const weight = radius + 1 - Math.abs(offset)
      weightedSum += values[idx] * weight
      weightTotal += weight
    }
    out[i] = weightedSum / weightTotal
  }
  return out
}

/**
 * 根据时间序列高度（cm）与真实帧时间戳（s）计算中心差分垂直速度（m/s，向上为正）。
 */
export function computeVerticalVelocityMs(
  heightCmSeries: readonly number[],
  timeSecSeries: readonly number[],
): number[] {
  const n = heightCmSeries.length
  if (n === 0) return []
  if (n === 1) return [0]

  const smoothedCm = smoothSeries(heightCmSeries, 2)
  const rawVel = new Array<number>(n).fill(0)
  for (let i = 0; i < n; i++) {
    const prev = Math.max(0, i - 1)
    const next = Math.min(n - 1, i + 1)
    const dt = timeSecSeries[next] - timeSecSeries[prev]
    if (dt > 1e-4) {
      const dMeters = (smoothedCm[next] - smoothedCm[prev]) / 100
      rawVel[i] = dMeters / dt
    }
  }
  return smoothSeries(rawVel, 2)
}

/**
 * de Leva (1996) 人体节段质量估算：双上肢（上臂 2.71% + 前臂 1.62% + 手 0.61%）约占体重 9.88%。
 */
export function deLevaBothArmsMassKg(bodyWeightKg: number): number {
  return bodyWeightKg * 0.0988
}

/**
 * de Leva (1996) 上半身节段质量估算（用于硬拉/髋铰链功率估算）：头颈+躯干+双臂约占体重 60.4%。
 */
export function deLevaUpperBodyMassKg(bodyWeightKg: number): number {
  return bodyWeightKg * 0.604
}

/**
 * 计算向心推举/拉起阶段的瞬时机械功率（W）：P = m * (g + a) * v，仅统计有效克服重力的正向做功。
 */
export function computeConcentricPowerWatts(
  movingMassKg: number,
  velocityMs: number,
  accelerationMs2 = 0,
): number {
  if (velocityMs <= 0.02) return 0
  const effectiveAccel = Math.max(0, GRAVITY_MS2 + clamp(accelerationMs2, -4, 6))
  return movingMassKg * effectiveAccel * velocityMs
}

/** 判别单个关键点是否可靠可见。 */
export function isVisible(lm: Landmark | undefined, threshold = 0.35): lm is Landmark {
  return Boolean(lm && Number.isFinite(lm.x) && Number.isFinite(lm.y) && lm.visibility >= threshold)
}
