import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { replaceJson } from "../backend/atomic-file.mjs"
import { assembleBundledPluginWeb } from "./bundled-plugin-web.mjs"
import {
  fetchOfficialPlugin,
  officialPluginPins,
  officialPluginBackendPins,
} from "./fetch-official-plugin.mjs"

const root = resolve(import.meta.dirname, "../.dev/official-runtime")
await mkdir(root, { recursive: true })
const resources = { web: {}, app: {}, workbench: "" }
for (const [kind, pins] of [
  ["plugin", officialPluginPins],
  ["backend", officialPluginBackendPins],
]) {
  for (const [id, pin] of Object.entries(pins)) {
    if (!pin.bundled) continue
    const directory = join(root, kind, pin.buildId, id)
    const exists = async () =>
      (
        await stat(join(directory, "package.json")).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
      )?.isFile()
    if (!(await exists())) {
      try {
        await fetchOfficialPlugin(id, directory, kind)
      } catch (error) {
        if (!(await exists())) throw error
      }
    }
    if (id === "moon-workbench") resources.workbench = directory
    else resources[kind === "backend" ? "app" : "web"][id] = directory
  }
}
// 三个宿主界面也通过制品入口加载，只在其构建输入发生变化时重建。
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
