// 内置真人训练示例视频清单：提供居家客厅、真实健身房与影棚标准三套场景，均经本地 MediaPipe 提取真实 33 关键点与侧面腰椎掩码。

import type { AthleteProfile, CameraView, LocalizedText, RawPoseFrame } from '../biomechanics/types.ts'

export type SampleSceneId = 'home' | 'gym' | 'studio'

export interface BuiltinSampleAsset {
  videoUrl: string
  posesUrl: string
  sourceLabel: LocalizedText
}

export interface BuiltinSamplePreset {
  id: SampleSceneId
  label: LocalizedText
  views: Partial<Record<CameraView, BuiltinSampleAsset>>
  /** 该示例真人的参考身高/体重/负重档案 */
  profile: {
    heightCm: number
    weightKg: number
    loadKg: number
    loadLabel: LocalizedText
  }
}

export const BUILTIN_SAMPLE_PRESETS: Readonly<Record<string, readonly BuiltinSamplePreset[]>> = {
  'overhead-press': [
    {
      id: 'home',
      label: { en: 'Home', zh: '居家客厅' },
      profile: {
        heightCm: 166,
        weightKg: 56,
        loadKg: 10,
        loadLabel: { en: '2 × 5 kg DB', zh: '2 × 5 kg 哑铃' },
      },
      views: {
        front: {
          videoUrl: '/samples/ohp-home-front.mp4',
          posesUrl: '/samples/ohp-home-front.poses.json',
          sourceLabel: { en: 'Home Sample · Front', zh: '居家客厅示例 · 正面' },
        },
        side: {
          videoUrl: '/samples/ohp-home-side.mp4',
          posesUrl: '/samples/ohp-home-side.poses.json',
          sourceLabel: { en: 'Home Sample · Side', zh: '居家客厅示例 · 侧面' },
        },
      },
    },
    {
      id: 'gym',
      label: { en: 'Gym', zh: '真实健身房' },
      profile: {
        heightCm: 178,
        weightKg: 76,
        loadKg: 24,
        loadLabel: { en: '2 × 12 kg DB', zh: '2 × 12 kg 哑铃' },
      },
      views: {
        front: {
          videoUrl: '/samples/ohp-gym-front.mp4',
          posesUrl: '/samples/ohp-gym-front.poses.json',
          sourceLabel: { en: 'Gym Sample · Front', zh: '真实健身房示例 · 正面' },
        },
        side: {
          videoUrl: '/samples/ohp-gym-side.mp4',
          posesUrl: '/samples/ohp-gym-side.poses.json',
          sourceLabel: { en: 'Gym Sample · Side', zh: '真实健身房示例 · 侧面' },
        },
      },
    },
    {
      id: 'studio',
      label: { en: 'Studio', zh: '影棚标准' },
      profile: {
        heightCm: 158,
        weightKg: 60,
        loadKg: 10,
        loadLabel: { en: '2 × 5 kg DB', zh: '2 × 5 kg 哑铃' },
      },
      views: {
        front: {
          videoUrl: '/samples/ohp-front.mp4',
          posesUrl: '/samples/ohp-front.poses.json',
          sourceLabel: { en: 'Studio Sample · Front', zh: '影棚示例 · 正面' },
        },
        side: {
          videoUrl: '/samples/ohp-side.mp4',
          posesUrl: '/samples/ohp-side.poses.json',
          sourceLabel: { en: 'Studio Sample · Side', zh: '影棚示例 · 侧面' },
        },
      },
    },
  ],
  rdl: [
    {
      id: 'home',
      label: { en: 'Home', zh: '居家客厅' },
      profile: {
        heightCm: 178,
        weightKg: 74,
        loadKg: 24,
        loadLabel: { en: '2 × 12 kg DB', zh: '2 × 12 kg 哑铃' },
      },
      views: {
        side: {
          videoUrl: '/samples/rdl-home-side.mp4',
          posesUrl: '/samples/rdl-home-side.poses.json',
          sourceLabel: { en: 'Home Sample · Side', zh: '居家客厅示例 · 侧面' },
        },
      },
    },
    {
      id: 'gym',
      label: { en: 'Gym', zh: '真实健身房' },
      profile: {
        heightCm: 166,
        weightKg: 58,
        loadKg: 40,
        loadLabel: { en: '40 kg barbell', zh: '40 kg 杠铃' },
      },
      views: {
        side: {
          videoUrl: '/samples/rdl-gym-side.mp4',
          posesUrl: '/samples/rdl-gym-side.poses.json',
          sourceLabel: { en: 'Gym Sample · Side', zh: '真实健身房示例 · 侧面' },
        },
      },
    },
    {
      id: 'studio',
      label: { en: 'Studio', zh: '影棚标准' },
      profile: {
        heightCm: 176,
        weightKg: 74,
        loadKg: 50,
        loadLabel: { en: '50 kg barbell', zh: '50 kg 杠铃' },
      },
      views: {
        side: {
          videoUrl: '/samples/rdl-side.mp4',
          posesUrl: '/samples/rdl-side.poses.json',
          sourceLabel: { en: 'Studio Sample · Side', zh: '影棚示例 · 侧面' },
        },
      },
    },
  ],
}

/** 获取指定动作与场景对应的内置示例预设（缺失时回退首个预设）。 */
export function getBuiltinSamplePreset(
  exerciseId: string,
  sceneId: SampleSceneId,
): BuiltinSamplePreset | null {
  const list = BUILTIN_SAMPLE_PRESETS[exerciseId]
  if (!list || list.length === 0) return null
  return list.find((item) => item.id === sceneId) ?? list[0]
}

/** 将示例预设的参考档案转为本地化 AthleteProfile。 */
export function resolvePresetProfile(
  preset: BuiltinSamplePreset,
  locale: 'en' | 'zh',
): AthleteProfile {
  return {
    heightCm: preset.profile.heightCm,
    weightKg: preset.profile.weightKg,
    loadKg: preset.profile.loadKg,
    loadLabel: preset.profile.loadLabel[locale],
  }
}

/** 轻量校验并加载预提取的真实 MediaPipe 关键点 JSON（缺失时静默回退内置合成示例）。 */
export async function fetchSamplePoseFrames(
  posesUrl: string,
  signal?: AbortSignal,
): Promise<RawPoseFrame[] | null> {
  try {
    const res = await fetch(posesUrl, { signal })
    if (!res.ok) return null
    const data: unknown = await res.json()
    if (!Array.isArray(data) || data.length < 8) return null
    return data as RawPoseFrame[]
  } catch {
    return null
  }
}
