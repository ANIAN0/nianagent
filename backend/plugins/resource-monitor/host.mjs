import { spawn } from "node:child_process"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { once } from "node:events"

import { monitorOperations } from "./contract.mjs"

export async function activate(host) {
  if (
    process.platform !== "win32" ||
    !/^[1-9]\d*$/.test(process.env.MOON_DESKTOP_PID ?? "")
  )
    throw new Error("资源监视器需要 Windows 版 Moon 桌面宿主。")
  const child = spawn(
    join(
      process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe"
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      "$ErrorActionPreference='Stop'; Add-Type -Path './ResourceMonitor.cs' -ReferencedAssemblies System.Windows.Forms,System.Drawing; [ResourceMonitor]::Run([int]$env:MOON_DESKTOP_PID)",
    ],
    {
      cwd: import.meta.dirname,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }
  )
  const lines = createInterface({ input: child.stdout })
  const done = new Promise((resolve) => child.once("close", resolve))
  let detail = ""
  child.stderr.on("data", (chunk) => {
    detail = (detail + chunk).slice(-1200)
  })
  child.stdin.on("error", () => {}) // The desktop can exit between sampling and delivery.
  let timeout
  try {
    const [line] = await Promise.race([
      once(lines, "line"),
      once(child, "error").then(([error]) => {
        throw error
      }),
      done.then(() => {
        throw new Error(detail || "浮窗进程已退出。")
      }),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("浮窗启动超时。")), 15000)
      }),
    ])
    if (line !== "READY") throw new Error("浮窗启动失败。")
  } catch (error) {
    child.kill()
    await done
    throw error
  } finally {
    clearTimeout(timeout)
  }
  lines.on("line", (line) => {
    if (line === "SAMPLE") host.emit("sample", { generation: host.generation })
  })
  const operation = (execute) => ({ ...monitorOperations.frontend, execute })
  return {
    status: () =>
      child.exitCode === null && !child.signalCode
        ? "桌面浮窗已就绪"
        : "浮窗已退出，请重新启用。",
    operations: {
      frontend: operation(async ({ fps, heap, resources }) => {
        if (!child.stdin.writable) throw new Error("浮窗已退出。")
        await new Promise((resolve, reject) =>
          child.stdin.write([fps, heap, resources].join(" ") + "\n", (error) =>
            error ? reject(error) : resolve()
          )
        )
        return { value: true }
      }),
    },
    async close() {
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 1500)
      try {
        await done
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
