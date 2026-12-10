// 生物力学统一分析管线：串联身高自校准、动作插件分析与正/侧双视角报告融合。

import { calibrateFromHeight } from './calibration.ts'
import type {
  AthleteProfile,
  CameraView,
  FusedReport,
  LocaleCode,
  RawPoseFrame,
  ViewAnalysisResult,
} from './types.ts'
import { getExercisePlugin } from '../exercises/registry.ts'

export function runViewAnalysis(params: {
  exerciseId: string
  frames: readonly RawPoseFrame[]
  view: CameraView
  profile: AthleteProfile
  locale: LocaleCode
  sourceLabel: string
}): ViewAnalysisResult {
  const plugin = getExercisePlugin(params.exerciseId)
  const calibration = calibrateFromHeight(params.frames, params.profile.heightCm)
  return plugin.analyzeView({
    frames: params.frames,
    view: params.view,
    profile: params.profile,
    calibration,
    locale: params.locale,
    sourceLabel: params.sourceLabel,
  })
}

export function buildFusedReport(params: {
  exerciseId: string
  views: Partial<Record<CameraView, ViewAnalysisResult>>
  profile: AthleteProfile
  locale: LocaleCode
}): FusedReport {
  const plugin = getExercisePlugin(params.exerciseId)
  return plugin.fuseViews({
    views: params.views,
    profile: params.profile,
    locale: params.locale,
  })
}
