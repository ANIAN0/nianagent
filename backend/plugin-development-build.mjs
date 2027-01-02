import { createHash } from "node:crypto"
import { readFile, readdir, realpath, stat, unlink } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { replaceJson } from "./atomic-file.mjs"
import {
  checkHostRequirements,
  developmentPackages,
  inside,
  readDevelopmentBuild,
  readPluginBuild,
  readyFile,
} from "./plugin-builds.mjs"
import { createPluginProcesses } from "./plugin-processes.mjs"
import { createPluginScope } from "./plugin-scope.mjs"
import { check, samePath } from "./plugin-primitives.mjs"
import { operationError } from "./operation-issue.mjs"
import { redactSensitive } from "./redact.mjs"

const ignored = new Set([
  "node_modules",
  ".git",
  ".dev",
  ".next",
  ".moon-builds",
  ".moon-sdk",
  "dist",
  "target",
  "coverage",
  ".turbo",
])
// A direct package selection must not expand the set of scripts we execute.
async function inputRepository(directory, repository) {
  if (!samePath(directory, repository)) return repository
  for (let root = dirname(directory); ; root = dirname(root)) {
    const source = await readFile(
      join(root, "moon.plugins.json"),
      "utf8"
    ).catch((error) => {
      if (error.code !== "ENOENT") throw error
    })
    if (source !== undefined) {
      const index = JSON.parse(source)
      const registered = [index.packages, index.backends].some(
        (paths) =>
          Array.isArray(paths) &&
          paths.some(
            (path) =>
              typeof path === "string" &&
              samePath(resolve(root, path), directory)
          )
      )
      return registered ? root : repository
    }
    if (dirname(root) === root) return repository
  }
}

async function fingerprint(directory, repository, signal, manifest) {
  repository = await inputRepository(directory, repository)
  const hash = createHash("sha256").update(
    JSON.stringify([process.platform, process.arch, process.versions.node])
  )
  async function file(path) {
    signal.throwIfAborted()
    const content = await readFile(path)
    hash.update(JSON.stringify([relative(repository, path), content.length]))
    hash.update(content)
  }
  async function tree(root) {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (
        entry.name.startsWith(".moon-") ||
        entry.name.endsWith(".tsbuildinfo") ||
        ignored.has(entry.name)
      )
        continue
      const path = join(root, entry.name)
      if (entry.isDirectory()) await tree(path)
      else if (entry.isFile()) await file(path)
    }
  }
  let cacheable = true
  await tree(directory)
  if (!samePath(directory, repository)) {
    const index = JSON.parse(
      await readFile(join(repository, "moon.plugins.json"), "utf8")
    )
    // An undeclared workspace dependency cannot safely reuse a cached build.
    if (
      index.buildInputs === undefined &&
      [
        manifest.dependencies,
        manifest.devDependencies,
        manifest.optionalDependencies,
        manifest.peerDependencies,
      ].some((group) =>
        Object.values(group ?? {}).some((version) =>
          String(version).startsWith("workspace:")
        )
      )
    )
      cacheable = false
    const shared = index.buildInputs ?? []
    check(
      Array.isArray(shared) && shared.length <= 64,
      "共享构建输入声明无效。"
    )
    for (const name of [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "moon.plugins.json",
      "tsconfig.json",
      ...shared,
    ]) {
      check(
        typeof name === "string" &&
          /^[\w.-]+(?:\/[\w.-]+)*$/.test(name) &&
          !name.split("/").some((part) => part === "." || part === ".."),
        "共享构建输入路径无效。"
      )
      const path = join(repository, name)
      const info = await stat(path).catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
      if (info?.isFile()) await file(await inside(repository, name))
      if (info?.isDirectory())
        await tree(await inside(repository, name, "directory"))
    }
  }
  return { inputs: hash.digest("hex"), cacheable }
}

async function runBuild(id, directory, script, signal) {
  const { scope } = createPluginScope()
  const processes = createPluginProcesses(id, scope)
  try {
    const result = await processes.processes.exec({
      binary: "pnpm",
      args: ["run", script],
      cwd: directory,
      signal,
      timeoutMs: 600_000,
      outputMode: "tail",
      maxStdoutBytes: 16384,
      maxStderrBytes: 16384,
    })
    if (result.code !== 0)
      throw operationError(
        "plugin_build_failed",
        `${id} 的 ${script} 构建失败，请查看构建日志。`,
        "retry",
        redactSensitive(
          stripVTControlCharacters(
            [result.stdout, result.stderr].filter(Boolean).join("\n")
          )
        ).slice(-8000) || `pnpm run ${script} 退出码 ${result.code}`
      )
  } catch (error) {
    signal.throwIfAborted()
    if (error.code === "ENOENT")
      throw new Error("找不到 pnpm，请检查 Moon 的开发环境。", { cause: error })
    throw error
  } finally {
    await processes.stop(true)
  }
}

// Only user-initiated development actions enter here. Never run scripts while
// listing repositories, restoring a pinned build, or observing a file change.
export async function prepareDevelopment(
  record,
  cacheRoot,
  force,
  signal,
  progress
) {
  const repository = await realpath(record.repository ?? record.directory)
  check(
    samePath(repository, record.repository ?? record.directory),
    "开发仓库实际路径已变化，请重新关联。"
  )
  const selected = (await developmentPackages(repository)).find(
    (item) => item.id === record.id
  )
  check(
    selected &&
      samePath(selected.directory, record.directory) &&
      !!selected.webDirectory === !!record.webDirectory &&
      (!selected.webDirectory ||
        (record.webDirectory &&
          samePath(selected.webDirectory, record.webDirectory))),
    "仓库中的插件目录已变化，请重新关联。"
  )
  // A paired build may publish one marker before the other script fails.
  // Restore only markers written by this attempt, never a newer watch build.
  const rollback = []
  try {
    const pending = []
    for (const directory of [selected.directory, selected.webDirectory].filter(
      Boolean
    )) {
      const manifest = JSON.parse(
        await readFile(await inside(directory, "package.json"), "utf8")
      )
      const { moon, scripts } = manifest
      check(moon.id === record.id, "开发包身份已变化，请重新关联。")
      check(moon.schemaVersion === 2, "插件版本不兼容，请更新开发源码。")
      await checkHostRequirements(moon)
      if (
        moon.frontendOnly &&
        !moon.web &&
        moon.contributions?.pages?.every((page) => page.host === "workbench")
      )
        continue
      const steps = ["build:app", "build:web"].filter(
        (name) => typeof scripts?.[name] === "string"
      )
      if (!steps.length) continue
      const key = createHash("sha256").update(directory).digest("hex")
      const cache = join(cacheRoot, key + ".json")
      const { inputs, cacheable } = await fingerprint(
        directory,
        repository,
        signal,
        manifest
      )
      const previous = await readFile(cache, "utf8")
        .then(JSON.parse)
        .catch(() => null)
      async function current() {
        const build = await readPluginBuild(directory, { development: true })
        check(
          build.id === record.id && !build.incompatibleReason && build.buildId,
          "开发构建无效。"
        )
        for (const path of build.marker?.assets ?? [])
          await inside(build.buildRoot, path)
        return build.buildId
      }
      if (
        !force &&
        cacheable &&
        previous?.inputs === inputs &&
        previous.buildId === (await current().catch(() => null))
      )
        continue
      const before = await readFile(join(directory, readyFile), "utf8").catch(
        (error) => {
          if (error.code === "ENOENT") return null
          throw error
        }
      )
      const marker = join(directory, readyFile)
      try {
        for (const script of steps) {
          progress(script)
          await runBuild(record.id, directory, script, signal)
        }
      } finally {
        const after = await readFile(marker, "utf8").catch(() => null)
        if (before !== after && after !== null)
          rollback.push(async () => {
            if ((await readFile(marker, "utf8")) !== after) return
            if (before === null) await unlink(marker)
            else await replaceJson(marker, JSON.parse(before))
          })
      }
      const buildId = await current()
      check(
        before !== (await readFile(join(directory, readyFile), "utf8")),
        "构建脚本未更新完成记录。"
      )
      check(
        inputs ===
          (await fingerprint(directory, repository, signal, manifest)).inputs,
        "构建期间源码发生变化，请重新构建。"
      )
      if (cacheable) pending.push({ cache, inputs, buildId })
    }
    signal.throwIfAborted()
    const build = await readDevelopmentBuild({
      ...selected,
      applied: record.applied,
    })
    for (const { cache, inputs, buildId } of pending)
      await replaceJson(cache, { inputs, buildId }, { signal })
    return { build, selected }
  } catch (error) {
    const restored = await Promise.allSettled(
      rollback.map((restore) => restore())
    )
    if (restored.some((item) => item.status === "rejected"))
      throw new Error("构建未完成，无法恢复全部构建记录，请检查开发仓库。", {
        cause: error,
      })
    throw error
  }
}
