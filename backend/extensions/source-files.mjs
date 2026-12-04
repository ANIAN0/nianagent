import { readdir, lstat, realpath } from "node:fs/promises"
import {
  basename,
  join,
  relative,
  resolve,
  isAbsolute,
  dirname,
} from "node:path"

// 干净核心发行包仅包含 6 个系统基础设施、3 个工作台宿主桥接及 2 个宿主侧原生 Pi 薄钩子，
// 已迁出至独立插件仓库的业务插件源码不再进入桌面安装包。
const packagedPluginDirs = new Set([
  "logs",
  "mcp-service",
  "remote-access",
  "resource-monitor",
  "screen-pin",
  "selection-translate",
  "notes-workbench",
  "skill-workbench",
  "session-workbench",
])
const packagedPluginFiles = new Set([
  "plugins/file-workbench/pi-hooks.mjs",
  "plugins/desktop-control/pi-hooks.mjs",
])

// 枚举可打包源码，与 backend/package.json 的发布范围一致；本地说明和用户数据不打包。
// 宿主使用固定通信协议版本，修改源码后须重启 dev 宿主才能加载。
export async function backendSourceFiles(directory) {
  const root = resolve(directory)
  const files = []
  async function visit(path, kind) {
    const entry = await lstat(path)
    if (
      entry.isSymbolicLink() ||
      (await realpath(path)).toLowerCase() !== resolve(path).toLowerCase()
    )
      throw new Error("后端正式源码不能通过符号链接指向目录外。")
    const local = relative(root, path)
    if (local.startsWith("..") || isAbsolute(local))
      throw new Error("后端源码超出正式目录。")
    const normalized = local.replaceAll("\\", "/")
    if (entry.isDirectory()) {
      // 测试夹具只服务单测，不进入运行时源码清单；依赖目录由 deploy 按清单安装，
      // 且其内部符号链接指向工作区 .pnpm 存储，不属于正式源码。
      if (
        ["test-fixtures", "node_modules", ".moon-builds"].includes(
          basename(path)
        )
      )
        return
      for (const child of (await readdir(path)).sort()) {
        if (
          kind === "plugins" &&
          normalized === "plugins" &&
          !packagedPluginDirs.has(child) &&
          child !== "file-workbench" &&
          child !== "desktop-control"
        )
          continue
        await visit(join(path, child), kind)
      }
    } else if (
      entry.isFile() &&
      kind === "plugins" &&
      !packagedPluginDirs.has(normalized.split("/")[1])
    ) {
      if (packagedPluginFiles.has(normalized)) files.push(normalized)
    } else if (
      entry.isFile() &&
      (path.endsWith(".mjs") ||
        path === join(root, "plugin-app.d.mts") ||
        (kind === "plugin-sdk" && path.endsWith(".d.mts")) ||
        (kind === "plugins" && basename(path) === "manifest.json") ||
        (dirname(path) === join(root, "plugins", "screen-pin") &&
          path.endsWith(".cs")) ||
        path ===
          join(root, "plugins", "resource-monitor", "ResourceMonitor.cs")) &&
      !basename(path).endsWith(".test.mjs")
    )
      files.push(normalized)
    else if (kind === "extensions" && entry.isFile() && !path.endsWith(".md"))
      throw new Error("扩展正式目录仅支持mjs源码与说明文档。")
  }
  for (const name of (await readdir(root)).sort()) {
    if (name.endsWith(".mjs") || name === "plugin-app.d.mts")
      await visit(join(root, name), "root")
    else if (["extensions", "plugins", "plugin-sdk"].includes(name))
      await visit(join(root, name), name)
  }
  return files.sort()
}
