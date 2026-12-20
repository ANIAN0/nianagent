import { createHash } from "node:crypto"
import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"
import { stat, realpath } from "node:fs/promises"
import { basename, isAbsolute, join } from "node:path"
import { operationError } from "./operation-issue.mjs"

const fail = (summary) => operationError("task_target", summary, "reload")
const windows = process.platform === "win32"
const shell = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe"
)
async function powershell(command, signal, target = "") {
  const { stdout } = await promisify(execFile)(
    shell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
        command,
    ],
    {
      env: { ...process.env, MOON_OPEN_TARGET: target },
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      signal,
    }
  )
  return stdout
}

let cache, loading
async function index() {
  if (!windows) return []
  if (cache && cache.until > Date.now()) return cache.apps
  loading ??= powershell(String.raw`
    $items = @()
    if (Get-Command Get-StartApps -ErrorAction SilentlyContinue) { $items = @(Get-StartApps | ForEach-Object {
      if ($_.AppID -and $_.Name) { @{name=$_.Name;target=('shell:AppsFolder\' + $_.AppID)} }
    }) }
    foreach ($folder in 'DesktopDirectory','CommonDesktopDirectory','Programs','CommonPrograms') {
      $root = [Environment]::GetFolderPath($folder)
      if ($root) {
        $items += @(Get-ChildItem -LiteralPath $root -File -Filter *.lnk -Recurse:($folder.EndsWith('Programs')) -ErrorAction SilentlyContinue |
          ForEach-Object { @{name=$_.BaseName;target=$_.FullName} })
      }
    }
    ConvertTo-Json -InputObject $items -Compress
  `)
    .then((text) => {
      const byName = new Map()
      for (const app of JSON.parse(text)) {
        if (app.name && app.name.length <= 512 && app.target?.length <= 4096)
          byName.set(app.name, app)
      }
      const apps = [...byName.values()]
      cache = { apps, until: Date.now() + 300000 }
      return apps
    })
    .catch(() => {
      throw fail("读取 Windows 应用失败，请稍后重试。")
    })
    .finally(() => {
      loading = undefined
    })
  return loading
}

export async function searchApps(query) {
  const q = query.trim().toLocaleLowerCase()
  const matches = []
  for (const app of await index()) {
    const name = app.name.toLocaleLowerCase()
    const initials = name
      .split(/[^\p{L}\p{N}]+/u)
      .map((word) => word[0] ?? "")
      .join("")
    const rank =
      name === q
        ? 0
        : name.startsWith(q)
          ? 1
          : q.length > 1 && initials.startsWith(q)
            ? 2
            : name.includes(q)
              ? 3
              : -1
    if (rank >= 0) matches.push({ rank, app })
  }
  matches.sort(
    (a, b) => a.rank - b.rank || a.app.name.localeCompare(b.app.name)
  )
  return { items: matches.slice(0, 50).map((m) => m.app) }
}

function start(binary, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd,
      detached: true,
      stdio: "ignore",
      shell: false,
    })
    child.once("error", reject)
    child.once("spawn", () => {
      child.unref()
      resolve()
    })
  })
}

export async function launchApp(target, signal) {
  if (!(await index()).some((app) => app.target === target))
    throw fail("应用已失效，请重新搜索。")
  return openTarget("openApp", { target }, signal)
}

const interpreter =
  /^(?:cmd|powershell(?:_ise)?|pwsh|wscript|cscript|mshta|node(?:js)?|deno|bun|py|pythonw?[\d.]*|bash|sh|zsh|wsl|perl|ruby|php)(?:\.exe)?$/i
const script =
  /\.(?:ps1|psm1|cmd|bat|vbs|vbe|js|jse|mjs|cjs|wsf|wsh|hta|py|pyw|sh|bash|ts|pl|rb)$/i
function checkInvocation(program, args) {
  if (
    script.test(program) ||
    (args.length && interpreter.test(basename(program)))
  )
    throw fail(
      "请通过脚本动作选择脚本并确认内容，不能使用启动参数直接运行命令。"
    )
}

export async function inspectTarget(
  operation,
  { target, args = [], cwd },
  signal
) {
  signal?.throwIfAborted()
  const packaged =
    windows &&
    operation === "openApp" &&
    target.startsWith("shell:AppsFolder\\")
  if (operation === "openUrl") {
    if (!/^https?:\/\//i.test(target) || !URL.canParse(target))
      throw fail("请输入有效的 HTTP 或 HTTPS 地址。")
  } else if (packaged) {
    if (!(await index()).some((app) => app.target === target))
      throw fail("应用已失效，请重新选择。")
  } else {
    const info = isAbsolute(target) && (await stat(target).catch(() => null))
    if (
      !info ||
      !(operation === "openFolder" ? info.isDirectory() : info.isFile())
    )
      throw fail("请检查本机文件或文件夹的绝对路径。")
    if (operation === "openApp" && windows && !/\.(exe|lnk)$/i.test(target))
      throw fail("请选择 EXE 程序或快捷方式。")
    if (
      operation === "openFile" &&
      (script.test(target) ||
        /\.(exe|lnk|url|msi|com|scr|pif|reg|scf|application)$/i.test(target))
    )
      throw fail("请使用应用或脚本动作打开此文件。")
  }
  if (operation === "openFile") {
    const path = await realpath(target)
    if (
      script.test(path) ||
      /\.(exe|lnk|url|msi|com|scr|pif|reg|scf|application)$/i.test(path)
    )
      throw fail("请使用应用或脚本动作打开此文件。")
    return path
  }
  if (operation !== "openApp") return target
  if ((packaged || (windows && /\.lnk$/i.test(target))) && (args.length || cwd))
    throw fail("启动参数和工作目录仅适用于直接启动程序。")
  if (packaged) return target
  if (
    cwd &&
    (!isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory())
  )
    throw fail("请选择有效的工作目录。")
  const path = await realpath(target)
  const info = await stat(path)
  checkInvocation(path, args)
  let shortcut
  if (windows && /\.lnk$/i.test(target)) {
    const data = await powershell(
      "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:MOON_OPEN_TARGET); " +
        "ConvertTo-Json -Compress -InputObject @{path=$s.TargetPath;args=$s.Arguments;cwd=$s.WorkingDirectory}",
      signal,
      target
    )
    shortcut = JSON.parse(data)
    if (!shortcut.path || /\.lnk$/i.test(shortcut.path))
      throw fail("无法核对快捷方式，请直接选择目标应用。")
    checkInvocation(shortcut.path, shortcut.args || "")
  }
  return JSON.stringify([
    path,
    info.size,
    info.mtimeMs,
    shortcut?.path,
    shortcut?.args,
    shortcut?.cwd,
    cwd && (await realpath(cwd)),
  ])
}

export async function openTarget(operation, input, signal, expected) {
  const identity = await inspectTarget(operation, input, signal)
  if (
    expected &&
    createHash("sha256").update(identity).digest("hex") !== expected
  )
    throw fail("启动目标发生变化，请重新核对。")
  signal.throwIfAborted()
  const { target, args = [], cwd } = input
  if (operation === "openApp" && (!windows || /\.exe$/i.test(target))) {
    await start(target, args, cwd || undefined)
  } else if (args.length || cwd)
    throw fail("启动参数和工作目录仅适用于直接启动程序。")
  else if (windows)
    await powershell(
      "(New-Object -ComObject Shell.Application).ShellExecute($env:MOON_OPEN_TARGET)",
      signal,
      target
    )
  else
    await start(process.platform === "darwin" ? "open" : "xdg-open", [target])
  return { accepted: true }
}
