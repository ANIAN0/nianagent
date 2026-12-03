import { spawn } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { monitorOperations } from "./contract.mjs"

const SESSION_ID_RE = /^[a-zA-Z0-9:_-]{8,160}$/
const ALLOWED_SOURCES = new Set(["all", "moon", "codex", "antigravity"])
const ALLOWED_COPY_MODES = new Set(["id", "prompt"])

export async function activate(host) {
  let closed = false
  let activeSource = "all"
  let recentRequest
  let lastFrontendPerf = null
  let savingCopyMode = Promise.resolve()

  const publishSessions = (payload) => {
    host.emit("recent-sessions", payload)
  }

  const watchRecent = async (source, signal) => {
    const normalized = ALLOWED_SOURCES.has(source) ? source : "all"
    const params = new URLSearchParams({ limit: "8" })
    if (normalized !== "all") params.set("source", normalized)
    let previousSnapshot
    let firstCycle = true

    while (!signal.aborted && !closed) {
      try {
        const url = await host.workbenchSessionUrl(
          `/api/sessions/recent?${params}`
        )
        const res = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          redirect: "error",
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || "会话工作台不可用")
        if (!Array.isArray(data.items))
          throw new Error("最近会话响应格式无效。")
        const items = data.items.map((row) => {
          if (
            typeof row?.session_id !== "string" ||
            !SESSION_ID_RE.test(row.session_id)
          )
            throw new Error("最近会话缺少有效的规范 ID。")
          return {
            sessionId: row.session_id,
            shortId: row.short_id,
            source: row.source,
            title: row.title,
            project: row.project,
            updatedAt: row.updated_at,
          }
        })
        signal.throwIfAborted()
        const snapshot = JSON.stringify({
          copyMode: data.copyMode,
          items: data.items,
        })
        if (snapshot !== previousSnapshot) {
          publishSessions({
            available: true,
            source: normalized,
            copyMode: data.copyMode,
            items,
            changed: !firstCycle && previousSnapshot !== undefined,
          })
          previousSnapshot = snapshot
          firstCycle = false
        }
        const waitUrl = new URL(url)
        waitUrl.searchParams.set(
          "afterPolicyVersion",
          String(data.policyVersion)
        )
        const change = await fetch(waitUrl, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
          redirect: "error",
        })
        if (!change.ok) throw new Error("无法确认会话策略")
        const policyChange = await change.json()
        signal.throwIfAborted()
        if (policyChange.changed) {
          previousSnapshot = undefined
          publishSessions({
            available: false,
            source: normalized,
            reason: "正在更新最近会话…",
          })
        }
      } catch (error) {
        if (signal.aborted || closed) return
        previousSnapshot = undefined
        publishSessions({
          available: false,
          source: normalized,
          reason: error?.message || "工作台服务未运行",
        })
        await delay(2000, undefined, { signal }).catch(() => {})
      }
    }
  }

  const startRecentWatch = (source) => {
    activeSource = ALLOWED_SOURCES.has(source) ? source : "all"
    recentRequest?.abort()
    recentRequest = new AbortController()
    void watchRecent(activeSource, recentRequest.signal)
  }

  const handleSetCopyMode = async (mode) => {
    if (!ALLOWED_COPY_MODES.has(mode)) return
    try {
      host.scope.signal.throwIfAborted()
      const url = await host.workbenchSessionUrl("/api/sessions/config")
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ overlayCopyMode: mode }),
        signal: AbortSignal.any([host.scope.signal, AbortSignal.timeout(2000)]),
        redirect: "error",
      })
      const data = await response.json()
      if (!response.ok || data.config?.overlayCopyMode !== mode) {
        throw new Error(data.error || "复制模式未保存")
      }
      host.emit("copy-mode", { copyMode: data.config.overlayCopyMode })
    } catch {
      host.emit("copy-mode", { error: "复制模式保存失败" })
    }
  }

  const handleOpenSession = async (sessionId) => {
    if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return
    try {
      const targetUrl = await host.workbenchSessionUrl(
        `/sessions/${encodeURIComponent(sessionId)}`
      )
      const opener =
        process.platform === "win32"
          ? spawn("cmd.exe", ["/c", "start", "", targetUrl], {
              detached: true,
              stdio: "ignore",
              windowsHide: true,
            })
          : spawn(
              process.platform === "darwin" ? "open" : "xdg-open",
              [targetUrl],
              { detached: true, stdio: "ignore" }
            )
      opener.once("error", () =>
        host.emit("action-error", { error: "无法打开会话，请检查默认浏览器。" })
      )
      opener.unref()
    } catch {
      host.emit("action-error", { error: "当前工作台不可用，无法打开会话。" })
    }
  }

  const stopActions = host.onOverlayAction((msg) => {
    if (closed) return
    if (msg.action === "refreshSessions") {
      const nextSource =
        typeof msg.source === "string" && ALLOWED_SOURCES.has(msg.source)
          ? msg.source
          : activeSource
      startRecentWatch(nextSource)
      // A newly attached overlay may have missed the last change-only event.
      const currentActivity = host.agentActivitySummary?.()
      if (currentActivity)
        host.emit("agent-state", { ...currentActivity, snapshot: true })
    } else if (msg.action === "setCopyMode") {
      savingCopyMode = savingCopyMode.then(() =>
        handleSetCopyMode(msg.copyMode)
      )
    } else if (msg.action === "requestPerfSample") {
      if (lastFrontendPerf) host.emit("frontend-perf", lastFrontendPerf)
      host.emit("sample", { generation: host.generation })
    } else if (msg.action === "openSession") {
      void handleOpenSession(msg.sessionId)
    }
  })

  host.scope.onDispose(stopActions)
  try {
    await host.setOverlayEnabled(true)
  } catch (error) {
    stopActions()
    // A timeout can arrive after the native window was created.
    await host.setOverlayEnabled(false).catch(() => {})
    throw error
  }
  if (!recentRequest) startRecentWatch("all")

  // 实时监测 Moon 本机对话活动摘要，仅状态变化时推送给志摩凛浮窗
  let lastAgentPhase = "idle"
  let lastAgentKey = ""
  const agentPollTimer =
    typeof host.agentActivitySummary === "function"
      ? host.scope.setInterval(() => {
          if (closed) return
          try {
            const summary = host.agentActivitySummary()
            if (!summary) return
            const key = `${summary.phase}:${summary.activeRuns}:${summary.runningTools}:${summary.pendingApprovals}`
            if (key === lastAgentKey) return
            const finishedRun =
              (lastAgentPhase === "working" || lastAgentPhase === "thinking") &&
              summary.phase === "idle"
            lastAgentPhase = summary.phase
            lastAgentKey = key
            host.emit("agent-state", {
              ...summary,
              justFinished: finishedRun,
            })
          } catch {
            // ignore transient snapshot errors
          }
        }, 1200)
      : null

  const operation = (execute) => ({ ...monitorOperations.frontend, execute })
  return {
    status: () => (closed ? "浮窗已关闭" : "志摩凛桌面浮窗已就绪"),
    operations: {
      frontend: operation(async ({ fps, heap, resources }) => {
        if (closed) throw new Error("浮窗已退出。")
        lastFrontendPerf = { fps, heap, resources }
        host.emit("frontend-perf", lastFrontendPerf)
        return { value: true }
      }),
    },
    close: async () => {
      closed = true
      agentPollTimer?.()
      stopActions()
      recentRequest?.abort()
      await host.setOverlayEnabled(false)
    },
  }
}
