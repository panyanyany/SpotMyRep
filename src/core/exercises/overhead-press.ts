// 动作插件 1：站姿哑铃过头推举（Standing Dumbbell Overhead Press）
// 完整支持正面 + 侧面双视角、变体 A/B 自动识别、腰椎掩码曲率（mm）、身高自校准（cm / m/s / W）与等比例蓝色幽灵。

import { evaluateLumbarArchDelta } from '../biomechanics/lumbar.ts'
import {
  clamp,
  computeConcentricPowerWatts,
  computeVerticalVelocityMs,
  deLevaBothArmsMassKg,
  distancePx,
  elevationFromHorizontalDeg,
  jointAngleDeg,
  lerp,
  mean,
  median,
  midpoint,
  signedAngleFromUpDeg,
  smoothSeries,
} from '../biomechanics/math.ts'
import {
  POSE,
  type AnalyzedFrame,
  type CameraView,
  type FusedReport,
  type GhostFrame,
  type Landmark,
  type LocaleCode,
  type MetricRow,
  type OverlayCallout,
  type OverlaySegment,
  type Point2D,
  type RawPoseFrame,
  type RepPhase,
  type RepSummary,
  type ReportChecklistRow,
  type RuleEvaluation,
  type SeverityTone,
  type TrajectoryPlotSpec,
  type VerticalGaugeSpec,
  type ViewAnalysisResult,
  type ViewComparisonRow,
} from '../biomechanics/types.ts'
import type { ExercisePlugin } from './types.ts'

interface DetectedCycle {
  startFrame: number
  bottomFrame: number
  topFrame: number
  endFrame: number
}

const t = (locale: LocaleCode, en: string, zh: string) => (locale === 'zh' ? zh : en)

/** 根据平滑后的手腕相对肩线高度曲线，采用双阈值滞回状态机切分每次推举周期，彻底避免顶部平顶停留被误切为双倍伪峰。 */
function segmentOhpReps(wristAboveShoulderCm: readonly number[]): DetectedCycle[] {
  const n = wristAboveShoulderCm.length
  if (n < 12) return []

  const smoothed = smoothSeries(wristAboveShoulderCm, 3)
  const minVal = Math.min(...smoothed)
  const maxVal = Math.max(...smoothed)
  const range = maxVal - minVal
  if (range < 12) return []

  const highThreshold = minVal + range * 0.65
  const lowThreshold = minVal + range * 0.4

  const peaks: number[] = []
  let inHighPhase = false
  let highStart = 0
  let bestPeakVal = -Infinity
  let bestPeakIdx = 0

  for (let i = 0; i < n; i++) {
    const v = smoothed[i]
    if (!inHighPhase) {
      if (v >= highThreshold) {
        inHighPhase = true
        highStart = i
        bestPeakVal = v
        bestPeakIdx = i
      }
    } else {
      if (v > bestPeakVal + 0.25) {
        bestPeakVal = v
        bestPeakIdx = i
      }
      if (v <= lowThreshold || i === n - 1) {
        // 对平顶平台取接近平台中点的最高帧，避免偏向入顶或离顶边缘
        const plateauIndices: number[] = []
        for (let j = highStart; j <= i; j++) {
          if (smoothed[j] >= bestPeakVal - range * 0.04) plateauIndices.push(j)
        }
        const chosenPeak =
          plateauIndices.length > 0
            ? plateauIndices[Math.floor(plateauIndices.length / 2)]
            : bestPeakIdx
        peaks.push(chosenPeak)
        inHighPhase = false
      }
    }
  }

  if (peaks.length === 0) return []

  // 在相邻峰之间与首尾寻找局部谷（最低点）
  const findValley = (from: number, to: number): number => {
    let bestIdx = clamp(from, 0, n - 1)
    let bestVal = smoothed[bestIdx]
    for (let i = Math.max(0, from); i <= Math.min(n - 1, to); i++) {
      if (smoothed[i] < bestVal) {
        bestVal = smoothed[i]
        bestIdx = i
      }
    }
    return bestIdx
  }

  const cycles: DetectedCycle[] = []
  for (let k = 0; k < peaks.length; k++) {
    const peak = peaks[k]
    const prevBound = k === 0 ? 0 : peaks[k - 1]
    const nextBound = k === peaks.length - 1 ? n - 1 : peaks[k + 1]
    const startValley = findValley(prevBound, peak)
    const endValley = findValley(peak, nextBound)
    const riseProminence = smoothed[peak] - smoothed[startValley]
    const fallProminence = smoothed[peak] - smoothed[endValley]
    // 要求同时具备完整的推起与回落幅度，避免视频末尾未下放的半程被误计为完整 1 次
    if (
      riseProminence < range * 0.35 ||
      fallProminence < range * 0.35 ||
      endValley <= peak
    ) {
      continue
    }
    const bottomFrame =
      smoothed[startValley] <= lowThreshold + 6 ? startValley : endValley
    cycles.push({
      startFrame: startValley,
      bottomFrame,
      topFrame: peak,
      endFrame: endValley,
    })
  }

  return cycles
}

/** 根据用户实测肢体比例生成当前帧对应的半透明蓝色标准幽灵骨架。 */
function buildOhpGhost(params: {
  lm: readonly Landmark[]
  view: CameraView
  progress01: number
  variantId: 'A' | 'B'
  width: number
  height: number
  label: string
}): GhostFrame {
  const { lm, view, progress01, variantId, width, height, label } = params
  const aspect = width / Math.max(height, 1)

  if (view === 'front') {
    const ls = lm[POSE.LEFT_SHOULDER]
    const rs = lm[POSE.RIGHT_SHOULDER]
    const lh = lm[POSE.LEFT_HIP]
    const rh = lm[POSE.RIGHT_HIP]
    const la = lm[POSE.LEFT_ANKLE]
    const ra = lm[POSE.RIGHT_ANKLE]
    const le = lm[POSE.LEFT_ELBOW]
    const re = lm[POSE.RIGHT_ELBOW]
    const lw = lm[POSE.LEFT_WRIST]
    const rw = lm[POSE.RIGHT_WRIST]

    const hipCenter = midpoint(lh, rh)
    const shoulderMid = midpoint(ls, rs)
    const torsoH = Math.max(hipCenter.y - shoulderMid.y, 0.14)
    const halfShoulderW = Math.max(Math.abs(ls.x - rs.x) / 2, 0.05)
    const halfHipW = Math.max(Math.abs(lh.x - rh.x) / 2, 0.04)

    // 以用户真实大臂和小臂像素长度换算归一化长度
    const upperArmLenPx =
      (distancePx(ls, le, width, height) + distancePx(rs, re, width, height)) / 2 || torsoH * height * 0.56
    const forearmLenPx =
      (distancePx(le, lw, width, height) + distancePx(re, rw, width, height)) / 2 || torsoH * height * 0.52

    const cx = hipCenter.x
    const sy = hipCenter.y - torsoH
    const gLs: Point2D = { x: cx + halfShoulderW, y: sy }
    const gRs: Point2D = { x: cx - halfShoulderW, y: sy }
    const gLh: Point2D = { x: cx + halfHipW, y: hipCenter.y }
    const gRh: Point2D = { x: cx - halfHipW, y: hipCenter.y }
    const ankleY = (la.y + ra.y) / 2
    const kneeY = lerp(hipCenter.y, ankleY, 0.52)

    // 变体 A 底部大臂约 -12°（近肩线）；变体 B 底部大臂约 -34°（全程幅度）
    const bottomArmDeg = variantId === 'B' ? -34 : -12
    const topArmDeg = 82
    const armDeg = lerp(bottomArmDeg, topArmDeg, clamp(progress01, 0, 1))
    const armRad = (armDeg * Math.PI) / 180

    const dxArmNorm = (Math.cos(armRad) * upperArmLenPx) / width
    const dyArmNorm = -(Math.sin(armRad) * upperArmLenPx) / height
    const gLe: Point2D = { x: gLs.x + dxArmNorm, y: gLs.y + dyArmNorm }
    const gRe: Point2D = { x: gRs.x - dxArmNorm, y: gRs.y + dyArmNorm }

    // 标准技术：前臂始终接近垂直向上（底部竖直，顶部收拢至肩上方）。
    const topWristXLeft = gLs.x + halfShoulderW * 0.18
    const topWristXRight = gRs.x - halfShoulderW * 0.18
    const forearmDyNorm = forearmLenPx / height
    const gLw: Point2D = {
      x: lerp(gLe.x, topWristXLeft, Math.pow(progress01, 1.4)),
      y: gLe.y - forearmDyNorm,
    }
    const gRw: Point2D = {
      x: lerp(gRe.x, topWristXRight, Math.pow(progress01, 1.4)),
      y: gRe.y - forearmDyNorm,
    }

    return {
      label,
      headCenter: { x: cx, y: sy - torsoH * 0.28 },
      headRadiusNorm: torsoH * 0.17 / Math.max(aspect, 0.55),
      joints: {
        [POSE.LEFT_SHOULDER]: gLs,
        [POSE.RIGHT_SHOULDER]: gRs,
        [POSE.LEFT_ELBOW]: gLe,
        [POSE.RIGHT_ELBOW]: gRe,
        [POSE.LEFT_WRIST]: gLw,
        [POSE.RIGHT_WRIST]: gRw,
        [POSE.LEFT_HIP]: gLh,
        [POSE.RIGHT_HIP]: gRh,
        [POSE.LEFT_KNEE]: { x: gLh.x, y: kneeY },
        [POSE.RIGHT_KNEE]: { x: gRh.x, y: kneeY },
        [POSE.LEFT_ANKLE]: { x: gLh.x, y: ankleY },
        [POSE.RIGHT_ANKLE]: { x: gRh.x, y: ankleY },
      },
    }
  }

  // 侧面视图：垂直中立躯干 + 垂直前臂 + 哑铃落于足中垂线
  const useLeft = (lm[POSE.LEFT_SHOULDER]?.visibility ?? 0) >= (lm[POSE.RIGHT_SHOULDER]?.visibility ?? 0)
  const shoulder = lm[useLeft ? POSE.LEFT_SHOULDER : POSE.RIGHT_SHOULDER]
  const elbow = lm[useLeft ? POSE.LEFT_ELBOW : POSE.RIGHT_ELBOW]
  const wrist = lm[useLeft ? POSE.LEFT_WRIST : POSE.RIGHT_WRIST]
  const hip = lm[useLeft ? POSE.LEFT_HIP : POSE.RIGHT_HIP]
  const knee = lm[useLeft ? POSE.LEFT_KNEE : POSE.RIGHT_KNEE]
  const ankle = lm[useLeft ? POSE.LEFT_ANKLE : POSE.RIGHT_ANKLE]
  const nose = lm[POSE.NOSE]

  const facingDir = nose.x < shoulder.x ? -1 : 1
  const torsoH = Math.max(hip.y - shoulder.y, 0.16)
  const upperArmLenPx = distancePx(shoulder, elbow, width, height) || torsoH * height * 0.55
  const forearmLenPx = distancePx(elbow, wrist, width, height) || torsoH * height * 0.52

  const plumbX = ankle.x + facingDir * 0.015
  const gHip: Point2D = { x: plumbX, y: hip.y }
  const gShoulder: Point2D = { x: plumbX, y: hip.y - torsoH }
  const gKnee: Point2D = { x: plumbX, y: knee.y }
  const gAnkle: Point2D = { x: plumbX, y: ankle.y }

  // 侧面标准轨：底端肘略在肩前、前臂垂直，顶端大臂与前臂贴近足中垂线
  const bottomElbowDropPx = variantId === 'B' ? upperArmLenPx * 0.52 : upperArmLenPx * 0.24
  const elbowYBottom = gShoulder.y + bottomElbowDropPx / height
  const elbowYTop = gShoulder.y - (upperArmLenPx * 0.96) / height
  const gElbow: Point2D = {
    x: lerp(plumbX + facingDir * 0.022, plumbX, progress01),
    y: lerp(elbowYBottom, elbowYTop, progress01),
  }
  const gWrist: Point2D = {
    x: lerp(gElbow.x, plumbX, progress01),
    y: gElbow.y - forearmLenPx / height,
  }

  return {
    label,
    headCenter: { x: plumbX + facingDir * 0.008, y: gShoulder.y - torsoH * 0.27 },
    headRadiusNorm: torsoH * 0.16,
    joints: {
      [POSE.LEFT_SHOULDER]: gShoulder,
      [POSE.LEFT_ELBOW]: gElbow,
      [POSE.LEFT_WRIST]: gWrist,
      [POSE.LEFT_HIP]: gHip,
      [POSE.LEFT_KNEE]: gKnee,
      [POSE.LEFT_ANKLE]: gAnkle,
    },
  }
}

function phaseText(phase: RepPhase, locale: LocaleCode): string {
  switch (phase) {
    case 'concentric':
      return t(locale, 'PRESS', '推起')
    case 'top':
      return t(locale, 'TOP', '顶部锁定')
    case 'eccentric':
      return t(locale, 'LOWERING', '离心下放')
    case 'bottom':
      return t(locale, 'BOTTOM', '最低点')
    default:
      return t(locale, 'SETUP', '准备')
  }
}

export const overheadPressPlugin: ExercisePlugin = {
  id: 'overhead-press',
  name: {
    en: 'Standing Dumbbell Overhead Press',
    zh: '站姿哑铃过头推举',
  },
  shortName: {
    en: 'Dumbbell OHP',
    zh: '哑铃过头推举',
  },
  muscleGroups: {
    en: 'Deltoids (anterior & lateral) · Triceps · Upper traps & serratus · Core',
    zh: '三角肌（前束与中束）· 肱三头肌 · 上斜方肌与前锯肌 · 核心稳定',
  },
  description: {
    en: 'Dual-view shoulder press analysis with Variant A/B depth detection, forearm verticality, lumbar arch mask tracking, velocity, and mechanical power.',
    zh: '支持正/侧面双视角的过头推举分析：自动识别变体 A/B 幅度、前臂垂直度、腰椎掩码弧度（mm）、速度与机械功率。',
  },
  supportedViews: ['front', 'side'],
  defaultProfile: {
    heightCm: 158,
    weightKg: 60,
    loadKg: 10,
    loadLabel: '2 × 5 kg',
  },
  defaultLoadLabel: {
    en: '2 × 5 kg dumbbells',
    zh: '2 × 5 kg 哑铃',
  },

  analyzeView({ frames, view, profile, calibration, locale, sourceLabel }): ViewAnalysisResult {
    const width = frames[0]?.width ?? 720
    const height = frames[0]?.height ?? 1280
    const durationSec = frames.length > 1 ? frames[frames.length - 1].timeSec - frames[0].timeSec : 0
    const fps = durationSec > 0 ? (frames.length - 1) / durationSec : 30
    const movingMassKg = profile.loadKg + deLevaBothArmsMassKg(profile.weightKg)
    const loadDisplay = profile.loadLabel?.trim() || `${profile.loadKg} kg`

    // 提取每帧基础几何量
    const wristAboveShoulderCm: number[] = []
    const times: number[] = []
    const sideLumbarRaw: Array<number | null> = []

    const perFrameRaw = frames.map((frame) => {
      const lm = frame.landmarks
      const ls = lm[POSE.LEFT_SHOULDER]
      const rs = lm[POSE.RIGHT_SHOULDER]
      const le = lm[POSE.LEFT_ELBOW]
      const re = lm[POSE.RIGHT_ELBOW]
      const lw = lm[POSE.LEFT_WRIST]
      const rw = lm[POSE.RIGHT_WRIST]
      const lh = lm[POSE.LEFT_HIP]
      const rh = lm[POSE.RIGHT_HIP]
      const lk = lm[POSE.LEFT_KNEE]
      const rk = lm[POSE.RIGHT_KNEE]
      const la = lm[POSE.LEFT_ANKLE]
      const ra = lm[POSE.RIGHT_ANKLE]

      const shoulderMid = midpoint(ls, rs)
      const hipMid = midpoint(lh, rh)
      const wristMid = midpoint(lw, rw)

      const useLeftSide = (ls?.visibility ?? 0) >= (rs?.visibility ?? 0)
      const sShoulder = useLeftSide ? ls : rs
      const sElbow = useLeftSide ? le : re
      const sWrist = useLeftSide ? lw : rw
      const sHip = useLeftSide ? lh : rh
      const sKnee = useLeftSide ? lk : rk
      const sAnkle = useLeftSide ? la : ra
      const sHeel = lm[useLeftSide ? POSE.LEFT_HEEL : POSE.RIGHT_HEEL]
      const sToe = lm[useLeftSide ? POSE.LEFT_FOOT_INDEX : POSE.RIGHT_FOOT_INDEX]
      const facingDir: -1 | 1 = lm[POSE.NOSE].x < sShoulder.x ? -1 : 1

      const leftWristAboveCm = (ls.y - lw.y) * calibration.cmPerNormY
      const rightWristAboveCm = (rs.y - rw.y) * calibration.cmPerNormY
      const avgWristAboveCm =
        view === 'front'
          ? (leftWristAboveCm + rightWristAboveCm) / 2
          : (sShoulder.y - sWrist.y) * calibration.cmPerNormY

      wristAboveShoulderCm.push(avgWristAboveCm)
      times.push(frame.timeSec)
      sideLumbarRaw.push(frame.lumbarContour?.archDepthNorm ?? null)

      const rightElbowDeg = jointAngleDeg(rs, re, rw, width, height)
      const leftElbowDeg = jointAngleDeg(ls, le, lw, width, height)
      const rightArmElevDeg = elevationFromHorizontalDeg(rs, re, width, height)
      const leftArmElevDeg = elevationFromHorizontalDeg(ls, le, width, height)

      // 正面：前臂外偏（+ 为向外侧打开）
      const rightForearmOutDeg = -signedAngleFromUpDeg(re, rw, width, height)
      const leftForearmOutDeg = signedAngleFromUpDeg(le, lw, width, height)
      const rightForearmOffsetCm = Math.abs((rw.x - re.x) * calibration.cmPerNormX)
      const leftForearmOffsetCm = Math.abs((lw.x - le.x) * calibration.cmPerNormX)

      // 哑铃水平倾斜角与肩线水平度
      const dumbbellTiltDeg =
        (Math.atan2(Math.abs((lw.y - rw.y) * height), Math.max(Math.abs((lw.x - rw.x) * width), 1)) * 180) /
        Math.PI
      const shoulderTiltDeg =
        (Math.atan2(Math.abs((ls.y - rs.y) * height), Math.max(Math.abs((ls.x - rs.x) * width), 1)) * 180) /
        Math.PI
      const torsoLateralDeg = Math.abs(signedAngleFromUpDeg(hipMid, shoulderMid, width, height))

      // 侧面专用指标：按身高比例大臂真实长度归一化肘部垂直下降量，避免侧面视角透视缩短导致角度失真
      const torsoPx = Math.max(distancePx(sShoulder, sHip, width, height), 60)
      const trueUpperArmLenPx = Math.max(distancePx(sShoulder, sElbow, width, height), torsoPx * 0.62)
      const sideArmVerticalRatio = clamp(((sShoulder.y - sElbow.y) * height) / trueUpperArmLenPx, -1, 1)
      const sideArmElevDeg = (Math.asin(sideArmVerticalRatio) * 180) / Math.PI
      const sideForearmForwardDeg = signedAngleFromUpDeg(sElbow, sWrist, width, height) * facingDir
      const sideForearmOffsetCm = Math.abs((sWrist.x - sElbow.x) * calibration.cmPerNormX)
      const sideArmFromVerticalDeg = Math.abs(signedAngleFromUpDeg(sShoulder, sElbow, width, height))
      // 躯干后仰（向背侧倾斜为正）
      const sideTorsoLeanBackDeg = -signedAngleFromUpDeg(sHip, sShoulder, width, height) * facingDir
      const sideKneeDeg = jointAngleDeg(sHip, sKnee, sAnkle, width, height)
      const midfootX = (sHeel.x + sToe.x) / 2
      // 哑铃相对足中水平偏移（负=偏前，正=偏后）
      const sideBarVsMidfootCm = (sWrist.x - midfootX) * calibration.cmPerNormX * -facingDir

      return {
        lm,
        ls,
        rs,
        le,
        re,
        lw,
        rw,
        lh,
        rh,
        lk,
        rk,
        la,
        ra,
        shoulderMid,
        hipMid,
        wristMid,
        sShoulder,
        sElbow,
        sWrist,
        sHip,
        sKnee,
        sAnkle,
        sHeel,
        sToe,
        facingDir,
        leftWristAboveCm,
        rightWristAboveCm,
        avgWristAboveCm,
        rightElbowDeg,
        leftElbowDeg,
        rightArmElevDeg,
        leftArmElevDeg,
        rightForearmOutDeg,
        leftForearmOutDeg,
        rightForearmOffsetCm,
        leftForearmOffsetCm,
        dumbbellTiltDeg,
        shoulderTiltDeg,
        torsoLateralDeg,
        sideArmElevDeg,
        sideForearmForwardDeg,
        sideForearmOffsetCm,
        sideArmFromVerticalDeg,
        sideTorsoLeanBackDeg,
        sideKneeDeg,
        midfootX,
        sideBarVsMidfootCm,
      }
    })

    // 侧面腰椎起始基线（取前 15% 帧中位数）
    const validLumbar = sideLumbarRaw.filter((v): v is number => v !== null)
    const lumbarBaseline =
      validLumbar.length > 0 ? median(validLumbar.slice(0, Math.max(3, Math.floor(validLumbar.length * 0.15)))) : 0

    // 计算平滑垂直速度（m/s）与瞬时功率（W）
    const velocitiesMs = computeVerticalVelocityMs(wristAboveShoulderCm, times)
    const minHeightCm = wristAboveShoulderCm.length > 0 ? Math.min(...wristAboveShoulderCm) : 0
    const maxHeightCm = wristAboveShoulderCm.length > 0 ? Math.max(...wristAboveShoulderCm) : 45
    const heightSpanCm = Math.max(maxHeightCm - minHeightCm, 20)

    // 切分每次重复周期
    const cycles = segmentOhpReps(wristAboveShoulderCm)

    // 计算每次重复指标与评分
    const rawRepVelocities: number[] = []
    const repSummariesDraft = cycles.map((cycle, idx) => {
      const repNumber = idx + 1
      const bottom = perFrameRaw[cycle.bottomFrame]
      const top = perFrameRaw[cycle.topFrame]

      // 阶段耗时：寻找顶部平台区间（高度 >= 88% 峰值）
      const repPeakCm = wristAboveShoulderCm[cycle.topFrame]
      const repBottomCm = Math.min(
        wristAboveShoulderCm[cycle.startFrame],
        wristAboveShoulderCm[cycle.endFrame],
      )
      const topBandThreshold = repBottomCm + (repPeakCm - repBottomCm) * 0.86

      let topEnter = cycle.topFrame
      while (topEnter > cycle.startFrame && wristAboveShoulderCm[topEnter - 1] >= topBandThreshold) {
        topEnter--
      }
      let topExit = cycle.topFrame
      while (topExit < cycle.endFrame && wristAboveShoulderCm[topExit + 1] >= topBandThreshold) {
        topExit++
      }

      const concentricSec = Math.max(0.2, times[topEnter] - times[cycle.startFrame])
      const topHoldSec = Math.max(0.1, times[topExit] - times[topEnter])
      const eccentricSec = Math.max(0.2, times[cycle.endFrame] - times[topExit])

      // 向心阶段平均速度与功率
      const concentricVels: number[] = []
      const concentricPowers: number[] = []
      for (let f = cycle.startFrame; f <= topEnter; f++) {
        if (velocitiesMs[f] > 0.05) {
          concentricVels.push(velocitiesMs[f])
          concentricPowers.push(computeConcentricPowerWatts(movingMassKg, velocitiesMs[f]))
        }
      }
      const avgConcentricVelocityMs =
        concentricVels.length > 0
          ? mean(concentricVels)
          : (repPeakCm - repBottomCm) / 100 / Math.max(concentricSec, 0.25)
      const peakConcentricVelocityMs =
        concentricVels.length > 0 ? Math.max(...concentricVels) : avgConcentricVelocityMs * 1.25
      const avgPowerWatts =
        concentricPowers.length > 0
          ? mean(concentricPowers)
          : computeConcentricPowerWatts(movingMassKg, avgConcentricVelocityMs)

      rawRepVelocities.push(avgConcentricVelocityMs)

      // 变体识别：底部大臂低于肩线 > 24° 为变体 B（全程幅度），否则变体 A（肘齐肩线），两者均为正确技术！
      const bottomArmDeg =
        view === 'front'
          ? (bottom.rightArmElevDeg + bottom.leftArmElevDeg) / 2
          : bottom.sideArmElevDeg
      const variantId: 'A' | 'B' = bottomArmDeg < -24 ? 'B' : 'A'
      const variantLabel =
        variantId === 'B'
          ? t(locale, 'Variant B (full ROM)', '变体 B（全程幅度）')
          : t(locale, 'Variant A (shoulder line)', '变体 A（肘齐肩线）')

      const rules: RuleEvaluation[] = []

      if (view === 'front') {
        const worstForearmDeg = Math.max(
          Math.abs(bottom.rightForearmOutDeg),
          Math.abs(bottom.leftForearmOutDeg),
        )
        const worstForearmCm = Math.max(bottom.rightForearmOffsetCm, bottom.leftForearmOffsetCm)
        const forearmTone: SeverityTone =
          worstForearmDeg > 18 ? 'error' : worstForearmDeg > 11 ? 'warning' : 'good'
        rules.push({
          id: 'forearm_vertical',
          label: t(locale, 'Forearms vertical at bottom', '底部前臂保持垂直'),
          value: `${Math.round(worstForearmDeg)}° · ${Math.round(worstForearmCm)} cm`,
          tone: forearmTone,
          penalty: forearmTone === 'error' ? 14 : forearmTone === 'warning' ? 5 : 0,
          cue:
            forearmTone === 'good'
              ? undefined
              : t(
                  locale,
                  'Stack wrists directly over elbows at the bottom (avoid flaring forearms outward).',
                  '底部让哑铃正对肘关节正上方，避免前臂向外撇。',
                ),
        })

        const minLockout = Math.min(top.rightElbowDeg, top.leftElbowDeg)
        const lockoutAsym = Math.abs(top.rightElbowDeg - top.leftElbowDeg)
        const lockoutTone: SeverityTone =
          minLockout < 155 ? 'error' : minLockout < 166 || lockoutAsym > 8 ? 'warning' : 'good'
        rules.push({
          id: 'elbow_lockout',
          label: t(locale, 'Elbow lockout at top', '顶部双肘锁定'),
          value: `R ${Math.round(top.rightElbowDeg)}° / L ${Math.round(top.leftElbowDeg)}°`,
          tone: lockoutTone,
          penalty: lockoutTone === 'error' ? 10 : lockoutTone === 'warning' ? 4 : 0,
          cue:
            lockoutTone === 'good'
              ? undefined
              : t(
                  locale,
                  'Finish both elbows evenly overhead to full extension (≥165°).',
                  '顶部双臂同步充分伸直锁定（≥165°），注意左右对称。',
                ),
        })

        const repTiltMax = Math.max(
          ...perFrameRaw.slice(cycle.startFrame, cycle.endFrame + 1).map((f) => f.dumbbellTiltDeg),
        )
        const tiltTone: SeverityTone = repTiltMax > 10 ? 'error' : repTiltMax > 6 ? 'warning' : 'good'
        rules.push({
          id: 'dumbbell_level',
          label: t(locale, 'Dumbbells level', '哑铃保持水平'),
          value: `${Math.round(repTiltMax)}°`,
          tone: tiltTone,
          penalty: tiltTone === 'error' ? 8 : tiltTone === 'warning' ? 3 : 0,
        })

        const repTorsoMax = Math.max(
          ...perFrameRaw.slice(cycle.startFrame, cycle.endFrame + 1).map((f) => f.torsoLateralDeg),
        )
        const torsoTone: SeverityTone = repTorsoMax > 7 ? 'error' : repTorsoMax > 4 ? 'warning' : 'good'
        rules.push({
          id: 'torso_stable',
          label: t(locale, 'Torso stable · no leg drive', '躯干稳定 · 无借力'),
          value: `${Math.round(repTorsoMax)}°`,
          tone: torsoTone,
          penalty: torsoTone === 'error' ? 10 : torsoTone === 'warning' ? 3 : 0,
        })

        rules.push({
          id: 'depth_variant',
          label:
            variantId === 'B'
              ? t(locale, 'Depth: variant B', '幅度：变体 B')
              : t(locale, 'Depth: variant A', '幅度：变体 A'),
          value: `${Math.round(Math.abs(bottomArmDeg))}° ${t(locale, 'below – OK', '以下 - 正确')}`,
          tone: 'variant',
          penalty: 0,
        })
      } else {
        // 侧面规则评估
        const forearmAbs = Math.abs(bottom.sideForearmForwardDeg)
        const forearmTone: SeverityTone =
          forearmAbs > 15 ? 'error' : forearmAbs > 10 ? 'warning' : 'good'
        rules.push({
          id: 'side_forearm',
          label: t(locale, 'Forearm vertical at bottom', '底部前臂垂直'),
          value: `${Math.round(forearmAbs)}° · ${Math.round(bottom.sideForearmOffsetCm)} cm`,
          tone: forearmTone,
          penalty: forearmTone === 'error' ? 10 : forearmTone === 'warning' ? 4 : 0,
        })

        const topLumbarSample = frames[cycle.topFrame].lumbarContour
        const topTorsoPx = distancePx(top.sShoulder, top.sHip, width, height)
        const lumbarEval = topLumbarSample
          ? evaluateLumbarArchDelta({
              currentArchNorm: topLumbarSample.archDepthNorm,
              baselineArchNorm: lumbarBaseline,
              torsoLengthPx: topTorsoPx,
              videoWidth: width,
              pxPerCm: calibration.pxPerCm,
            })
          : { deltaPct: 0, deltaMm: 0, tone: 'good' as SeverityTone }
        rules.push({
          id: 'lumbar_arch',
          label: t(locale, 'Lumbar neutral (no arch)', '腰椎中立无反弓'),
          value: `${lumbarEval.deltaPct >= 0 ? '+' : ''}${lumbarEval.deltaPct.toFixed(1)}% · ${Math.round(lumbarEval.deltaMm)} mm`,
          tone: lumbarEval.tone,
          penalty: lumbarEval.tone === 'error' ? 16 : lumbarEval.tone === 'warning' ? 6 : 0,
          cue:
            lumbarEval.tone === 'good'
              ? undefined
              : t(
                  locale,
                  'Brace ribs down and squeeze glutes to prevent lower-back arching overhead.',
                  '推起时收紧肋骨与臀部，防止腰椎过度反弓。',
                ),
        })

        const topArmVertTone: SeverityTone =
          top.sideArmFromVerticalDeg > 12 ? 'error' : top.sideArmFromVerticalDeg > 7 ? 'warning' : 'good'
        rules.push({
          id: 'top_arm_vertical',
          label: t(locale, 'Arm vertical at top', '顶部大臂垂直'),
          value: `${Math.round(top.sideArmFromVerticalDeg)}°`,
          tone: topArmVertTone,
          penalty: topArmVertTone === 'error' ? 10 : topArmVertTone === 'warning' ? 3 : 0,
        })

        const minKnee = Math.min(
          ...perFrameRaw.slice(cycle.startFrame, cycle.endFrame + 1).map((f) => f.sideKneeDeg),
        )
        const kneeTone: SeverityTone = minKnee < 160 ? 'error' : minKnee < 168 ? 'warning' : 'good'
        rules.push({
          id: 'knees_strict',
          label: t(locale, 'Knees straight (strict)', '双膝稳定（严格推举）'),
          value: `${Math.round(minKnee)}°`,
          tone: kneeTone,
          penalty: kneeTone === 'error' ? 10 : kneeTone === 'warning' ? 3 : 0,
        })

        rules.push({
          id: 'depth_variant',
          label:
            variantId === 'B'
              ? t(locale, 'Depth: variant B', '幅度：变体 B')
              : t(locale, 'Depth: variant A', '幅度：变体 A'),
          value: `${Math.round(Math.abs(bottomArmDeg))}° ${t(locale, 'below – OK', '以下 - 正确')}`,
          tone: 'variant',
          penalty: 0,
        })

        const torsoCueTone: SeverityTone =
          Math.abs(top.sideTorsoLeanBackDeg) > 9 ? 'error' : Math.abs(top.sideTorsoLeanBackDeg) > 4.5 ? 'warning' : 'good'
        rules.push({
          id: 'torso_lean',
          label: t(locale, 'Cue: load over midfoot', '提示：重心落于足中'),
          value: `${t(locale, 'torso', '躯干')} ${Math.round(Math.abs(top.sideTorsoLeanBackDeg))}°`,
          tone: torsoCueTone,
          penalty: torsoCueTone === 'error' ? 8 : 0,
        })
      }

      // 下放节奏提示（仅提示不重扣分，贴合原视频规则体系）
      const tempoTone: SeverityTone = eccentricSec < 1.35 ? 'warning' : 'good'
      rules.push({
        id: 'eccentric_tempo',
        label: t(locale, 'Cue: lower ~2 s', '提示：控制下放 ~2 s'),
        value: `${eccentricSec.toFixed(1)} s`,
        tone: tempoTone,
        penalty: 0,
        cue:
          tempoTone === 'warning'
            ? t(locale, 'Slow the lowering phase to ~2 seconds for better control.', '下放偏快，建议控制在约 2 秒。')
            : undefined,
      })

      const totalPenalty = rules.reduce((sum, r) => sum + r.penalty, 0)
      const score = clamp(Math.round(100 - totalPenalty), 40, 100)
      const primaryCue =
        rules.find((r) => r.tone === 'error' && r.cue)?.cue ??
        rules.find((r) => r.tone === 'warning' && r.cue)?.cue ??
        null

      return {
        repNumber,
        startFrame: cycle.startFrame,
        endFrame: cycle.endFrame,
        bottomFrame: cycle.bottomFrame,
        topFrame: cycle.topFrame,
        concentricSec,
        topHoldSec,
        eccentricSec,
        score,
        avgConcentricVelocityMs,
        peakConcentricVelocityMs,
        avgPowerWatts,
        velocityDropPct: 0,
        variantId,
        variantLabel,
        rules,
        primaryCue,
      }
    })

    const fastestRepVel = rawRepVelocities.length > 0 ? Math.max(...rawRepVelocities) : 0
    const reps: RepSummary[] = repSummariesDraft.map((rep) => ({
      ...rep,
      velocityDropPct:
        fastestRepVel > 0.05
          ? clamp(((fastestRepVel - rep.avgConcentricVelocityMs) / fastestRepVel) * 100, 0, 100)
          : 0,
    }))

    // 统一整组衰减口径：取末次相对最快次的衰减（并与明细表同源计算），避免 KPI 与明细表冲突
    const setVelocityLossPct =
      reps.length >= 2 && fastestRepVel > 0.05
        ? Math.max(reps[reps.length - 1].velocityDropPct, 0)
        : 0
    const avgConcentricVelocityMs = reps.length > 0 ? mean(reps.map((r) => r.avgConcentricVelocityMs)) : 0
    const avgPowerWatts = reps.length > 0 ? mean(reps.map((r) => r.avgPowerWatts)) : 0
    const avgEccentricSeconds = reps.length > 0 ? mean(reps.map((r) => r.eccentricSec)) : 0
    const hasValidReps = reps.length > 0
    const overallScore: number | null = hasValidReps ? Math.round(mean(reps.map((r) => r.score))) : null

    // 组级主变体
    const variantBCount = reps.filter((r) => r.variantId === 'B').length
    const dominantVariant: 'A' | 'B' = variantBCount >= Math.ceil(reps.length / 2) && reps.length > 0 ? 'B' : 'A'
    const bottomArmAngles = reps.map((r) => {
      const f = perFrameRaw[r.bottomFrame]
      return view === 'front' ? (f.rightArmElevDeg + f.leftArmElevDeg) / 2 : f.sideArmElevDeg
    })
    const medianBottomArmDeg = Math.round(Math.abs(median(bottomArmAngles.length > 0 ? bottomArmAngles : [-20])))

    const detectedVariantLabel =
      dominantVariant === 'B'
        ? t(locale, 'Detected: VARIANT B (valid)', '已识别：变体 B（正确）')
        : t(locale, 'Detected: VARIANT A (valid)', '已识别：变体 A（正确）')
    const detectedVariantNote =
      dominantVariant === 'B'
        ? t(
            locale,
            `full ROM (elbows below shoulders), ~${medianBottomArmDeg}° below shoulder line`,
            `全程幅度（肘低于肩），约低于肩线 ${medianBottomArmDeg}°`,
          )
        : t(
            locale,
            `elbows near shoulder line, ~${medianBottomArmDeg}° below shoulder line`,
            `肘齐肩线幅度，约低于肩线 ${medianBottomArmDeg}°`,
          )

    // 预计算每一帧完整 HUD 与叠加层数据
    const sideTrailHistory: Array<{ offsetCm: number; heightCm: number }> = []
    const barTrailPoints: Point2D[] = []

    const analyzedFrames: AnalyzedFrame[] = frames.map((frame, i) => {
      const f = perFrameRaw[i]
      const vel = velocitiesMs[i] ?? 0
      const activeRep = reps.find((r) => i >= r.startFrame && i <= r.endFrame) ?? null

      const repVariant: 'A' | 'B' = (activeRep?.variantId as 'A' | 'B') ?? dominantVariant
      const progress01 = clamp((f.avgWristAboveCm - minHeightCm) / heightSpanCm, 0, 1)

      let phase: RepPhase
      if (progress01 >= 0.85) phase = 'top'
      else if (progress01 <= 0.22) phase = 'bottom'
      else if (vel > 0.06) phase = 'concentric'
      else if (vel < -0.06) phase = 'eccentric'
      else phase = progress01 > 0.5 ? 'top' : 'bottom'

      const velocityDirection: 'up' | 'down' | 'hold' =
        vel > 0.05 ? 'up' : vel < -0.05 ? 'down' : 'hold'

      const ghost = buildOhpGhost({
        lm: f.lm,
        view,
        progress01,
        variantId: repVariant,
        width,
        height,
        label:
          repVariant === 'B'
            ? t(locale, 'Ghost = ideal template (variant B)', '幽灵 = 你的标准模板（变体 B）')
            : t(locale, 'Ghost = ideal template (variant A)', '幽灵 = 你的标准模板（变体 A）'),
      })

      const overlaySegments: OverlaySegment[] = []
      const overlayJoints: Array<{ point: Point2D; tone: SeverityTone }> = []
      const overlayCallouts: OverlayCallout[] = []
      let lumbarPolyline: Point2D[] = []
      let lumbarTone: SeverityTone = 'good'
      let footTargetBar: AnalyzedFrame['footTargetBar']
      let gauges: VerticalGaugeSpec[]
      let trajectoryPlot: TrajectoryPlotSpec
      let liveMetrics: MetricRow[]
      let physicalMetrics: MetricRow[]

      const repAvgVel = activeRep?.avgConcentricVelocityMs ?? avgConcentricVelocityMs
      const repAvgPower = activeRep?.avgPowerWatts ?? avgPowerWatts
      const repVelDrop = activeRep?.velocityDropPct ?? 0

      if (view === 'front') {
        barTrailPoints.push(f.rw)
        if (barTrailPoints.length > 28) barTrailPoints.shift()

        const rForearmTone: SeverityTone =
          Math.abs(f.rightForearmOutDeg) > 18 ? 'error' : Math.abs(f.rightForearmOutDeg) > 11 ? 'warning' : 'good'
        const lForearmTone: SeverityTone =
          Math.abs(f.leftForearmOutDeg) > 18 ? 'error' : Math.abs(f.leftForearmOutDeg) > 11 ? 'warning' : 'good'
        const torsoTone: SeverityTone = f.torsoLateralDeg > 7 ? 'error' : f.torsoLateralDeg > 4 ? 'warning' : 'good'
        const tiltTone: SeverityTone = f.dumbbellTiltDeg > 10 ? 'error' : f.dumbbellTiltDeg > 6 ? 'warning' : 'good'

        // 青色肩上垂直目标虚线 & 白色前臂垂直参考虚线
        overlaySegments.push(
          { from: { x: f.rs.x, y: 0.06 }, to: f.rs, tone: 'target', dashed: true, width: 1.5 },
          { from: { x: f.ls.x, y: 0.06 }, to: f.ls, tone: 'target', dashed: true, width: 1.5 },
          { from: { x: f.re.x, y: f.rw.y - 0.03 }, to: f.re, tone: 'guide', dashed: true, width: 1.5 },
          { from: { x: f.le.x, y: f.lw.y - 0.03 }, to: f.le, tone: 'guide', dashed: true, width: 1.5 },
          { from: { x: f.rs.x - 0.12, y: f.shoulderMid.y }, to: { x: f.ls.x + 0.12, y: f.shoulderMid.y }, tone: 'guide', dashed: true, width: 1.2 },
        )

        // 彩色骨架线段
        overlaySegments.push(
          { from: f.rs, to: f.ls, tone: 'good', width: 3 },
          { from: f.shoulderMid, to: f.hipMid, tone: torsoTone, width: 3 },
          { from: f.rs, to: f.re, tone: 'variant', width: 3.5 },
          { from: f.ls, to: f.le, tone: 'variant', width: 3.5 },
          { from: f.re, to: f.rw, tone: rForearmTone, width: 3.5 },
          { from: f.le, to: f.lw, tone: lForearmTone, width: 3.5 },
          { from: f.rh, to: f.lh, tone: 'guide', width: 2 },
          { from: f.rh, to: f.rk, tone: 'guide', width: 2 },
          { from: f.rk, to: f.ra, tone: 'guide', width: 2 },
          { from: f.lh, to: f.lk, tone: 'guide', width: 2 },
          { from: f.lk, to: f.la, tone: 'guide', width: 2 },
        )

        overlayJoints.push(
          { point: f.rs, tone: 'good' },
          { point: f.ls, tone: 'good' },
          { point: f.re, tone: rForearmTone },
          { point: f.le, tone: lForearmTone },
          { point: f.rw, tone: rForearmTone },
          { point: f.lw, tone: lForearmTone },
          { point: f.rk, tone: 'neutral' },
          { point: f.lk, tone: 'neutral' },
        )

        // 画布浮签（完全对齐原视频布局）
        overlayCallouts.push(
          {
            id: 'tilt',
            anchor: { x: f.shoulderMid.x, y: f.shoulderMid.y - 0.08 },
            offset: { x: 0, y: 0 },
            text: t(
              locale,
              `Dumbbells: tilt ${Math.round(f.dumbbellTiltDeg)}°`,
              `哑铃倾斜 ${Math.round(f.dumbbellTiltDeg)}°`,
            ),
            tone: tiltTone,
          },
          {
            id: 'forearm_r',
            anchor: f.rw,
            offset: { x: -0.02, y: 0.04 },
            text: t(
              locale,
              `Forearm ${Math.round(Math.abs(f.rightForearmOutDeg))}° out · ${Math.round(f.rightForearmOffsetCm)} cm`,
              `前臂外偏 ${Math.round(Math.abs(f.rightForearmOutDeg))}° · ${Math.round(f.rightForearmOffsetCm)} cm`,
            ),
            tone: rForearmTone,
          },
          {
            id: 'forearm_l',
            anchor: f.lw,
            offset: { x: 0.02, y: 0.04 },
            text: t(
              locale,
              `Forearm ${Math.round(Math.abs(f.leftForearmOutDeg))}° out · ${Math.round(f.leftForearmOffsetCm)} cm`,
              `前臂外偏 ${Math.round(Math.abs(f.leftForearmOutDeg))}° · ${Math.round(f.leftForearmOffsetCm)} cm`,
            ),
            tone: lForearmTone,
          },
          {
            id: 'elbow_r',
            anchor: f.re,
            offset: { x: -0.05, y: 0.03 },
            text: `${t(locale, 'Elbow R', '肘 R')} ${Math.round(f.rightElbowDeg)}°`,
            tone: 'neutral',
            emphasize: true,
          },
          {
            id: 'elbow_l',
            anchor: f.le,
            offset: { x: 0.05, y: 0.03 },
            text: `${t(locale, 'Elbow L', '肘 L')} ${Math.round(f.leftElbowDeg)}°`,
            tone: 'neutral',
            emphasize: true,
          },
          {
            id: 'torso',
            anchor: f.hipMid,
            offset: { x: 0, y: -0.04 },
            text: t(
              locale,
              `Torso ${Math.round(f.torsoLateralDeg)}° off vertical`,
              `躯干偏离垂线 ${Math.round(f.torsoLateralDeg)}°`,
            ),
            tone: torsoTone,
          },
        )

        const ghostArmDeg = lerp(repVariant === 'B' ? -34 : -12, 82, progress01)
        const armZones: VerticalGaugeSpec['zones'] = [
          { from: -55, to: -42, tone: 'warning', label: t(locale, 'very low', '过低注意') },
          { from: -42, to: -20, tone: 'variant', label: t(locale, 'B: below shoulder', 'B: 低于肩线') },
          { from: -20, to: 10, tone: 'variant', label: t(locale, 'A: ~shoulder line', 'A: 约齐肩线') },
          { from: 10, to: 65, tone: 'neutral' },
          { from: 65, to: 90, tone: 'good', label: t(locale, 'top: vertical', '顶部垂直') },
        ]
        const repRightRange = activeRep
          ? perFrameRaw
              .slice(activeRep.startFrame, activeRep.endFrame + 1)
              .map((p) => p.rightArmElevDeg)
          : [f.rightArmElevDeg]
        const repLeftRange = activeRep
          ? perFrameRaw
              .slice(activeRep.startFrame, activeRep.endFrame + 1)
              .map((p) => p.leftArmElevDeg)
          : [f.leftArmElevDeg]
        gauges = [
          {
            id: 'rom_r',
            title: 'R',
            unit: '°',
            min: -55,
            max: 90,
            userValue: f.rightArmElevDeg,
            ghostValue: ghostArmDeg,
            repMinValue: Math.min(...repRightRange),
            repMaxValue: Math.max(...repRightRange),
            valueLabel: `${Math.round(f.rightArmElevDeg)}°`,
            zones: armZones,
          },
          {
            id: 'rom_l',
            title: 'L',
            unit: '°',
            min: -55,
            max: 90,
            userValue: f.leftArmElevDeg,
            ghostValue: ghostArmDeg,
            repMinValue: Math.min(...repLeftRange),
            repMaxValue: Math.max(...repLeftRange),
            valueLabel: `${Math.round(f.leftArmElevDeg)}°`,
            zones: armZones,
          },
        ]

        const ghostHeightCm = lerp(repVariant === 'B' ? 5 : 14, 48, progress01)
        trajectoryPlot = {
          kind: 'height-band',
          title: t(locale, 'DUMBBELL HEIGHT (above shoulder line)', '哑铃高度（相对肩线）'),
          currentRightCm: f.rightWristAboveCm,
          currentLeftCm: f.leftWristAboveCm,
          ghostCm: ghostHeightCm,
          targetBandCm: [40, 50],
          referenceLines: [
            { label: t(locale, 'ears', '耳线'), valueCm: 20 },
            { label: t(locale, 'shoulders', '肩线'), valueCm: 0 },
          ],
        }

        liveMetrics = [
          {
            id: 'elbows',
            label: t(locale, 'Elbow R / L (lockout top)', '肘角度 R / L（顶部锁定）'),
            value: `${Math.round(f.rightElbowDeg)}° / ${Math.round(f.leftElbowDeg)}°`,
            tone: 'neutral',
          },
          {
            id: 'arm_horiz',
            label: t(locale, 'Upper arm vs horizontal R / L', '大臂相对水平 R / L'),
            value: `${Math.round(f.rightArmElevDeg)}° / ${Math.round(f.leftArmElevDeg)}°`,
            tone: 'variant',
          },
          {
            id: 'forearm_vert',
            label: t(locale, 'Forearm off vertical R / L', '前臂偏离垂线 R / L'),
            value: `${f.rightForearmOutDeg >= 0 ? '+' : ''}${Math.round(f.rightForearmOutDeg)}° / ${f.leftForearmOutDeg >= 0 ? '+' : ''}${Math.round(f.leftForearmOutDeg)}°`,
            tone: rForearmTone === 'error' || lForearmTone === 'error' ? 'error' : rForearmTone === 'warning' || lForearmTone === 'warning' ? 'warning' : 'good',
          },
          {
            id: 'tilt',
            label: t(locale, 'Dumbbell tilt', '哑铃倾斜'),
            value: `${Math.round(f.dumbbellTiltDeg)}°`,
            tone: tiltTone,
          },
          {
            id: 'torso',
            label: t(locale, 'Torso lateral lean', '躯干侧倾'),
            value: `${Math.round(f.torsoLateralDeg)}°`,
            tone: torsoTone,
          },
          {
            id: 'shoulder_line',
            label: t(locale, 'Shoulder line', '肩线水平'),
            value: `${Math.round(f.shoulderTiltDeg)}°`,
            tone: f.shoulderTiltDeg > 5 ? 'warning' : 'good',
          },
        ]

        physicalMetrics = [
          {
            id: 'vel_now',
            label: t(locale, 'Dumbbell velocity (now)', '哑铃实时速度'),
            value: `${velocityDirection === 'up' ? '↑' : velocityDirection === 'down' ? '↓' : '·'} ${Math.abs(vel).toFixed(2)} m/s`,
            tone: 'neutral',
          },
          {
            id: 'height_cm',
            label: t(locale, 'Dumbbells above shoulders', '哑铃高于肩线'),
            value: `${f.avgWristAboveCm >= 0 ? '+' : ''}${Math.round(f.avgWristAboveCm)} cm`,
            tone: 'neutral',
          },
          {
            id: 'offset_cm',
            label: t(locale, 'Dumbbell beside elbow R / L', '哑铃偏离肘部 R / L'),
            value: `${Math.round(f.rightForearmOffsetCm)} / ${Math.round(f.leftForearmOffsetCm)} cm`,
            tone: rForearmTone === 'error' || lForearmTone === 'error' ? 'error' : 'good',
          },
          {
            id: 'rep_power',
            label: t(
              locale,
              `Rep ${activeRep?.repNumber ?? 1}: avg speed · power`,
              `第 ${activeRep?.repNumber ?? 1} 次：均速 · 功率`,
            ),
            value: `${repAvgVel.toFixed(2)} m/s · ${Math.round(repAvgPower)} W`,
            tone: 'neutral',
          },
          {
            id: 'vel_drop',
            label: t(locale, 'Drop vs fastest rep', '较最快次速度衰减'),
            value: `${Math.round(repVelDrop)}% (${t(locale, 'set', '整组')} ${Math.round(setVelocityLossPct)}%)`,
            tone: setVelocityLossPct > 25 ? 'warning' : 'neutral',
          },
        ]
      } else {
        // 侧面视角渲染与遥测
        barTrailPoints.push(f.sWrist)
        if (barTrailPoints.length > 28) barTrailPoints.shift()

        sideTrailHistory.push({ offsetCm: f.sideBarVsMidfootCm, heightCm: f.avgWristAboveCm })
        if (sideTrailHistory.length > 36) sideTrailHistory.shift()

        const lumbarSample = frame.lumbarContour
        const torsoPx = distancePx(f.sShoulder, f.sHip, width, height)
        const lumbarEval = lumbarSample
          ? evaluateLumbarArchDelta({
              currentArchNorm: lumbarSample.archDepthNorm,
              baselineArchNorm: lumbarBaseline,
              torsoLengthPx: torsoPx,
              videoWidth: width,
              pxPerCm: calibration.pxPerCm,
            })
          : { deltaPct: 0, deltaMm: 0, tone: 'good' as SeverityTone }
        lumbarPolyline = lumbarSample?.points ?? []
        lumbarTone = lumbarEval.tone

        const forearmTone: SeverityTone =
          Math.abs(f.sideForearmForwardDeg) > 15 ? 'error' : Math.abs(f.sideForearmForwardDeg) > 10 ? 'warning' : 'good'
        const torsoTone: SeverityTone =
          Math.abs(f.sideTorsoLeanBackDeg) > 9 ? 'error' : Math.abs(f.sideTorsoLeanBackDeg) > 4.5 ? 'warning' : 'good'
        const kneeTone: SeverityTone = f.sideKneeDeg < 160 ? 'error' : f.sideKneeDeg < 168 ? 'warning' : 'good'

        overlaySegments.push(
          { from: { x: f.midfootX, y: 0.06 }, to: { x: f.midfootX, y: Math.max(f.sHeel.y, f.sToe.y) }, tone: 'guide', dashed: true, width: 1.5 },
          { from: f.sShoulder, to: f.sHip, tone: torsoTone, width: 3 },
          { from: f.sHip, to: f.sKnee, tone: kneeTone, width: 3 },
          { from: f.sKnee, to: f.sAnkle, tone: kneeTone, width: 3 },
          { from: f.sShoulder, to: f.sElbow, tone: 'variant', width: 3.5 },
          { from: f.sElbow, to: f.sWrist, tone: forearmTone, width: 3.5 },
        )

        overlayJoints.push(
          { point: f.sShoulder, tone: 'good' },
          { point: f.sElbow, tone: forearmTone },
          { point: f.sWrist, tone: forearmTone },
          { point: f.sHip, tone: torsoTone },
          { point: f.sKnee, tone: kneeTone },
          { point: f.sAnkle, tone: 'good' },
        )

        footTargetBar = {
          left: f.sToe,
          right: f.sHeel,
          midfoot: { x: f.midfootX, y: (f.sHeel.y + f.sToe.y) / 2 },
        }

        overlayCallouts.push(
          {
            id: 'side_forearm',
            anchor: f.sWrist,
            offset: { x: -0.14, y: 0.02 },
            text: t(
              locale,
              `Forearm ${Math.round(Math.abs(f.sideForearmForwardDeg))}° fwd · ${Math.round(f.sideForearmOffsetCm)} cm`,
              `前臂前倾 ${Math.round(Math.abs(f.sideForearmForwardDeg))}° · ${Math.round(f.sideForearmOffsetCm)} cm`,
            ),
            tone: forearmTone,
          },
          {
            id: 'side_arm',
            anchor: f.sElbow,
            offset: { x: -0.15, y: 0.02 },
            text:
              f.sideArmElevDeg >= 0
                ? t(
                    locale,
                    `Arm ${Math.round(f.sideArmElevDeg)}° above horiz.`,
                    `大臂高于水平 ${Math.round(f.sideArmElevDeg)}°`,
                  )
                : t(
                    locale,
                    `Arm ${Math.round(Math.abs(f.sideArmElevDeg))}° below horiz.`,
                    `大臂低于水平 ${Math.round(Math.abs(f.sideArmElevDeg))}°`,
                  ),
            tone: 'variant',
          },
          {
            id: 'side_torso',
            anchor: f.sHip,
            offset: { x: -0.14, y: -0.02 },
            text: t(
              locale,
              `Torso ${Math.round(Math.abs(f.sideTorsoLeanBackDeg))}° back`,
              `躯干后仰 ${Math.round(Math.abs(f.sideTorsoLeanBackDeg))}°`,
            ),
            tone: torsoTone,
          },
          {
            id: 'side_lumbar',
            anchor: midpoint(f.sShoulder, f.sHip),
            offset: { x: 0.14, y: 0.02 },
            text:
              lumbarEval.tone === 'good'
                ? t(locale, 'Lumbar: arch same as start', '腰椎：弧度与起始一致')
                : t(
                    locale,
                    `Lumbar: +${Math.round(lumbarEval.deltaMm)} mm arch`,
                    `腰椎反弓 +${Math.round(lumbarEval.deltaMm)} mm`,
                  ),
            tone: lumbarEval.tone,
          },
          {
            id: 'side_knee',
            anchor: f.sKnee,
            offset: { x: -0.1, y: 0 },
            text: `${t(locale, 'Knee', '膝盖')} ${Math.round(f.sideKneeDeg)}°`,
            tone: kneeTone,
          },
        )

        const ghostArmDeg = lerp(repVariant === 'B' ? -34 : -14, 82, progress01)
        const repSideRange = activeRep
          ? perFrameRaw
              .slice(activeRep.startFrame, activeRep.endFrame + 1)
              .map((p) => p.sideArmElevDeg)
          : [f.sideArmElevDeg]
        gauges = [
          {
            id: 'side_rom',
            title: t(locale, 'ARM RANGE', '大臂幅度'),
            unit: '°',
            min: -55,
            max: 90,
            userValue: f.sideArmElevDeg,
            ghostValue: ghostArmDeg,
            repMinValue: Math.min(...repSideRange),
            repMaxValue: Math.max(...repSideRange),
            valueLabel: `${Math.round(f.sideArmElevDeg)}°`,
            zones: [
              { from: -55, to: -42, tone: 'warning' },
              { from: -42, to: -20, tone: 'variant', label: 'B' },
              { from: -20, to: 10, tone: 'variant', label: 'A' },
              { from: 10, to: 65, tone: 'neutral' },
              { from: 65, to: 90, tone: 'good', label: t(locale, 'top', '顶部') },
            ],
          },
          {
            id: 'side_lumbar',
            title: t(locale, 'LUMBAR vs START', '腰椎 vs 起始'),
            unit: '%',
            min: -4,
            max: 8,
            userValue: clamp(lumbarEval.deltaPct, -4, 8),
            baselineValue: 0,
            baselineLabel: t(locale, 'start', '起始'),
            valueLabel: `${lumbarEval.deltaPct >= 0 ? '+' : ''}${lumbarEval.deltaPct.toFixed(1)}%`,
            zones: [
              { from: -4, to: 2.2, tone: 'good', label: t(locale, 'unchanged', '无变化') },
              { from: 2.2, to: 4.5, tone: 'warning', label: t(locale, 'caution', '警戒') },
              { from: 4.5, to: 8, tone: 'error', label: t(locale, 'more arch', '过度反弓') },
            ],
          },
        ]

        trajectoryPlot = {
          kind: 'side-path',
          title: t(locale, 'SIDE BAR PATH', '侧面哑铃轨迹'),
          subtitle: t(locale, '← front · back →', '← 前 · 后 →'),
          trailPoints: [...sideTrailHistory],
          ghostTrailPoints: [
            { offsetCm: -2, heightCm: 8 },
            { offsetCm: 0, heightCm: 46 },
          ],
          currentOffsetCm: f.sideBarVsMidfootCm,
          currentHeightCm: f.avgWristAboveCm,
          footBandCm: [-6, 6],
        }

        liveMetrics = [
          {
            id: 's_forearm',
            label: t(locale, 'Forearm off vertical (bottom)', '前臂偏离垂线（底部）'),
            value: `${f.sideForearmForwardDeg >= 0 ? '+' : ''}${Math.round(f.sideForearmForwardDeg)}°`,
            tone: forearmTone,
          },
          {
            id: 's_arm_top',
            label: t(locale, 'Upper arm off vertical (top)', '大臂偏离垂线（顶部）'),
            value: `${Math.round(f.sideArmFromVerticalDeg)}°`,
            tone: f.sideArmFromVerticalDeg > 10 ? 'warning' : 'neutral',
          },
          {
            id: 's_lumbar',
            label: t(locale, 'Lumbar vs start', '腰椎弧度 vs 起始'),
            value: `${lumbarEval.deltaPct >= 0 ? '+' : ''}${lumbarEval.deltaPct.toFixed(1)}% · ${Math.round(lumbarEval.deltaMm)} mm`,
            tone: lumbarEval.tone,
          },
          {
            id: 's_torso',
            label: t(locale, 'Torso lean back', '躯干后仰'),
            value: `${Math.round(Math.abs(f.sideTorsoLeanBackDeg))}°`,
            tone: torsoTone,
          },
          {
            id: 's_knee',
            label: t(locale, 'Knees', '膝盖角度'),
            value: `${Math.round(f.sideKneeDeg)}°`,
            tone: kneeTone,
          },
        ]

        physicalMetrics = [
          {
            id: 's_vel',
            label: t(locale, 'Dumbbell velocity (now)', '哑铃实时速度'),
            value: `${velocityDirection === 'up' ? '↑' : velocityDirection === 'down' ? '↓' : '·'} ${Math.abs(vel).toFixed(2)} m/s`,
            tone: 'neutral',
          },
          {
            id: 's_h',
            label: t(locale, 'Dumbbell above shoulder', '哑铃高于肩部'),
            value: `${f.avgWristAboveCm >= 0 ? '+' : ''}${Math.round(f.avgWristAboveCm)} cm`,
            tone: 'neutral',
          },
          {
            id: 's_midfoot',
            label: t(locale, 'Dumbbell vs midfoot', '哑铃相对足中'),
            value: `${Math.round(Math.abs(f.sideBarVsMidfootCm))} cm ${f.sideBarVsMidfootCm >= 0 ? t(locale, 'back', '偏后') : t(locale, 'fwd', '偏前')}`,
            tone: 'neutral',
          },
          {
            id: 's_power',
            label: t(
              locale,
              `Rep ${activeRep?.repNumber ?? 1}: avg speed · power`,
              `第 ${activeRep?.repNumber ?? 1} 次：均速 · 功率`,
            ),
            value: `${repAvgVel.toFixed(2)} m/s · ${Math.round(repAvgPower)} W`,
            tone: 'neutral',
          },
          {
            id: 's_drop',
            label: t(locale, 'Drop vs fastest rep', '较最快次速度衰减'),
            value: `${Math.round(repVelDrop)}% (${t(locale, 'set', '整组')} ${Math.round(setVelocityLossPct)}%)`,
            tone: setVelocityLossPct > 25 ? 'warning' : 'neutral',
          },
        ]
      }

      const bottomBanners: AnalyzedFrame['bottomBanners'] = [
        {
          tone: 'variant',
          prefix: t(locale, 'VARIANT', '变体'),
          text:
            repVariant === 'B'
              ? t(
                  locale,
                  'Variant B – full ROM (elbows below shoulders) – valid technique',
                  '变体 B — 全程幅度（肘低于肩）— 正确技术',
                )
              : t(
                  locale,
                  'Variant A – elbows near shoulder line – valid technique',
                  '变体 A — 肘齐肩线幅度 — 正确技术',
                ),
        },
      ]
      if (activeRep?.primaryCue) {
        bottomBanners.push({
          tone: activeRep.rules.some((r) => r.tone === 'error') ? 'error' : 'warning',
          prefix: t(locale, 'TO IMPROVE', '待改进'),
          text: activeRep.primaryCue,
        })
      }

      return {
        frameIndex: frame.frameIndex,
        timeSec: frame.timeSec,
        repNumber: activeRep?.repNumber ?? null,
        phase,
        phaseLabel: phaseText(phase, locale),
        repScore: activeRep?.score ?? overallScore,
        tempoSummary: activeRep
          ? t(
              locale,
              `press ${activeRep.concentricSec.toFixed(1)} s · top ${activeRep.topHoldSec.toFixed(1)} s · lower ${activeRep.eccentricSec.toFixed(1)} s`,
              `推起 ${activeRep.concentricSec.toFixed(1)} s · 顶部 ${activeRep.topHoldSec.toFixed(1)} s · 下放 ${activeRep.eccentricSec.toFixed(1)} s`,
            )
          : `${profile.heightCm} cm · ${profile.weightKg} kg · ${loadDisplay}`,
        variantId: repVariant,
        variantBadge:
          repVariant === 'B'
            ? t(locale, 'VARIANT B: full ROM – valid', '变体 B：全程幅度 — 正确')
            : t(locale, 'VARIANT A: elbows ~shoulder line – valid', '变体 A：肘齐肩线 — 正确'),
        variantCaption: detectedVariantNote,
        velocityMs: vel,
        velocityDirection,
        overlaySegments,
        overlayJoints,
        overlayCallouts,
        lumbarPolyline,
        lumbarTone,
        footTargetBar,
        barTrail: [...barTrailPoints],
        ghost,
        gauges,
        trajectoryPlot,
        liveMetrics,
        physicalMetrics,
        repBreakdown: activeRep?.rules ?? [],
        bottomBanners,
      }
    })

    // 提取本视角的汇总摘要指标供双视角对比表使用
    const viewMetrics: Record<string, string> =
      view === 'front'
        ? {
            depth: `${medianBottomArmDeg}° ${t(locale, 'below shoulder', '低于肩线')} (${dominantVariant})`,
            forearm: `${Math.round(median(reps.map((r) => Math.max(Math.abs(perFrameRaw[r.bottomFrame].rightForearmOutDeg), Math.abs(perFrameRaw[r.bottomFrame].leftForearmOutDeg)))))}° ${t(locale, 'outward', '外偏')}`,
            lockout: `R ${Math.round(median(reps.map((r) => perFrameRaw[r.topFrame].rightElbowDeg)))}° · L ${Math.round(median(reps.map((r) => perFrameRaw[r.topFrame].leftElbowDeg)))}°`,
            lumbar: t(locale, 'not visible from front', '正面不可见'),
            torso: `${t(locale, 'lateral', '侧倾')} ≤ ${Math.round(perFrameRaw.length > 0 ? Math.max(...perFrameRaw.map((p) => p.torsoLateralDeg)) : 0)}°`,
            knees: t(locale, 'hips stable', '髋部稳定'),
            lowering: `${avgEccentricSeconds.toFixed(1)} s`,
          }
        : {
            depth: `${medianBottomArmDeg}° ${t(locale, 'below shoulder', '低于肩线')} (${dominantVariant})`,
            forearm: `${Math.round(median(reps.map((r) => Math.abs(perFrameRaw[r.bottomFrame].sideForearmForwardDeg))))}° ${t(locale, 'forward', '前倾')}`,
            lockout: t(locale, 'evaluated from front', '由正面评估'),
            lumbar: (() => {
              const deltas = reps.map((r) => {
                const s = frames[r.topFrame].lumbarContour
                if (!s) return 0
                return evaluateLumbarArchDelta({
                  currentArchNorm: s.archDepthNorm,
                  baselineArchNorm: lumbarBaseline,
                  torsoLengthPx: distancePx(perFrameRaw[r.topFrame].sShoulder, perFrameRaw[r.topFrame].sHip, width, height),
                  videoWidth: width,
                  pxPerCm: calibration.pxPerCm,
                }).deltaPct
              })
              const med = median(deltas)
              return `${med >= 0 ? '+' : ''}${med.toFixed(1)}% ${t(locale, 'vs start', '相对起始')}`
            })(),
            torso: `${t(locale, 'back lean', '后仰')} ${Math.round(median(reps.map((r) => Math.abs(perFrameRaw[r.topFrame].sideTorsoLeanBackDeg))))}°`,
            knees: `${Math.round(median(reps.map((r) => perFrameRaw[r.topFrame].sideKneeDeg)))}°`,
            lowering: `${avgEccentricSeconds.toFixed(1)} s`,
          }

    return {
      view,
      exerciseId: this.id,
      exerciseTitle: this.name[locale],
      exerciseSubtitle:
        view === 'front'
          ? t(locale, 'Front view · shoulders & elbow symmetry', '正面视角 · 肩肘对称与前臂垂线')
          : t(locale, 'Side view · lumbar, torso, bar path & forearm', '侧面视角 · 腰椎、躯干、轨迹与前臂'),
      muscleGroups: this.muscleGroups[locale],
      gaugeCardTitle:
        view === 'front'
          ? t(locale, 'RANGE OF MOTION — upper arm vs horizontal', '动作幅度 — 大臂相对水平面')
          : t(locale, 'ARM RANGE & LUMBAR vs START', '大臂幅度 & 腰椎弧度 vs 起始'),
      legendNote:
        view === 'front'
          ? t(locale, 'L / R = left / right hand · trail = dumbbell path', 'L / R = 左右手 · 轨迹 = 哑铃路径')
          : t(locale, 'line on back = lumbar mask contour · trail = dumbbell path', '背部绿线 = 掩码腰椎轮廓 · 轨迹 = 哑铃路径'),
      liveTelemetryHint:
        view === 'front'
          ? t(locale, 'forearm: + outward', '前臂：+ 表示外撇')
          : t(locale, 'forearm: + forward', '前臂：+ 表示前倾'),
      supportsLumbarMask: view === 'side',
      sourceLabel,
      width,
      height,
      fps,
      durationSec,
      calibration,
      hasValidReps,
      overallScore,
      detectedVariantId: dominantVariant,
      detectedVariantLabel,
      detectedVariantNote,
      avgConcentricVelocityMs,
      velocityLossPct: setVelocityLossPct,
      avgPowerWatts,
      avgEccentricSeconds,
      reps,
      frames: analyzedFrames,
      rawFrames: [...frames],
      viewMetrics,
    }
  },

  fuseViews({ views, profile, locale }): FusedReport {
    const front = views.front
    const side = views.side
    const available = [front, side].filter((v): v is ViewAnalysisResult => Boolean(v))

    const hasValidReps = available.some((v) => v.hasValidReps)
    const frontScore = front?.overallScore ?? null
    const sideScore = side?.overallScore ?? null
    const overallScore: number | null =
      frontScore !== null && sideScore !== null
        ? Math.round((frontScore + sideScore) / 2)
        : (frontScore ?? sideScore)

    const totalRepsLabel =
      front && side
        ? `${front.reps.length} + ${side.reps.length}`
        : `${available[0]?.reps.length ?? 0}`
    const totalRepsCount = (front?.reps.length ?? 0) + (side?.reps.length ?? 0)

    const detectedVariantsShort =
      front && side
        ? `${front.detectedVariantId} & ${side.detectedVariantId}`
        : (available[0]?.detectedVariantId ?? 'A')

    const severityRank: Record<SeverityTone, number> = {
      error: 4,
      warning: 3,
      variant: 2,
      good: 1,
      neutral: 0,
    }

    // 按整组各次的最严重结果汇总每条规则，确保顶部错误/临界计数、改进表、对比表与总结完全一致
    const worstRuleByKey = new Map<string, RuleEvaluation>()
    const strengths: ReportChecklistRow[] = []
    const improvements: ReportChecklistRow[] = []

    for (const v of available) {
      const grouped = new Map<string, RuleEvaluation>()
      for (const rep of v.reps) {
        for (const rule of rep.rules) {
          const prev = grouped.get(rule.id)
          if (!prev || severityRank[rule.tone] > severityRank[prev.tone] || rule.penalty > prev.penalty) {
            grouped.set(rule.id, rule)
          }
        }
      }
      const viewTag = v.view === 'front' ? t(locale, 'front', '正面') : t(locale, 'side', '侧面')
      for (const rule of grouped.values()) {
        worstRuleByKey.set(`${v.view}:${rule.id}`, rule)
        const row: ReportChecklistRow = {
          element: `${rule.label} (${viewTag})`,
          result: rule.value,
          standard:
            rule.tone === 'variant'
              ? t(locale, 'Variant A or B – both valid', '变体 A 或 B 均正确')
              : rule.tone === 'good'
                ? t(locale, 'Within optimal biomechanical range', '符合标准生物力学区间')
                : (rule.cue ?? t(locale, 'Refine alignment & tempo', '优化排列与节奏')),
          tone: rule.tone,
        }
        if (rule.tone === 'good' || rule.tone === 'variant') {
          strengths.push(row)
        } else {
          improvements.push(row)
        }
      }
    }

    improvements.sort((a, b) => severityRank[b.tone] - severityRank[a.tone])
    const errorCount = improvements.filter((r) => r.tone === 'error').length
    const warningCount = improvements.filter((r) => r.tone === 'warning').length

    const avgVel = available.length > 0 ? mean(available.map((v) => v.avgConcentricVelocityMs)) : 0
    const lossValues = available.map((v) => Math.round(v.velocityLossPct))
    const velocityLossLabel =
      lossValues.length === 2
        ? `${Math.min(...lossValues)}–${Math.max(...lossValues)}%`
        : `${lossValues[0] ?? 0}%`

    const worstOf = (...keys: string[]): RuleEvaluation | undefined => {
      let best: RuleEvaluation | undefined
      for (const key of keys) {
        const rule = worstRuleByKey.get(key)
        if (!rule) continue
        if (!best || severityRank[rule.tone] > severityRank[best.tone]) best = rule
      }
      return best
    }

    const forearmRule = worstOf('front:front_forearm', 'side:side_forearm')
    const lockoutRule = worstOf('front:top_lockout', 'side:top_arm_vertical')
    const lumbarRule = worstOf('side:lumbar_arch')
    const torsoRule = worstOf('side:torso_lean', 'front:torso_stable')
    const kneeRule = worstOf('side:knees_strict')
    const tempoRule = worstOf('front:eccentric_tempo', 'side:eccentric_tempo')

    const viewComparisonRows: ViewComparisonRow[] = [
      {
        parameter: t(locale, 'Bottom depth / variant', '底部幅度 / 变体'),
        frontValue: front?.viewMetrics.depth ?? '—',
        sideValue: side?.viewMetrics.depth ?? '—',
        conclusion: t(locale, 'Both depth variants are valid', 'A/B 两种深度变体均正确'),
        tone: 'variant',
      },
      {
        parameter: t(locale, 'Forearm verticality (bottom)', '底部前臂垂直度'),
        frontValue: front?.viewMetrics.forearm ?? '—',
        sideValue: side?.viewMetrics.forearm ?? '—',
        conclusion:
          forearmRule && (forearmRule.tone === 'error' || forearmRule.tone === 'warning')
            ? t(locale, 'Stack dumbbells directly over elbows', '需修正：哑铃对齐肘正上方')
            : t(locale, 'Forearms stacked cleanly', '前臂垂直堆叠良好'),
        tone: forearmRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Elbow lockout (top)', '顶部肘部锁定'),
        frontValue: front?.viewMetrics.lockout ?? '—',
        sideValue: side?.viewMetrics.lockout ?? '—',
        conclusion:
          !lockoutRule
            ? t(locale, 'Upload front view to verify symmetry', '上传正面视角可核验左右对称')
            : lockoutRule.tone === 'good'
              ? t(locale, 'Symmetrical overhead lockout achieved', '顶部双臂充分伸直锁定')
              : t(locale, 'Finish both arms evenly overhead', '需改进：顶部双肘同步伸直锁定'),
        tone: lockoutRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Lumbar arch (back mask)', '腰椎弧度（背部掩码）'),
        frontValue: front?.viewMetrics.lumbar ?? '—',
        sideValue: side?.viewMetrics.lumbar ?? '—',
        conclusion:
          !lumbarRule
            ? t(locale, 'Upload side view for back-mask check', '上传侧面视角可量化腰椎弧度')
            : lumbarRule.tone === 'good'
              ? t(locale, 'Neutral spine without hyperextension', '腰椎保持中立，无额外反弓')
              : t(locale, 'Excess lumbar arch detected — brace core', '检出腰椎反弓，需收紧肋骨与臀部'),
        tone: lumbarRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Torso stability', '躯干稳定性'),
        frontValue: front?.viewMetrics.torso ?? '—',
        sideValue: side?.viewMetrics.torso ?? '—',
        conclusion:
          !torsoRule || torsoRule.tone === 'good'
            ? t(locale, 'Stable upright trunk alignment', '躯干保持直立稳定')
            : t(locale, 'Noticeable trunk lean — brace core & midfoot', '躯干存在明显倾角，需稳固核心'),
        tone: torsoRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Lower body / knees', '下肢与膝盖'),
        frontValue: front?.viewMetrics.knees ?? '—',
        sideValue: side?.viewMetrics.knees ?? '—',
        conclusion:
          !kneeRule || kneeRule.tone === 'good'
            ? t(locale, 'Strict press without leg drive', '严格站姿推举，无下肢借力')
            : t(locale, 'Knee bend detected (push-press drive)', '检出明显屈膝借力，建议锁紧膝髋'),
        tone: kneeRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Lowering tempo', '离心下放节奏'),
        frontValue: front?.viewMetrics.lowering ?? '—',
        sideValue: side?.viewMetrics.lowering ?? '—',
        conclusion:
          !tempoRule || tempoRule.tone === 'good'
            ? t(locale, 'Well-controlled lowering tempo', '离心下放节奏控制良好')
            : t(locale, 'Lowering slightly fast — aim for ~2.0 s', '下放偏快，建议控制至 ~2.0 s'),
        tone: tempoRule?.tone ?? 'neutral',
      },
    ]

    const dynamicCues = improvements
      .map((item) => item.standard)
      .filter((cue, idx, arr) => cue.length > 0 && arr.indexOf(cue) === idx)
      .slice(0, 3)

    const nextSessionCues =
      dynamicCues.length > 0
        ? dynamicCues
        : [
            t(
              locale,
              'Maintain your vertical forearm stack and steady ribs-down bracing as load increases.',
              '保持当前垂直前臂堆叠与肋骨下沉发力模式，可按计划小幅渐进加重。',
            ),
            t(
              locale,
              'Keep eccentric lowering smooth around ~2 seconds to preserve joint control.',
              '继续保持约 2 秒的平稳离心下放，维持动作可重复性。',
            ),
          ]

    const topIssueNames = improvements.slice(0, 2).map((item) => item.element)
    const verdict = !hasValidReps
      ? t(
          locale,
          'No complete overhead press repetitions were detected. Check that you selected the right exercise plugin, kept your full body in frame, and recorded at least one full press cycle.',
          '未检测到完整的过头推举动作周期。请确认已选对动作插件、视频保持全身完整入镜并包含至少 1 次完整推起与下放。',
        )
      : errorCount > 0
        ? locale === 'zh'
          ? `本次检测到 ${errorCount} 项需优先纠正的技术问题${warningCount > 0 ? `与 ${warningCount} 项临界提示` : ''}，重点集中在：${topIssueNames.join('、')}。建议先降低负重修正上述排列，再逐步加重。`
          : `Detected ${errorCount} form error(s)${warningCount > 0 ? ` and ${warningCount} cue(s)` : ''}, led by: ${topIssueNames.join(', ')}. Prioritize fixing these alignments before increasing load.`
        : warningCount > 0
          ? locale === 'zh'
            ? `核心动作框架稳定且无严重扣分错误，仅存在 ${warningCount} 项微调提示（${topIssueNames.join('、')}）。继续巩固核心支撑并优化细节即可进一步提分。`
            : `Solid pressing framework with zero major errors and ${warningCount} refinement cue(s) (${topIssueNames.join(', ')}). Clean up these details to reach peak consistency.`
          : locale === 'zh'
            ? `整组技术执行非常出色：前臂堆叠、躯干稳定与顶部锁定均落在理想区间，动作可重复性高。`
            : `Excellent overhead press execution across the set: forearm stacking, trunk stability, and lockout all stayed inside optimal biomechanical ranges.`

    const variantNarrative =
      front && side
        ? t(
            locale,
            `Front view detected Variant ${front.detectedVariantId} (${front.detectedVariantNote}), while side view detected Variant ${side.detectedVariantId} (${side.detectedVariantNote}). Both are valid coaching variants, so each set is matched to its own proportional Blue Ghost without unfair penalties.`,
            `正面组识别为变体 ${front.detectedVariantId}（${front.detectedVariantNote}），侧面组识别为变体 ${side.detectedVariantId}（${side.detectedVariantNote}）。两种幅度均属于正确技术变体，因此系统按组分别匹配对应的蓝色标准幽灵，不会误判扣分。`,
          )
        : t(
            locale,
            `Detected Variant ${detectedVariantsShort} (${available[0]?.detectedVariantNote ?? ''}) — matched automatically to your proportional Blue Ghost.`,
            `本组自动识别为变体 ${detectedVariantsShort}（${available[0]?.detectedVariantNote ?? ''}），已自动匹配你的等比例蓝色标准幽灵。`,
          )

    const scaleParts = available.map(
      (v) =>
        `${v.view === 'front' ? t(locale, 'front', '正面') : t(locale, 'side', '侧面')} ${v.calibration.pxPerCm.toFixed(2)} px/cm`,
    )
    const methodologyNote =
      locale === 'zh'
        ? `使用浏览器本地 MediaPipe Pose Landmarker 提取逐帧 33 关键点，并在侧面视角启用人体分割掩码计算真实背部腰椎弧度变化（mm）。物理刻度根据你的身高（${profile.heightCm} cm）自动标定（${scaleParts.join('，')}）；机械功率按外加负重（${profile.loadLabel ?? `${profile.loadKg} kg`}）叠加 de Leva (1996) 双上肢节段质量（对应 ${profile.weightKg} kg 体重）计算。规则分级：错误（扣分）、临界/提示（轻扣或不扣分）、合法变体（蓝色不扣分）。`
        : `Processed locally in-browser via MediaPipe Pose Landmarker (33 landmarks per frame) plus body segmentation masks on side view to measure real lumbar contour arch changes (mm). Scale was self-calibrated from your height (${profile.heightCm} cm: ${scaleParts.join(', ')}); power combines external load (${profile.loadLabel ?? `${profile.loadKg} kg`}) with de Leva (1996) upper-limb segment masses for ${profile.weightKg} kg body weight.`

    return {
      exerciseId: this.id,
      exerciseTitle: this.name[locale],
      muscleGroups: this.muscleGroups[locale],
      generatedAt: new Date().toISOString(),
      profile,
      views,
      hasValidReps,
      overallScore,
      frontScore,
      sideScore,
      totalRepsLabel,
      totalRepsCount,
      detectedVariantsShort,
      variantNarrative,
      verdict,
      methodologyNote,
      nextSessionCues,
      errorCount,
      warningCount,
      avgVelocityLabel: `≈ ${avgVel.toFixed(2)} m/s`,
      velocityLossLabel,
      viewComparisonRows,
      strengths,
      improvements,
    }
  },

  generateDemoFrames(view, _profile): RawPoseFrame[] {
    const width = 720
    const height = 1080
    const fps = 30
    const repCount = view === 'front' ? 5 : 4
    const repFrames = 78 // ~2.6s per rep
    const totalFrames = repCount * repFrames + 20
    const frames: RawPoseFrame[] = []

    const createBaseLandmarks = (): Landmark[] =>
      Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.96 }))

    for (let i = 0; i < totalFrames; i++) {
      const timeSec = i / fps
      const repIndex = Math.min(repCount - 1, Math.floor(Math.max(0, i - 10) / repFrames))
      const localF = clamp((i - 10 - repIndex * repFrames) / repFrames, 0, 1)

      // 模拟真实推举波形：向心 0.34、顶部停顿 0.28、较快离心 0.38（含逐次轻微疲劳变慢）
      const fatigueScale = 1 + repIndex * 0.045
      let lift01: number
      if (localF < 0.32 * fatigueScale) {
        const u = clamp(localF / (0.32 * fatigueScale), 0, 1)
        lift01 = 0.5 - 0.5 * Math.cos(u * Math.PI)
      } else if (localF < 0.6) {
        lift01 = 1
      } else {
        const u = clamp((localF - 0.6) / 0.36, 0, 1)
        lift01 = 0.5 + 0.5 * Math.cos(u * Math.PI)
      }

      const lm = createBaseLandmarks()

      if (view === 'front') {
        const cx = 0.5
        const sy = 0.37
        const hy = 0.56
        const ky = 0.72
        const ay = 0.88
        const sw = 0.11

        lm[POSE.NOSE] = { x: cx, y: 0.255, z: 0, visibility: 0.99 }
        lm[POSE.LEFT_EYE] = { x: cx + 0.02, y: 0.242, z: 0, visibility: 0.98 }
        lm[POSE.RIGHT_EYE] = { x: cx - 0.02, y: 0.242, z: 0, visibility: 0.98 }
        lm[POSE.LEFT_SHOULDER] = { x: cx + sw, y: sy, z: 0, visibility: 0.99 }
        lm[POSE.RIGHT_SHOULDER] = { x: cx - sw, y: sy, z: 0, visibility: 0.99 }
        lm[POSE.LEFT_HIP] = { x: cx + 0.075, y: hy, z: 0, visibility: 0.99 }
        lm[POSE.RIGHT_HIP] = { x: cx - 0.075, y: hy, z: 0, visibility: 0.99 }
        lm[POSE.LEFT_KNEE] = { x: cx + 0.072, y: ky, z: 0, visibility: 0.98 }
        lm[POSE.RIGHT_KNEE] = { x: cx - 0.072, y: ky, z: 0, visibility: 0.98 }
        lm[POSE.LEFT_ANKLE] = { x: cx + 0.07, y: ay, z: 0, visibility: 0.98 }
        lm[POSE.RIGHT_ANKLE] = { x: cx - 0.07, y: ay, z: 0, visibility: 0.98 }
        lm[POSE.LEFT_HEEL] = { x: cx + 0.07, y: ay + 0.02, z: 0, visibility: 0.95 }
        lm[POSE.RIGHT_HEEL] = { x: cx - 0.07, y: ay + 0.02, z: 0, visibility: 0.95 }
        lm[POSE.LEFT_FOOT_INDEX] = { x: cx + 0.085, y: ay + 0.03, z: 0, visibility: 0.95 }
        lm[POSE.RIGHT_FOOT_INDEX] = { x: cx - 0.085, y: ay + 0.03, z: 0, visibility: 0.95 }

        // 变体 B：底部大臂低于水平 ~34°；且带一点真实动作特征（底部右前臂微外偏 ~21°，顶部左肘锁定略欠 ~164°）
        const rArmDeg = lerp(-34, 83, lift01)
        const lArmDeg = lerp(-30, 77, lift01)
        const upperArmPx = 128
        const forearmPx = 118

        const rRad = (rArmDeg * Math.PI) / 180
        const lRad = (lArmDeg * Math.PI) / 180
        const re: Point2D = {
          x: lm[POSE.RIGHT_SHOULDER].x - (Math.cos(rRad) * upperArmPx) / width,
          y: sy - (Math.sin(rRad) * upperArmPx) / height,
        }
        const le: Point2D = {
          x: lm[POSE.LEFT_SHOULDER].x + (Math.cos(lRad) * upperArmPx) / width,
          y: sy - (Math.sin(lRad) * upperArmPx) / height,
        }

        // 底部前臂外偏，推起后回正
        const rOutDeg = lerp(22, -2, lift01)
        const lOutDeg = lerp(13, 6, lift01)
        const rw: Point2D = {
          x: re.x - (Math.sin((rOutDeg * Math.PI) / 180) * forearmPx) / width,
          y: re.y - (Math.cos((rOutDeg * Math.PI) / 180) * forearmPx) / height,
        }
        const lw: Point2D = {
          x: le.x + (Math.sin((lOutDeg * Math.PI) / 180) * forearmPx) / width,
          y: le.y - (Math.cos((lOutDeg * Math.PI) / 180) * forearmPx) / height + (1 - lift01) * 0.004,
        }

        lm[POSE.RIGHT_ELBOW] = { ...re, z: 0, visibility: 0.99 }
        lm[POSE.LEFT_ELBOW] = { ...le, z: 0, visibility: 0.99 }
        lm[POSE.RIGHT_WRIST] = { ...rw, z: 0, visibility: 0.99 }
        lm[POSE.LEFT_WRIST] = { ...lw, z: 0, visibility: 0.99 }

        frames.push({
          frameIndex: i,
          timeSec,
          width,
          height,
          landmarks: lm,
          lumbarContour: null,
        })
      } else {
        // 侧面示例（人物面朝左，背部在右侧，带真实腰椎掩码曲线）
        const midfootX = 0.49
        const leanX = lerp(0.014, 0.022, lift01)
        const sy = 0.36
        const hy = 0.56
        const ky = 0.725
        const ay = 0.885

        lm[POSE.NOSE] = { x: midfootX - 0.055 + leanX, y: 0.25, z: 0, visibility: 0.98 }
        lm[POSE.LEFT_EYE] = { x: midfootX - 0.042 + leanX, y: 0.238, z: 0, visibility: 0.98 }
        lm[POSE.RIGHT_EYE] = { x: midfootX - 0.042 + leanX, y: 0.238, z: 0, visibility: 0.7 }
        lm[POSE.LEFT_SHOULDER] = { x: midfootX + leanX, y: sy, z: 0, visibility: 0.99 }
        lm[POSE.RIGHT_SHOULDER] = { x: midfootX + leanX, y: sy, z: 0, visibility: 0.6 }
        lm[POSE.LEFT_HIP] = { x: midfootX - 0.005, y: hy, z: 0, visibility: 0.99 }
        lm[POSE.RIGHT_HIP] = { x: midfootX - 0.005, y: hy, z: 0, visibility: 0.6 }
        lm[POSE.LEFT_KNEE] = { x: midfootX - 0.012, y: ky, z: 0, visibility: 0.98 }
        lm[POSE.RIGHT_KNEE] = { x: midfootX - 0.012, y: ky, z: 0, visibility: 0.6 }
        lm[POSE.LEFT_ANKLE] = { x: midfootX, y: ay, z: 0, visibility: 0.98 }
        lm[POSE.RIGHT_ANKLE] = { x: midfootX, y: ay, z: 0, visibility: 0.6 }
        lm[POSE.LEFT_HEEL] = { x: midfootX + 0.035, y: ay + 0.022, z: 0, visibility: 0.96 }
        lm[POSE.LEFT_FOOT_INDEX] = { x: midfootX - 0.075, y: ay + 0.022, z: 0, visibility: 0.96 }
        lm[POSE.RIGHT_HEEL] = { x: midfootX + 0.035, y: ay + 0.022, z: 0, visibility: 0.6 }
        lm[POSE.RIGHT_FOOT_INDEX] = { x: midfootX - 0.075, y: ay + 0.022, z: 0, visibility: 0.6 }

        // 变体 A：侧面肘约在肩线附近（-19°），腰椎中立（几乎无反弓）
        const upperArmPx = 126
        const forearmPx = 116
        const elbowY = lerp(sy + 0.042, sy - upperArmPx / height, lift01)
        const elbowX = lerp(midfootX + 0.015, midfootX + leanX - 0.005, lift01)
        const fwdDeg = lerp(8, 2, lift01)
        const wristX = elbowX - (Math.sin((fwdDeg * Math.PI) / 180) * forearmPx) / width
        const wristY = elbowY - (Math.cos((fwdDeg * Math.PI) / 180) * forearmPx) / height

        lm[POSE.LEFT_ELBOW] = { x: elbowX, y: elbowY, z: 0, visibility: 0.99 }
        lm[POSE.LEFT_WRIST] = { x: wristX, y: wristY, z: 0, visibility: 0.99 }
        lm[POSE.RIGHT_ELBOW] = { x: elbowX, y: elbowY, z: 0, visibility: 0.6 }
        lm[POSE.RIGHT_WRIST] = { x: wristX, y: wristY, z: 0, visibility: 0.6 }

        // 构造真实背部轮廓曲线（腰部微内凹，推起几乎无变化 ~ -0.3%）
        const archDepth = 0.014 - lift01 * 0.0012
        const contourPoints: Point2D[] = Array.from({ length: 12 }, (_, idx) => {
          const u = idx / 11
          const y = lerp(sy + 0.025, hy + 0.015, u)
          const backBaseX = lerp(midfootX + leanX + 0.048, midfootX + 0.055, u)
          const curve = Math.sin(u * Math.PI) * archDepth
          return { x: backBaseX - curve, y }
        })

        frames.push({
          frameIndex: i,
          timeSec,
          width,
          height,
          landmarks: lm,
          lumbarContour: {
            points: contourPoints,
            archDepthNorm: archDepth,
            facingDir: -1,
          },
        })
      }
    }

    return frames
  },
}
