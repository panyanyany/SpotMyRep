// 工作区主界面：挂载 SpotMyRep 1:1 动作遥测驾驶舱与多页报告工作台。
import { createFileRoute } from '@tanstack/react-router'
import { SpotMyRepStudio } from '#/components/analyzer/SpotMyRepStudio'

export const Route = createFileRoute('/{-$locale}/dashboard/')({
  component: DashboardIndexPage,
})

function DashboardIndexPage() {
  return <SpotMyRepStudio />
}
