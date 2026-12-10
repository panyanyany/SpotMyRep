import { describe, expect, it } from 'vitest'
import { calibrateFromHeight } from '#/core/biomechanics/calibration'
import { evaluateLumbarArchDelta, extractLumbarContourFromMask } from '#/core/biomechanics/lumbar'
import {
  computeConcentricPowerWatts,
  computeVerticalVelocityMs,
  deLevaBothArmsMassKg,
  elevationFromHorizontalDeg,
  jointAngleDeg,
  signedAngleFromUpDeg,
} from '#/core/biomechanics/math'
import { buildFusedReport, runViewAnalysis } from '#/core/biomechanics/pipeline'
import { POSE, type Landmark } from '#/core/biomechanics/types'
import { getExercisePlugin, listExercisePlugins } from '#/core/exercises/registry'
import {
  BUILTIN_SAMPLE_PRESETS,
  getBuiltinSamplePreset,
  resolvePresetProfile,
} from '#/core/exercises/samples'
import { computeVideoCoverTransform, mapNormToStage } from '#/core/renderer/hud-canvas'
import {
  computeAdaptiveSampleFps,
  computeInferenceDimensions,
  normalizeClipRange,
} from '#/core/vision/pose-extractor'

describe('纯 TypeScript 生物力学数学与身高自校准', () => {
  it('正确计算关节角、垂线偏角、仰角、速度与 de Leva 机械功率', () => {
    expect(
      Math.round(jointAngleDeg({ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, 100, 100)),
    ).toBe(90)
    expect(Math.round(signedAngleFromUpDeg({ x: 0.5, y: 0.6 }, { x: 0.5, y: 0.3 }, 100, 100))).toBe(0)
    expect(
      Math.round(elevationFromHorizontalDeg({ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.4 }, 100, 100)),
    ).toBe(45)

    // 匀速上升 90cm / 1.8s = 0.5 m/s（中段不受端点平滑边界影响）
    const heights = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90]
    const times = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8]
    const vels = computeVerticalVelocityMs(heights, times)
    expect(vels[5]).toBeCloseTo(0.5, 2)

    const armsMass = deLevaBothArmsMassKg(60)
    expect(armsMass).toBeCloseTo(5.93, 1)
    const watts = computeConcentricPowerWatts(10 + armsMass, 0.5)
    expect(watts).toBeGreaterThan(70)
    expect(watts).toBeLessThan(85)
  })

  it('从侧面分割掩码中提取背部轮廓并精确量化腰椎反弓变化（mm / %）', () => {
    const maskW = 100
    const maskH = 100
    const mask = new Float32Array(maskW * maskH)

    // 构造朝左站立的人体剪影（背在右侧，腰部在 y=45..55 轻微内凹 4 像素）
    for (let y = 20; y <= 85; y++) {
      const archIndent = y >= 35 && y <= 65 ? Math.round(Math.sin(((y - 35) / 30) * Math.PI) * 4) : 0
      for (let x = 35; x <= 60 - archIndent; x++) {
        mask[y * maskW + x] = 0.95
      }
    }

    const lm: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.48, y: 0.5, z: 0, visibility: 0.95 }))
    lm[POSE.NOSE] = { x: 0.38, y: 0.22, z: 0, visibility: 0.95 }
    lm[POSE.LEFT_SHOULDER] = { x: 0.48, y: 0.3, z: 0, visibility: 0.98 }
    lm[POSE.LEFT_HIP] = { x: 0.48, y: 0.68, z: 0, visibility: 0.98 }

    const contour = extractLumbarContourFromMask(mask, maskW, maskH, lm)
    expect(contour).not.toBeNull()
    expect(contour!.facingDir).toBe(-1)
    expect(contour!.points.length).toBeGreaterThanOrEqual(8)
    expect(contour!.archDepthNorm).toBeGreaterThan(0.01)

    const neutral = evaluateLumbarArchDelta({
      currentArchNorm: contour!.archDepthNorm,
      baselineArchNorm: contour!.archDepthNorm,
      torsoLengthPx: 216,
      videoWidth: 720,
      pxPerCm: 4,
    })
    expect(neutral.tone).toBe('good')
    expect(Math.abs(neutral.deltaMm)).toBeLessThan(0.5)

    const arched = evaluateLumbarArchDelta({
      currentArchNorm: contour!.archDepthNorm + 0.015,
      baselineArchNorm: contour!.archDepthNorm,
      torsoLengthPx: 216,
      videoWidth: 720,
      pxPerCm: 4,
    })
    expect(arched.tone).toBe('error')
    expect(arched.deltaMm).toBeGreaterThan(15)

    // F-07 回归：相同物理位移与真实躯干像素长度下，16:9 横屏与 9:16 竖屏输出完全一致的腰椎百分比
    const landscapeEval = evaluateLumbarArchDelta({
      currentArchNorm: 0.02 + 12 / 1920,
      baselineArchNorm: 0.02,
      torsoLengthPx: 240,
      videoWidth: 1920,
      pxPerCm: 4,
    })
    const portraitEval = evaluateLumbarArchDelta({
      currentArchNorm: 0.02 + 12 / 720,
      baselineArchNorm: 0.02,
      torsoLengthPx: 240,
      videoWidth: 720,
      pxPerCm: 4,
    })
    expect(landscapeEval.deltaPct).toBeCloseTo(5.0, 2)
    expect(portraitEval.deltaPct).toBeCloseTo(landscapeEval.deltaPct, 2)
    expect(portraitEval.deltaMm).toBeCloseTo(landscapeEval.deltaMm, 2)
  })
})

describe('动作插件注册表与双视角完整分析管线（过头推举 + RDL）', () => {
  it('注册表至少包含过头推举与 RDL 两个动作插件', () => {
    const ids = listExercisePlugins().map((p) => p.id)
    expect(ids).toContain('overhead-press')
    expect(ids).toContain('rdl')
  })

  it('过头推举插件完成正/侧双视角身高标定、变体识别、蓝色幽灵生成与融合报告', () => {
    const plugin = getExercisePlugin('overhead-press')
    const profile = { heightCm: 158, weightKg: 60, loadKg: 10, loadLabel: '2 × 5 kg' }

    const frontRaw = plugin.generateDemoFrames('front', profile)
    const sideRaw = plugin.generateDemoFrames('side', profile)

    const frontCal = calibrateFromHeight(frontRaw, profile.heightCm)
    expect(frontCal.pxPerCm).toBeGreaterThan(3)
    expect(frontCal.pxPerCm).toBeLessThan(8)

    const frontAnalysis = runViewAnalysis({
      exerciseId: 'overhead-press',
      frames: frontRaw,
      view: 'front',
      profile,
      locale: 'zh',
      sourceLabel: 'DEMO_FRONT',
    })
    const sideAnalysis = runViewAnalysis({
      exerciseId: 'overhead-press',
      frames: sideRaw,
      view: 'side',
      profile,
      locale: 'zh',
      sourceLabel: 'DEMO_SIDE',
    })

    expect(frontAnalysis.reps.length).toBe(5)
    expect(sideAnalysis.reps.length).toBe(4)
    expect(frontAnalysis.hasValidReps).toBe(true)
    expect(frontAnalysis.detectedVariantId).toBe('B')
    expect(sideAnalysis.detectedVariantId).toBe('A')
    expect(frontAnalysis.velocityLossPct).toBeLessThan(35)
    expect(frontAnalysis.frames[20].ghost).not.toBeNull()
    expect(sideAnalysis.frames[20].lumbarPolyline.length).toBeGreaterThanOrEqual(8)
    expect(frontAnalysis.avgPowerWatts).toBeGreaterThan(20)

    const fused = buildFusedReport({
      exerciseId: 'overhead-press',
      views: { front: frontAnalysis, side: sideAnalysis },
      profile,
      locale: 'zh',
    })
    expect(fused.detectedVariantsShort).toBe('B & A')
    expect(fused.frontScore).toBe(frontAnalysis.overallScore)
    expect(fused.sideScore).toBe(sideAnalysis.overallScore)
    expect(fused.viewComparisonRows.length).toBeGreaterThanOrEqual(5)
    expect(fused.nextSessionCues.length).toBeGreaterThanOrEqual(2)
    expect(fused.errorCount).toBe(fused.improvements.filter((r) => r.tone === 'error').length)
    expect(fused.warningCount).toBe(fused.improvements.filter((r) => r.tone === 'warning').length)
  })

  it('F-03 / F-08 回归：缺陷帧动态触发腰椎与总结告警、准备帧不跳显末次重复且半程不误计', () => {
    const ohp = getExercisePlugin('overhead-press')
    const profile = ohp.defaultProfile
    // 在侧面 Demo 帧基础上注入严重腰椎反弓（第 2 次顶部）与准备静止帧
    const baseSide = ohp.generateDemoFrames('side', profile)
    const prepFrames = Array.from({ length: 12 }, (_, idx) => ({
      ...baseSide[0],
      frameIndex: idx,
      timeSec: idx / 30,
    }))
    const shifted = baseSide.map((f, idx) => ({
      ...f,
      frameIndex: idx + prepFrames.length,
      timeSec: (idx + prepFrames.length) / 30,
      lumbarContour: f.lumbarContour
        ? {
            ...f.lumbarContour,
            // 中后段人工抬升腰椎内凹深度，模拟严重反弓
            archDepthNorm: idx > 40 ? f.lumbarContour.archDepthNorm + 0.03 : f.lumbarContour.archDepthNorm,
          }
        : null,
    }))
    const defectiveSide = [...prepFrames, ...shifted]

    const sideRes = runViewAnalysis({
      exerciseId: 'overhead-press',
      frames: defectiveSide,
      view: 'side',
      profile,
      locale: 'zh',
      sourceLabel: 'DEFECTIVE_SIDE',
    })

    // 准备帧第 0 帧不得误归属为最后一次重复
    if (sideRes.reps.length > 0 && sideRes.reps[0].startFrame > 0) {
      expect(sideRes.frames[0].repNumber).toBeNull()
    }

    const report = buildFusedReport({
      exerciseId: 'overhead-press',
      views: { side: sideRes },
      profile,
      locale: 'zh',
    })
    const lumbarRow = report.viewComparisonRows.find((r) => r.parameter.includes('腰椎'))
    expect(lumbarRow?.tone).toBe('error')
    expect(lumbarRow?.conclusion).toContain('反弓')
    expect(report.verdict).not.toContain('腰椎未出现额外反弓')
    expect(report.errorCount).toBe(report.improvements.filter((r) => r.tone === 'error').length)
    expect(report.errorCount).toBeGreaterThanOrEqual(1)
  })

  it('0 次重复视频绝不输出伪高分，真实视频 16:9 / 9:16 cover 裁切逆映射准确', () => {
    const plugin = getExercisePlugin('overhead-press')
    const staticRaw = plugin.generateDemoFrames('front', plugin.defaultProfile).slice(0, 15).map((f, idx) => ({
      ...f,
      frameIndex: idx,
      landmarks: plugin.generateDemoFrames('front', plugin.defaultProfile)[0].landmarks,
    }))
    const emptyRepRes = runViewAnalysis({
      exerciseId: 'overhead-press',
      frames: staticRaw,
      view: 'front',
      profile: plugin.defaultProfile,
      locale: 'zh',
      sourceLabel: 'STATIC',
    })
    expect(emptyRepRes.reps).toHaveLength(0)
    expect(emptyRepRes.hasValidReps).toBe(false)
    expect(emptyRepRes.overallScore).toBeNull()

    // 16:9 横屏（1920x1080）铺入 640x920 竖舞台：中间点 (0.5, 0.5) 必落于舞台正中心 (320, 460)
    const rect = { x: 0, y: 0, w: 640, h: 920 }
    const landscapeTx = computeVideoCoverTransform(1920, 1080, rect.w, rect.h)
    expect(landscapeTx.sx).toBeGreaterThan(500)
    const center = mapNormToStage({ x: 0.5, y: 0.5 }, rect, landscapeTx)
    expect(center.x).toBeCloseTo(320, 1)
    expect(center.y).toBeCloseTo(460, 1)

    // 9:16 竖屏（1080x1920）铺入 640x920：上下轻裁，横向满幅
    const portraitTx = computeVideoCoverTransform(1080, 1920, rect.w, rect.h)
    expect(portraitTx.sx).toBeCloseTo(0, 1)
    expect(portraitTx.sy).toBeGreaterThan(100)
    const leftEdge = mapNormToStage({ x: 0, y: 0.5 }, rect, portraitTx)
    expect(leftEdge.x).toBeCloseTo(0, 1)
    expect(leftEdge.y).toBeCloseTo(460, 1)
  })

  it('RDL 插件仅声明侧面视角，支持 0 次诚实评估、完整分次与示例场景预设回退', () => {
    const plugin = getExercisePlugin('rdl')
    expect(plugin.supportedViews).toEqual(['side'])
    const profile = plugin.defaultProfile
    const sideRaw = plugin.generateDemoFrames('side', profile)

    const sideAnalysis = runViewAnalysis({
      exerciseId: 'rdl',
      frames: sideRaw,
      view: 'side',
      profile,
      locale: 'en',
      sourceLabel: 'DEMO_RDL',
    })

    expect(sideAnalysis.reps.length).toBeGreaterThanOrEqual(3)
    expect(sideAnalysis.frames[30].gauges).toHaveLength(2)
    expect(sideAnalysis.frames[30].ghost).not.toBeNull()

    const report = buildFusedReport({
      exerciseId: 'rdl',
      views: { side: sideAnalysis },
      profile,
      locale: 'en',
    })
    expect(report.totalRepsCount).toBe(sideAnalysis.reps.length)
    expect(report.nextSessionCues.length).toBeGreaterThanOrEqual(2)
    expect(report.errorCount).toBe(report.improvements.filter((r) => r.tone === 'error').length)

    // RDL 静止帧 0-rep 诚实评估
    const staticRdl = sideRaw.slice(0, 16).map((f, idx) => ({
      ...f,
      frameIndex: idx,
      landmarks: sideRaw[0].landmarks,
    }))
    const zeroRdl = runViewAnalysis({
      exerciseId: 'rdl',
      frames: staticRdl,
      view: 'side',
      profile,
      locale: 'zh',
      sourceLabel: 'STATIC_RDL',
    })
    expect(zeroRdl.hasValidReps).toBe(false)
    expect(zeroRdl.overallScore).toBeNull()

    // 示例场景预设清单与本地化档案解析
    expect(BUILTIN_SAMPLE_PRESETS['overhead-press']).toHaveLength(3)
    expect(BUILTIN_SAMPLE_PRESETS.rdl).toHaveLength(3)
    const gymPreset = getBuiltinSamplePreset('overhead-press', 'gym')
    expect(gymPreset?.views.front?.videoUrl).toBe('/samples/ohp-gym-front.mp4')
    expect(resolvePresetProfile(gymPreset!, 'zh').loadLabel).toContain('哑铃')
    expect(getBuiltinSamplePreset('unknown-lift', 'home')).toBeNull()
  })

  it('长视频选段窗口规范化、自适应采样帧率与 4K CPU 推理等比缩放', () => {
    expect(computeAdaptiveSampleFps(12)).toBe(20)
    expect(computeAdaptiveSampleFps(28)).toBe(15)
    expect(computeAdaptiveSampleFps(45)).toBe(12)

    // 4K 横屏与竖屏均按短边 <= 720 等比缩放，普通 720x960 保持原尺寸
    expect(computeInferenceDimensions(3840, 2160)).toEqual({
      width: 1280,
      height: 720,
      downscaled: true,
    })
    expect(computeInferenceDimensions(2160, 3840)).toEqual({
      width: 720,
      height: 1280,
      downscaled: true,
    })
    expect(computeInferenceDimensions(720, 960)).toEqual({
      width: 720,
      height: 960,
      downscaled: false,
    })

    // 2 分钟长视频自定义选段 30s~55s 完整保留；超 45s 窗口自动限幅并标记 clipped
    expect(normalizeClipRange(120, 30, 55, 45)).toEqual({
      startSec: 30,
      endSec: 55,
      clipped: false,
    })
    expect(normalizeClipRange(120, 30, 110, 45)).toEqual({
      startSec: 30,
      endSec: 75,
      clipped: true,
    })
    expect(normalizeClipRange(18, undefined, undefined, 45)).toEqual({
      startSec: 0,
      endSec: 18,
      clipped: false,
    })
  })
})
