const pluginIdPattern = /^[a-z][a-z0-9-]{0,63}$/

export const RESOURCE_REF_VERSION = 1

export const RESOURCE_RESOLVE_PURPOSES = Object.freeze([
  "preview",
  "read",
  "attach",
  "open",
])

export const RESOURCE_RESOLVE_STATUSES = Object.freeze([
  "available",
  "moved",
  "missing",
  "disabled",
  "modified",
  "ambiguous",
  "offline",
  "error",
])

const purposeSet = new Set(RESOURCE_RESOLVE_PURPOSES)
const statusSet = new Set(RESOURCE_RESOLVE_STATUSES)

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

const nonEmptyString = (value, max = 4096) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max

export function isResourceRef(value) {
  if (!isRecord(value)) return false
  if (value.version !== RESOURCE_REF_VERSION) return false
  if (
    typeof value.provider !== "string" ||
    !pluginIdPattern.test(value.provider)
  )
    return false
  if (!nonEmptyString(value.kind, 128)) return false
  if (!nonEmptyString(value.id, 2048)) return false
  if (value.revision !== undefined && !nonEmptyString(value.revision, 512))
    return false
  if (value.snapshot !== undefined) {
    if (!isRecord(value.snapshot)) return false
    if (!nonEmptyString(value.snapshot.title, 512)) return false
    if (
      value.snapshot.mimeType !== undefined &&
      !nonEmptyString(value.snapshot.mimeType, 256)
    )
      return false
    if (
      value.snapshot.thumbnail !== undefined &&
      typeof value.snapshot.thumbnail !== "string"
    )
      return false
  }
  return true
}

export function validateResourceRef(value) {
  if (!isResourceRef(value)) {
    throw new TypeError(
      "无效的 ResourceRef：需要 { version: 1, provider, kind, id, revision?, snapshot? }。"
    )
  }
  return value
}

export function createResourceRef({ provider, kind, id, revision, snapshot }) {
  const ref = {
    version: RESOURCE_REF_VERSION,
    provider,
    kind,
    id,
    ...(revision ? { revision } : {}),
    ...(snapshot
      ? {
          snapshot: {
            title: snapshot.title,
            ...(snapshot.mimeType ? { mimeType: snapshot.mimeType } : {}),
            ...(snapshot.thumbnail ? { thumbnail: snapshot.thumbnail } : {}),
          },
        }
      : {}),
  }
  return validateResourceRef(ref)
}

export function validateResourcePurpose(purpose) {
  if (typeof purpose !== "string" || !purposeSet.has(purpose)) {
    throw new TypeError(
      `无效的资源解析用途：${String(purpose)}（允许 preview | read | attach | open）。`
    )
  }
  return purpose
}

export function isResourceUsableStatus(status) {
  return status === "available" || status === "moved"
}

export function validateResourceResolveResult(result) {
  if (!isRecord(result)) {
    throw new TypeError("资源解析结果必须是对象。")
  }
  if (typeof result.status !== "string" || !statusSet.has(result.status)) {
    throw new TypeError(`无效的资源解析状态：${String(result.status)}。`)
  }
  validateResourceRef(result.ref)
  validateResourcePurpose(result.purpose)
  return result
}

/**
 * Aligns an existing Moon MaterialReference to a stable ResourceRef card.
 * Core materials use provider "moon-materials" by default.
 */
export function resourceRefFromMaterial(material, provider = "moon-materials") {
  if (!isRecord(material) || !nonEmptyString(material.id, 2048)) {
    throw new TypeError("无效的 MaterialReference，无法转换为 ResourceRef。")
  }
  const title = nonEmptyString(material.name, 512) ? material.name : material.id
  return createResourceRef({
    provider,
    kind: nonEmptyString(material.type, 128) ? material.type : "file",
    id: material.id,
    snapshot: {
      title,
      ...(nonEmptyString(material.mimeType, 256)
        ? { mimeType: material.mimeType }
        : {}),
      ...(typeof material.thumbnail === "string" && material.thumbnail
        ? { thumbnail: material.thumbnail }
        : {}),
    },
  })
}

/**
 * Converts a resolved ResourceRef back to a MaterialReference-compatible shape
 * for Moon chat attachment / material pipelines.
 */
export function materialFromResolvedResource(resolved) {
  validateResourceResolveResult(resolved)
  const usable = isResourceUsableStatus(resolved.status)
  const type = ["file", "directory", "image", "skill", "selection"].includes(
    resolved.ref.kind
  )
    ? resolved.ref.kind
    : "file"
  return {
    id: `${resolved.ref.provider}:${resolved.ref.id}`,
    name: resolved.ref.snapshot?.title || resolved.ref.id,
    kind: type === "skill" ? "Skill" : "附件",
    type,
    status: usable ? "ready" : "failed",
    source: resolved.path || resolved.url || resolved.ref.id,
    ...(resolved.mimeType || resolved.ref.snapshot?.mimeType
      ? { mimeType: resolved.mimeType || resolved.ref.snapshot?.mimeType }
      : {}),
    ...(typeof resolved.size === "number" && resolved.size >= 0
      ? { bytes: resolved.size }
      : {}),
    ...(resolved.ref.snapshot?.thumbnail
      ? { thumbnail: resolved.ref.snapshot.thumbnail }
      : {}),
    ...(!usable
      ? {
          error: resolved.message || `资源不可用（${resolved.status}）`,
          retryable: ["offline", "error"].includes(resolved.status),
        }
      : {}),
  }
}

/**
 * Extracts or wraps a ResourceRef from a PluginDelivery record.
 * If delivery.payload JSON embeds `resourceRef`, validates and returns it;
 * otherwise synthesizes a stable reference pointing back to the delivery origin.
 */
export function resourceRefFromDelivery(delivery) {
  if (!isRecord(delivery)) {
    throw new TypeError("无效的 PluginDelivery，无法转换为 ResourceRef。")
  }
  if (typeof delivery.payload === "string" && delivery.payload.trim()) {
    try {
      const parsed = JSON.parse(delivery.payload)
      if (isResourceRef(parsed?.resourceRef)) return parsed.resourceRef
    } catch {
      /* Fall back to delivery identity card. */
    }
  }
  const provider =
    typeof delivery.pluginId === "string" &&
    pluginIdPattern.test(delivery.pluginId)
      ? delivery.pluginId
      : "moon-delivery"
  const kind = nonEmptyString(delivery.kind, 128) ? delivery.kind : "delivery"
  const id = nonEmptyString(delivery.originId, 2048)
    ? delivery.originId
    : `${kind}:${delivery.version ?? 1}`
  const title = nonEmptyString(delivery.summary, 512)
    ? delivery.summary.slice(0, 512)
    : nonEmptyString(delivery.source, 512)
      ? delivery.source
      : kind
  return createResourceRef({
    provider,
    kind,
    id,
    revision:
      delivery.version !== undefined ? String(delivery.version) : undefined,
    snapshot: { title },
  })
}
