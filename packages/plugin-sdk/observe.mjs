import { isCapabilityName } from "./capabilities.mjs"

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

export const OBSERVE_EVENT_TYPES = Object.freeze({
  SNAPSHOT: "snapshot",
  STATUS: "status",
  CLOSED: "closed",
})

export function isObserveTopic(value) {
  return isCapabilityName(value)
}

export function parseObserveTopic(topic) {
  if (!isObserveTopic(topic)) {
    throw new TypeError(`无效的观察主题：${String(topic)}。`)
  }
  const dot = topic.indexOf(".")
  return {
    topic,
    namespace: topic.slice(0, dot),
    kind: topic.slice(dot + 1),
  }
}

export function normalizeObserveEvent(event) {
  if (!isRecord(event) || typeof event.type !== "string" || !event.type.trim()) {
    throw new TypeError("观察事件必须是包含非空 type 字段的对象。")
  }
  return {
    ...event,
    type: event.type.trim(),
  }
}

/**
 * Resolve a provider for an observe topic via Capability Registry:
 * 1. Exact capability match on `topic` (e.g. "sessions.recent")
 * 2. Namespace observe capability `<namespace>.observe` (e.g. "sessions.observe")
 *    whose `kinds` is empty or includes `<kind>` (e.g. "recent").
 */
export function resolveObserveProvider(
  capabilityRegistry,
  topic,
  { targetPluginId, includeInactive = false } = {}
) {
  const { namespace, kind } = parseObserveTopic(topic)
  const observeCapability = `${namespace}.observe`
  const matchesKind = (descriptor) =>
    !descriptor.kinds?.length || descriptor.kinds.includes(kind)

  if (targetPluginId) {
    const exact = capabilityRegistry.providerFor(targetPluginId, topic, {
      includeInactive,
    })
    if (exact) return { provider: exact, capability: topic }
    const scoped = capabilityRegistry.providerFor(
      targetPluginId,
      observeCapability,
      { includeInactive }
    )
    if (scoped && matchesKind(scoped)) {
      return { provider: scoped, capability: observeCapability }
    }
    return null
  }

  const exactDefault = capabilityRegistry.defaultProvider(topic, {
    includeInactive,
  })
  if (exactDefault) return { provider: exactDefault, capability: topic }

  const candidates = capabilityRegistry.providers(observeCapability, {
    includeInactive,
  })
  const matched = candidates.find(matchesKind)
  if (matched) return { provider: matched, capability: observeCapability }
  return null
}
