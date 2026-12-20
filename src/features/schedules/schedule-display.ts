import type {
  ScheduleRun,
  ScheduleTask,
  ScheduleTiming,
} from "@/contracts/rpc.generated"

export const timingNames: Record<ScheduleTiming["kind"], string> = {
  manual: "仅手动",
  at: "单次",
  every: "固定间隔",
  daily: "每天",
  weekly: "每周",
  cron: "自定义 Cron",
}

export const taskStateNames: Record<ScheduleTask["state"], string> = {
  manual: "仅手动",
  active: "已启用",
  paused: "已暂停",
  ended: "已结束",
}

export const runStatusNames: Record<ScheduleRun["status"], string> = {
  cancelled: "已取消",
  preparing: "准备中",
  running: "运行中",
  waiting: "等待审批",
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
  unknown: "结果待核对",
  skipped: "已跳过",
}

export const weekDays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]

export function formatScheduleTime(value: string | null, timeZone?: string) {
  if (!value) return "—"
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(value))
}

export function describeTiming(timing: ScheduleTiming) {
  switch (timing.kind) {
    case "manual":
      return "仅手动"
    case "at":
      return `${timing.date} ${timing.time} · ${timing.timeZone}`
    case "every":
      return `每 ${timing.minutes} 分钟`
    case "daily":
      return `每天 ${timing.time} · ${timing.timeZone}`
    case "weekly":
      return `${timing.weekdays.map((day) => weekDays[day - 1]).join("、")} ${timing.time} · ${timing.timeZone}`
    case "cron":
      return `${timing.expression} · ${timing.timeZone}`
  }
}
