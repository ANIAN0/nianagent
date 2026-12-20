import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"
import { stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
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
async function powershell(command, signal, target = "", extraEnv = {}) {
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
      env: { ...process.env, MOON_OPEN_TARGET: target, ...extraEnv },
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      signal,
    }
  )
  return stdout
}

function quoteWinArg(arg) {
  if (arg === "") return '""'
  if (!/[\s"]/.test(arg)) return arg
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"'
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

export async function inspectTarget(
  operation,
  { target, args = [], cwd },
  signal
) {
  signal?.throwIfAborted()
  const packaged =
    windows &&
    operation === "openApp" &&
    typeof target === "string" &&
    target.startsWith("shell:AppsFolder\\")
  if (target !== undefined) {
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
    }
  }
  if (operation !== "openApp") return target ?? ""
  if (packaged && (args.length || cwd))
    throw fail("启动参数和工作目录仅适用于直接启动程序或快捷方式。")
  if (
    cwd &&
    (!isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory())
  )
    throw fail("请选择有效的工作目录。")
  return target ?? ""
}

export async function openTarget(operation, input, signal) {
  await inspectTarget(operation, input, signal)
  signal.throwIfAborted()
  const { target, args = [], cwd } = input
  if (operation === "openApp" && (!windows || /\.exe$/i.test(target))) {
    await start(target, args, cwd || undefined)
  } else if (operation === "openApp" && windows && /\.lnk$/i.test(target)) {
    await powershell(
      "(New-Object -ComObject Shell.Application).ShellExecute($env:MOON_OPEN_TARGET, $env:MOON_OPEN_ARGS, $env:MOON_OPEN_CWD)",
      signal,
      target,
      {
        MOON_OPEN_ARGS: args.map(quoteWinArg).join(" "),
        MOON_OPEN_CWD: cwd || "",
      }
    )
  } else if (args.length || cwd)
    throw fail("启动参数和工作目录仅适用于直接启动程序或快捷方式。")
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
