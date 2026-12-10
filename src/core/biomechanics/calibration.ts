// 零硬件身高自校准：结合用户输入身高（cm）与视频中人体站立像素高度自动换算 px/cm。

import { clamp, percentile, isVisible } from './math.ts'
import { POSE, type CalibrationResult, type RawPoseFrame } from './types.ts'

/**
 * 从全部有效帧中估算人物站立高度（头顶至脚底像素跨度），并换算为 px/cm。
 * - 使用 90 分位跨度抵抗偶尔下蹲或单帧抖动；
 * - 根据鼻尖/眼耳位置按人体比例外推颅顶（约占身高 7.5%），贴近真实站立轮廓高度。
 */
export function calibrateFromHeight(
  frames: readonly RawPoseFrame[],
  heightCm: number,
): CalibrationResult {
  const safeHeightCm = clamp(Number.isFinite(heightCm) ? heightCm : 170, 120, 230)
  if (frames.length === 0) {
    return {
      pxPerCm: 4,
      cmPerNormX: 250,
      cmPerNormY: 400,
      standingSpanPx: safeHeightCm * 4,
      confidence: 0,
    }
  }

  const width = frames[0].width || 720
  const height = frames[0].height || 1280
  const spansPx: number[] = []

  for (const frame of frames) {
    const lm = frame.landmarks
    const nose = lm[POSE.NOSE]
    const leftEye = lm[POSE.LEFT_EYE]
    const rightEye = lm[POSE.RIGHT_EYE]
    const leftHeel = lm[POSE.LEFT_HEEL]
    const rightHeel = lm[POSE.RIGHT_HEEL]
    const leftToe = lm[POSE.LEFT_FOOT_INDEX]
    const rightToe = lm[POSE.RIGHT_FOOT_INDEX]
    const leftAnkle = lm[POSE.LEFT_ANKLE]
    const rightAnkle = lm[POSE.RIGHT_ANKLE]

    const topCandidates = [nose, leftEye, rightEye].filter((p) => isVisible(p, 0.25))
    const bottomCandidates = [leftHeel, rightHeel, leftToe, rightToe, leftAnkle, rightAnkle].filter(
      (p) => isVisible(p, 0.25),
    )

    if (topCandidates.length === 0 || bottomCandidates.length === 0) continue

    const topY = Math.min(...topCandidates.map((p) => p.y))
    const bottomY = Math.max(...bottomCandidates.map((p) => p.y))
    const rawSpanNorm = bottomY - topY
    if (rawSpanNorm <= 0.2) continue

    // 眼/鼻到脚底约占全身 92.5%，补上颅顶 7.5% 得到真实站立身高像素跨度。
    const fullBodySpanPx = (rawSpanNorm / 0.925) * height
    spansPx.push(fullBodySpanPx)
  }

  const standingSpanPx =
    spansPx.length > 0 ? percentile(spansPx, 90) : Math.max(height * 0.72, safeHeightCm * 3)
  const pxPerCm = clamp(standingSpanPx / safeHeightCm, 1, 30)

  return {
    pxPerCm,
    cmPerNormX: width / pxPerCm,
    cmPerNormY: height / pxPerCm,
    standingSpanPx,
    confidence: clamp(spansPx.length / Math.max(1, frames.length), 0, 1),
  }
}
