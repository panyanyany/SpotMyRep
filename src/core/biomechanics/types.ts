// 生物力学核心数据模型：覆盖 MediaPipe 33 关键点、人体掩码腰椎轮廓、单帧 HUD 遥测与双视角融合报告。

export type LocaleCode = 'en' | 'zh'
export type CameraView = 'front' | 'side'
export type SeverityTone = 'good' | 'warning' | 'error' | 'variant' | 'neutral'
export type RepPhase = 'idle' | 'concentric' | 'top' | 'eccentric' | 'bottom'

/** MediaPipe Pose Landmarker 33 关键点索引常量。 */
export const POSE = {
  NOSE: 0,
  LEFT_EYE_INNER: 1,
  LEFT_EYE: 2,
  LEFT_EYE_OUTER: 3,
  RIGHT_EYE_INNER: 4,
  RIGHT_EYE: 5,
  RIGHT_EYE_OUTER: 6,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  MOUTH_LEFT: 9,
  MOUTH_RIGHT: 10,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_PINKY: 17,
  RIGHT_PINKY: 18,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_THUMB: 21,
  RIGHT_THUMB: 22,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_HEEL: 29,
  RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const

export interface Landmark {
  x: number
  y: number
  z: number
  visibility: number
}

export interface Point2D {
  x: number
  y: number
}

export interface LocalizedText {
  en: string
  zh: string
}

export interface AthleteProfile {
  heightCm: number
  weightKg: number
  /** 单次训练外加总负重（kg），例如双哑铃 2×5kg = 10kg 或杠铃 40kg。 */
  loadKg: number
  /** 可选器械标签，如 "2 × 5 kg" 或 "40 kg barbell"。 */
  loadLabel?: string
}

/** 侧面人体分割掩码提取的背部腰椎轮廓样本。 */
export interface LumbarContourSample {
  /** 归一化画面坐标下的背部外边缘点序列（从肩后沿至髋后沿）。 */
  points: Point2D[]
  /** 腰椎最大内凹深度（以画面宽度归一化单位表示）。 */
  archDepthNorm: number
  /** 人物朝向：-1 朝左（背在右侧），+1 朝右（背在左侧）。 */
  facingDir: -1 | 1
}

/** 从浏览器 MediaPipe 或示例数据生成器产出的单帧原始输入。 */
export interface RawPoseFrame {
  frameIndex: number
  timeSec: number
  width: number
  height: number
  landmarks: Landmark[]
  lumbarContour: LumbarContourSample | null
}

/** 零硬件身高自校准结果：将归一化像素距离换算为真实厘米。 */
export interface CalibrationResult {
  pxPerCm: number
  cmPerNormX: number
  cmPerNormY: number
  standingSpanPx: number
  confidence: number
}

/** 画布上叠加的骨架/辅助线段。 */
export interface OverlaySegment {
  from: Point2D
  to: Point2D
  tone: SeverityTone | 'guide' | 'target'
  dashed?: boolean
  width?: number
}

/** 画布上锚定在身体附近的深色数据浮签。 */
export interface OverlayCallout {
  id: string
  anchor: Point2D
  offset: Point2D
  text: string
  tone: SeverityTone
  emphasize?: boolean
}

/** 叠加在视频下方的等比例半透明蓝色标准幽灵骨架（归一化画面坐标）。 */
export interface GhostFrame {
  joints: Partial<Record<number, Point2D>>
  /** 可选头部椭圆中心与半径（用于绘制原视频同款半透明蓝色人体剪影）。 */
  headCenter?: Point2D
  headRadiusNorm?: number
  label?: string
}

/** 右侧卡 2 垂直区间仪表（例如大臂角度幅度、腰椎弧度变化）。 */
export interface VerticalGaugeSpec {
  id: string
  title: string
  unit: string
  min: number
  max: number
  userValue: number
  ghostValue?: number
  repMinValue?: number
  repMaxValue?: number
  baselineValue?: number
  baselineLabel?: string
  valueLabel: string
  zones: Array<{
    from: number
    to: number
    tone: SeverityTone
    label?: string
  }>
}

/** 右侧卡 3 轨迹/高度迷你图数据。 */
export interface TrajectoryPlotSpec {
  kind: 'height-band' | 'side-path'
  title: string
  subtitle?: string
  /** height-band 模式：相对肩线高度（cm）。 */
  currentLeftCm?: number
  currentRightCm?: number
  ghostCm?: number
  targetBandCm?: [number, number]
  referenceLines?: Array<{ label: string; valueCm: number }>
  /** side-path 模式：相对足中垂线水平偏移（cm，负=前、正=后）与高度（cm）。 */
  trailPoints?: Array<{ offsetCm: number; heightCm: number }>
  ghostTrailPoints?: Array<{ offsetCm: number; heightCm: number }>
  currentOffsetCm?: number
  currentHeightCm?: number
  footBandCm?: [number, number]
}

export interface MetricRow {
  id: string
  label: string
  value: string
  tone: SeverityTone
}

export interface RuleEvaluation {
  id: string
  label: string
  value: string
  tone: SeverityTone
  /** 是否计入扣分（error 扣分，warning 轻扣或仅提示，variant 不扣分）。 */
  penalty: number
  cue?: string
}

/** 单个动作重复周期的完整统计结果。 */
export interface RepSummary {
  repNumber: number
  startFrame: number
  endFrame: number
  bottomFrame: number
  topFrame: number
  concentricSec: number
  topHoldSec: number
  eccentricSec: number
  score: number
  avgConcentricVelocityMs: number
  peakConcentricVelocityMs: number
  avgPowerWatts: number
  velocityDropPct: number
  variantId: string
  variantLabel: string
  rules: RuleEvaluation[]
  primaryCue: string | null
}

/** 单帧预计算结果：同时驱动网页 React 驾驶舱与 MP4 Canvas 导出器，确保所见即所得。 */
export interface AnalyzedFrame {
  frameIndex: number
  timeSec: number
  repNumber: number | null
  phase: RepPhase
  phaseLabel: string
  repScore: number | null
  tempoSummary: string
  variantId: string
  variantBadge: string
  variantCaption: string
  velocityMs: number
  velocityDirection: 'up' | 'down' | 'hold'
  overlaySegments: OverlaySegment[]
  overlayJoints: Array<{ point: Point2D; tone: SeverityTone }>
  overlayCallouts: OverlayCallout[]
  lumbarPolyline: Point2D[]
  lumbarTone: SeverityTone
  footTargetBar?: { left: Point2D; right: Point2D; midfoot: Point2D }
  barTrail: Point2D[]
  ghost: GhostFrame | null
  gauges: VerticalGaugeSpec[]
  trajectoryPlot: TrajectoryPlotSpec
  liveMetrics: MetricRow[]
  physicalMetrics: MetricRow[]
  repBreakdown: RuleEvaluation[]
  bottomBanners: Array<{ tone: SeverityTone; prefix: string; text: string }>
}

/** 单个视频视角（正面或侧面）的完整分析结果。 */
export interface ViewAnalysisResult {
  view: CameraView
  exerciseId: string
  exerciseTitle: string
  exerciseSubtitle: string
  muscleGroups: string
  /** 卡 2（垂直仪表）标题，由动作插件按视角提供，避免跨插件硬编码泄露。 */
  gaugeCardTitle: string
  /** 顶部图例栏视角说明，由动作插件提供。 */
  legendNote: string
  /** 卡 4（实时测量）副标题约定，由动作插件提供。 */
  liveTelemetryHint: string
  /** 是否支持背部腰椎掩码（仅侧面视图支持，正面隐藏/禁用该图层开关）。 */
  supportsLumbarMask: boolean
  sourceLabel: string
  width: number
  height: number
  fps: number
  durationSec: number
  calibration: CalibrationResult
  /** 是否检测到至少 1 次完整有效动作；为 false 时绝不输出伪高分。 */
  hasValidReps: boolean
  overallScore: number | null
  detectedVariantId: string
  detectedVariantLabel: string
  detectedVariantNote: string
  avgConcentricVelocityMs: number
  velocityLossPct: number
  avgPowerWatts: number
  avgEccentricSeconds: number
  reps: RepSummary[]
  frames: AnalyzedFrame[]
  rawFrames: RawPoseFrame[]
  /** 用于双视角对比表的单视角摘要指标。 */
  viewMetrics: Record<string, string>
}

export interface ViewComparisonRow {
  parameter: string
  frontValue: string
  sideValue: string
  conclusion: string
  tone: SeverityTone
}

export interface ReportChecklistRow {
  element: string
  result: string
  standard: string
  tone: SeverityTone
}

/** 融合正面与侧面（或单视角）后的多页报告数据，1:1 对齐 PDF 报告版式。 */
export interface FusedReport {
  exerciseId: string
  exerciseTitle: string
  muscleGroups: string
  generatedAt: string
  profile: AthleteProfile
  views: Partial<Record<CameraView, ViewAnalysisResult>>
  hasValidReps: boolean
  overallScore: number | null
  frontScore: number | null
  sideScore: number | null
  totalRepsLabel: string
  totalRepsCount: number
  detectedVariantsShort: string
  variantNarrative: string
  verdict: string
  methodologyNote: string
  nextSessionCues: string[]
  errorCount: number
  warningCount: number
  avgVelocityLabel: string
  velocityLossLabel: string
  viewComparisonRows: ViewComparisonRow[]
  strengths: ReportChecklistRow[]
  improvements: ReportChecklistRow[]
}
