import { readSavedJson } from "./plugin-sdk/json-file.mjs"
import { join } from "node:path"

export const workbenchSettingsFile = (plugins) =>
  join(plugins, "workbench-settings.json")

async function readSettings(file) {
  try {
    const value = await readSavedJson(file, undefined, "工作台端口")
    if (value === undefined) return null
    if (
      !Number.isSafeInteger(value?.revision) ||
      value.revision < 0 ||
      !Number.isInteger(value.port) ||
      value.port < 1024 ||
      value.port > 65535
    )
      throw new Error("配置字段无效")
    return { port: value.port, revision: value.revision }
  } catch (error) {
    throw new Error(`工作台端口配置无法读取，原文件已保留：${file}`, {
      cause: error,
    })
  }
}

export async function readWorkbenchSettings(plugins) {
  return (
    (await readSettings(workbenchSettingsFile(plugins))) ??
    (await readSettings(join(plugins, "notes-workbench", "settings.json"))) ??
    (await readSettings(join(plugins, "skill-workbench", "settings.json"))) ?? {
      port: 19830,
      revision: 0,
    }
  )
}
