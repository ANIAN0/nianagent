import type {
  PluginDescriptor,
  PluginPackageTask,
} from "@/contracts/rpc.generated"
import {
  pluginConfigurationErrors,
  readPluginConfiguration,
} from "./plugin-config-form"

/** 包任务进行中：列表行以阶段替代常规状态，任务终态后回落。 */
export const TASK_ACTIVE_PHASES = ["running", "applying", "cancelling"]
export function taskLabel(task?: PluginPackageTask) {
  if (!task || !TASK_ACTIVE_PHASES.includes(task.phase)) return ""
  if (task.phase === "applying") return "正在应用…"
  if (task.phase === "cancelling") return "正在取消…"
  if (task.action === "build") return "正在构建…"
  if (task.action === "remove") return "正在卸载…"
  return task.action === "update" ? "正在更新…" : "正在安装…"
}

export type ConfigurationDraft = ReturnType<typeof readPluginConfiguration> & {
  source: string
  savedValue: string
  savedSchema: string
  conflict: boolean
  jsonText: Record<string, string>
}
export function readConfigurationDraft(
  plugin: PluginDescriptor
): ConfigurationDraft {
  const saved = readPluginConfiguration(
    plugin.configurationSchema,
    plugin.configuration
  )
  const savedValue = JSON.stringify(saved.configuration)
  const savedSchema = JSON.stringify(saved.schema)
  return {
    ...saved,
    source: JSON.stringify([savedSchema, savedValue]),
    savedValue,
    savedSchema,
    conflict: false,
    jsonText: Object.create(null),
  }
}
export function reconcileDrafts(
  plugins: PluginDescriptor[],
  drafts: Record<string, ConfigurationDraft>
) {
  const next: Record<string, ConfigurationDraft> = Object.create(null)
  for (const plugin of plugins) {
    const previous = drafts[plugin.id]
    try {
      const saved = readConfigurationDraft(plugin)
      if (!previous) {
        next[plugin.id] = saved
        continue
      }
      if (previous.source === saved.source) {
        next[plugin.id] = previous
        continue
      }
      const draftValue = JSON.stringify(previous.configuration)
      const clean = !draftChanged(previous)
      const matches =
        draftValue === saved.savedValue &&
        previous.savedSchema === saved.savedSchema &&
        !pluginConfigurationErrors(
          previous.schema,
          previous.configuration,
          previous.jsonText
        ).length
      next[plugin.id] =
        clean || matches
          ? saved
          : { ...previous, source: saved.source, conflict: true }
    } catch {
      // A damaged descriptor must not discard an existing local draft.
      if (previous) next[plugin.id] = previous
    }
  }
  return next
}
export type PluginStatusTone =
  | "active"
  | "muted"
  | "destructive"
  | "warning"
  | "pending"

export type NormalizedPluginStatus = {
  label: string
  tone: PluginStatusTone
}

export const pluginIdentity = (plugin: PluginDescriptor) =>
  plugin.stableId ?? plugin.id
export const isBase = (plugin: PluginDescriptor) =>
  !!plugin.workbenchService || pluginIdentity(plugin) === "moon-workbench"
export const needsBase = (plugin: PluginDescriptor) =>
  !!plugin.workbenchModule || !!plugin.dependencies?.includes("moon-workbench")

export function pluginState(plugin: PluginDescriptor) {
  const linked = !!(plugin.development || plugin.savedDevelopment)
  const development = plugin.activeSource === "development"
  const installed = plugin.baseInstalled
  const invalid =
    !!plugin.development &&
    !development &&
    !plugin.safeMode &&
    !!plugin.buildError
  const usable = plugin.installed && (installed || development)
  return {
    installed,
    development,
    linked,
    invalid,
    usable,
    source: development ? "开发版" : installed ? "正式版" : "未安装",
    runtime: pluginNormalizedStatus(plugin),
  }
}

export function pluginNormalizedStatus(
  plugin: PluginDescriptor,
  task?: PluginPackageTask
): NormalizedPluginStatus {
  const activeTask = taskLabel(task)
  if (activeTask) return { label: activeTask, tone: "pending" }
  if (!plugin.installed) return { label: "待安装", tone: "warning" }
  if (plugin.state === "incompatible")
    return { label: "版本不兼容", tone: "warning" }
  if (plugin.state === "failed") return { label: "异常", tone: "destructive" }
  if (plugin.state === "loading") return { label: "正在启用", tone: "pending" }
  if (plugin.state === "stopping") return { label: "正在停用", tone: "pending" }
  if (plugin.state === "active") return { label: "已启用", tone: "active" }
  if (plugin.enabled && needsBase(plugin))
    return { label: "等待基座", tone: "warning" }
  return { label: "已停用", tone: "muted" }
}

export function configurationReadable(plugin: PluginDescriptor) {
  try {
    readPluginConfiguration(plugin.configurationSchema, plugin.configuration)
    return true
  } catch {
    return false
  }
}

export function repositoryUrl(value?: string) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.href
  } catch {
    return undefined
  }
}

export function visiblePluginMessage(message: string, developerMode: boolean) {
  if (
    !developerMode &&
    /本机产物|开发目录|开发服务|开发构建|开发关联|启动命令|(?:^|\W)pnpm(?:\W|$)/i.test(
      message
    )
  )
    return "插件操作未完成，请核对插件状态后重试。"
  return message
}
export function draftChanged(draft: ConfigurationDraft | undefined) {
  return (
    !!draft &&
    (draft.conflict ||
      JSON.stringify(draft.configuration) !== draft.savedValue ||
      Object.keys(draft.jsonText).length > 0)
  )
}
