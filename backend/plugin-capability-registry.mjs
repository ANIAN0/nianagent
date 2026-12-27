// 能力注册表（独立于 plugin-host.mjs）：声明解析、多提供者默认归属策略、查询与离线只读投影发布。
// 依赖显式注入：{ entries, directory, getDefaults, setDefaults, logs }；不访问 PluginHost 私有状态。
import { join } from "node:path"
import { replaceJson } from "./atomic-file.mjs"
import { check, safeError } from "./plugin-primitives.mjs"
import {
  CAPABILITY_PROJECTION_FILE,
  CAPABILITY_PROJECTION_VERSION,
  isCapabilityName,
  normalizeConsumedCapabilities,
  normalizeProvidedCapabilities,
  rankCapabilityProviders,
} from "@moon/plugin-sdk/capabilities"

export function createCapabilityRegistry({
  entries,
  directory,
  getDefaults = () => ({}),
  setDefaults,
  logs,
}) {
  let publishedSnapshot
  let publishWrite

  function readDefaults() {
    const raw = getDefaults?.()
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  }

  function allProviders(includeInternal) {
    const list = []
    for (const entry of entries.values()) {
      const manifest = entry.manifest
      if (!manifest?.capabilities?.provides?.length) continue
      let provides
      try {
        provides = normalizeProvidedCapabilities(manifest.capabilities.provides)
      } catch {
        continue
      }
      const active =
        entry.enabled === true &&
        entry.state === "active" &&
        !entry.switching &&
        !entry.incompatibleReason &&
        !entry.capabilityDenied
      const launcher = entry.backendBuild?.cli?.["open-application"]
      for (const spec of provides) {
        list.push({
          pluginId: entry.id,
          capability: spec.capability,
          priority: spec.priority,
          kinds: spec.kinds,
          operations: spec.operations,
          enabled: entry.enabled === true,
          active,
          ...(manifest.version ? { version: manifest.version } : {}),
          ...(includeInternal && launcher?.executable
            ? { executable: launcher.executable }
            : {}),
          source: "host",
        })
      }
    }
    return list
  }

  function providers(
    capability,
    { includeInactive = false, includeInternal = false } = {}
  ) {
    if (capability !== undefined) {
      check(
        isCapabilityName(capability),
        `无效的能力标识：${String(capability)}。`
      )
    }
    const defaults = readDefaults()
    const items = allProviders(includeInternal === true).filter(
      (item) =>
        (capability === undefined || item.capability === capability) &&
        (includeInactive || (item.enabled && item.active))
    )
    if (capability !== undefined) {
      return rankCapabilityProviders(items, capability, defaults)
    }
    const grouped = new Map()
    for (const item of items) {
      const bucket = grouped.get(item.capability) ?? []
      bucket.push(item)
      grouped.set(item.capability, bucket)
    }
    const ranked = []
    for (const [name, bucket] of [...grouped.entries()].sort(([a], [b]) =>
      a.localeCompare(b)
    )) {
      ranked.push(...rankCapabilityProviders(bucket, name, defaults))
    }
    return ranked
  }

  function defaultProvider(capability, options = {}) {
    check(
      isCapabilityName(capability),
      `无效的能力标识：${String(capability)}。`
    )
    return providers(capability, options)[0] ?? null
  }

  function providerFor(pluginId, capability, { includeInactive = false } = {}) {
    return (
      providers(capability, { includeInactive }).find(
        (item) => item.pluginId === pluginId
      ) ?? null
    )
  }

  function resolveOperationFor(pluginId, capability, action) {
    const descriptor = providerFor(pluginId, capability, {
      includeInactive: true,
    })
    return descriptor?.operations?.[action]
  }

  function canConsume(callerId, capability) {
    if (!callerId || callerId === "host" || callerId === "workbench")
      return true
    const entry = entries.get(callerId)
    if (!entry?.manifest?.capabilities?.consumes?.length) return false
    try {
      return normalizeConsumedCapabilities(
        entry.manifest.capabilities.consumes
      ).includes(capability)
    } catch {
      return false
    }
  }

  async function setDefaultProvider(capability, pluginId) {
    check(
      isCapabilityName(capability),
      `无效的能力标识：${String(capability)}。`
    )
    const next = { ...readDefaults() }
    if (!pluginId) {
      delete next[capability]
    } else {
      const candidate = providerFor(pluginId, capability, {
        includeInactive: true,
      })
      check(candidate, `插件「${pluginId}」未声明提供能力 ${capability}。`)
      next[capability] = pluginId
    }
    await setDefaults?.(next)
    await publish()
    return {
      capability,
      defaultProvider: next[capability] ?? null,
      providers: providers(capability, { includeInactive: true }),
    }
  }

  function snapshot({ includeInternal = false } = {}) {
    return {
      schemaVersion: CAPABILITY_PROJECTION_VERSION,
      defaults: readDefaults(),
      providers: providers(undefined, {
        includeInactive: true,
        includeInternal,
      }),
    }
  }

  async function publish() {
    // Local backend compatibility until groups 05/06 finish migrating.
    const doc = snapshot({ includeInternal: true })
    const serialized = JSON.stringify(doc)
    if (serialized === publishedSnapshot) return publishWrite
    publishedSnapshot = serialized
    publishWrite = (publishWrite ?? Promise.resolve())
      .then(async () => {
        for (const delay of [0, 100, 400, 1000]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
          if (publishedSnapshot !== serialized) return
          try {
            await replaceJson(join(directory, CAPABILITY_PROJECTION_FILE), doc)
            return
          } catch (error) {
            if (delay === 1000) throw error
          }
        }
      })
      .catch(async (error) => {
        if (publishedSnapshot === serialized) publishedSnapshot = undefined
        await logs
          ?.append({
            source: "capability-registry",
            status: "write_failed",
            error: safeError(error),
          })
          .catch(() => {})
      })
    return publishWrite
  }

  return {
    providers,
    defaultProvider,
    providerFor,
    resolveOperationFor,
    canConsume,
    setDefaultProvider,
    snapshot,
    publish,
  }
}
