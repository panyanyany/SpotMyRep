// 预留 AI 教练服务抽象层：当前默认启用零依赖的本地确定性规则教练，后续可直接挂接 BYOK 大模型提供方。

import type {
  CoachAnalyzeRequest,
  CoachAnalyzeResponse,
  CoachProviderKind,
  CoachStatusResponse,
} from '../shared/contracts.ts'

export interface CoachProvider {
  readonly kind: CoachProviderKind
  analyze(request: CoachAnalyzeRequest, nowMs: number): Promise<CoachAnalyzeResponse>
}

const SUPPORTED_PROVIDERS: readonly CoachProviderKind[] = [
  'deterministic',
  'openai',
  'anthropic',
  'gemini',
  'ollama',
]

/**
 * 校验客户端提交给 POST /api/coach/analyze 的请求体，避免畸形数据或超长输入进入教练链路。
 */
export function parseCoachAnalyzeRequest(raw: unknown): CoachAnalyzeRequest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const locale = record.locale === 'zh' ? 'zh' : record.locale === 'en' ? 'en' : null
  if (!locale) return null
  if (typeof record.exerciseId !== 'string' || record.exerciseId.trim().length === 0) return null
  if (typeof record.exerciseName !== 'string' || record.exerciseName.trim().length === 0) return null
  if (typeof record.overallScore !== 'number' || !Number.isFinite(record.overallScore)) return null
  if (typeof record.totalReps !== 'number' || !Number.isFinite(record.totalReps)) return null

  const readStringList = (value: unknown): string[] | null => {
    if (!Array.isArray(value) || value.length > 20) return null
    const list: string[] = []
    for (const item of value) {
      if (typeof item !== 'string') return null
      const trimmed = item.trim()
      if (trimmed.length > 0) list.push(trimmed.slice(0, 240))
    }
    return list
  }

  const detectedVariants = readStringList(record.detectedVariants)
  const strengths = readStringList(record.strengths)
  const improvements = readStringList(record.improvements)
  const nextSessionCues = readStringList(record.nextSessionCues)
  if (!detectedVariants || !strengths || !improvements || !nextSessionCues) return null

  const metricsRaw = record.metricsSummary
  if (typeof metricsRaw !== 'object' || metricsRaw === null || Array.isArray(metricsRaw)) return null
  const m = metricsRaw as Record<string, unknown>
  const readNullableNumber = (value: unknown): number | null | undefined => {
    if (value === null) return null
    if (typeof value === 'number' && Number.isFinite(value)) return value
    return undefined
  }
  const avgConcentricVelocityMs = readNullableNumber(m.avgConcentricVelocityMs)
  const velocityLossPct = readNullableNumber(m.velocityLossPct)
  const avgPowerWatts = readNullableNumber(m.avgPowerWatts)
  const avgEccentricSeconds = readNullableNumber(m.avgEccentricSeconds)
  if (
    avgConcentricVelocityMs === undefined ||
    velocityLossPct === undefined ||
    avgPowerWatts === undefined ||
    avgEccentricSeconds === undefined
  ) {
    return null
  }

  return {
    locale,
    exerciseId: record.exerciseId.trim().slice(0, 64),
    exerciseName: record.exerciseName.trim().slice(0, 120),
    overallScore: Math.max(0, Math.min(100, Math.round(record.overallScore))),
    totalReps: Math.max(0, Math.min(500, Math.round(record.totalReps))),
    detectedVariants,
    strengths,
    improvements,
    nextSessionCues,
    metricsSummary: {
      avgConcentricVelocityMs,
      velocityLossPct,
      avgPowerWatts,
      avgEccentricSeconds,
    },
  }
}

/** 查询当前教练接口状态（绝不泄露任何外部模型 API Key）。 */
export function resolveCoachStatus(): CoachStatusResponse {
  return {
    available: true,
    activeProvider: 'deterministic',
    supportedProviders: SUPPORTED_PROVIDERS,
    externalLlmConfigured: false,
  }
}

/**
 * 默认本地确定性教练提供方：根据生物力学结构化摘要直接组装双语结论与下次训练重点，
 * 让开源用户在零 API Key、完全离线环境下也能跑通完整工作流。
 */
export function createDeterministicCoachProvider(): CoachProvider {
  return {
    kind: 'deterministic',
    async analyze(request, nowMs): Promise<CoachAnalyzeResponse> {
      const { locale, exerciseName, overallScore, totalReps, strengths, improvements, nextSessionCues, metricsSummary } =
        request

      const fatiguePart =
        metricsSummary.velocityLossPct !== null
          ? locale === 'zh'
            ? `组内向心速度衰减约 ${metricsSummary.velocityLossPct.toFixed(0)}%。`
            : `Set velocity loss was approximately ${metricsSummary.velocityLossPct.toFixed(0)}%.`
          : ''

      const verdict =
        locale === 'zh'
          ? `${exerciseName}（共 ${totalReps} 次，综合评分 ${overallScore}/100）：` +
            (overallScore >= 85
              ? `整体技术扎实且稳定，${strengths[0] ?? '核心与动作轨迹控制良好'}。`
              : overallScore >= 70
                ? `基础动作框架清晰，但存在可快速修正的细节：${improvements[0] ?? '关注关节排列与下放节奏'}。`
                : `建议先降低负重并优先修正核心技术问题：${improvements[0] ?? '控制动作轨道与躯干稳定'}。`) +
            fatiguePart
          : `${exerciseName} (${totalReps} reps, overall ${overallScore}/100): ` +
            (overallScore >= 85
              ? `Solid, repeatable mechanics with ${strengths[0] ?? 'consistent posture and control'}. `
              : overallScore >= 70
                ? `Good baseline control with clear room to tighten execution: ${improvements[0] ?? 'refine joint alignment and tempo'}. `
                : `Prioritize technical cleanup before adding load: ${improvements[0] ?? 'stabilize bar path and trunk alignment'}. `) +
            fatiguePart

      const priorities =
        nextSessionCues.length > 0
          ? nextSessionCues.slice(0, 3)
          : improvements.length > 0
            ? improvements.slice(0, 3)
            : [
                locale === 'zh'
                  ? '保持当前动作节奏与稳定控制，可循序渐进增加训练容量。'
                  : 'Maintain your current tempo and stability while progressing load gradually.',
              ]

      const note =
        locale === 'zh'
          ? '由本地确定性生物力学教练生成（AI 大模型 BYOK 接口已预留，支持后续接入 OpenAI / Anthropic / Gemini / Ollama）。'
          : 'Generated by the offline deterministic biomechanics coach (BYOK LLM coach hook reserved for OpenAI / Anthropic / Gemini / Ollama).'

      return {
        provider: 'deterministic',
        generatedAt: new Date(nowMs).toISOString(),
        verdict,
        priorities,
        note,
      }
    },
  }
}
