// 声明式动作插件接口：新增任何健身动作（深蹲、卧推、划船等）只需注册一个 ExercisePlugin，即可自动复用全部 HUD、幽灵与报告管线。

import type {
  AthleteProfile,
  CalibrationResult,
  CameraView,
  FusedReport,
  LocaleCode,
  LocalizedText,
  RawPoseFrame,
  ViewAnalysisResult,
} from '../biomechanics/types.ts'

export interface ExercisePlugin {
  readonly id: string
  readonly name: LocalizedText
  readonly shortName: LocalizedText
  readonly muscleGroups: LocalizedText
  readonly description: LocalizedText
  readonly supportedViews: readonly CameraView[]
  readonly defaultProfile: AthleteProfile
  readonly defaultLoadLabel: LocalizedText
  /** 对单视角原始帧序列执行生物力学分析并产出逐帧 HUD 数据。 */
  analyzeView(params: {
    frames: readonly RawPoseFrame[]
    view: CameraView
    profile: AthleteProfile
    calibration: CalibrationResult
    locale: LocaleCode
    sourceLabel: string
  }): ViewAnalysisResult
  /** 将单视角或正/侧双视角结果在组级别融合为多页报告结构。 */
  fuseViews(params: {
    views: Partial<Record<CameraView, ViewAnalysisResult>>
    profile: AthleteProfile
    locale: LocaleCode
  }): FusedReport
  /** 生成确定性示例动作帧序列，让开源用户零准备一键体验完整驾驶舱与报告。 */
  generateDemoFrames(view: CameraView, profile: AthleteProfile): RawPoseFrame[]
}
