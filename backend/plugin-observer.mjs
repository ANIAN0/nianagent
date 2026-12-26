// 受控点对点观察调度器（独立于 plugin-host.mjs）：
// 仅在存在活跃消费者时建连，消费者取消/关闭或提供者停用时立即释放，不做通用跨进程 Event Bus。
import { check, safeError } from "./plugin-primitives.mjs"
import {
  isObserveTopic,
  normalizeObserveEvent,
  OBSERVE_EVENT_TYPES,
  resolveObserveProvider,
} from "@moon/plugin-sdk/observe"

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

export function createPluginObserver({
  entries,
  capabilityRegistry,
  getApplication,
  logs,
}) {
  const subscriptions = new Map()
  let sequence = 0

  async function runCleanup(sub) {
    if (sub.cleaned || !sub.cleanup) return
    sub.cleaned = true
    try {
      await sub.cleanup()
    } catch (error) {
      await logs
        ?.append({
          source: "plugin-observer",
          status: "cleanup_failed",
          topic: sub.topic,
          provider: sub.providerId,
          error: safeError(error),
        })
        .catch(() => {})
    }
  }

  async function releaseSubscription(id, notifyReason) {
    const sub = subscriptions.get(id)
    if (!sub) return
    sub.released = true
    subscriptions.delete(id)
    sub.signal?.removeEventListener("abort", sub.onAbort)
    if (!sub.controller.signal.aborted) {
      sub.controller.abort()
    }
    await runCleanup(sub)
    if (notifyReason) {
      try {
        sub.onChange({
          type: OBSERVE_EVENT_TYPES.CLOSED,
          reason: notifyReason,
        })
      } catch {
        // Consumer callback errors cannot break cleanup.
      }
    }
  }

  async function observe(callerId, topic, params = {}, options = {}) {
    check(isObserveTopic(topic), `无效的观察主题：${String(topic)}。`)
    check(
      params === undefined || isRecord(params),
      "观察参数必须是 JSON 对象。"
    )
    check(isRecord(options), "观察选项必须是对象。")
    const { signal, targetPluginId, onChange } = options
    check(typeof onChange === "function", "观察选项必须提供 onChange 回调。")
    signal?.throwIfAborted()

    const resolved = resolveObserveProvider(capabilityRegistry, topic, {
      targetPluginId,
      includeInactive: true,
    })
    check(
      resolved,
      targetPluginId
        ? `插件「${targetPluginId}」未提供观察主题「${topic}」。`
        : `未找到提供观察主题「${topic}」的插件。`
    )
    const { provider, capability } = resolved
    check(
      capabilityRegistry.canConsume(callerId, capability),
      `插件「${callerId}」未声明消费能力 ${capability}。`
    )
    check(
      provider.enabled && provider.active,
      `观察提供者「${provider.pluginId}」已停用或未就绪。`
    )

    const targetEntry = entries.get(provider.pluginId)
    check(
      targetEntry?.enabled && targetEntry.state === "active",
      `观察提供者「${provider.pluginId}」未处于运行状态。`
    )

    const id = `obs-${++sequence}`
    const controller = new AbortController()
    const onAbort = () => {
      void releaseSubscription(id)
    }
    signal?.addEventListener("abort", onAbort, { once: true })

    const record = {
      id,
      callerId: callerId || "host",
      providerId: provider.pluginId,
      topic,
      capability,
      startedAt: new Date().toISOString(),
      controller,
      signal,
      onAbort,
      onChange,
      released: false,
      cleaned: false,
      cleanup: undefined,
    }
    subscriptions.set(id, record)

    try {
      const application = await getApplication(
        provider.pluginId,
        controller.signal
      )
      check(
        typeof application?.observe === "function",
        `插件「${provider.pluginId}」未实现观察接口 observe()。`
      )
      if (controller.signal.aborted || !subscriptions.has(id)) {
        await releaseSubscription(id)
        return {
          id,
          topic,
          provider: provider.pluginId,
          capability,
          close: () => releaseSubscription(id),
        }
      }

      const emit = (rawEvent) => {
        if (controller.signal.aborted || !subscriptions.has(id)) return
        let event
        try {
          event = normalizeObserveEvent(rawEvent)
        } catch {
          return
        }
        try {
          onChange(event)
        } catch {
          // Consumer listener error must not crash the provider stream.
        }
      }

      const cleanup = await application.observe(topic, params ?? {}, {
        signal: controller.signal,
        emit,
      })
      if (typeof cleanup === "function") {
        record.cleanup = cleanup
      }
      if (record.released || controller.signal.aborted) {
        await runCleanup(record)
      }
    } catch (error) {
      await releaseSubscription(id)
      throw error
    }

    return {
      id,
      topic,
      provider: provider.pluginId,
      capability,
      close: () => releaseSubscription(id),
    }
  }

  async function closeForCaller(callerId) {
    const ids = [...subscriptions.values()]
      .filter((sub) => sub.callerId === callerId)
      .map((sub) => sub.id)
    await Promise.allSettled(ids.map((id) => releaseSubscription(id)))
  }

  async function closeForProvider(providerId, reason = "观察提供者已停止。") {
    const ids = [...subscriptions.values()]
      .filter((sub) => sub.providerId === providerId)
      .map((sub) => sub.id)
    await Promise.allSettled(ids.map((id) => releaseSubscription(id, reason)))
  }

  async function closeAll(reason = "宿主已关闭。") {
    const ids = [...subscriptions.keys()]
    await Promise.allSettled(ids.map((id) => releaseSubscription(id, reason)))
  }

  function snapshot() {
    return [...subscriptions.values()].map(
      ({ id, callerId, providerId, topic, capability, startedAt }) => ({
        id,
        callerId,
        providerId,
        topic,
        capability,
        startedAt,
      })
    )
  }

  return {
    observe,
    closeForCaller,
    closeForProvider,
    closeAll,
    snapshot,
  }
}
