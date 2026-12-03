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
      [
        "$ErrorActionPreference='Stop'; try {",
        "$refs=@('System','System.Windows.Forms','System.Drawing','System.Xml','System.Core','System.IO.Compression','System.Runtime.Serialization','UIAutomationClient','UIAutomationTypes','WindowsBase')",
        "$assemblies=foreach($ref in $refs){ Add-Type -AssemblyName $ref; ([AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq $ref } | Select-Object -First 1).Location }",
        "Add-Type -Path (Get-ChildItem -LiteralPath . -Filter '*.cs').FullName -ReferencedAssemblies $assemblies",
        "[MoonScreenPin]::Run()",
        "} catch { $detail=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.Exception.Message)); [Console]::WriteLine('START_FAILED '+$detail); exit 1 }",
      ].join("\n"),
    ],
    cwd: import.meta.dirname,
    env: { MOON_SCREEN_PIN_DATA: host.directory },
    managed: true,
    stdinMode: "pipe",
    onQuiesce: "keep",
    gracefulStop: (proc) => proc.stdin.end(),
    ready(proc) {
      return new Promise((resolve, reject) => {
        const off = proc.onLine((line) => {
          off()
          if (line === "READY") resolve()
          else if (line.startsWith("START_FAILED ")) {
            const detail = Buffer.from(
              line.slice("START_FAILED ".length),
              "base64"
            ).toString("utf8")
            reject(new Error(`截图贴图启动失败：${detail}`))
          } else
            reject(
              new Error(
                line.startsWith("HOTKEY_BUSY ")
                  ? `${line.slice("HOTKEY_BUSY ".length)} 已被占用，请释放快捷键后重新启用。`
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
        ? "F1 截图、F3 剪贴板贴图已就绪"
        : "截图进程已退出，请重新启用插件。",
    close: () => child.stop(),
  }
}
