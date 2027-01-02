import { fileURLToPath } from "node:url"
import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import {
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path"
import { workbenchDataVersion } from "./workbench-upgrade.mjs"
import { replaceJson } from "./atomic-file.mjs"
import { operationError } from "./operation-issue.mjs"
import {
  check,
  identifier,
  isSharedCandidate,
  safeError,
  sharedToolName,
} from "./plugin-primitives.mjs"

import {
  assertPluginPair,
  pluginContributionRecords,
  unsupportedPluginSchema,
  validatePluginManifest,
} from "./plugin-contract.mjs"

const moduleDir = dirname(fileURLToPath(import.meta.url))
let cachedHostVersion
export async function currentHostVersion() {
  if (cachedHostVersion !== undefined) return cachedHostVersion
  for (const candidate of [
    resolve(moduleDir, "../package.json"),
    resolve(moduleDir, "package.json"),
  ]) {
    try {
      const metadata = JSON.parse(await readFile(candidate, "utf8"))
      if (
        typeof metadata?.version === "string" &&
        /^\d+\.\d+\.\d+/.test(metadata.version)
      ) {
        cachedHostVersion = metadata.version
        return cachedHostVersion
      }
    } catch {
      // 继续尝试下一个候选路径。
    }
  }
  cachedHostVersion = "0.0.0"
  return cachedHostVersion
}

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || "").trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

export function satisfiesMinVersion(actual, minimum) {
  if (minimum === undefined) return true
  if (typeof minimum !== "string" || !/^\d+\.\d+\.\d+$/.test(minimum))
    return false
  const current = parseSemver(actual)
  const required = parseSemver(minimum)
  if (!current || !required) return false
  for (let i = 0; i < 3; i++) {
    if (current[i] !== required[i]) return current[i] > required[i]
  }
  return true
}

export async function checkMinimumHost(moon) {
  if (moon.minHostVersion === undefined) return
  const version = await currentHostVersion()
  check(
    satisfiesMinVersion(version, moon.minHostVersion),
    `插件要求 Moon ${moon.minHostVersion} 及以上版本（当前 ${version}）。`
  )
}

export const buildIdentifier = /^[a-zA-Z0-9_-]{1,100}$/
export const readyFile = ".moon-ready.json"
export const diagnosticFile = ".moon-build-error.json"
const repositoryFile = "moon.plugins.json"
const entryKinds = new Set(["web", "app", "pi", "cli", "services"])
const supportedWebSdkMinor = 4
const missingDevelopmentBuild = "plugin_development_build_missing"

async function json(path, optional = false) {
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch (error) {
    if (optional && error.code === "ENOENT") return undefined
    if (error instanceof SyntaxError)
      throw new Error("插件清单或构建记录不是有效 JSON。", { cause: error })
    throw error
  }
}

export async function inside(root, path, kind = "file") {
  check(
    typeof path === "string" &&
      path &&
      !isAbsolute(path) &&
      !path.includes(":") &&
      !path.split(/[\\/]/).includes(".."),
    "插件路径必须位于包内。"
  )
  const base = await realpath(root)
  const file = await realpath(resolve(base, path))
  const local = relative(base, file)
  check(
    local &&
      !isAbsolute(local) &&
      local !== ".." &&
      !local.startsWith(`..${sep}`),
    "插件路径实际指向包外。"
  )
  const info = await stat(file)
  check(
    kind === "directory" ? info.isDirectory() : info.isFile(),
    "插件入口类型不符。"
  )
  return file
}

export async function developmentPackages(source, issues = []) {
  check(isAbsolute(source), "请选择插件仓库的绝对路径。")
  const root = await realpath(source)
  check((await stat(root)).isDirectory(), "请选择插件目录。")
  const index = await json(join(root, repositoryFile), true)
  const packages = index ? index.packages : ["."]
  const backends = index?.backends ?? []
  check(
    Array.isArray(packages) &&
      Array.isArray(backends) &&
      packages.length + backends.length > 0 &&
      packages.length + backends.length <= 64,
    "插件仓库索引必须列出 1 至 64 个子包。"
  )
  const result = []
  const directories = new Set()
  const blocked = new Set()
  for (const [paths, backend] of [
    [packages, false],
    [backends, true],
  ]) {
    const ids = new Set()
    for (const path of paths) {
      // Keep repository boundaries and duplicate registrations strict. A
      // malformed child cannot authorize its counterpart as a standalone build.
      let directory, metadata
      try {
        directory = path === "." ? root : await inside(root, path, "directory")
        metadata = await json(join(directory, "package.json"))
        await validatePackageMetadata(directory, metadata, !index)
      } catch (error) {
        if (!index || (!directory && error.code !== "ENOENT")) throw error
        const id = metadata?.moon?.id
        blocked.add(
          typeof id === "string" && identifier.test(id) ? id : basename(path)
        )
        issues.push({
          directory: path,
          error:
            error.code === "ENOENT"
              ? "找不到子包或依赖文件。"
              : safeError(error),
        })
        continue
      }
      const { moon } = metadata
      check(
        !ids.has(moon.id) && !directories.has(directory),
        "插件仓库重复登记了子包。"
      )
      ids.add(moon.id)
      directories.add(directory)
      const name = metadata.displayName || metadata.name || moon.id
      const frontend = backend && result.find((item) => item.id === moon.id)
      if (frontend) {
        if (frontend.hasWeb) frontend.webDirectory = frontend.directory
        frontend.directory = directory
        frontend.workbenchModule = workbenchModuleFor(moon)
      } else {
        result.push({
          id: moon.id,
          name,
          directory,
          workbenchModule: workbenchModuleFor(moon),
          hasWeb: Boolean(moon.web),
        })
      }
    }
  }
  return result
    .filter((item) => !blocked.has(item.id))
    .map(({ hasWeb: _hasWeb, ...item }) => item)
}

export async function readDevelopmentBuild(record, restore = false) {
  if (!record.webDirectory)
    return readPluginBuild(record.directory, {
      development: true,
      pinned: restore ? record.applied : undefined,
    })
  const { moon } = await packageMetadata(record.webDirectory, true)
  check(moon.frontendOnly && moon.web, "开发关联已失效，请解除后重新关联。")
  const [appResult, webResult] = await Promise.allSettled([
    readPluginBuild(record.directory, {
      development: true,
      pinned: restore ? record.applied?.app : undefined,
    }),
    readPluginBuild(record.webDirectory, {
      development: true,
      pinned: restore ? record.applied?.web : undefined,
    }),
  ])
  if (
    appResult.status === "rejected" &&
    webResult.status === "rejected" &&
    appResult.reason?.issue?.code === missingDevelopmentBuild &&
    webResult.reason?.issue?.code === missingDevelopmentBuild
  )
    throw operationError(
      missingDevelopmentBuild,
      `${webResult.reason.issue.summary}${appResult.reason.issue.summary}`
    )
  if (appResult.status === "rejected") throw appResult.reason
  if (webResult.status === "rejected") throw webResult.reason
  const app = appResult.value
  const web = webResult.value
  if (app.incompatibleReason) return app
  if (web.incompatibleReason)
    return { ...app, incompatibleReason: web.incompatibleReason }
  assertPluginPair(web, app)
  check(
    app.id === web.id &&
      web.manifest.frontendOnly === true &&
      web.manifest.webEntry &&
      !app.manifest.frontendOnly,
    "开发仓库的前后端声明不匹配。"
  )
  return {
    ...app,
    buildId: createHash("sha256")
      .update(JSON.stringify([app.buildId, web.buildId]))
      .digest("hex"),
    marker: { app: app.marker, web: web.marker },
    changedEntries:
      record.applied?.app?.buildId === app.buildId ? ["web"] : ["app", "web"],
    webRoot: web.webRoot,
    manifest: {
      ...app.manifest,
      webEntry: web.manifest.webEntry,
      webStyle: web.manifest.webStyle,
      ui: web.manifest.ui,
      capabilities: {
        ...app.manifest.capabilities,
        web: web.manifest.capabilities?.web,
      },
      contributionRecords: mergePluginContributions(app.manifest, web.manifest),
    },
  }
}

export function workbenchModuleFor(moon) {
  const pages = moon.contributions?.pages?.filter(
    (page) => page.host === "workbench"
  )
  return (pages?.find((page) => page.default) ?? pages?.[0])?.path.split("/")[1]
}

export function mergePluginContributions(backend, frontend) {
  const records = new Map()
  for (const item of [
    ...(backend?.contributionRecords ?? []),
    ...(frontend?.contributionRecords ?? []),
  ])
    records.set(`${item.kind}:${item.id}`, item)
  return [...records.values()]
}

function supportsApi(range) {
  if (range === undefined || range === "*") return true
  if (typeof range !== "string" || !range.trim()) return false
  return range.split("||").some((branch) =>
    branch
      .trim()
      .split(/\s+/)
      .every((condition) => {
        const match = /^(>=|<=|>|<|=|\^|~)?(\d+)(?:\.0(?:\.0)?)?$/.exec(
          condition
        )
        if (!match) return false
        const version = Number(match[2])
        switch (match[1]) {
          case ">=":
            return 1 >= version
          case "<=":
            return 1 <= version
          case ">":
            return 1 > version
          case "<":
            return 1 < version
          default:
            return version === 1
        }
      })
  )
}

async function packageMetadata(directory, allowIncompatible = false) {
  const metadata = await json(join(directory, "package.json"))
  return validatePackageMetadata(directory, metadata, allowIncompatible)
}

async function validatePackageMetadata(directory, metadata, allowIncompatible) {
  const moon = metadata?.moon
  check(
    typeof moon?.id === "string" && identifier.test(moon.id),
    "插件须声明稳定 ID。"
  )
  if (allowIncompatible && moon.schemaVersion !== 2) return { metadata, moon }
  validatePluginManifest(moon, metadata)
  check(moon.apiVersion === 1, "插件入口须声明 Moon API 1。")
  check(supportsApi(moon.hostRange), "插件声明的宿主 API 范围不兼容。")
  if (moon.webSdkMinor !== undefined)
    check(
      Number.isSafeInteger(moon.webSdkMinor) &&
        moon.webSdkMinor >= 0 &&
        moon.webSdkMinor <= supportedWebSdkMinor,
      "插件需要更新版本的 Moon Web SDK。"
    )
  check(
    typeof metadata.version === "string" && metadata.version.length <= 100,
    "插件缺少有效发布版本。"
  )
  check(
    moon.appRuntime === undefined ||
      (moon.app && moon.appRuntime === "on-demand-process"),
    "插件后台运行方式无效。"
  )
  if (workbenchModuleFor(moon) !== undefined) {
    check(
      typeof workbenchModuleFor(moon) === "string" &&
        identifier.test(workbenchModuleFor(moon)) &&
        workbenchModuleFor(moon) !== "api",
      "工作台模块需要有效的页面路径标识。"
    )
  }
  if (moon.appRuntime === "on-demand-process") {
    const operations = moon.operations
    check(
      operations &&
        typeof operations === "object" &&
        !Array.isArray(operations) &&
        Object.keys(operations).length <= 128,
      "按需应用须在清单中声明操作目录。"
    )
    for (const [name, operation] of Object.entries(operations)) {
      check(
        /^[A-Za-z0-9_-]{1,128}$/.test(name) &&
          operation?.input?.type === "object" &&
          operation.input.additionalProperties === false &&
          operation.output?.type === "object" &&
          operation.output.additionalProperties === false,
        "按需操作需要声明严格的输入与输出 schema。"
      )
      if (operation.action || operation.actionOnly) {
        const meta = operation.action
        check(
          meta &&
            typeof meta.title === "string" &&
            meta.title.trim() &&
            meta.title.length <= 120 &&
            Number.isSafeInteger(meta.major) &&
            meta.major > 0 &&
            typeof meta.unattended === "boolean" &&
            ["read", "write", "launch", "execute"].includes(meta.effect) &&
            (!meta.resource ||
              ["desktop", "browser", "process", "agent"].includes(
                meta.resource
              )) &&
            operation.input.properties &&
            operation.output.properties &&
            (meta.preflight === undefined ||
              typeof meta.preflight === "boolean" ||
              (meta.preflight === "environment" && !meta.pinnedFile)) &&
            (!meta.pinnedFile ||
              Object.hasOwn(operation.input.properties, meta.pinnedFile)) &&
            !operation.toolOnly &&
            operation.scope !== "session" &&
            (!operation.actionOnly ||
              !(moon.piTools ?? []).some((tool) => tool.operation === name)),
          "任务动作声明无效。"
        )
      }
      check(
        operation.timeoutMs === undefined ||
          (Number.isSafeInteger(operation.timeoutMs) &&
            operation.timeoutMs >= 100 &&
            operation.timeoutMs <= 600000),
        "按需操作的超时声明无效。"
      )
    }
    check(
      moon.appIdleMs === undefined ||
        (Number.isInteger(moon.appIdleMs) &&
          moon.appIdleMs >= 1000 &&
          moon.appIdleMs <= 600000),
      "按需应用空闲时间无效。"
    )
    check(
      moon.appCloseMs === undefined ||
        (Number.isSafeInteger(moon.appCloseMs) &&
          moon.appCloseMs >= 1000 &&
          moon.appCloseMs <=
            (moon.capabilities?.backend?.includes("processes.closeExec")
              ? 10000
              : 4000)),
      "按需应用退出时间无效。"
    )
    if (moon.piTools !== undefined) {
      check(
        Array.isArray(moon.piTools) && moon.piTools.length <= 128,
        "按需 Pi 工具清单无效。"
      )
      const tools = new Set()
      const sharedTools = new Set()
      for (const tool of moon.piTools) {
        check(
          tool &&
            /^[a-z][a-z0-9_-]{0,127}$/.test(tool.name) &&
            !tools.has(tool.name) &&
            Object.hasOwn(operations, tool.operation) &&
            typeof tool.description === "string" &&
            typeof tool.resource === "string" &&
            ["read", "write"].includes(tool.effect),
          "按需 Pi 工具需要声明唯一名称、对应操作和作用范围。"
        )
        tools.add(tool.name)
        check(
          (tool.shareable === undefined ||
            typeof tool.shareable === "boolean") &&
            (tool.pi === undefined || typeof tool.pi === "boolean"),
          "工具 shareable 和 pi 必须是布尔值。"
        )
        const candidate = isSharedCandidate(moon, tool)
        check(
          tool.shareable !== true || candidate,
          "会话专属操作或生命周期钩子不能共享，请声明 shareable: false。"
        )
        if (candidate) {
          const name =
            tool.sharedName === undefined ? tool.name : tool.sharedName
          check(
            typeof name === "string" &&
              sharedToolName.test(name) &&
              !sharedTools.has(name),
            "共享工具名须唯一且符合小写字母开头的 1–48 位小写字母、数字或下划线格式，请设置 sharedName。"
          )
          check(
            tool.disabledWhenReadOnly === undefined ||
              (tool.disabledWhenReadOnly === true && tool.effect === "write"),
            "只读模式限制仅适用于写工具。"
          )
          if (tool.summaryCommands !== undefined) {
            check(
              Array.isArray(tool.summaryCommands) &&
                tool.summaryCommands.length <= 128 &&
                tool.summaryCommands.every(
                  (name) =>
                    typeof name === "string" &&
                    /^[a-z][a-z0-9_-]{0,63}(?: [a-z][a-z0-9_-]{0,63})?$/.test(
                      name
                    )
                ),
              "摘要命令必须为固定的操作名列表。"
            )
          }
          if (tool.commands !== undefined) {
            check(
              Array.isArray(tool.commands) &&
                tool.commands.length > 0 &&
                tool.commands.length <= 128,
              "共享工具操作目录无效。"
            )
            const names = new Set()
            for (const command of tool.commands) {
              check(
                typeof command?.name === "string" &&
                  /^[a-z][a-z0-9_-]{0,127}$/.test(command.name) &&
                  !names.has(command.name) &&
                  typeof command.description === "string" &&
                  command.description.length <= 8000 &&
                  (command.effect === "read" ||
                    (command.effect === "write" && tool.effect === "write")) &&
                  command.inputSchema?.type === "object" &&
                  command.inputSchema.additionalProperties === false,
                "共享工具子操作声明无效。"
              )
              names.add(command.name)
            }
          }
          sharedTools.add(name)
        }
      }
    }
    if (moon.sessionHooks !== undefined) {
      check(
        moon.sessionHooks &&
          typeof moon.sessionHooks === "object" &&
          !Array.isArray(moon.sessionHooks) &&
          (moon.sessionHooks.taskShutdown === undefined ||
            (typeof moon.sessionHooks.taskShutdown === "string" &&
              Object.hasOwn(operations, moon.sessionHooks.taskShutdown) &&
              operations[moon.sessionHooks.taskShutdown].toolOnly === true &&
              !operations[moon.sessionHooks.taskShutdown].action &&
              !operations[moon.sessionHooks.taskShutdown].input.required
                ?.length &&
              !operations[moon.sessionHooks.taskShutdown].output.required
                ?.length &&
              !(moon.piTools ?? []).some(
                (t) => t.operation === moon.sessionHooks.taskShutdown
              ))) &&
          (moon.sessionHooks.sharedShutdown === undefined ||
            (typeof moon.sessionHooks.sharedShutdown === "string" &&
              Object.hasOwn(operations, moon.sessionHooks.sharedShutdown) &&
              operations[moon.sessionHooks.sharedShutdown].toolOnly ===
                true)) &&
          (moon.sessionHooks.shutdown === undefined ||
            (typeof moon.sessionHooks.shutdown === "string" &&
              Object.hasOwn(operations, moon.sessionHooks.shutdown))),
        "按需会话钩子须声明已登记的操作。"
      )
    }
    check(
      moon.appPolicy === undefined ||
        (!moon.desktopActivation &&
          ["demand", "background", "startup"].includes(moon.appPolicy)),
      "独立后台运行策略无效或与启动方式冲突。"
    )
    if (moon.desktopActivation !== undefined) {
      check(
        moon.desktopActivation === "host" &&
          moon.appRuntime === "on-demand-process" &&
          Array.isArray(moon.capabilities?.backend) &&
          moon.capabilities.backend.some((cap) =>
            ["desktop.translation", "desktop.screenPin"].includes(cap)
          ),
        "宿主桌面开关要求按需进程和已声明的桌面能力。"
      )
    }
  }
  for (const dependency of Object.values({
    ...metadata.dependencies,
    ...metadata.optionalDependencies,
  })) {
    check(
      typeof dependency === "string" && !/^(workspace|link):/.test(dependency),
      "插件运行依赖必须在包内完成解析。"
    )
    if (dependency.startsWith("file:"))
      await inside(directory, dependency.slice(5), "directory")
  }
  return { metadata, moon }
}

export async function readPluginBuild(
  directory,
  { development = false, pinned } = {}
) {
  const root = await realpath(directory)
  const { metadata, moon } = await packageMetadata(root, true)
  if (moon.schemaVersion === 2) await checkMinimumHost(moon)
  if (moon.schemaVersion !== 2) {
    const marker =
      pinned ?? (await json(join(root, readyFile), true).catch(() => undefined))
    const buildId = marker?.buildId ?? moon.buildId
    return {
      id: moon.id,
      root,
      buildId:
        typeof buildId === "string" && buildIdentifier.test(buildId)
          ? buildId
          : "incompatible-" +
            createHash("sha256").update(JSON.stringify(metadata)).digest("hex"),
      changedEntries: [],
      incompatibleReason: unsupportedPluginSchema,
      manifest: {
        name: moon.name || metadata.displayName || metadata.name || moon.id,
        version: metadata.version || "未提供",
        description:
          typeof metadata.description === "string" ? metadata.description : "",
        entries: {},
      },
    }
  }
  const manifestOnly =
    moon.frontendOnly === true &&
    !moon.web &&
    moon.contributions?.pages?.length > 0 &&
    moon.contributions.pages.every((page) => page.host === "workbench")
  const marker = manifestOnly
    ? undefined
    : (pinned ?? (await json(join(root, readyFile), true)))
  if (development && manifestOnly)
    return {
      id: moon.id,
      root,
      manifest: {
        ...moon,
        contributionRecords: pluginContributionRecords(moon),
      },
    }
  if (development && !marker) {
    throw operationError(
      missingDevelopmentBuild,
      `插件「${moon.id}」缺少开发构建完成记录（${readyFile}）。请在开发者页面重新构建，或检查子包的构建脚本。`
    )
  }
  const buildId = marker?.buildId ?? moon.buildId
  check(
    typeof buildId === "string" && buildIdentifier.test(buildId),
    "插件缺少有效的构建 ID。"
  )
  const changedEntries = marker?.changedEntries
  if (changedEntries !== undefined)
    check(
      Array.isArray(changedEntries) &&
        changedEntries.length > 0 &&
        changedEntries.every((kind) => entryKinds.has(kind)),
      "构建声明了未知变更入口。"
    )
  const buildRoot = marker?.directory
    ? await inside(root, marker.directory, "directory")
    : root
  const web = marker?.web ?? moon.web
  const style = marker?.style ?? moon.style
  const app = marker?.app ?? moon.app
  const pi = marker?.pi ?? moon.pi
  const cli = await readCliEntries(root, moon.cli, buildRoot, marker?.assets)
  if (moon.frontendOnly === true)
    check(
      (web || manifestOnly) &&
        !app &&
        !pi &&
        !moon.services &&
        !Object.keys(cli).length,
      "前端制品只可声明 Web 及其样式。"
    )
  let staticRoot
  if (moon.services?.static) {
    staticRoot = await inside(root, moon.services.static.directory, "directory")
    await inside(staticRoot, "index.html")
  }
  let standalone
  if (moon.services?.workbench) {
    const service = moon.services.workbench
    check(
      moon.id === "moon-workbench" && service.protocol === 1,
      "共享工作台插件必须声明 Moon 工作台协议 1。"
    )
    const entry = await inside(root, service.entry)
    const application = resolve(entry, "..")
    await inside(application, ".next/static", "directory")
    const actualBuild = (
      await readFile(await inside(application, ".next/BUILD_ID"), "utf8")
    ).trim()
    check(
      actualBuild === buildId,
      "Next standalone 构建标识与插件构建标识不一致。"
    )
    const dataSchemaVersion = moon.dataSchemaVersion
    const { writableDataRange, readableDataRange } = moon
    check(
      dataSchemaVersion === workbenchDataVersion &&
        [writableDataRange, readableDataRange].every(
          (range) =>
            Array.isArray(range) &&
            range.length === 2 &&
            range.every((value) => value === workbenchDataVersion)
        ) &&
        service.migration === undefined,
      `工作台仅支持数据版本 ${workbenchDataVersion}，请使用当前版本的工作台包。`
    )
    standalone = {
      entry,
      buildId,
      protocol: 1,
      dataSchemaVersion,
      writableDataRange,
      readableDataRange,
    }
  }
  await Promise.all([
    web && inside(marker?.web ? buildRoot : root, web),
    style && inside(marker?.style ? buildRoot : root, style),
    app && inside(marker?.app ? buildRoot : root, app),
    pi && inside(marker?.pi ? buildRoot : root, pi),
  ])
  check(
    web ||
      app ||
      pi ||
      Object.keys(cli).length ||
      staticRoot ||
      standalone ||
      manifestOnly ||
      moon.contributions?.pages?.some((page) => page.host === "workbench"),
    "插件包没有可执行入口。"
  )
  const relativeToRoot = (path) => relative(root, path)
  return {
    id: moon.id,
    root,
    buildId,
    changedEntries:
      moon.frontendOnly === true
        ? ["web"]
        : (changedEntries ?? [...entryKinds]),
    marker,
    buildRoot,
    webRoot: marker?.web ? buildRoot : root,
    cli,
    staticRoot,
    standalone,
    manifest: {
      ...moon,
      contributionRecords: pluginContributionRecords(moon),
      workbenchModule: workbenchModuleFor(moon),
      ...(moon.configurationSchema === undefined
        ? {
            configurationSchema: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          }
        : {}),
      description: moon.ui.summary,
      entries: {
        ...(app
          ? { app: marker?.app ? relativeToRoot(resolve(buildRoot, app)) : app }
          : {}),
        ...(pi
          ? { pi: marker?.pi ? relativeToRoot(resolve(buildRoot, pi)) : pi }
          : {}),
      },
      webEntry: web || "",
      webStyle: style
        ? relative(
            marker?.web ? buildRoot : root,
            resolve(marker?.style ? buildRoot : root, style)
          )
        : "",
    },
  }
}

async function readCliEntries(root, declaration, buildRoot, assets) {
  if (declaration === undefined) return {}
  check(
    declaration &&
      typeof declaration === "object" &&
      !Array.isArray(declaration) &&
      Object.keys(declaration).length <= 32,
    "CLI 清单无效。"
  )
  return Object.fromEntries(
    await Promise.all(
      Object.entries(declaration).map(async ([name, cli]) => {
        check(
          identifier.test(name) &&
            cli &&
            ["node", "native"].includes(cli.runtime),
          "CLI 须声明稳定名称和执行方式。"
        )
        check(
          cli.args === undefined ||
            (Array.isArray(cli.args) &&
              cli.args.length <= 64 &&
              cli.args.every(
                (argument) =>
                  typeof argument === "string" &&
                  argument.length <= 4096 &&
                  !argument.includes("\0")
              )),
          "CLI 固定参数无效。"
        )
        check(
          cli.timeoutMs === undefined ||
            (Number.isInteger(cli.timeoutMs) &&
              cli.timeoutMs >= 100 &&
              cli.timeoutMs <= 600000),
          "CLI 超时配置无效。"
        )
        if (name === "open-application")
          check(
            cli.runtime === "native" && !cli.forwardArgs,
            "独立应用入口须使用固定参数的原生 CLI。"
          )
        const packaged = Array.isArray(assets) && assets.includes(cli.entry)
        const executable = await inside(packaged ? buildRoot : root, cli.entry)
        if (process.platform === "win32" && cli.runtime === "native")
          check(
            /\.exe$/i.test(executable),
            "Windows 原生 CLI 须声明 .exe 文件。"
          )
        return [name, { ...cli, executable }]
      })
    )
  )
}

export async function buildDiagnostic(directory) {
  const record = await json(join(directory, diagnosticFile), true)
  if (record && typeof record.message === "string")
    return record.message.slice(0, 16000)
  return ""
}

export async function pruneDevelopmentBuilds(root, protectedDirectories) {
  const directory = await inside(root, ".moon-builds", "directory")
  const marker = await json(join(root, readyFile), true)
  const protectedPaths = new Set([
    ...protectedDirectories,
    marker?.directory && resolve(root, marker.directory),
  ])
  const items = await readdir(directory, { withFileTypes: true }).catch(
    (error) => (error.code === "ENOENT" ? [] : Promise.reject(error))
  )
  const oldBuilds = items
    .filter(
      (item) =>
        item.isDirectory() &&
        /^\d{13}-[\da-f-]{12}$/.test(item.name) &&
        !protectedPaths.has(join(directory, item.name))
    )
    .map((item) => item.name)
    .sort()
    .reverse()
    .slice(3)
  await Promise.all(
    oldBuilds.map(async (name) => {
      const owner = await inside(directory, `${name}/.moon-generated`).catch(
        () => undefined
      )
      if (owner && (await readFile(owner, "utf8")) === name)
        await rm(join(directory, name), { recursive: true, force: true })
    })
  )
}

export class PluginBuildStore {
  constructor(root) {
    this.root = root
    this.inbox = join(root, ".inbox")
    this.receipts = join(root, ".receipts")
  }

  release(id, buildId) {
    check(
      identifier.test(id) && buildIdentifier.test(buildId),
      "插件或构建 ID 无效。"
    )
    return join(this.root, id, "releases", buildId)
  }

  pointer(id) {
    check(identifier.test(id), "插件 ID 无效。")
    return join(this.root, id, "current.json")
  }

  async removeSelection(id) {
    await rm(this.pointer(id), { force: true })
  }

  async selections() {
    const directories = await readdir(this.root, { withFileTypes: true }).catch(
      (error) => {
        if (error.code === "ENOENT") return []
        throw error
      }
    )
    return Promise.all(
      directories
        .filter((item) => item.isDirectory() && identifier.test(item.name))
        .map(async ({ name }) => {
          try {
            return [name, await json(this.pointer(name), true)]
          } catch {
            return [name, { issue: "插件发布指针无法读取，原文件已保留。" }]
          }
        })
    )
  }

  async selection(id) {
    return (await json(this.pointer(id), true)) || {}
  }

  async updatePending(id, intent, { expected } = {}) {
    const selection = await this.selection(id)
    check(
      selection.pendingTarget?.id === expected,
      "共享工作台切换状态已变化，请重新读取。"
    )
    const { pendingTarget: _previous, ...current } = selection
    await replaceJson(this.pointer(id), {
      ...current,
      ...(intent ? { pendingTarget: intent } : {}),
    })
  }

  async select(id, buildId, previousBuildId, signal, pairedWeb) {
    const { pendingTarget: _pending, ...previous } = await this.selection(id)
    return replaceJson(
      this.pointer(id),
      {
        ...previous,
        buildId,
        previousBuildId,
        paired: !!pairedWeb,
        ...(pairedWeb && {
          frontendBuildId: pairedWeb.buildId,
          previousFrontendBuildId: previous.frontendBuildId,
        }),
        lastPublication: "backend",
        updatedAt: new Date().toISOString(),
      },
      { signal }
    )
  }

  async selectFrontend(id, frontendBuildId, previousFrontendBuildId, signal) {
    const previous = await this.selection(id)
    return replaceJson(
      this.pointer(id),
      {
        ...previous,
        frontendBuildId,
        previousFrontendBuildId,
        paired: false,
        lastPublication: "frontend",
      },
      { signal }
    )
  }

  async pending() {
    await mkdir(this.inbox, { recursive: true })
    return (await readdir(this.inbox, { withFileTypes: true }))
      .filter((file) => file.isFile() && file.name.endsWith(".ready.json"))
      .map((file) => file.name.slice(0, -".ready.json".length))
      .filter((id) => buildIdentifier.test(id))
      .sort()
  }

  async receipt(delivery) {
    return json(join(this.receipts, `${delivery}.json`), true)
  }

  async record(delivery, value) {
    return replaceJson(join(this.receipts, `${delivery}.json`), value)
  }

  async pruneReleases(id, protectedBuilds) {
    const pointer = await json(this.pointer(id), true)
    const protectedIds = new Set([
      ...protectedBuilds,
      pointer?.buildId,
      pointer?.previousBuildId,
      pointer?.frontendBuildId,
      pointer?.previousFrontendBuildId,
      pointer?.pendingTarget?.buildId,
    ])
    const releases = join(this.root, id, "releases")
    const files = await readdir(releases, { withFileTypes: true }).catch(
      (error) => (error.code === "ENOENT" ? [] : Promise.reject(error))
    )
    await Promise.all(
      files
        .filter(
          (file) =>
            file.isDirectory() &&
            buildIdentifier.test(file.name) &&
            !protectedIds.has(file.name)
        )
        .map(async (file) => {
          const directory = this.release(id, file.name)
          const owner = await json(join(directory, ".moon-install.json"), true)
          if (typeof owner?.source === "string")
            await rm(directory, { recursive: true, force: true })
        })
    )
  }

  async stage(source, delivery, validate) {
    const previous = delivery && (await this.receipt(delivery))
    if (previous?.phase === "moving") {
      const completed = await readPluginBuild(
        this.release(previous.id, previous.buildId)
      ).catch((error) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (completed) {
        validate(completed)
        return completed
      }
    }
    const candidate = await readPluginBuild(source)
    validate(candidate)
    const destination = this.release(candidate.id, candidate.buildId)
    const matchesExisting = await json(
      join(destination, ".moon-install.json"),
      true
    )
    if (
      matchesExisting?.source === candidate.root &&
      matchesExisting.delivery === (delivery ?? null)
    )
      return readPluginBuild(destination)
    if (delivery) {
      check(
        !(await stat(destination).catch((error) =>
          error.code === "ENOENT" ? undefined : Promise.reject(error)
        )),
        "已有相同构建 ID；原发布目录已保留，请使用新的构建 ID。"
      )
      await this.record(delivery, {
        phase: "moving",
        id: candidate.id,
        buildId: candidate.buildId,
      })
    }
    const staging = join(this.root, candidate.id, "staging", randomUUID())
    try {
      await mkdir(resolve(staging, ".."), { recursive: true })
      await cp(candidate.root, staging, {
        recursive: true,
        dereference: true,
        mode: constants.COPYFILE_EXCL,
        errorOnExist: true,
        force: false,
        filter: async (path) => {
          const actual = await realpath(path)
          check(
            actual === candidate.root ||
              (!relative(candidate.root, actual).startsWith(`..${sep}`) &&
                !isAbsolute(relative(candidate.root, actual)) &&
                relative(candidate.root, actual) !== ".."),
            "插件包含指向包外的符号链接。"
          )
          return true
        },
      })
      const complete = await readPluginBuild(staging)
      check(
        complete.id === candidate.id && complete.buildId === candidate.buildId,
        "复制期间插件构建发生变化。"
      )
      validate(complete)
      await replaceJson(join(staging, ".moon-install.json"), {
        source: candidate.root,
        delivery: delivery ?? null,
      })
      await mkdir(resolve(destination, ".."), { recursive: true })
      try {
        await rename(staging, destination)
      } catch (error) {
        if (
          ["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code) &&
          (await stat(destination).catch(() => undefined))
        )
          throw new Error(
            "已有相同构建 ID；原发布目录已保留，请使用新的构建 ID。",
            { cause: error }
          )
        throw error
      }
      return await readPluginBuild(destination)
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
}
