// 由安装器在所有资源落盘后调用。用户数据在独立的数据根中。
import { execFileSync } from "node:child_process"
import {
  access,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"
import {
  activeReleaseFile,
  packagedReleaseFile,
  readWorkbenchRelease,
} from "./workbench-paths.mjs"

const root = dirname(fileURLToPath(import.meta.url))
const workbench = join(root, "workbench")
const active = join(root, activeReleaseFile)
const mode = process.argv[2]
if (mode !== "activate" && mode !== "uninstall")
  throw new Error("未知工作台安装操作")

async function assertOrdinaryPath(path) {
  if ((await realpath(path)).toLowerCase() !== resolve(path).toLowerCase())
    throw new Error(`拒绝通过链接操作工作台目录：${path}`)
}

let activateRelease = false
if (mode === "activate") {
  const inventory = JSON.parse(
    await readFile(join(root, "moon-runtime-resources.json"), "utf8")
  )
  if (
    inventory.format !== 1 ||
    !inventory.files ||
    typeof inventory.files !== "object" ||
    Array.isArray(inventory.files)
  )
    throw new Error("安装包资源清单无效")
  activateRelease = Object.hasOwn(inventory.files, packagedReleaseFile)
}
try {
  await assertOrdinaryPath(workbench)
} catch (error) {
  if (!activateRelease && error?.code === "ENOENT") process.exit(0)
  throw error
}
let keep
if (activateRelease) {
  const { buildId, directory } = await readWorkbenchRelease(
    root,
    packagedReleaseFile
  )
  keep = resolve(root, directory)
  await assertOrdinaryPath(keep)
  await access(join(keep, "server.js"))
  const pending = join(workbench, `current-${randomUUID()}.tmp`)
  await writeFile(pending, buildId, { flag: "wx" })
  try {
    await rename(pending, active)
  } finally {
    await rm(pending, { force: true })
  }
} else {
  await rm(active, { force: true })
}

// 先切换，再回收。其他数据实例仍可能使用同一安装目录下的 Node。
function runtimeIsIdle() {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$others = Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\"",
    "foreach ($p in $others) { if ($p.ProcessId -ne $env:MOON_INSTALL_HELPER_PID -and " +
      "(!$p.ExecutablePath -or $p.ExecutablePath -eq $env:MOON_INSTALL_NODE)) { exit 1 } }",
  ].join("; ")
  try {
    execFileSync(
      join(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe"
      ),
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        env: {
          ...process.env,
          MOON_INSTALL_NODE: process.execPath,
          MOON_INSTALL_HELPER_PID: String(process.pid),
        },
        stdio: "ignore",
        windowsHide: true,
        timeout: 15000,
      }
    )
    return true
  } catch {
    return false
  }
}

async function retireOldReleases() {
  const candidates = (await readdir(workbench, { withFileTypes: true }))
    .filter(
      (entry) => entry.isDirectory() && /^r-[A-Za-z0-9_-]{16}$/.test(entry.name)
    )
    .map((entry) => join(workbench, entry.name))
    .filter((path) => path.toLowerCase() !== keep?.toLowerCase())
  // v0.3.2 及更早版本的固定安装入口。
  const legacy = join(workbench, "apps/workbench")
  try {
    await access(join(legacy, "server.js"))
    candidates.push(legacy)
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  if (!candidates.length || !runtimeIsIdle()) return
  for (const path of candidates) {
    try {
      await assertOrdinaryPath(path)
      await rm(path, { recursive: true, force: true })
    } catch (error) {
      console.warn(`工作台旧目录将在后续安装时重试清理：${path}`, error.message)
    }
  }
  // 清除旧版空的 apps 父目录，以便正常卸载可以移除安装根。
  await rmdir(join(workbench, "apps")).catch(() => {})
}
await retireOldReleases().catch((error) =>
  console.warn("暂缓清理工作台旧目录", error.message)
)
