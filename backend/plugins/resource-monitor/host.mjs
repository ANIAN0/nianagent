import { spawn } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { join } from "node:path"
import { monitorOperations } from "./contract.mjs"

const SESSION_ID_RE = /^[a-zA-Z0-9:_-]{8,160}$/

export async function activate(host) {
  if (
    process.platform !== "win32" ||
    !/^[1-9]\d*$/.test(process.env.MOON_DESKTOP_PID ?? "")
  )
    throw new Error("桌面浮窗需要 Windows 版 Moon 桌面宿主。")

  let childRef = null
  const sendLine = (payload) => {
    const proc = childRef
    if (!proc?.stdin?.writable) return Promise.resolve(false)
    return new Promise((resolve) => {
      proc.stdin.write(JSON.stringify(payload) + "\n", (err) => {
        resolve(!err)
      })
    })
  }

  let recentRequest
  const watchRecent = async (source, requestId, signal) => {
    const publish = (state) => {
      if (!signal.aborted) return sendLine({ type: "recent_sessions", requestId, ...state })
    }
    const params = new URLSearchParams({ limit: "8" })
    if (source !== "all") params.set("source", source)
    let previousSnapshot
    while (!signal.aborted) {
      try {
        const url = (await host.workbenchBaseUrl()) + "/api/sessions/recent"
        const res = await fetch(`${url}?${params}`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: "error",
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || "会话工作台不可用")
        const snapshot = JSON.stringify(data)
        if (snapshot !== previousSnapshot) {
          await publish({ available: true, copyMode: data.copyMode, items: data.items })
          previousSnapshot = snapshot
        }
        // Wait on the same policy revision used to select the visible rows.
        const change = await fetch(`${url}?afterPolicyVersion=${data.policyVersion}`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]), redirect: "error",
        })
        if (!change.ok) throw new Error("无法确认会话策略")
        if ((await change.json()).changed) {
          previousSnapshot = undefined
          await publish({ available: false, reason: "正在更新最近会话…" })
        }
      } catch (error) {
        if (signal.aborted) return
        previousSnapshot = undefined
        await publish({ available: false, reason: error.message || "工作台服务未运行" })
        await delay(2000, undefined, { signal }).catch(() => {})
      }
    }
  }

  const handleSetCopyMode = async (mode) => {
    try {
      const baseUrl = await host.workbenchBaseUrl()
      const response = await fetch(`${baseUrl}/api/sessions/config`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ overlayCopyMode: mode }),
        signal: AbortSignal.timeout(2000),
        redirect: "error",
      })
      const data = await response.json()
      if (!response.ok || data.config?.overlayCopyMode !== mode) {
        throw new Error(data.error || "复制模式未保存")
      }
      await sendLine({ type: "config", copyMode: data.config.overlayCopyMode })
    } catch {
      await sendLine({ type: "config_error" })
    }
  }

  const handleOpenSession = async (sessionId) => {
    if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return
    const baseUrl = await host.workbenchBaseUrl()
    const targetUrl = `${baseUrl}/sessions/${encodeURIComponent(sessionId)}`
    try {
      const opener = spawn("cmd.exe", ["/c", "start", "", targetUrl], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      })
      opener.unref()
    } catch {
      // ignore
    }
  }

  const child = await host.processes.supervise({
    name: "overlay",
    binary: join(
      process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe"
    ),
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      "$ErrorActionPreference='Stop'; Add-Type -Path './ResourceMonitor.cs' -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Web.Extensions; [ResourceMonitor]::Run([int]$env:MOON_DESKTOP_PID)",
    ],
    cwd: import.meta.dirname,
    managed: true,
    stdinMode: "pipe",
    onQuiesce: "keep",
    gracefulStop: (proc) => proc.stdin.end(),
    ready(proc) {
      return new Promise((resolve, reject) => {
        let settled = false
        proc.onLine((line) => {
          let msg
          try {
            msg = JSON.parse(line)
          } catch {
            return
          }
          if (!msg || typeof msg !== "object") return

          if (!settled) {
            settled = true
            if (msg.type === "ready") resolve()
            else reject(new Error("浮窗启动失败。"))
            return
          }

          if (msg.type === "request_perf_sample") {
            host.emit("sample", { generation: host.generation })
          } else if (msg.type === "request_recent_sessions") {
            recentRequest?.abort()
            recentRequest = new AbortController()
            void watchRecent(msg.source, msg.requestId, recentRequest.signal)
          } else if (msg.type === "stop_recent_sessions") {
            recentRequest?.abort()
          } else if (msg.type === "set_copy_mode") {
            void handleSetCopyMode(msg.copyMode)
          } else if (msg.type === "open_session") {
            void handleOpenSession(msg.sessionId)
          }
        })
      })
    },
  })
  childRef = child
  void child.done.finally(() => recentRequest?.abort()).catch(() => {})

  const operation = (execute) => ({ ...monitorOperations.frontend, execute })
  return {
    status: () =>
      child.state === "running" ? "桌面浮窗已就绪" : "浮窗已退出，请重新启用。",
    operations: {
      frontend: operation(async ({ fps, heap, resources }) => {
        if (!child.stdin.writable) throw new Error("浮窗已退出。")
        const ok = await sendLine({
          type: "frontend_perf",
          fps,
          heap,
          resources,
        })
        if (!ok) throw new Error("浮窗写入失败。")
        return { value: true }
      }),
    },
    close: () => {
      recentRequest?.abort()
      return child.stop()
    },
  }
}
