import { readFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

const capabilityNamePattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
const operationNamePattern = /^[A-Za-z0-9_-]{1,128}$/
const pluginIdPattern = /^[a-z][a-z0-9-]{0,63}$/

export const CAPABILITY_PROJECTION_FILE = "capability-registry.json"
export const CAPABILITY_PROJECTION_VERSION = 1

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

export function isCapabilityName(value) {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    capabilityNamePattern.test(value)
  )
}

export function normalizeProvidedCapability(entry) {
  if (typeof entry === "string") {
    if (!isCapabilityName(entry))
      throw new TypeError(`无效的能力标识：${entry}。`)
    return {
      capability: entry,
      priority: 0,
      kinds: [],
      operations: {},
    }
  }
  if (!isRecord(entry) || !isCapabilityName(entry.capability)) {
    throw new TypeError("无效的能力提供声明（provides）。")
  }
  const priority =
    entry.priority === undefined
      ? 0
      : Number.isInteger(entry.priority) &&
          entry.priority >= -1000 &&
          entry.priority <= 1000
        ? entry.priority
        : (() => {
            throw new TypeError("能力优先级须为 -1000 到 1000 的整数。")
          })()
  const kinds =
    entry.kinds === undefined
      ? []
      : Array.isArray(entry.kinds) &&
          entry.kinds.length <= 32 &&
          entry.kinds.every((k) => typeof k === "string" && k.trim().length > 0)
        ? [...new Set(entry.kinds)]
        : (() => {
            throw new TypeError("能力声明的 kinds 无效。")
          })()
  const operations = {}
  if (entry.operations !== undefined) {
    if (!isRecord(entry.operations))
      throw new TypeError("能力声明的 operations 必须是对象。")
    for (const [action, opName] of Object.entries(entry.operations)) {
      if (
        !operationNamePattern.test(action) ||
        typeof opName !== "string" ||
        !operationNamePattern.test(opName)
      ) {
        throw new TypeError(`能力操作映射无效：${action} -> ${String(opName)}。`)
      }
      operations[action] = opName
    }
  }
  return {
    capability: entry.capability,
    priority,
    kinds,
    operations,
  }
}

export function normalizeProvidedCapabilities(provides) {
  if (provides === undefined) return []
  if (!Array.isArray(provides) || provides.length > 64) {
    throw new TypeError("插件清单 capabilities.provides 必须是数组（最多 64 项）。")
  }
  const normalized = provides.map(normalizeProvidedCapability)
  const seen = new Set()
  for (const item of normalized) {
    if (seen.has(item.capability)) {
      throw new TypeError(
        `插件清单 capabilities.provides 存在重复能力：${item.capability}。`
      )
    }
    seen.add(item.capability)
  }
  return normalized
}

export function normalizeConsumedCapabilities(consumes) {
  if (consumes === undefined) return []
  if (
    !Array.isArray(consumes) ||
    consumes.length > 64 ||
    !consumes.every(isCapabilityName)
  ) {
    throw new TypeError("插件清单 capabilities.consumes 无效。")
  }
  if (new Set(consumes).size !== consumes.length) {
    throw new TypeError("插件清单 capabilities.consumes 存在重复。")
  }
  return [...consumes]
}

export function rankCapabilityProviders(providers, capability, defaults = {}) {
  const preferred = defaults?.[capability]
  return [...providers]
    .filter((item) => item.capability === capability)
    .sort((a, b) => {
      const aDefault = a.pluginId === preferred ? 1 : 0
      const bDefault = b.pluginId === preferred ? 1 : 0
      if (aDefault !== bDefault) return bDefault - aDefault
      const aActive = a.enabled && a.active ? 1 : 0
      const bActive = b.enabled && b.active ? 1 : 0
      if (aActive !== bActive) return bActive - aActive
      const aPrio = a.priority ?? 0
      const bPrio = b.priority ?? 0
      if (aPrio !== bPrio) return bPrio - aPrio
      return a.pluginId.localeCompare(b.pluginId)
    })
}

/**
 * Read-only local projection reader for disconnected Workbench or standalone callers.
 * Mirrors native-applications.json / readRegisteredProjects: never initializes host state.
 */
export async function readCapabilityProjection(directory) {
  if (typeof directory !== "string" || !isAbsolute(directory)) {
    throw new TypeError("能力投影目录必须是绝对路径。")
  }
  let text
  try {
    text = await readFile(join(directory, CAPABILITY_PROJECTION_FILE), "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
  const doc = JSON.parse(text)
  if (
    !isRecord(doc) ||
    doc.schemaVersion !== CAPABILITY_PROJECTION_VERSION ||
    !Array.isArray(doc.providers)
  ) {
    throw new Error("能力注册表投影格式不兼容。")
  }
  const defaults = isRecord(doc.defaults) ? doc.defaults : {}
  const providers = doc.providers
    .filter(
      (item) =>
        isRecord(item) &&
        typeof item.pluginId === "string" &&
        pluginIdPattern.test(item.pluginId) &&
        isCapabilityName(item.capability)
    )
    .map((item) => ({
      pluginId: item.pluginId,
      capability: item.capability,
      priority: Number.isInteger(item.priority) ? item.priority : 0,
      kinds: Array.isArray(item.kinds) ? item.kinds : [],
      operations: isRecord(item.operations) ? item.operations : {},
      enabled: item.enabled === true,
      active: item.active === true,
      ...(typeof item.version === "string" ? { version: item.version } : {}),
      ...(typeof item.executable === "string"
        ? { executable: item.executable }
        : {}),
      source: "projection",
    }))
  return {
    schemaVersion: CAPABILITY_PROJECTION_VERSION,
    defaults,
    providers,
  }
}
