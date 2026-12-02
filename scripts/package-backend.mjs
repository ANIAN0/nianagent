import { mkdir, rename, rm, readFile, lstat, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { resolve, relative } from "node:path"
import { spawnSync } from "node:child_process"
import { backendSourceFiles } from "../backend/extensions/source-files.mjs"
import {
  packagedReleaseFile,
  workbenchAppPath,
  workbenchReleasePath,
} from "../backend/workbench-paths.mjs"
import { packageNodeRuntime } from "./package-node-runtime.mjs"
import { packagingEnvironment } from "./release-settings.mjs"
import {
  verifyRuntimeResources,
  writeRuntimeInventory,
} from "./runtime-packaging.mjs"
import { assembleWorkbench, buildWorkbench } from "./workbench-packaging.mjs"
import { assembleBundledPluginWeb } from "./bundled-plugin-web.mjs"
import {
  fetchOfficialPlugin,
  officialPluginBackendPins,
  officialPluginPins,
} from "./fetch-official-plugin.mjs"
const root = fileURLToPath(new URL("../", import.meta.url))
const output = resolve(root, "src-tauri/runtime")
const sourceFiles = await backendSourceFiles(resolve(root, "backend"))
const externalWorkbench = officialPluginPins["moon-workbench"]?.bundled === true
if (!externalWorkbench) buildWorkbench()
if (relative(root, output).replaceAll("\\", "/") !== "src-tauri/runtime")
  throw new Error("Invalid backend output path")
for (const directory of [resolve(root, "src-tauri"), output]) {
  try {
    if ((await lstat(directory)).isSymbolicLink())
      throw new Error(
        "Refusing to deploy through a linked backend output directory"
      )
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
}
// 此目录仅包含可重建的正式运行资源，不包含应用数据。
await rm(output, { recursive: true, force: true })
const result = spawnSync(
  "pnpm",
  [
    "--filter",
    "@moon/backend",
    "deploy",
    "--prod",
    "--ignore-scripts",
    // Tauri 不展开目录 junction；发行依赖必须完整落为普通目录，开发布局不变。
    "--config.node-linker=hoisted",
    "--registry=https://registry.npmjs.org",
    "src-tauri/runtime",
  ],
  {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: packagingEnvironment(),
  }
)
if (result.status !== 0) process.exit(result.status ?? 1)
// Includes bundled plugin server modules and manifests; web-only sources stay
// in the frontend graphs. Compare actual bytes rather than file fingerprints.
for (const file of sourceFiles) {
  const [source, packaged] = await Promise.all([
    readFile(resolve(root, "backend", file)),
    readFile(resolve(output, file)),
  ])
  if (!source.equals(packaged))
    throw new Error(`Backend deployment omitted or changed ${file}`)
}
await packageNodeRuntime(output)
const buildId = externalWorkbench
  ? officialPluginPins["moon-workbench"].buildId
  : (
      await readFile(resolve(root, workbenchAppPath, ".next/BUILD_ID"), "utf8")
    ).trim()
const workbenchOutput = resolve(output, workbenchReleasePath(buildId))
if (externalWorkbench) {
  const workbenchArtifact = resolve(output, "workbench/official-staging")
  await fetchOfficialPlugin("moon-workbench", workbenchArtifact)
  await mkdir(resolve(output, "workbench"), { recursive: true })
  await rename(resolve(workbenchArtifact, "app"), workbenchOutput)
  await rm(workbenchArtifact, { recursive: true })
} else await assembleWorkbench(workbenchOutput)
for (const [id, pin] of Object.entries(officialPluginPins)) {
  if (id !== "moon-workbench" && pin.bundled === true)
    await fetchOfficialPlugin(id, resolve(output, "official-plugins", id))
}
for (const [id, pin] of Object.entries(officialPluginBackendPins)) {
  if (pin.bundled === true)
    await fetchOfficialPlugin(
      id,
      resolve(output, "official-plugin-backends", id),
      "backend"
    )
}
await writeFile(resolve(output, packagedReleaseFile), buildId, "utf8")
await assembleBundledPluginWeb(output)
await writeRuntimeInventory(output)
await verifyRuntimeResources(output)
