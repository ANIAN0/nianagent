// 资源解析调度器（独立于 plugin-host.mjs）：校验 ResourceRef，按需唤醒提供者执行 resolve(ref, { purpose })。
// 显式返回 available / moved / missing / disabled / modified / ambiguous / offline / error 状态，不崩溃。
import { check } from "./plugin-primitives.mjs"
import {
  RESOURCE_RESOLVE_PURPOSES,
  materialFromResolvedResource,
  resourceRefFromDelivery,
  resourceRefFromMaterial,
  validateResourcePurpose,
  validateResourceRef,
  validateResourceResolveResult,
} from "@moon/plugin-sdk/resource-ref"

export {
  RESOURCE_RESOLVE_PURPOSES,
  materialFromResolvedResource,
  resourceRefFromDelivery,
  resourceRefFromMaterial,
}

export function createResourceResolver({
  entries,
  capabilityRegistry,
  wakeAndCall,
}) {
  const capability = "resource.resolve"

  function checkConsumer({ callerId = "host" } = {}) {
    check(
      capabilityRegistry.canConsume(callerId, capability),
      `插件「${callerId}」未声明消费能力 ${capability}。`
    )
  }

  function providerStateError(ref, purpose) {
    const entry = entries.get(ref.provider)
    if (!entry) {
      return {
        status: "missing",
        ref,
        purpose,
        message: `资源提供者「${ref.provider}」未安装或不存在。`,
      }
    }
    if (!entry.enabled || entry.state !== "active" || entry.switching) {
      return {
        status: "disabled",
        ref,
        purpose,
        message: `资源提供者「${ref.provider}」已停用或未就绪。`,
      }
    }
    return null
  }

  async function resolve(ref, options = {}, signal) {
    checkConsumer(options ?? {})
    validateResourceRef(ref)
    const purpose = validateResourcePurpose(options?.purpose ?? "read")
    const unavailable = providerStateError(ref, purpose)
    if (unavailable) return unavailable

    const opName = capabilityRegistry.resolveOperationFor(
      ref.provider,
      capability,
      "resolve"
    )
    if (!opName) {
      return {
        status: "error",
        ref,
        purpose,
        message: `提供者「${ref.provider}」未声明 resource.resolve 的 resolve 操作。`,
      }
    }

    try {
      const payload = {
        ref,
        purpose,
        ...(options?.maxEdge !== undefined ? { maxEdge: options.maxEdge } : {}),
      }
      const raw = await wakeAndCall(ref.provider, opName, payload, signal)
      return validateResourceResolveResult(raw)
    } catch (error) {
      if (signal?.aborted) throw error
      return {
        status: "error",
        ref,
        purpose,
        message:
          error instanceof Error && error.message
            ? error.message
            : "资源解析失败。",
      }
    }
  }

  async function resolveMany(refs, options = {}, signal) {
    checkConsumer(options ?? {})
    if (!Array.isArray(refs) || refs.length > 256) {
      throw new TypeError("批量资源解析需要 0 至 256 个 ResourceRef。")
    }
    const purpose = validateResourcePurpose(options?.purpose ?? "read")
    if (!refs.length) return []
    refs.forEach(validateResourceRef)

    const results = Array.from({ length: refs.length })
    const byProvider = new Map()
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i]
      const unavailable = providerStateError(ref, purpose)
      if (unavailable) {
        results[i] = unavailable
        continue
      }
      const group = byProvider.get(ref.provider) ?? []
      group.push({ index: i, ref })
      byProvider.set(ref.provider, group)
    }

    for (const [provider, group] of byProvider) {
      const batchOp = capabilityRegistry.resolveOperationFor(
        provider,
        capability,
        "resolveMany"
      )

      if (batchOp) {
        try {
          const raw = await wakeAndCall(
            provider,
            batchOp,
            {
              refs: group.map((item) => item.ref),
              purpose,
              ...(options?.maxEdge !== undefined
                ? { maxEdge: options.maxEdge }
                : {}),
            },
            signal
          )
          const items = Array.isArray(raw?.items)
            ? raw.items
            : Array.isArray(raw)
              ? raw
              : null
          if (items && items.length === group.length) {
            for (let j = 0; j < group.length; j++) {
              try {
                results[group[j].index] = validateResourceResolveResult(
                  items[j]
                )
              } catch {
                results[group[j].index] = {
                  status: "error",
                  ref: group[j].ref,
                  purpose,
                  message: "资源提供者返回了无效的解析结果。",
                }
              }
            }
            continue
          }
        } catch (error) {
          if (signal?.aborted) throw error
          /* Fall back to single resolve below if batch operation is unavailable. */
        }
      }

      for (const item of group) {
        results[item.index] = await resolve(item.ref, options, signal)
      }
    }

    return results
  }

  return {
    resolve,
    resolveMany,
  }
}
