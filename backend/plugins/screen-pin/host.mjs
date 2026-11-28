import { join } from "node:path"

export async function activate(host) {
  if (process.platform !== "win32")
    throw new Error("截图贴图需要 Windows 桌面。")

  const systemRoot =
    process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows"
  const shell = join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  )
  const child = await host.processes.supervise({
    name: "hotkey",
    binary: shell,
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      "$ErrorActionPreference='Stop'; Add-Type -Path './ScreenPin.cs' -ReferencedAssemblies System.Windows.Forms,System.Drawing; [MoonScreenPin]::Run()",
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
          else
            reject(
              new Error(
                line === "HOTKEY_BUSY"
                  ? "F1 已被占用，请释放快捷键后重新启用。"
                  : "无法注册桌面截图快捷键。"
              )
            )
        })
      })
    },
  })
  return {
    status: () =>
      child.state === "running"
        ? "F1 截图贴图已就绪"
        : "截图进程已退出，请重新启用插件。",
    close: () => child.stop(),
  }
}
