import { join } from "node:path"

import { monitorOperations } from "./contract.mjs"

export async function activate(host) {
  if (
    process.platform !== "win32" ||
    !/^[1-9]\d*$/.test(process.env.MOON_DESKTOP_PID ?? "")
  )
    throw new Error("资源监视器需要 Windows 版 Moon 桌面宿主。")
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
      "$ErrorActionPreference='Stop'; Add-Type -Path './ResourceMonitor.cs' -ReferencedAssemblies System.Windows.Forms,System.Drawing; [ResourceMonitor]::Run([int]$env:MOON_DESKTOP_PID)",
    ],
    cwd: import.meta.dirname,
    managed: true,
    stdinMode: "pipe",
    onQuiesce: "keep",
    gracefulStop: (proc) => proc.stdin.end(),
    ready(proc) {
      return new Promise((resolve, reject) => {
        const off = proc.onLine((line) => {
          off()
          if (line === "READY") resolve()
          else reject(new Error("浮窗启动失败。"))
        })
        proc.onLine((line) => {
          if (line === "SAMPLE")
            host.emit("sample", { generation: host.generation })
        })
      })
    },
  })
  const operation = (execute) => ({ ...monitorOperations.frontend, execute })
  return {
    status: () =>
      child.state === "running" ? "桌面浮窗已就绪" : "浮窗已退出，请重新启用。",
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
    close: () => child.stop(),
  }
}
