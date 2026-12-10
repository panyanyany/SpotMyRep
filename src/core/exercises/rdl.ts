// 动作插件 2：罗马尼亚硬拉（Romanian Deadlift / RDL）
// 验证插件架构的通用性：以侧面髋铰链视角为主，支持腘绳肌偏重（变体 A）与臀部偏重（变体 B）识别、腰椎掩码曲率与杠铃/哑铃路径评估。

import { evaluateLumbarArchDelta } from '../biomechanics/lumbar.ts'
import {
  clamp,
  computeConcentricPowerWatts,
  computeVerticalVelocityMs,
  deLevaUpperBodyMassKg,
  distancePx,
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
  type OverlayCallout,
  type OverlaySegment,
  type Point2D,
  type RawPoseFrame,
  type RepPhase,
  type RepSummary,
  type ReportChecklistRow,
  type RuleEvaluation,
  type SeverityTone,
  type ViewAnalysisResult,
  type ViewComparisonRow,
} from '../biomechanics/types.ts'
import type { ExercisePlugin } from './types.ts'

const t = (locale: LocaleCode, en: string, zh: string) => (locale === 'zh' ? zh : en)

interface RdlCycle {
  startFrame: number
  bottomFrame: number
  topFrame: number
  endFrame: number
}

/** 根据躯干前倾角（度）采用双阈值滞回状态机切分每次 RDL 髋铰链周期（直立 → 最低前倾 → 站直锁定），防底部停顿误切双峰。 */
function segmentRdlReps(torsoInclinationDeg: readonly number[]): RdlCycle[] {
  const n = torsoInclinationDeg.length
  if (n < 14) return []
  const smoothed = smoothSeries(torsoInclinationDeg, 3)
  const minDeg = Math.min(...smoothed)
  const maxDeg = Math.max(...smoothed)
  const range = maxDeg - minDeg
  if (range < 22) return []

  const bottomThreshold = minDeg + range * 0.62
  const uprightThreshold = minDeg + range * 0.35

  const bottoms: number[] = []
  let inHinge = false
  let hingeStart = 0
  let bestVal = -Infinity
  let bestIdx = 0

  for (let i = 0; i < n; i++) {
    const v = smoothed[i]
    if (!inHinge) {
      if (v >= bottomThreshold) {
        inHinge = true
        hingeStart = i
        bestVal = v
        bestIdx = i
      }
    } else {
      if (v > bestVal + 0.3) {
        bestVal = v
        bestIdx = i
      }
      if (v <= uprightThreshold || i === n - 1) {
        const plateau: number[] = []
        for (let j = hingeStart; j <= i; j++) {
          if (smoothed[j] >= bestVal - range * 0.05) plateau.push(j)
        }
        bottoms.push(plateau.length > 0 ? plateau[Math.floor(plateau.length / 2)] : bestIdx)
        inHinge = false
      }
    }
  }

  const findUpright = (from: number, to: number): number => {
    let bestUpright = clamp(from, 0, n - 1)
    let minVal = smoothed[bestUpright]
    for (let i = Math.max(0, from); i <= Math.min(n - 1, to); i++) {
      if (smoothed[i] < minVal) {
        minVal = smoothed[i]
        bestUpright = i
      }
    }
    return bestUpright
  }

  const cycles: RdlCycle[] = []
  for (let idx = 0; idx < bottoms.length; idx++) {
    const bottom = bottoms[idx]
    const prevBound = idx === 0 ? 0 : bottoms[idx - 1]
    const nextBound = idx === bottoms.length - 1 ? n - 1 : bottoms[idx + 1]
    const startFrame = findUpright(prevBound, bottom)
    const endFrame = findUpright(bottom, nextBound)
    const enterProm = smoothed[bottom] - smoothed[startFrame]
    const exitProm = smoothed[bottom] - smoothed[endFrame]
    // 要求同时具备完整的屈髋下放与伸髋站直幅度，排除末尾半程误切
    if (enterProm < range * 0.35 || exitProm < range * 0.35 || endFrame <= bottom) {
      continue
    }
    cycles.push({
      startFrame,
      bottomFrame: bottom,
      topFrame: endFrame,
      endFrame,
    })
  }
  return cycles
}

function buildRdlGhost(params: {
  lm: readonly Landmark[]
  view: CameraView
  hinge01: number
  variantId: 'A' | 'B'
  label: string
}): GhostFrame {
  const { lm, view, hinge01, variantId, label } = params
  const useLeft = (lm[POSE.LEFT_HIP]?.visibility ?? 0) >= (lm[POSE.RIGHT_HIP]?.visibility ?? 0)
  const shoulder = lm[useLeft ? POSE.LEFT_SHOULDER : POSE.RIGHT_SHOULDER]
  const hip = lm[useLeft ? POSE.LEFT_HIP : POSE.RIGHT_HIP]
  const knee = lm[useLeft ? POSE.LEFT_KNEE : POSE.RIGHT_KNEE]
  const ankle = lm[useLeft ? POSE.LEFT_ANKLE : POSE.RIGHT_ANKLE]
  const nose = lm[POSE.NOSE]

  if (view === 'front') {
    const cx = (lm[POSE.LEFT_HIP].x + lm[POSE.RIGHT_HIP].x) / 2
    const hipY = lerp(0.54, 0.57, hinge01)
    const shoulderY = lerp(0.34, 0.49, hinge01)
    const sw = Math.max(Math.abs(lm[POSE.LEFT_SHOULDER].x - lm[POSE.RIGHT_SHOULDER].x) / 2, 0.09)
    return {
      label,
      headCenter: { x: cx, y: shoulderY - 0.06 },
      headRadiusNorm: 0.036,
      joints: {
        [POSE.LEFT_SHOULDER]: { x: cx + sw, y: shoulderY },
        [POSE.RIGHT_SHOULDER]: { x: cx - sw, y: shoulderY },
        [POSE.LEFT_WRIST]: { x: cx + sw * 0.72, y: lerp(0.57, 0.75, hinge01) },
        [POSE.RIGHT_WRIST]: { x: cx - sw * 0.72, y: lerp(0.57, 0.75, hinge01) },
        [POSE.LEFT_HIP]: { x: cx + sw * 0.65, y: hipY },
        [POSE.RIGHT_HIP]: { x: cx - sw * 0.65, y: hipY },
        [POSE.LEFT_KNEE]: { x: cx + sw * 0.65, y: 0.73 },
        [POSE.RIGHT_KNEE]: { x: cx - sw * 0.65, y: 0.73 },
        [POSE.LEFT_ANKLE]: { x: cx + sw * 0.65, y: 0.89 },
        [POSE.RIGHT_ANKLE]: { x: cx - sw * 0.65, y: 0.89 },
      },
    }
  }

  const facingDir = nose.x < shoulder.x ? -1 : 1
  const midfootX = ankle.x + facingDir * 0.02
  const hipBack = lerp(0, 0.11, hinge01)
  const gAnkle: Point2D = { x: ankle.x, y: ankle.y }
  const kneeForward = variantId === 'B' ? lerp(0.01, 0.03, hinge01) : lerp(0.008, 0.014, hinge01)
  const gKnee: Point2D = { x: ankle.x + facingDir * kneeForward, y: knee.y }
  const gHip: Point2D = { x: ankle.x - facingDir * hipBack, y: lerp(hip.y, hip.y + 0.025, hinge01) }

  // 标准直背前倾至约 65°（变体 A）或 58°（变体 B）
  const targetInclination = variantId === 'A' ? 66 : 58
  const deg = lerp(6, targetInclination, hinge01)
  const rad = (deg * Math.PI) / 180
  const torsoLenY = 0.21
  const gShoulder: Point2D = {
    x: gHip.x + facingDir * Math.sin(rad) * torsoLenY * 1.45,
    y: gHip.y - Math.cos(rad) * torsoLenY,
  }
  const gWrist: Point2D = {
    x: midfootX,
    y: gShoulder.y + 0.23,
  }

  return {
    label,
    headCenter: {
      x: gShoulder.x + facingDir * Math.sin(rad) * 0.065,
      y: gShoulder.y - Math.cos(rad) * 0.055,
    },
    headRadiusNorm: 0.034,
    joints: {
      [POSE.LEFT_SHOULDER]: gShoulder,
      [POSE.LEFT_ELBOW]: midpoint(gShoulder, gWrist),
      [POSE.LEFT_WRIST]: gWrist,
      [POSE.LEFT_HIP]: gHip,
      [POSE.LEFT_KNEE]: gKnee,
      [POSE.LEFT_ANKLE]: gAnkle,
    },
  }
}

export const rdlPlugin: ExercisePlugin = {
  id: 'rdl',
  name: {
    en: 'Romanian Deadlift (RDL)',
    zh: '罗马尼亚硬拉（RDL）',
  },
  shortName: {
    en: 'RDL',
    zh: '罗马尼亚硬拉',
  },
  muscleGroups: {
    en: 'Hamstrings · Glutes · Spinal erectors · Lats & core',
    zh: '腘绳肌 · 臀大肌 · 竖脊肌 · 背阔肌与核心',
  },
  description: {
    en: 'Hip-hinge biomechanics analysis tracking torso hinge angle, knee stability, bar-to-midfoot path, lumbar mask neutrality, and concentric power.',
    zh: '髋铰链生物力学分析：量化躯干前倾深度、膝盖稳定度、杠铃/哑铃贴腿路径、背部腰椎掩码中立度与拉起功率。',
  },
  // 当前版本专注侧面髋铰链与背部掩码算法，不暴露无真实算法支撑的正面视角入口
  supportedViews: ['side'],
  defaultProfile: {
    heightCm: 165,
    weightKg: 62,
    loadKg: 40,
    loadLabel: '40 kg',
  },
  defaultLoadLabel: {
    en: '40 kg barbell',
    zh: '40 kg 杠铃',
  },

  analyzeView({ frames, view, profile, calibration, locale, sourceLabel }): ViewAnalysisResult {
    const width = frames[0]?.width ?? 720
    const height = frames[0]?.height ?? 1080
    const durationSec = frames.length > 1 ? frames[frames.length - 1].timeSec - frames[0].timeSec : 0
    const fps = durationSec > 0 ? (frames.length - 1) / durationSec : 30
    const movingMassKg = profile.loadKg + deLevaUpperBodyMassKg(profile.weightKg) * 0.5
    const loadDisplay = profile.loadLabel?.trim() || `${profile.loadKg} kg`

    const torsoInclinationSeries: number[] = []
    const wristHeightCmSeries: number[] = []
    const times: number[] = []
    const lumbarRaw: Array<number | null> = []

    const perFrameRaw = frames.map((frame) => {
      const lm = frame.landmarks
      const useLeft = (lm[POSE.LEFT_HIP]?.visibility ?? 0) >= (lm[POSE.RIGHT_HIP]?.visibility ?? 0)
      const shoulder = lm[useLeft ? POSE.LEFT_SHOULDER : POSE.RIGHT_SHOULDER]
      const elbow = lm[useLeft ? POSE.LEFT_ELBOW : POSE.RIGHT_ELBOW]
      const wrist = lm[useLeft ? POSE.LEFT_WRIST : POSE.RIGHT_WRIST]
      const hip = lm[useLeft ? POSE.LEFT_HIP : POSE.RIGHT_HIP]
      const knee = lm[useLeft ? POSE.LEFT_KNEE : POSE.RIGHT_KNEE]
      const ankle = lm[useLeft ? POSE.LEFT_ANKLE : POSE.RIGHT_ANKLE]
      const heel = lm[useLeft ? POSE.LEFT_HEEL : POSE.RIGHT_HEEL]
      const toe = lm[useLeft ? POSE.LEFT_FOOT_INDEX : POSE.RIGHT_FOOT_INDEX]
      const facingDir: -1 | 1 = lm[POSE.NOSE].x < shoulder.x ? -1 : 1

      const torsoInclinationDeg = Math.abs(signedAngleFromUpDeg(hip, shoulder, width, height))
      const hipAngleDeg = jointAngleDeg(shoulder, hip, knee, width, height)
      const kneeAngleDeg = jointAngleDeg(hip, knee, ankle, width, height)
      const wristHeightAboveFloorCm = (Math.max(heel.y, toe.y, ankle.y) - wrist.y) * calibration.cmPerNormY
      const midfootX = (heel.x + toe.x) / 2
      const barVsMidfootCm = (wrist.x - midfootX) * calibration.cmPerNormX * -facingDir

      torsoInclinationSeries.push(torsoInclinationDeg)
      wristHeightCmSeries.push(wristHeightAboveFloorCm)
      times.push(frame.timeSec)
      lumbarRaw.push(frame.lumbarContour?.archDepthNorm ?? null)

      return {
        lm,
        shoulder,
        elbow,
        wrist,
        hip,
        knee,
        ankle,
        heel,
        toe,
        facingDir,
        torsoInclinationDeg,
        hipAngleDeg,
        kneeAngleDeg,
        wristHeightAboveFloorCm,
        midfootX,
        barVsMidfootCm,
      }
    })

    const validLumbar = lumbarRaw.filter((v): v is number => v !== null)
    const lumbarBaseline =
      validLumbar.length > 0 ? median(validLumbar.slice(0, Math.max(3, Math.floor(validLumbar.length * 0.15)))) : 0
    const velocitiesMs = computeVerticalVelocityMs(wristHeightCmSeries, times)
    const cycles = segmentRdlReps(torsoInclinationSeries)

    const repDrafts = cycles.map((c, idx) => {
      const bottom = perFrameRaw[c.bottomFrame]
      const eccentricSec = Math.max(0.25, times[c.bottomFrame] - times[c.startFrame])
      const concentricSec = Math.max(0.25, times[c.endFrame] - times[c.bottomFrame])
      // 按底部附近前倾角停顿帧计算实际底部停顿时长
      const bottomBandDeg = bottom.torsoInclinationDeg - 4
      let bottomHoldFrames = 0
      for (let f = c.startFrame; f <= c.endFrame; f++) {
        if (torsoInclinationSeries[f] >= bottomBandDeg) bottomHoldFrames++
      }
      const topHoldSec = Number((bottomHoldFrames / Math.max(fps, 1)).toFixed(2))

      const concVels: number[] = []
      for (let f = c.bottomFrame; f <= c.endFrame; f++) {
        if (velocitiesMs[f] > 0.04) concVels.push(velocitiesMs[f])
      }
      const avgConcentricVelocityMs = concVels.length > 0 ? mean(concVels) : 0
      const peakConcentricVelocityMs = concVels.length > 0 ? Math.max(...concVels) : 0
      const avgPowerWatts = computeConcentricPowerWatts(movingMassKg, avgConcentricVelocityMs)

      // 变体识别：膝角 >= 158° 为腘绳肌偏重（变体 A），146–157° 为臀部偏重微屈膝（变体 B）
      const variantId: 'A' | 'B' = bottom.kneeAngleDeg >= 158 ? 'A' : 'B'
      const variantLabel =
        variantId === 'A'
          ? t(locale, 'Variant A (hamstring bias)', '变体 A（腘绳肌偏重）')
          : t(locale, 'Variant B (glute bias)', '变体 B（臀部偏重）')

      const hingeTone: SeverityTone =
        bottom.torsoInclinationDeg < 45 ? 'warning' : bottom.torsoInclinationDeg > 82 ? 'warning' : 'good'
      const kneeTone: SeverityTone = bottom.kneeAngleDeg < 138 ? 'error' : 'variant'
      const barDistAbs = Math.abs(bottom.barVsMidfootCm)
      const barTone: SeverityTone = barDistAbs > 9 ? 'error' : barDistAbs > 5.5 ? 'warning' : 'good'

      const bottomLumbar = frames[c.bottomFrame].lumbarContour
      const bottomTorsoPx = distancePx(bottom.shoulder, bottom.hip, width, height)
      const lumbarEval = bottomLumbar
        ? evaluateLumbarArchDelta({
            currentArchNorm: bottomLumbar.archDepthNorm,
            baselineArchNorm: lumbarBaseline,
            torsoLengthPx: bottomTorsoPx,
            videoWidth: width,
            pxPerCm: calibration.pxPerCm,
          })
        : { deltaPct: 0, deltaMm: 0, tone: 'good' as SeverityTone }

      const tempoTone: SeverityTone = eccentricSec < 1.6 ? 'warning' : 'good'

      const rules: RuleEvaluation[] = [
        {
          id: 'rdl_hinge',
          label: t(locale, 'Hip-hinge depth', '髋铰链前倾深度'),
          value: `${Math.round(bottom.torsoInclinationDeg)}°`,
          tone: hingeTone,
          penalty: hingeTone === 'warning' ? 5 : 0,
        },
        {
          id: 'rdl_lumbar',
          label: t(locale, 'Lumbar neutrality', '腰椎中立（无弯腰）'),
          value: `${lumbarEval.deltaPct >= 0 ? '+' : ''}${lumbarEval.deltaPct.toFixed(1)}% · ${Math.round(lumbarEval.deltaMm)} mm`,
          tone: lumbarEval.tone,
          penalty: lumbarEval.tone === 'error' ? 16 : lumbarEval.tone === 'warning' ? 6 : 0,
          cue:
            lumbarEval.tone === 'good'
              ? undefined
              : t(locale, 'Lock lats and keep spine rigid through the bottom hinge.', '下放至最低点时夹紧背阔肌，保持脊柱刚性中立。'),
        },
        {
          id: 'rdl_bar_path',
          label: t(locale, 'Bar close to midfoot', '负重贴近足中垂线'),
          value: `${Math.round(barDistAbs)} cm`,
          tone: barTone,
          penalty: barTone === 'error' ? 12 : barTone === 'warning' ? 5 : 0,
          cue:
            barTone === 'good'
              ? undefined
              : t(locale, 'Keep the load brushing close to your thighs/shins over midfoot.', '保持杠铃/哑铃紧贴大腿与胫骨沿足中垂线下放。'),
        },
        {
          id: 'rdl_knee',
          label:
            variantId === 'A'
              ? t(locale, 'Knee angle: variant A', '膝角：变体 A')
              : t(locale, 'Knee angle: variant B', '膝角：变体 B'),
          value: `${Math.round(bottom.kneeAngleDeg)}°`,
          tone: kneeTone,
          penalty: kneeTone === 'error' ? 12 : 0,
        },
        {
          id: 'rdl_tempo',
          label: t(locale, 'Cue: eccentric ~2.5 s', '提示：慢速下放 ~2.5 s'),
          value: `${eccentricSec.toFixed(1)} s`,
          tone: tempoTone,
          penalty: 0,
          cue:
            tempoTone === 'warning'
              ? t(locale, 'Slow the eccentric hinge to ~2–3 seconds to load hamstrings cleanly.', '建议离心下放放慢至 2–3 秒以充分拉长腘绳肌。')
              : undefined,
        },
      ]

      const score = clamp(100 - rules.reduce((s, r) => s + r.penalty, 0), 40, 100)
      return {
        repNumber: idx + 1,
        startFrame: c.startFrame,
        endFrame: c.endFrame,
        bottomFrame: c.bottomFrame,
        topFrame: c.topFrame,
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
        primaryCue:
          rules.find((r) => r.tone === 'error' && r.cue)?.cue ??
          rules.find((r) => r.tone === 'warning' && r.cue)?.cue ??
          null,
      }
    })

    const fastest = repDrafts.length > 0 ? Math.max(...repDrafts.map((r) => r.avgConcentricVelocityMs)) : 0
    const reps: RepSummary[] = repDrafts.map((r) => ({
      ...r,
      velocityDropPct:
        fastest > 0.05 ? clamp(((fastest - r.avgConcentricVelocityMs) / fastest) * 100, 0, 100) : 0,
    }))
    const setLoss =
      reps.length >= 2 && fastest > 0.05
        ? Math.max(reps[reps.length - 1].velocityDropPct, 0)
        : 0
    const hasValidReps = reps.length > 0
    const overallScore: number | null = hasValidReps ? Math.round(mean(reps.map((r) => r.score))) : null
    const dominantVariant: 'A' | 'B' =
      reps.filter((r) => r.variantId === 'B').length > reps.length / 2 ? 'B' : 'A'

    const detectedVariantLabel =
      dominantVariant === 'A'
        ? t(locale, 'Detected: VARIANT A (valid)', '已识别：变体 A（正确）')
        : t(locale, 'Detected: VARIANT B (valid)', '已识别：变体 B（正确）')
    const detectedVariantNote =
      dominantVariant === 'A'
        ? t(locale, 'hamstring-bias stiff-knee hinge (≥158°)', '腘绳肌偏重微直膝铰链（膝角 ≥158°）')
        : t(locale, 'glute-bias soft-knee hinge (146–157°)', '臀部偏重微屈膝铰链（膝角 146–157°）')

    const maxTilt = Math.max(...torsoInclinationSeries, 65)
    const trailHistory: Array<{ offsetCm: number; heightCm: number }> = []
    const barTrailPoints: Point2D[] = []

    const analyzedFrames: AnalyzedFrame[] = frames.map((frame, i) => {
      const f = perFrameRaw[i]
      const vel = velocitiesMs[i] ?? 0
      const activeRep = reps.find((r) => i >= r.startFrame && i <= r.endFrame) ?? null
      const repVariant: 'A' | 'B' = (activeRep?.variantId as 'A' | 'B') ?? dominantVariant
      const hinge01 = clamp((f.torsoInclinationDeg - 6) / Math.max(maxTilt - 6, 35), 0, 1)

      let phase: RepPhase
      if (hinge01 >= 0.82) phase = 'bottom'
      else if (hinge01 <= 0.16) phase = 'top'
      else if (vel > 0.05) phase = 'concentric'
      else phase = 'eccentric'

      barTrailPoints.push(f.wrist)
      if (barTrailPoints.length > 28) barTrailPoints.shift()
      trailHistory.push({ offsetCm: f.barVsMidfootCm, heightCm: f.wristHeightAboveFloorCm })
      if (trailHistory.length > 36) trailHistory.shift()

      const frameTorsoPx = distancePx(f.shoulder, f.hip, width, height)
      const lumbarEval = frame.lumbarContour
        ? evaluateLumbarArchDelta({
            currentArchNorm: frame.lumbarContour.archDepthNorm,
            baselineArchNorm: lumbarBaseline,
            torsoLengthPx: frameTorsoPx,
            videoWidth: width,
            pxPerCm: calibration.pxPerCm,
          })
        : { deltaPct: 0, deltaMm: 0, tone: 'good' as SeverityTone }

      const barTone: SeverityTone =
        Math.abs(f.barVsMidfootCm) > 9 ? 'error' : Math.abs(f.barVsMidfootCm) > 5.5 ? 'warning' : 'good'
      const kneeTone: SeverityTone = f.kneeAngleDeg < 138 ? 'error' : 'variant'

      const overlaySegments: OverlaySegment[] = [
        { from: { x: f.midfootX, y: 0.15 }, to: { x: f.midfootX, y: Math.max(f.heel.y, f.toe.y) }, tone: 'guide', dashed: true, width: 1.5 },
        { from: f.shoulder, to: f.hip, tone: lumbarEval.tone, width: 3.5 },
        { from: f.hip, to: f.knee, tone: kneeTone, width: 3 },
        { from: f.knee, to: f.ankle, tone: 'good', width: 3 },
        { from: f.shoulder, to: f.wrist, tone: barTone, width: 3 },
      ]

      const overlayCallouts: OverlayCallout[] = [
        {
          id: 'rdl_torso',
          anchor: midpoint(f.shoulder, f.hip),
          offset: { x: 0.14, y: -0.04 },
          text: `${t(locale, 'Hinge', '躯干前倾')} ${Math.round(f.torsoInclinationDeg)}°`,
          tone: 'good',
          emphasize: true,
        },
        {
          id: 'rdl_bar',
          anchor: f.wrist,
          offset: { x: -0.14, y: 0.02 },
          text: `${t(locale, 'Bar vs midfoot', '负重偏离足中')} ${Math.round(Math.abs(f.barVsMidfootCm))} cm`,
          tone: barTone,
        },
        {
          id: 'rdl_knee',
          anchor: f.knee,
          offset: { x: -0.11, y: 0 },
          text: `${t(locale, 'Knee', '膝盖')} ${Math.round(f.kneeAngleDeg)}°`,
          tone: kneeTone,
        },
      ]

      const ghost = buildRdlGhost({
        lm: f.lm,
        view,
        hinge01,
        variantId: repVariant,
        label: t(locale, `Ghost = ideal RDL (variant ${repVariant})`, `幽灵 = RDL 标准模板（变体 ${repVariant}）`),
      })

      const bottomBanners: AnalyzedFrame['bottomBanners'] = [
        {
          tone: 'variant',
          prefix: t(locale, 'VARIANT', '变体'),
          text:
            repVariant === 'A'
              ? t(locale, 'Variant A – hamstring-bias RDL – valid technique', '变体 A — 腘绳肌偏重 RDL — 正确技术')
              : t(locale, 'Variant B – glute-bias RDL – valid technique', '变体 B — 臀部偏重 RDL — 正确技术'),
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
        phaseLabel:
          phase === 'bottom'
            ? t(locale, 'HINGE BOTTOM', '铰链最低点')
            : phase === 'concentric'
              ? t(locale, 'LOCKOUT UP', '伸髋拉起')
              : phase === 'eccentric'
                ? t(locale, 'HINGE DOWN', '离心下放')
                : t(locale, 'TOP LOCKOUT', '直立锁定'),
        repScore: activeRep?.score ?? overallScore,
        tempoSummary: activeRep
          ? t(
              locale,
              `hinge ${activeRep.eccentricSec.toFixed(1)} s · pull ${activeRep.concentricSec.toFixed(1)} s`,
              `下放 ${activeRep.eccentricSec.toFixed(1)} s · 拉起 ${activeRep.concentricSec.toFixed(1)} s`,
            )
          : `${profile.heightCm} cm · ${profile.weightKg} kg · ${loadDisplay}`,
        variantId: repVariant,
        variantBadge:
          repVariant === 'A'
            ? t(locale, 'VARIANT A: hamstring hinge – valid', '变体 A：腘绳肌髋铰链 — 正确')
            : t(locale, 'VARIANT B: glute hinge – valid', '变体 B：臀部微屈膝铰链 — 正确'),
        variantCaption: detectedVariantNote,
        velocityMs: vel,
        velocityDirection: vel > 0.05 ? 'up' : vel < -0.05 ? 'down' : 'hold',
        overlaySegments,
        overlayJoints: [
          { point: f.shoulder, tone: 'good' },
          { point: f.hip, tone: 'good' },
          { point: f.knee, tone: kneeTone },
          { point: f.ankle, tone: 'good' },
          { point: f.wrist, tone: barTone },
        ],
        overlayCallouts,
        lumbarPolyline: frame.lumbarContour?.points ?? [],
        lumbarTone: lumbarEval.tone,
        footTargetBar: {
          left: f.toe,
          right: f.heel,
          midfoot: { x: f.midfootX, y: (f.heel.y + f.toe.y) / 2 },
        },
        barTrail: [...barTrailPoints],
        ghost,
        gauges: [
          {
            id: 'rdl_hinge_gauge',
            title: t(locale, 'HIP HINGE', '髋铰链前倾'),
            unit: '°',
            min: 0,
            max: 90,
            userValue: f.torsoInclinationDeg,
            ghostValue: lerp(6, repVariant === 'A' ? 66 : 58, hinge01),
            repMinValue: activeRep
              ? Math.min(
                  ...perFrameRaw
                    .slice(activeRep.startFrame, activeRep.endFrame + 1)
                    .map((p) => p.torsoInclinationDeg),
                )
              : f.torsoInclinationDeg,
            repMaxValue: activeRep
              ? Math.max(
                  ...perFrameRaw
                    .slice(activeRep.startFrame, activeRep.endFrame + 1)
                    .map((p) => p.torsoInclinationDeg),
                )
              : f.torsoInclinationDeg,
            valueLabel: `${Math.round(f.torsoInclinationDeg)}°`,
            zones: [
              { from: 0, to: 15, tone: 'good', label: t(locale, 'top', '直立') },
              { from: 15, to: 45, tone: 'neutral' },
              { from: 45, to: 78, tone: 'variant', label: t(locale, 'target', '目标区') },
              { from: 78, to: 90, tone: 'warning' },
            ],
          },
          {
            id: 'rdl_lumbar_gauge',
            title: t(locale, 'LUMBAR vs START', '腰椎 vs 起始'),
            unit: '%',
            min: -4,
            max: 8,
            userValue: clamp(lumbarEval.deltaPct, -4, 8),
            baselineValue: 0,
            baselineLabel: t(locale, 'start', '起始'),
            valueLabel: `${lumbarEval.deltaPct >= 0 ? '+' : ''}${lumbarEval.deltaPct.toFixed(1)}%`,
            zones: [
              { from: -4, to: 2.2, tone: 'good', label: t(locale, 'neutral', '中立') },
              { from: 2.2, to: 4.5, tone: 'warning' },
              { from: 4.5, to: 8, tone: 'error', label: t(locale, 'rounding', '弯腰风险') },
            ],
          },
        ],
        trajectoryPlot: {
          kind: 'side-path',
          title: t(locale, 'BAR PATH vs MIDFOOT', '杠铃/哑铃路径 vs 足中'),
          subtitle: t(locale, '← front · back →', '← 前 · 后 →'),
          trailPoints: [...trailHistory],
          ghostTrailPoints: [
            { offsetCm: 0, heightCm: 34 },
            { offsetCm: 0, heightCm: 76 },
          ],
          currentOffsetCm: f.barVsMidfootCm,
          currentHeightCm: f.wristHeightAboveFloorCm,
          footBandCm: [-5, 5],
        },
        liveMetrics: [
          {
            id: 'hinge_deg',
            label: t(locale, 'Torso inclination', '躯干前倾角'),
            value: `${Math.round(f.torsoInclinationDeg)}°`,
            tone: 'variant',
          },
          {
            id: 'hip_deg',
            label: t(locale, 'Hip angle', '髋关节角度'),
            value: `${Math.round(f.hipAngleDeg)}°`,
            tone: 'neutral',
          },
          {
            id: 'knee_deg',
            label: t(locale, 'Knee angle', '膝关节角度'),
            value: `${Math.round(f.kneeAngleDeg)}°`,
            tone: kneeTone,
          },
          {
            id: 'lumbar_val',
            label: t(locale, 'Lumbar vs start', '腰椎弧度 vs 起始'),
            value: `${lumbarEval.deltaPct >= 0 ? '+' : ''}${lumbarEval.deltaPct.toFixed(1)}% · ${Math.round(lumbarEval.deltaMm)} mm`,
            tone: lumbarEval.tone,
          },
        ],
        physicalMetrics: [
          {
            id: 'vel',
            label: t(locale, 'Bar velocity (now)', '负重实时速度'),
            value: `${vel > 0.05 ? '↑' : vel < -0.05 ? '↓' : '·'} ${Math.abs(vel).toFixed(2)} m/s`,
            tone: 'neutral',
          },
          {
            id: 'bar_h',
            label: t(locale, 'Bar height above floor', '负重离地高度'),
            value: `${Math.round(f.wristHeightAboveFloorCm)} cm`,
            tone: 'neutral',
          },
          {
            id: 'bar_midfoot',
            label: t(locale, 'Bar vs midfoot', '负重相对足中'),
            value: `${Math.round(Math.abs(f.barVsMidfootCm))} cm`,
            tone: barTone,
          },
          {
            id: 'power',
            label: t(
              locale,
              `Rep ${activeRep?.repNumber ?? 1}: avg speed · power`,
              `第 ${activeRep?.repNumber ?? 1} 次：均速 · 功率`,
            ),
            value: `${(activeRep?.avgConcentricVelocityMs ?? 0).toFixed(2)} m/s · ${Math.round(activeRep?.avgPowerWatts ?? 0)} W`,
            tone: 'neutral',
          },
          {
            id: 'drop',
            label: t(locale, 'Drop vs fastest rep', '较最快次速度衰减'),
            value: `${Math.round(activeRep?.velocityDropPct ?? 0)}% (${t(locale, 'set', '整组')} ${Math.round(setLoss)}%)`,
            tone: setLoss > 22 ? 'warning' : 'neutral',
          },
        ],
        repBreakdown: activeRep?.rules ?? [],
        bottomBanners,
      }
    })

    return {
      view,
      exerciseId: this.id,
      exerciseTitle: this.name[locale],
      exerciseSubtitle:
        view === 'side'
          ? t(locale, 'Side view · hip hinge, lumbar contour & bar path', '侧面视角 · 髋铰链、腰椎轮廓与路径')
          : t(locale, 'Front view · symmetry & knee tracking', '正面视角 · 膝髋对称与平衡'),
      muscleGroups: this.muscleGroups[locale],
      gaugeCardTitle:
        view === 'side'
          ? t(locale, 'HIP HINGE & LUMBAR vs START', '髋铰链前倾 & 腰椎弧度 vs 起始')
          : t(locale, 'HIP HINGE & SYMMETRY', '髋铰链幅度与对称性'),
      legendNote:
        view === 'side'
          ? t(locale, 'line on back = lumbar mask contour · trail = bar path', '背部绿线 = 掩码腰椎轮廓 · 轨迹 = 杠铃/负重路径')
          : t(locale, 'L / R = left / right side · trail = load path', 'L / R = 左右侧 · 轨迹 = 负重路径'),
      liveTelemetryHint: t(locale, 'hinge: + forward lean', '前倾：+ 向前俯身'),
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
      avgConcentricVelocityMs: reps.length > 0 ? mean(reps.map((r) => r.avgConcentricVelocityMs)) : 0,
      velocityLossPct: setLoss,
      avgPowerWatts: reps.length > 0 ? mean(reps.map((r) => r.avgPowerWatts)) : 0,
      avgEccentricSeconds: reps.length > 0 ? mean(reps.map((r) => r.eccentricSec)) : 0,
      reps,
      frames: analyzedFrames,
      rawFrames: [...frames],
      viewMetrics: {
        hinge: `${Math.round(median(reps.map((r) => perFrameRaw[r.bottomFrame].torsoInclinationDeg)))}°`,
        knee: `${Math.round(median(reps.map((r) => perFrameRaw[r.bottomFrame].kneeAngleDeg)))}° (${dominantVariant})`,
        bar: `${Math.round(median(reps.map((r) => Math.abs(perFrameRaw[r.bottomFrame].barVsMidfootCm))))} cm`,
        tempo: `${(reps.length > 0 ? mean(reps.map((r) => r.eccentricSec)) : 0).toFixed(1)} s`,
      },
    }
  },

  fuseViews({ views, profile, locale }): FusedReport {
    const front = views.front
    const side = views.side
    const available = [side, front].filter((v): v is ViewAnalysisResult => Boolean(v))
    const primary = side ?? front
    const hasValidReps = available.some((v) => v.hasValidReps)
    const frontScore = front?.overallScore ?? null
    const sideScore = side?.overallScore ?? null
    const overallScore: number | null =
      frontScore !== null && sideScore !== null
        ? Math.round((frontScore + sideScore) / 2)
        : (frontScore ?? sideScore)
    const severityRank: Record<SeverityTone, number> = {
      error: 4,
      warning: 3,
      variant: 2,
      good: 1,
      neutral: 0,
    }
    const worstRuleById = new Map<string, RuleEvaluation>()
    const strengths: ReportChecklistRow[] = []
    const improvements: ReportChecklistRow[] = []

    // 按整组各次的最严重规则汇总，保证 KPI 计数、改进表、对比表与总结一致
    for (const v of available) {
      const grouped = new Map<string, RuleEvaluation>()
      for (const rep of v.reps) {
        for (const r of rep.rules) {
          const prev = grouped.get(r.id)
          if (!prev || severityRank[r.tone] > severityRank[prev.tone] || r.penalty > prev.penalty) {
            grouped.set(r.id, r)
          }
        }
      }
      for (const r of grouped.values()) {
        const existingGlobal = worstRuleById.get(r.id)
        if (!existingGlobal || severityRank[r.tone] > severityRank[existingGlobal.tone]) {
          worstRuleById.set(r.id, r)
        }
        const row: ReportChecklistRow = {
          element: r.label,
          result: r.value,
          standard: r.cue ?? t(locale, 'Optimal RDL hip-hinge range', '符合标准 RDL 髋铰链区间'),
          tone: r.tone,
        }
        if (r.tone === 'good' || r.tone === 'variant') strengths.push(row)
        else improvements.push(row)
      }
    }

    improvements.sort((a, b) => severityRank[b.tone] - severityRank[a.tone])
    const errorCount = improvements.filter((r) => r.tone === 'error').length
    const warningCount = improvements.filter((r) => r.tone === 'warning').length

    const hingeRule = worstRuleById.get('rdl_hinge')
    const lumbarRule = worstRuleById.get('rdl_lumbar')
    const kneeRule = worstRuleById.get('rdl_knee')
    const barRule = worstRuleById.get('rdl_bar')
    const tempoRule = worstRuleById.get('rdl_tempo')

    const viewComparisonRows: ViewComparisonRow[] = [
      {
        parameter: t(locale, 'Hip-hinge inclination', '髋铰链前倾深度'),
        frontValue: front?.viewMetrics.hinge ?? '—',
        sideValue: side?.viewMetrics.hinge ?? '—',
        conclusion:
          !hingeRule || hingeRule.tone === 'good'
            ? t(locale, 'Clean posterior-chain hinge mechanics', '后链髋铰链幅度清晰')
            : t(locale, 'Adjust hinge depth to target 50–80°', '建议将前倾幅度控制在 50–80°'),
        tone: hingeRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Lumbar neutrality (back mask)', '腰椎中立度（背部掩码）'),
        frontValue: '—',
        sideValue: lumbarRule?.value ?? '—',
        conclusion:
          !lumbarRule || lumbarRule.tone === 'good'
            ? t(locale, 'Neutral spine held through the hinge', '铰链全程腰椎保持中立')
            : t(locale, 'Lumbar rounding/arch detected — brace lats & core', '检出腰椎弧度变化，需锁紧背阔肌与核心'),
        tone: lumbarRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Knee angle / variant', '膝角 / 变体'),
        frontValue: front?.viewMetrics.knee ?? '—',
        sideValue: side?.viewMetrics.knee ?? '—',
        conclusion:
          kneeRule?.tone === 'error'
            ? t(locale, 'Excessive knee bend — turning into squat', '屈膝过多偏向深蹲，应保持微屈膝向后推臀')
            : t(locale, 'Valid RDL variant (A/B both acceptable)', '有效 RDL 变体（A/B 均正确）'),
        tone: kneeRule?.tone ?? 'variant',
      },
      {
        parameter: t(locale, 'Bar distance vs midfoot', '负重偏离足中'),
        frontValue: front?.viewMetrics.bar ?? '—',
        sideValue: side?.viewMetrics.bar ?? '—',
        conclusion:
          !barRule || barRule.tone === 'good'
            ? t(locale, 'Load tracks close to shins over midfoot', '负重紧贴胫骨沿足中上下')
            : t(locale, 'Bar drifts forward — engage lats tightly', '负重前移偏离足中，需收紧背阔肌贴腿下放'),
        tone: barRule?.tone ?? 'neutral',
      },
      {
        parameter: t(locale, 'Eccentric tempo', '离心下放节奏'),
        frontValue: front?.viewMetrics.tempo ?? '—',
        sideValue: side?.viewMetrics.tempo ?? '—',
        conclusion:
          !tempoRule || tempoRule.tone === 'good'
            ? t(locale, 'Smooth controlled eccentric lowering', '离心下放节奏平稳受控')
            : t(locale, 'Lowering slightly fast — target ~2.5 s', '下放偏快，建议控制至 ~2.5 s'),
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
            t(locale, 'Keep pushing hips straight back while holding neutral lumbar bracing.', '继续保持中立脊柱向后推臀，维持稳定后链张力。'),
            t(locale, 'Own a smooth 2–3 second lowering phase before driving hips through.', '保持 2–3 秒平稳离心下放后再顺畅伸髋站直。'),
          ]

    const topIssues = improvements.slice(0, 2).map((r) => r.element)
    const verdict = !hasValidReps
      ? t(
          locale,
          'No complete RDL hip-hinge repetitions were detected. Please verify the exercise selection and ensure a full side-view hinge is visible.',
          '未检测到完整的罗马尼亚硬拉动作周期。请确认已选对动作插件并保持侧面完整屈髋与伸髋入镜。',
        )
      : errorCount > 0
        ? locale === 'zh'
          ? `本次检测到 ${errorCount} 项需优先修正的 RDL 关键问题${warningCount > 0 ? `与 ${warningCount} 项提示` : ''}（${topIssues.join('、')}）。建议优先稳住脊柱中立与贴腿路径后再加重。`
          : `Detected ${errorCount} key RDL error(s)${warningCount > 0 ? ` and ${warningCount} cue(s)` : ''} (${topIssues.join(', ')}). Fix spine alignment and bar path before adding weight.`
        : warningCount > 0
          ? locale === 'zh'
            ? `髋铰链框架扎实且无严重错误，存在 ${warningCount} 项节奏或幅度微调提示（${topIssues.join('、')}）。优化后整体评分可进一步提升。`
            : `Solid hip-hinge mechanics with zero major errors and ${warningCount} refinement cue(s) (${topIssues.join(', ')}).`
          : locale === 'zh'
            ? `整组罗马尼亚硬拉表现优异：髋铰链深度、腰椎中立与贴腿路径均落在理想生物力学区间。`
            : `Excellent RDL set: hip-hinge depth, lumbar neutrality, and bar-to-midfoot path all stayed in optimal biomechanical ranges.`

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
      totalRepsLabel: available.map((v) => v.reps.length).join(' + ') || '0',
      totalRepsCount: available.reduce((s, v) => s + v.reps.length, 0),
      detectedVariantsShort: available.map((v) => v.detectedVariantId).join(' & ') || 'A',
      variantNarrative: t(
        locale,
        `Detected ${primary?.detectedVariantLabel ?? 'Variant A'} — ${primary?.detectedVariantNote ?? ''}.`,
        `已识别 ${primary?.detectedVariantLabel ?? '变体 A'} — ${primary?.detectedVariantNote ?? ''}。`,
      ),
      verdict,
      methodologyNote: t(
        locale,
        `Calibrated from ${profile.heightCm} cm height (${primary?.calibration.pxPerCm.toFixed(2) ?? '4.0'} px/cm) using local MediaPipe Pose + segmentation mask back-contour extraction.`,
        `基于身高 ${profile.heightCm} cm 自动标定（${primary?.calibration.pxPerCm.toFixed(2) ?? '4.0'} px/cm），通过本地 MediaPipe 关键点与背部轮廓掩码计算腰椎弧度与拉起功率。`,
      ),
      nextSessionCues,
      errorCount,
      warningCount,
      avgVelocityLabel: `≈ ${(primary?.avgConcentricVelocityMs ?? 0).toFixed(2)} m/s`,
      velocityLossLabel: `${Math.round(primary?.velocityLossPct ?? 0)}%`,
      viewComparisonRows,
      strengths,
      improvements,
    }
  },

  generateDemoFrames(view, _profile): RawPoseFrame[] {
    const width = 720
    const height = 1080
    const fps = 30
    const repCount = 4
    const repFrames = 90
    const totalFrames = repCount * repFrames + 20
    const frames: RawPoseFrame[] = []

    for (let i = 0; i < totalFrames; i++) {
      const timeSec = i / fps
      const repIndex = Math.min(repCount - 1, Math.floor(Math.max(0, i - 10) / repFrames))
      const localF = clamp((i - 10 - repIndex * repFrames) / repFrames, 0, 1)

      let hinge01 = 0
      if (localF < 0.52) {
        const u = clamp(localF / 0.52, 0, 1)
        hinge01 = 0.5 - 0.5 * Math.cos(u * Math.PI)
      } else if (localF < 0.88) {
        const u = clamp((localF - 0.52) / 0.36, 0, 1)
        hinge01 = 0.5 + 0.5 * Math.cos(u * Math.PI)
      }

      const lm: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.96 }))
      const ankleX = 0.5
      const ankleY = 0.89
      const kneeY = 0.725
      const hipBaseY = 0.545

      const hipX = ankleX + lerp(0.01, 0.115, hinge01)
      const hipY = hipBaseY + lerp(0, 0.025, hinge01)
      const kneeX = ankleX - lerp(0.01, 0.02, hinge01)
      const deg = lerp(6, 65, hinge01)
      const rad = (deg * Math.PI) / 180
      const torsoLen = 0.205
      const shoulderX = hipX - Math.sin(rad) * torsoLen * 1.45
      const shoulderY = hipY - Math.cos(rad) * torsoLen
      const wristX = ankleX - 0.025 - hinge01 * 0.018
      const wristY = shoulderY + 0.22

      lm[POSE.NOSE] = { x: shoulderX - Math.sin(rad) * 0.08, y: shoulderY - Math.cos(rad) * 0.07, z: 0, visibility: 0.98 }
      lm[POSE.LEFT_EYE] = { x: lm[POSE.NOSE].x + 0.01, y: lm[POSE.NOSE].y - 0.01, z: 0, visibility: 0.96 }
      lm[POSE.LEFT_SHOULDER] = { x: shoulderX, y: shoulderY, z: 0, visibility: 0.99 }
      lm[POSE.LEFT_ELBOW] = { x: (shoulderX + wristX) / 2, y: (shoulderY + wristY) / 2, z: 0, visibility: 0.99 }
      lm[POSE.LEFT_WRIST] = { x: wristX, y: wristY, z: 0, visibility: 0.99 }
      lm[POSE.LEFT_HIP] = { x: hipX, y: hipY, z: 0, visibility: 0.99 }
      lm[POSE.LEFT_KNEE] = { x: kneeX, y: kneeY, z: 0, visibility: 0.99 }
      lm[POSE.LEFT_ANKLE] = { x: ankleX, y: ankleY, z: 0, visibility: 0.99 }
      lm[POSE.LEFT_HEEL] = { x: ankleX + 0.035, y: ankleY + 0.02, z: 0, visibility: 0.96 }
      lm[POSE.LEFT_FOOT_INDEX] = { x: ankleX - 0.075, y: ankleY + 0.02, z: 0, visibility: 0.96 }

      // 复制给右侧关键点以兼容正面视图兜底
      lm[POSE.RIGHT_SHOULDER] = { ...lm[POSE.LEFT_SHOULDER], x: view === 'front' ? 0.39 : shoulderX, visibility: view === 'front' ? 0.99 : 0.6 }
      lm[POSE.RIGHT_HIP] = { ...lm[POSE.LEFT_HIP], x: view === 'front' ? 0.42 : hipX, visibility: view === 'front' ? 0.99 : 0.6 }
      lm[POSE.RIGHT_KNEE] = { ...lm[POSE.LEFT_KNEE], x: view === 'front' ? 0.42 : kneeX, visibility: view === 'front' ? 0.99 : 0.6 }
      lm[POSE.RIGHT_ANKLE] = { ...lm[POSE.LEFT_ANKLE], x: view === 'front' ? 0.42 : ankleX, visibility: view === 'front' ? 0.99 : 0.6 }
      lm[POSE.RIGHT_WRIST] = { ...lm[POSE.LEFT_WRIST], x: view === 'front' ? 0.41 : wristX, visibility: view === 'front' ? 0.99 : 0.6 }
      lm[POSE.RIGHT_ELBOW] = { ...lm[POSE.LEFT_ELBOW], x: view === 'front' ? 0.4 : lm[POSE.LEFT_ELBOW].x, visibility: view === 'front' ? 0.99 : 0.6 }

      const archDepth = 0.012 + hinge01 * 0.002
      const contourPoints: Point2D[] = Array.from({ length: 12 }, (_, idx) => {
        const u = idx / 11
        return {
          x: lerp(shoulderX, hipX, u) + 0.035 - Math.sin(u * Math.PI) * archDepth,
          y: lerp(shoulderY, hipY, u) - 0.015,
        }
      })

      frames.push({
        frameIndex: i,
        timeSec,
        width,
        height,
        landmarks: lm,
        lumbarContour: view === 'side' ? { points: contourPoints, archDepthNorm: archDepth, facingDir: -1 } : null,
      })
    }

    return frames
  },
}
