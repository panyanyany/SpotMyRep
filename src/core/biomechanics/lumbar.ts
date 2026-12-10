// 侧面腰椎轮廓提取器：从 MediaPipe 人体分割掩码中沿真实背部边缘提取腰椎曲线，精确量化反弓变化（mm / %）。

import { clamp, isVisible } from './math.ts'
import { POSE, type Landmark, type LumbarContourSample, type Point2D, type SeverityTone } from './types.ts'

/**
 * 从侧面人体分割掩码（Float32Array，值域 0..1）中提取肩后沿到髋后沿的真实背部轮廓线。
 * 纯函数实现，可直接在浏览器端逐帧调用并由 Vitest 单元测试验证。
 */
export function extractLumbarContourFromMask(
  maskData: Float32Array | number[],
  maskWidth: number,
  maskHeight: number,
  landmarks: readonly Landmark[],
  threshold = 0.45,
): LumbarContourSample | null {
  if (maskWidth <= 8 || maskHeight <= 8 || maskData.length < maskWidth * maskHeight) {
    return null
  }

  // 选择可见度更高的那一侧肩、髋、耳、鼻，兼容左右两种侧面拍摄朝向。
  const useLeft =
    (landmarks[POSE.LEFT_SHOULDER]?.visibility ?? 0) + (landmarks[POSE.LEFT_HIP]?.visibility ?? 0) >=
    (landmarks[POSE.RIGHT_SHOULDER]?.visibility ?? 0) + (landmarks[POSE.RIGHT_HIP]?.visibility ?? 0)

  const shoulder = landmarks[useLeft ? POSE.LEFT_SHOULDER : POSE.RIGHT_SHOULDER]
  const hip = landmarks[useLeft ? POSE.LEFT_HIP : POSE.RIGHT_HIP]
  const nose = landmarks[POSE.NOSE]

  if (!isVisible(shoulder, 0.25) || !isVisible(hip, 0.25)) return null
  if (hip.y - shoulder.y < 0.08) return null

  // 人物朝向判定：鼻尖在肩前方（x 更小则朝左、背在右侧；x 更大则朝右、背在左侧）。
  const facingDir: -1 | 1 =
    isVisible(nose, 0.2) && nose.x < shoulder.x ? -1 : 1

  const sampleCount = 14
  const startY = shoulder.y + (hip.y - shoulder.y) * 0.14
  const endY = hip.y - (hip.y - shoulder.y) * 0.04
  const torsoCenterX = (shoulder.x + hip.x) / 2
  const searchHalfWidthPx = Math.max(8, Math.round(maskWidth * 0.28))
  const centerPx = clamp(Math.round(torsoCenterX * maskWidth), 0, maskWidth - 1)

  const rawPoints: Point2D[] = []

  for (let i = 0; i < sampleCount; i++) {
    const t = i / (sampleCount - 1)
    const yNorm = startY + (endY - startY) * t
    const row = clamp(Math.round(yNorm * (maskHeight - 1)), 0, maskHeight - 1)
    const rowOffset = row * maskWidth

    const minCol = clamp(centerPx - searchHalfWidthPx, 0, maskWidth - 1)
    const maxCol = clamp(centerPx + searchHalfWidthPx, 0, maskWidth - 1)

    let edgeCol = -1
    if (facingDir === -1) {
      // 朝左站立，背部在画面右侧：从右向左找第一个进入人体掩码的像素。
      for (let col = maxCol; col >= minCol; col--) {
        if (maskData[rowOffset + col] >= threshold) {
          edgeCol = col
          break
        }
      }
    } else {
      // 朝右站立，背部在画面左侧：从左向右找第一个进入人体掩码的像素。
      for (let col = minCol; col <= maxCol; col++) {
        if (maskData[rowOffset + col] >= threshold) {
          edgeCol = col
          break
        }
      }
    }

    if (edgeCol >= 0) {
      rawPoints.push({ x: edgeCol / (maskWidth - 1), y: yNorm })
    }
  }

  if (rawPoints.length < 5) return null

  // 轻度平滑背部轮廓点，消除 1px 阶梯锯齿。
  const points: Point2D[] = rawPoints.map((pt, idx) => {
    const prev = rawPoints[Math.max(0, idx - 1)]
    const next = rawPoints[Math.min(rawPoints.length - 1, idx + 1)]
    return { x: (prev.x + pt.x * 2 + next.x) / 4, y: pt.y }
  })

  // 计算腰椎弦高：连接背部上端与下端直线，量测中段向腹部方向（facingDir 方向）的最大内凹深度。
  const topPt = points[0]
  const bottomPt = points[points.length - 1]
  const dyTotal = Math.max(bottomPt.y - topPt.y, 1e-4)

  let maxArchNorm = 0
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]
    const ratio = (p.y - topPt.y) / dyTotal
    const chordX = topPt.x + (bottomPt.x - topPt.x) * ratio
    // 向人物面朝方向偏移表示腰椎前凸/内凹加深。
    const inwardDepth = (p.x - chordX) * facingDir
    if (inwardDepth > maxArchNorm) {
      maxArchNorm = inwardDepth
    }
  }

  return {
    points,
    archDepthNorm: maxArchNorm,
    facingDir,
  }
}

/**
 * 将当前帧腰椎内凹深度与起始基线对比，输出变化百分比（相对真实躯干像素长度）与毫米数（mm）。
 * 使用真实欧氏躯干像素长度 torsoLengthPx，消除 16:9 横屏 / 9:16 竖屏及 RDL 前倾姿态导致的系统偏差。
 */
export function evaluateLumbarArchDelta(params: {
  currentArchNorm: number
  baselineArchNorm: number
  torsoLengthPx: number
  videoWidth: number
  pxPerCm: number
}): { deltaPct: number; deltaMm: number; tone: SeverityTone } {
  const diffNormX = params.currentArchNorm - params.baselineArchNorm
  const diffPx = diffNormX * params.videoWidth
  const deltaMm = (diffPx / Math.max(params.pxPerCm, 0.5)) * 10
  const safeTorsoPx = Math.max(params.torsoLengthPx, 40)
  const deltaPct = (diffPx / safeTorsoPx) * 100

  let tone: SeverityTone = 'good'
  if (deltaMm > 14 || deltaPct > 4.5) {
    tone = 'error'
  } else if (deltaMm > 7 || deltaPct > 2.2) {
    tone = 'warning'
  }

  return { deltaPct, deltaMm, tone }
}
