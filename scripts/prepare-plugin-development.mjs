import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { replaceJson } from "../backend/atomic-file.mjs"
import { assembleBundledPluginWeb } from "./bundled-plugin-web.mjs"

const root = resolve(import.meta.dirname, "../.dev/official-runtime")
await mkdir(root, { recursive: true })
// 干净核心模式：开发启动仅增量构建同仓 3 个系统基础设施前端，不联网拉取业务插件。
const resources = { web: {}, app: {}, workbench: "" }
const sources = ["logs", "mcp-service", "remote-access"]
const inputs = [
  resolve(import.meta.dirname, "bundled-plugin-web.mjs"),
  resolve(import.meta.dirname, "../packages/plugin-sdk/vite.mjs"),
  resolve(import.meta.dirname, "../packages/plugin-sdk/theme.css"),
  resolve(import.meta.dirname, "../pnpm-lock.yaml"),
]
for (const id of sources) {
  const source = resolve(
    import.meta.dirname,
    "../backend/plugins",
    id,
    "web-app"
  )
  for (const file of await readdir(source, { withFileTypes: true }))
    if (file.isFile() && !file.name.startsWith("."))
      inputs.push(join(source, file.name))
}
const signature = JSON.stringify(
  await Promise.all(
    inputs.sort().map(async (file) => {
      const info = await stat(file)
      return [file, info.size, info.mtimeMs]
    })
  )
)
const index = join(root, "current.json")
const previous = await readFile(index, "utf8")
  .then(JSON.parse)
  .catch((error) => {
    if (error.code !== "ENOENT") throw error
  })
let local = previous?.local
if (
  previous?.signature !== signature ||
  !local ||
  !(
    await Promise.all(
      sources.map((id) =>
        stat(join(local, "official-plugins", id, "package.json")).catch(
          () => null
        )
      )
    )
  ).every(Boolean)
) {
  local = await mkdtemp(join(root, "host-"))
  try {
    await assembleBundledPluginWeb(local)
  } catch (error) {
    await rm(local, { recursive: true, force: true })
    throw error
  }
}
for (const id of sources)
  resources.web[id] = join(local, "official-plugins", id)
await replaceJson(index, { ...resources, signature, local })
