// 动作插件中央注册表：所有动作插件在此统一登记，界面、分析管线与导出器全部按插件动态驱动。

import { overheadPressPlugin } from './overhead-press.ts'
import { rdlPlugin } from './rdl.ts'
import type { ExercisePlugin } from './types.ts'

export const EXERCISE_PLUGINS: readonly ExercisePlugin[] = [
  overheadPressPlugin,
  rdlPlugin,
] as const

export function getExercisePlugin(id: string): ExercisePlugin {
  return EXERCISE_PLUGINS.find((plugin) => plugin.id === id) ?? overheadPressPlugin
}

export function listExercisePlugins(): readonly ExercisePlugin[] {
  return EXERCISE_PLUGINS
}
