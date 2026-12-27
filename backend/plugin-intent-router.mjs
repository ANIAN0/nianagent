// 点对点 Intent Router + openWorkbenchPage 上下文传递（独立于 plugin-host.mjs）。
// 按需唤醒目标能力提供者并传递上下文载荷；明确不做通用 Event Bus，也不做 host.observe。
import { check } from "./plugin-primitives.mjs"
import { isCapabilityName } from "@moon/plugin-sdk/capabilities"

const MAX_CONTEXT_BYTES = 4096

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

export function encodeWorkbenchPageContext(context) {
  if (context === undefined || context === null) return ""
  check(isRecord(context), "页面上下文必须是 JSON 对象。")
  const encoded = Buffer.from(JSON.stringify(context), "utf8").toString(
    "base64url"
  )
  check(
    encoded.length <= MAX_CONTEXT_BYTES,
    "页面上下文载荷过大（上限 4 KiB）。"
  )
  return encoded
}

export function attachWorkbenchPageContext(rawUrl, context) {
  const encoded = encodeWorkbenchPageContext(context)
  if (!encoded) return rawUrl
  const url = new URL(rawUrl)
  url.searchParams.set("moonContext", encoded)
  if (typeof context.workspaceId === "string" && context.workspaceId.trim()) {
    url.searchParams.set("workspaceId", context.workspaceId.trim())
  }
  if (typeof context.intent === "string" && context.intent.trim()) {
    url.searchParams.set("intent", context.intent.trim())
  }
  return url.href
}

export function createIntentRouter({
  capabilityRegistry,
  wakeAndCall,
  openWorkbenchPage,
}) {
  async function dispatch(intent, signal) {
    check(isRecord(intent), "意图请求必须是对象。")
    const {
      capability,
      action,
      targetPluginId,
      payload = {},
      context,
      openPage,
      callerId = "host",
    } = intent

    check(
      typeof capability === "string" && isCapabilityName(capability),
      `意图路由必须指定有效的 capability 标识：${String(capability ?? "")}。`
    )
    check(
      capabilityRegistry.canConsume(callerId, capability),
      `插件「${callerId}」未声明消费能力 ${capability}。`
    )

    const provider = targetPluginId
      ? capabilityRegistry.providerFor(targetPluginId, capability, {
          includeInactive: true,
        })
      : capabilityRegistry.defaultProvider(capability, {
          includeInactive: true,
        })

    if (!provider) {
      return {
        ok: false,
        status: "provider_unavailable",
        capability,
        provider: targetPluginId ?? null,
        message: targetPluginId
          ? `插件「${targetPluginId}」未声明提供能力「${capability}」。`
          : `未找到提供能力「${capability}」的插件。`,
      }
    }

    if (!provider.enabled || !provider.active) {
      return {
        ok: false,
        status: "provider_disabled",
        capability: capability ?? "",
        provider: provider.pluginId,
        message: `能力提供者「${provider.pluginId}」已停用或未就绪。`,
      }
    }

    if (openPage || action === "openPage") {
      const pageId =
        (isRecord(openPage) && typeof openPage.pageId === "string"
          ? openPage.pageId
          : undefined) || "workbench"
      const pageContext = isRecord(openPage?.context)
        ? openPage.context
        : context
      const page = await openWorkbenchPage(
        provider.pluginId,
        pageId,
        signal,
        undefined,
        undefined,
        pageContext
      )
      return {
        ok: true,
        status: "ok",
        capability: capability ?? "",
        provider: provider.pluginId,
        data: page,
      }
    }

    check(
      typeof action === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(action),
      "意图路由需要有效的 action 名称。"
    )
    const operationName = provider.operations?.[action]
    check(
      typeof operationName === "string" && operationName.length > 0,
      `能力提供者「${provider.pluginId}」未在能力「${capability}」中声明动作「${action}」的操作映射。`
    )
    const requestPayload =
      context !== undefined
        ? { ...(isRecord(payload) ? payload : {}), _intentContext: context }
        : isRecord(payload)
          ? payload
          : {}
    const data = await wakeAndCall(
      provider.pluginId,
      operationName,
      requestPayload,
      signal
    )
    return {
      ok: true,
      status: "ok",
      capability: capability ?? "",
      provider: provider.pluginId,
      operation: operationName,
      data,
    }
  }

  return {
    dispatch,
  }
}
