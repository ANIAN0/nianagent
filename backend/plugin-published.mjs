import { assertPluginPair } from "./plugin-contract.mjs"
import { mkdir, readFile, rm } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { check, identifier, samePath, safeError } from "./plugin-primitives.mjs"
import { replaceJson } from "./atomic-file.mjs"
import { fetchMarketResource, fetchPinnedPlugin } from "./plugin-artifacts.mjs"
import { readPluginBuild } from "./plugin-builds.mjs"
import { operationError, publicFailure } from "./operation-issue.mjs"
import { currentTraceId } from "./request-context.mjs"

const moduleDir = dirname(fileURLToPath(import.meta.url))
let cachedHostVersion
async function currentHostVersion() {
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

function satisfiesMinVersion(actual, minimum) {
  if (!minimum) return true
  const current = parseSemver(actual)
  const required = parseSemver(minimum)
  if (!current || !required) return false
  for (let i = 0; i < 3; i++) {
    if (current[i] !== required[i]) return current[i] > required[i]
  }
  return true
}

const repository = "ANIAN0/nianagent-plugins"
const origin = "https://github.com/" + repository
const firstText = (...values) =>
  values.find((value) => typeof value === "string" && value.trim())?.trim() ??
  ""
const tagPattern = /^catalog-v\d+\.\d+\.\d+$/
const snapshot = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex")

async function readCatalogJson(url, signal) {
  const response = await fetchMarketResource(url, {
    signal: AbortSignal.any([
      AbortSignal.timeout(30000),
      ...(signal ? [signal] : []),
    ]),
  })
  if (!response.ok)
    throw Object.assign(new Error("无法读取插件集，HTTP " + response.status), {
      code: "HTTP_" + response.status,
    })
  return response.json()
}

function marketErrorCodes(error) {
  const codes = new Set()
  let cause = error
  for (let depth = 0; cause && depth < 5; depth++, cause = cause.cause) {
    if (["AbortError", "TimeoutError", "SyntaxError"].includes(cause.name))
      codes.add(cause.name)
    const errors =
      cause instanceof AggregateError ? cause.errors.slice(0, 4) : []
    for (const item of [cause, ...errors]) {
      if (
        typeof item?.code === "string" &&
        /^[A-Z][A-Z0-9_]{1,63}$/.test(item.code)
      )
        codes.add(item.code)
    }
  }
  return [...codes]
}

const retryableCatalogErrors = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "TimeoutError",
])

async function catalogJson(url, signal) {
  try {
    return await readCatalogJson(url, signal)
  } catch (error) {
    if (
      signal?.aborted ||
      !marketErrorCodes(error).some((code) => retryableCatalogErrors.has(code))
    )
      throw error
    try {
      return await readCatalogJson(url, signal)
    } catch (retryError) {
      if (
        signal?.aborted ||
        !marketErrorCodes(retryError).some((code) =>
          retryableCatalogErrors.has(code)
        )
      )
        throw retryError
      throw Object.assign(
        operationError(
          "plugin_market_connection",
          "无法连接 GitHub 读取官方插件目录，请检查 Moon 的网络代理后重试。"
        ),
        { cause: retryError }
      )
    }
  }
}

export class PublishedPlugins {
  constructor(host) {
    this.host = host
    this.blocked = new Set()
    this.marketMetadata = new Map()
  }
  isBlocked(entry) {
    return this.blocked.has(entry.id) || this.blocked.has(entry.declaredId)
  }
  async sources(action, source, signal) {
    this.host.assertLocalManagement()
    if (action === "list") {
      const saved = (await this.host.document()).publishedRepositories
      return saved === undefined ? [origin] : saved
    }
    check(
      source?.replace(/(?:\.git)?\/?$/, "").toLowerCase() ===
        origin.toLowerCase(),
      "请输入官方插件仓库的 GitHub 地址。"
    )
    return this.host.mutate(
      (document) => {
        check(["add", "remove"].includes(action), "未知的来源操作。")
        return (document.publishedRepositories =
          action === "add" ? [origin] : [])
      },
      signal,
      false
    )
  }

  async marketStep(operation, name, signal, action) {
    const start = performance.now()
    try {
      return await action()
    } catch (error) {
      const cancelled = signal?.aborted || error?.name === "AbortError"
      const { issue } = publicFailure(error, operation, cancelled)
      const codes = marketErrorCodes(error).slice(0, 4).join(", ")
      try {
        this.host.ports?.diagnostics?.append({
          module: "plugin-market",
          event: `${operation}.${name}`,
          level: cancelled ? "info" : "error",
          traceId: currentTraceId(),
          durationMs: performance.now() - start,
          outcome: "unknown",
          error: {
            code: issue.code,
            errorId: issue.errorId,
            cause: [issue.summary, codes].filter(Boolean).join(" "),
          },
        })
      } catch {
        // Keep the market error if the diagnostic writer is unavailable.
      }
      throw error
    }
  }

  async catalog(signal, operation = "pluginPublishedCatalog") {
    const step = (name, action) =>
      this.marketStep(operation, name, signal, action)
    await step("readSources", async () => {
      check(
        (await this.sources("list")).includes(origin),
        "请先关联官方发布仓库。"
      )
    })
    await step("discoverLocalPlugins", () => this.host.discover())
    signal?.throwIfAborted()
    const cached = this.releaseCatalog
    const fresh = cached && Date.now() < cached.expiresAt
    const { tag, index, ref } = fresh
      ? cached
      : await this.loadReleaseCatalog(step, signal)
    const catalog = await step("assembleCatalog", () =>
      this.catalogItems(tag, index, ref)
    )
    // Cache only successfully validated release data. Local pointers, compatibility
    // and requested state are recomputed for every catalog and apply operation.
    if (!fresh)
      this.releaseCatalog = {
        tag,
        index,
        ref,
        expiresAt: Date.now() + 5 * 60_000,
      }
    if (operation === "pluginPublishedCatalog") {
      await Promise.all(
        catalog.items.map(async ({ pins, view, manifestDirectory }) => {
          const pin = pins.plugin || pins.backend
          const installed = this.host.entryForIdentity(view.id)?.manifest?.ui
          const published =
            pin?.schemaVersion === 2
              ? await this.publishedMetadata(pin, manifestDirectory, signal)
              : undefined
          const ui = published ?? installed
          for (const field of ["category", "icon", "repository"]) {
            if (typeof ui?.[field] === "string" && ui[field])
              view[field] = ui[field]
          }
        })
      )
      signal?.throwIfAborted()
    }
    return catalog
  }

  async loadReleaseCatalog(step, signal) {
    const api = "https://api.github.com/repos/" + repository
    const tag = await step("readLatestRelease", async () => {
      const release = await catalogJson(api + "/releases/latest", signal)
      const tag = release.tag_name
      check(
        tagPattern.test(tag) && !release.draft && !release.prerelease,
        "未找到稳定插件集。"
      )
      return tag
    })
    const [index, ref] = await Promise.all([
      step("downloadCatalogIndex", () =>
        catalogJson(
          origin + "/releases/download/" + tag + "/" + tag + ".json",
          signal
        )
      ),
      step("resolveTagCommit", () =>
        catalogJson(api + "/commits/" + tag, signal)
      ),
    ])
    return { tag, index, ref }
  }

  async publishedMetadata(pin, directory, signal) {
    // Release coordinates predate UI metadata. Read the manifest from the
    // artifact's source commit, which can be older than the catalog commit.
    const key = `${pin.sourceCommit}/${directory}`
    const cached = this.marketMetadata.get(key)
    if (cached) return cached
    try {
      const response = await fetchMarketResource(
        `https://raw.githubusercontent.com/${repository}/${key}/package.json`,
        {
          signal: AbortSignal.any([
            AbortSignal.timeout(4000),
            ...(signal ? [signal] : []),
          ]),
        }
      )
      if (!response.ok) return undefined
      const { moon } = await response.json()
      if (
        moon?.schemaVersion !== 2 ||
        moon.id !== pin.id ||
        moon.version !== pin.version ||
        !moon.ui
      )
        return undefined
      if (this.marketMetadata.size >= 128)
        this.marketMetadata.delete(this.marketMetadata.keys().next().value)
      this.marketMetadata.set(key, moon.ui)
      return moon.ui
    } catch {
      return undefined
    }
  }

  async catalogItems(tag, index, ref) {
    check(index.schema === 2, "插件目录格式不受支持，请更新目录或宿主。")
    check(
      index.tag === tag &&
        index.origin === origin &&
        index.sourceCommit === ref.sha,
      "插件集来源与标签不一致。"
    )
    const deps = index.dependencies
    const items = []
    for (const id of new Set([
      ...Object.keys(index.plugins),
      ...Object.keys(index.backends),
    ])) {
      check(identifier.test(id), "插件集标识无效。")
      const entry = this.host.entryForIdentity(id)
      const pins = {}
      for (const [group, kind] of [
        ["plugins", "plugin"],
        ["backends", "backend"],
      ]) {
        const item = index[group][id]
        if (!item) continue
        check(
          item.id === id &&
            item.origin === origin &&
            tagPattern.test(item.tag) &&
            /^[A-Za-z0-9_-]{1,100}$/.test(item.buildId) &&
            /^[a-f0-9]{40}$/.test(item.sourceCommit),
          "无效的插件集坐标。"
        )
        pins[kind] = { ...item, repository, coordinate: item.tag + ".json" }
      }
      const backend = entry && this.host.baseBuild(entry)
      const web = entry && this.host.baseWebBuild(entry)
      const standalone = id === "moon-workbench"
      const serviceBuildId = standalone
        ? await this.host.workbench.installedBuildId()
        : ""
      const installed = {
        backend: backend?.buildId,
        plugin: standalone
          ? (entry?.publishedBuild?.buildId ?? serviceBuildId)
          : (web?.buildId ?? entry?.publishedBuild?.buildId),
      }
      const dependencies = deps?.[id] ?? []
      check(
        Array.isArray(dependencies) &&
          dependencies.every(
            (dep) =>
              dep === "moon-workbench" && dep !== id && index.plugins[dep]
          ),
        "当前宿主不支持该共享依赖。"
      )
      const installedIds = Object.keys(pins).map(
        (kind) => installed[kind] || ""
      )
      const running = standalone
        ? [serviceBuildId]
        : [entry?.backendBuild?.buildId, entry?.webBuild?.buildId].filter(
            Boolean
          )
      const candidate = Object.values(pins).map((pin) => pin.buildId)
      const primaryPin = pins.plugin || pins.backend
      const hostVersion = await currentHostVersion()
      const requiredVersions = Object.values(pins)
        .map((pin) => pin.minHostVersion)
        .filter((value) => typeof value === "string" && value.trim())
      const unsatisfiedVersion = requiredVersions.find(
        (minimum) => !satisfiesMinVersion(hostVersion, minimum)
      )
      const hostPlatform = `${process.platform}-${process.arch}`
      const incompatiblePin = Object.values(pins).find(
        (pin) => pin.platform !== "any" && pin.platform !== hostPlatform
      )
      const supportsManifest = Object.values(pins).every(
        (pin) => pin.schemaVersion === 2
      )
      const compatible =
        supportsManifest && !unsatisfiedVersion && !incompatiblePin
      const incompatibleReason = !supportsManifest
        ? "版本不兼容，请更新或重新安装"
        : unsatisfiedVersion
          ? `需要 Moon ${unsatisfiedVersion} 及以上版本（当前 ${hostVersion}）`
          : incompatiblePin
            ? `此制品需要 ${incompatiblePin.platform}（当前 ${hostPlatform}）。`
            : ""
      const displayName = firstText(primaryPin?.name, entry?.manifest?.name, id)
      const displayDescription = firstText(
        primaryPin?.description,
        entry?.manifest?.description
      )
      const candidateVersion = firstText(primaryPin?.version)
      items.push({
        id,
        pins,
        manifestDirectory: standalone
          ? "apps/workbench"
          : `${pins.plugin ? "plugins" : "packages/plugin-apps"}/${id}`,
        dependencies,
        installed,
        view: {
          id,
          name: displayName,
          description: displayDescription,
          version: candidateVersion,
          dependencies,
          installed: installedIds.filter(Boolean).join(" / "),
          running: running.join(" / "),
          candidate: candidate.join(" / "),
          update: Object.keys(pins).some(
            (kind) => pins[kind].buildId !== installed[kind]
          ),
          compatible,
          incompatibleReason,
          state: snapshot([
            pins,
            installed,
            entry?.generation,
            entry?.webGeneration,
            dependencies,
            compatible,
          ]),
        },
      })
    }
    return { tag, items }
  }

  async stage(pin, kind, signal, report) {
    signal?.throwIfAborted()
    const root = join(
      this.host.builds.root,
      ".catalog-cache",
      pin.tag,
      kind,
      pin.buildId,
      pin.id
    )
    const release = this.host.builds.release(pin.id, pin.buildId)
    const owner = await readFile(join(release, ".moon-install.json"), "utf8")
      .then(JSON.parse)
      .catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
    if (owner && samePath(owner.source, root)) {
      const installed = await readPluginBuild(release)
      check(
        installed.id === pin.id && installed.buildId === pin.buildId,
        "已安装制品身份不符。"
      )
      this.host.validateBuild(installed)
      return installed
    }
    const metadata = await readFile(join(root, "package.json"), "utf8").catch(
      (error) => {
        if (error.code !== "ENOENT") throw error
      }
    )
    if (!metadata) {
      await mkdir(join(root, ".."), { recursive: true })
      await fetchPinnedPlugin(pin, pin.id, root, kind, false, signal, report)
    }
    signal?.throwIfAborted()
    report?.("准备安装", 0, 0)
    const build = await readPluginBuild(root)
    check(
      build.id === pin.id && build.buildId === pin.buildId,
      "缓存制品与发布坐标不一致。"
    )
    try {
      return await this.host.builds.stage(root, undefined, (build) =>
        this.host.validateBuild(build)
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  get groupJournal() {
    return join(this.host.builds.root, ".catalog-workbench.json")
  }

  async recoverGroup(live = false, preparedEntries) {
    const record = await readFile(this.groupJournal, "utf8")
      .then(JSON.parse)
      .catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
    if (!record) return
    const service = await this.host.builds.selection("moon-workbench")
    for (const { id } of record.pages) this.blocked.add(id)
    if (service.pendingTarget && !live) return
    check(!service.pendingTarget, "共享工作台正在恢复，请先处理迁移。")
    if (service.buildId === record.target) {
      for (const { id, next } of record.pages) {
        const load = async (buildId) => {
          if (!buildId) return undefined
          const build = await readPluginBuild(
            this.host.builds.release(id, buildId)
          )
          check(
            build.id === id && build.buildId === buildId,
            "工作台组成员构建不匹配。"
          )
          return build
        }
        const backend = await load(next.buildId)
        const web = await load(next.frontendBuildId)
        check(
          !web || web.manifest.frontendOnly === true,
          "工作台页面制品无效。"
        )
        await replaceJson(this.host.builds.pointer(id), next)
        if (!live) continue
        const entry =
          preparedEntries?.get(id) ??
          (await this.host.publicationEntry(id, backend))
        if (backend) {
          if (
            !this.host.usesDevelopment(entry) &&
            entry.backendBuild?.buildId !== backend.buildId
          )
            await this.replaceBackend(entry, backend)
          entry.publishedBuild = backend
          entry.previousBuildId = next.previousBuildId
        }
        entry.publishedFrontendBuild = web
        entry.previousFrontendBuildId = next.previousFrontendBuildId
        entry.paired = next.paired
        entry.lastPublication = next.lastPublication
        await this.host.refreshRollback(entry)
        if (!this.host.usesDevelopment(entry))
          this.host.useWebBuild(
            entry,
            web || backend || this.host.baseBuild(entry)
          )
        this.host.entries.set(entry.id, entry)
      }
    }
    await rm(this.groupJournal, { force: true })
    for (const { id } of record.pages) this.blocked.delete(id)
    if (live) this.host.notifyBuildChange()
  }

  async replaceBackend(entry, build) {
    if (entry.state !== "disabled") await this.host.stop(entry)
    this.host.useBackendBuild(entry, build)
    if (!entry.enabled || !build) return
    entry.warmBuild = true
    try {
      await this.host.start(entry)
      check(entry.state === "active", entry.error || "工作台后台未通过激活。")
    } finally {
      entry.warmBuild = false
    }
  }

  async applyGroup(service, pages, prepared, signal) {
    const changes = []
    for (const item of pages) {
      const { plugin, backend, expectation } = prepared.get(item.id)
      const entry = await this.host.publicationEntry(item.id, backend || plugin)
      const task = this.host.packageTasks.get(entry.id)
      check(!task || task.terminal, "插件任务尚未完成，请稍后再安装。")
      const before = await this.host.builds.selection(item.id)
      const app =
        backend || (plugin?.manifest.frontendOnly !== true ? plugin : undefined)
      const web = plugin?.manifest.frontendOnly === true ? plugin : undefined
      const base = this.host.baseBuild(entry)
      check(app || base, "工作台页面缺少基础应用。")
      assertPluginPair(web ?? entry.publishedFrontendBuild, app ?? base)
      const next = {
        ...before,
        ...(app && { buildId: app.buildId, previousBuildId: before.buildId }),
        ...(web && {
          frontendBuildId: web.buildId,
          previousFrontendBuildId: before.frontendBuildId,
        }),
        ...(app || web
          ? {
              paired: !!(app && web),
              lastPublication: app ? "backend" : "frontend",
            }
          : {}),
      }
      changes.push({ id: item.id, entry, app, base, expectation, next })
    }
    const entries = new Map(changes.map(({ id, entry }) => [id, entry]))
    const stopped = []
    const group = {
      modules: changes
        .map(({ app, base }) => (app || base)?.manifest.workbenchModule)
        .filter(Boolean),
      stopPrevious: async () => {
        for (const { id, entry, expectation } of changes) {
          this.host.checkBuildExpectation(
            this.host.entryForIdentity(id),
            expectation.generation,
            expectation.webGeneration
          )
          const reason = this.host.buildWaitReason(entry)
          if (reason) throw new Error(reason)
        }
        for (const change of changes) {
          if (
            !change.app ||
            !change.entry.enabled ||
            this.host.usesDevelopment(change.entry)
          )
            continue
          stopped.push(change)
          await this.host.stop(change.entry)
        }
      },
      activate: async () => {
        for (const { entry, app } of stopped)
          await this.replaceBackend(entry, app)
      },
    }
    await replaceJson(
      this.groupJournal,
      {
        target: service.buildId,
        pages: changes.map(({ id, next }) => ({ id, next })),
      },
      { signal }
    )
    for (const { id } of changes) this.blocked.add(id)
    try {
      await this.host.applyPublication(
        service,
        signal,
        prepared.get("moon-workbench").expectation,
        undefined,
        group
      )
    } catch (error) {
      const pointer = await this.host.builds.selection("moon-workbench")
      if (pointer.buildId !== service.buildId) {
        for (const { entry, base } of stopped.reverse())
          await this.replaceBackend(entry, base)
      }
      if (!pointer.pendingTarget) await this.recoverGroup(true, entries)
      throw error
    }
    await this.recoverGroup(true, entries)
  }

  cancel(taskId) {
    if (this.install?.taskId === taskId && this.install?.stage !== "应用构建")
      this.installController?.abort()
  }

  start(tag, selection) {
    this.host.assertLocalManagement()
    check(!this.host.closed && !this.host.frozen, "正在维护，请稍后再试。")
    check(selection.length > 0, "请选择要安装的插件。")
    check(!this.installController, "已有插件安装任务正在运行。")
    const controller = new AbortController()
    this.installController = controller
    const task = (this.install = {
      taskId: randomUUID(),
      phase: "running",
      ids: selection.map((item) => item.id),
      plugin: "",
      stage: "准备",
      received: 0,
      total: 0,
      results: [],
      error: "",
    })
    const report = (plugin, stage, received = 0, total = 0) =>
      Object.assign(task, { plugin, stage, received, total })
    this.installFinished = this.apply(tag, selection, controller.signal, report)
      .then((results) => {
        task.results = results
        task.phase = results.every((item) => item.ok) ? "done" : "failed"
      })
      .catch((error) => {
        task.phase = controller.signal.aborted ? "cancelled" : "failed"
        task.error = controller.signal.aborted
          ? "安装已取消。"
          : safeError(error)
      })
      .finally(() => {
        this.installController = undefined
      })
    return task
  }

  async apply(tag, selection, signal, report) {
    this.host.assertLocalManagement()
    const operation = "pluginPublishedInstall"
    return this.host.queuePublication(async () => {
      await this.marketStep(operation, "recoverPublication", signal, () =>
        this.recoverGroup(true)
      )
      const catalog = await this.catalog(signal, operation)
      check(tag === catalog.tag, "目录已更新，请刷新后选择。")
      const byId = new Map(catalog.items.map((item) => [item.id, item]))
      const requested = new Set(selection.map((item) => item.id))
      for (const { id, state } of selection) {
        const item = byId.get(id)
        check(item?.view.state === state, "插件状态已变化，请刷新后选择。")
        check(
          item.view.compatible,
          item.view.incompatibleReason || "当前 Moon 版本不兼容该插件。"
        )
        check(
          item.dependencies.every(
            (dep) => !byId.get(dep)?.view.update || requested.has(dep)
          ),
          "请选择需要更新的共享服务。"
        )
      }
      if (requested.has("moon-workbench")) {
        const missingDependents = catalog.items.filter(
          (item) =>
            item.dependencies.includes("moon-workbench") &&
            item.view.installed.trim() &&
            item.view.update &&
            !requested.has(item.id)
        )
        check(
          missingDependents.length === 0,
          `更新共享工作台服务需同时更新已安装的关联页面：${missingDependents.map((item) => item.view.name).join("、")}。`
        )
        for (const item of catalog.items)
          if (
            item.dependencies.includes("moon-workbench") &&
            item.view.installed.trim()
          )
            requested.add(item.id)
      }
      const results = []
      const ordered = [...requested].sort(
        (a, b) =>
          Number(b === "moon-workbench") - Number(a === "moon-workbench")
      )
      const prepared = new Map()
      const errors = new Map()
      for (const id of ordered) {
        const item = byId.get(id)
        try {
          const entry = this.host.entryForIdentity(id)
          const builds = {
            expectation: {
              generation: entry?.generation ?? 0,
              webGeneration: entry?.webGeneration ?? 0,
            },
          }
          for (const [kind, pin] of Object.entries(item.pins)) {
            if (pin.buildId !== item.installed[kind])
              builds[kind] = await this.marketStep(
                operation,
                `preparePackage.${id}.${kind}`,
                signal,
                () =>
                  this.stage(pin, kind, signal, (stage, received, total) =>
                    report?.(id, stage, received, total)
                  )
              )
          }
          prepared.set(id, builds)
        } catch (error) {
          signal?.throwIfAborted()
          errors.set(id, safeError(error))
        }
      }
      signal?.throwIfAborted()
      report?.("", "应用构建")
      const service = prepared.get("moon-workbench")?.plugin
      const pages = ordered
        .map((id) => byId.get(id))
        .filter((item) => item.dependencies.includes("moon-workbench"))
      const success = (id) => {
        const { backend, plugin } = prepared.get(id)
        const installed = Object.values(byId.get(id).installed).some(Boolean)
        const message =
          !backend && !plugin
            ? "已是所选构建"
            : installed
              ? "更新成功"
              : "安装成功"
        return { id, ok: true, message }
      }
      const grouped = new Set()
      if (service && pages.length) {
        const group = ["moon-workbench", ...pages.map((item) => item.id)]
        try {
          for (const { id } of pages)
            if (errors.has(id)) throw new Error(errors.get(id))
          await this.marketStep(
            operation,
            "activateWorkbenchGroup",
            signal,
            () => this.applyGroup(service, pages, prepared, signal)
          )
          for (const id of group) results.push(success(id))
        } catch (error) {
          errors.set("moon-workbench", safeError(error))
          for (const id of group)
            results.push({ id, ok: false, message: safeError(error) })
        }
        for (const id of group) grouped.add(id)
      }
      for (const id of ordered) {
        if (grouped.has(id)) continue
        const item = byId.get(id)
        try {
          signal?.throwIfAborted()
          if (errors.has(id)) throw new Error(errors.get(id))
          check(
            !item.dependencies.some((dep) => errors.has(dep)),
            "共享服务更新未完成。"
          )
          if (id === "moon-workbench")
            check(
              !ordered.some(
                (other) =>
                  byId.get(other).dependencies.includes(id) && errors.has(other)
              ),
              "关联插件准备失败，保留原共享工作台。"
            )
          const builds = prepared.get(id)
          const build = builds.backend || builds.plugin
          if (build) {
            await this.marketStep(
              operation,
              `activatePackage.${id}`,
              signal,
              () =>
                this.host.applyPublication(
                  build,
                  signal,
                  builds.expectation,
                  builds.backend ? builds.plugin : undefined
                )
            )
          }
          results.push(success(id))
        } catch (error) {
          signal?.throwIfAborted()
          const message = safeError(error)
          errors.set(id, message)
          results.push({ id, ok: false, message })
        }
      }
      return results
    })
  }
}
