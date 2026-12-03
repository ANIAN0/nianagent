import { mkdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { check, identifier, samePath, safeError } from "./plugin-primitives.mjs"
import { replaceJson } from "./atomic-file.mjs"
import { fetchPinnedPlugin } from "./plugin-artifacts.mjs"
import { readPluginBuild } from "./plugin-builds.mjs"

const repository = "ANIAN0/nianagent-plugins"
const origin = "https://github.com/" + repository
const legacyDependencies = Object.fromEntries(
  ["notes-workbench", "session-workbench", "skill-workbench"].map((id) => [
    id,
    ["moon-workbench"],
  ])
)
const tagPattern = /^catalog-v\d+\.\d+\.\d+$/
const snapshot = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex")

async function json(url, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([
      AbortSignal.timeout(30000),
      ...(signal ? [signal] : []),
    ]),
  })
  check(response.ok, "无法读取插件集，HTTP " + response.status)
  return response.json()
}

export class PublishedPlugins {
  constructor(host) {
    this.host = host
  }
  async sources(action, source, signal) {
    this.host.assertLocalManagement()
    if (action === "list")
      return (await this.host.document()).publishedRepositories ?? []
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

  async catalog(signal) {
    check(
      (await this.sources("list")).includes(origin),
      "请先关联官方发布仓库。"
    )
    await this.host.discover()
    const api = "https://api.github.com/repos/" + repository
    const release = await json(api + "/releases/latest", signal)
    const tag = release.tag_name
    check(
      tagPattern.test(tag) && !release.draft && !release.prerelease,
      "未找到稳定插件集。"
    )
    const [index, ref] = await Promise.all([
      json(origin + "/releases/download/" + tag + "/" + tag + ".json", signal),
      json(api + "/commits/" + tag, signal),
    ])
    check(
      [1, 2].includes(index.schema) &&
        index.tag === tag &&
        index.origin === origin &&
        index.sourceCommit === ref.sha,
      "插件集来源与标签不一致。"
    )
    const deps = index.schema === 1 ? legacyDependencies : index.dependencies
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
      const installed = {
        backend: backend?.buildId,
        plugin: standalone
          ? (entry?.publishedBuild?.buildId ??
            (await this.host.workbench.installedBuildId()))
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
        ? [await this.host.workbench.installedBuildId()]
        : [entry?.backendBuild?.buildId, entry?.webBuild?.buildId].filter(
            Boolean
          )
      const candidate = Object.values(pins).map((pin) => pin.buildId)
      items.push({
        id,
        pins,
        dependencies,
        installed,
        view: {
          id,
          dependencies,
          installed: installedIds.filter(Boolean).join(" / "),
          running: running.join(" / "),
          candidate: candidate.join(" / "),
          update: Object.keys(pins).some(
            (kind) => pins[kind].buildId !== installed[kind]
          ),
          state: snapshot([
            pins,
            installed,
            entry?.generation,
            entry?.webGeneration,
            dependencies,
          ]),
        },
      })
    }
    return { tag, items }
  }

  async stage(pin, kind, signal) {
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
      await fetchPinnedPlugin(pin, pin.id, root, kind)
    }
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

  async recoverGroup(live = false) {
    const record = await readFile(this.groupJournal, "utf8")
      .then(JSON.parse)
      .catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
    if (!record) return
    const service = await this.host.builds.selection("moon-workbench")
    if (service.pendingTarget)
      throw new Error("共享工作台正在恢复，请先处理迁移。")
    if (service.buildId === record.target) {
      for (const { id, next } of record.pages) {
        const build = await readPluginBuild(
          this.host.builds.release(id, next.frontendBuildId)
        )
        check(
          build.manifest.frontendOnly === true && build.id === id,
          "共享工作台页面制品无效。"
        )
        await replaceJson(this.host.builds.pointer(id), next)
      }
      if (live) {
        for (const { id, next } of record.pages) {
          const entry = this.host.entryForIdentity(id)
          const build = await readPluginBuild(
            this.host.builds.release(id, next.frontendBuildId)
          )
          entry.publishedFrontendBuild = build
          entry.previousFrontendBuildId = next.previousFrontendBuildId
          entry.lastPublication = "frontend"
          if (!entry.development || this.host.safeMode)
            this.host.useWebBuild(entry, build)
        }
        this.host.notifyBuildChange()
      }
    }
    await rm(this.groupJournal, { force: true })
  }

  async applyGroup(service, pages, prepared, signal) {
    const records = []
    for (const item of pages) {
      const build = prepared.get(item.id).plugin
      if (!build) continue
      const entry = this.host.entryForIdentity(item.id)
      check(
        entry &&
          this.host.baseBuild(entry) &&
          build.manifest.frontendOnly === true &&
          !prepared.get(item.id).backend,
        "共享工作台组合要求页面包声明独立前端，并已安装基础应用。"
      )
      const exp = prepared.get(item.id).expectation
      this.host.checkBuildExpectation(entry, exp.generation, exp.webGeneration)
      const pointer = await this.host.builds.selection(item.id)
      records.push({
        id: item.id,
        next: {
          ...pointer,
          paired: false,
          frontendBuildId: build.buildId,
          previousFrontendBuildId: pointer.frontendBuildId,
          lastPublication: "frontend",
        },
      })
    }
    await replaceJson(
      this.groupJournal,
      { target: service.buildId, pages: records },
      { signal }
    )
    try {
      await this.host.applyPublication(
        service,
        signal,
        prepared.get("moon-workbench").expectation
      )
    } finally {
      await this.recoverGroup(true)
    }
  }

  async apply(tag, selection, signal) {
    this.host.assertLocalManagement()
    return this.host.queuePublication(async () => {
      await this.recoverGroup(true)
      const catalog = await this.catalog(signal)
      check(tag === catalog.tag, "目录已更新，请刷新后选择。")
      const byId = new Map(catalog.items.map((item) => [item.id, item]))
      const requested = new Set(selection.map((item) => item.id))
      for (const { id, state } of selection) {
        const item = byId.get(id)
        check(item?.view.state === state, "插件状态已变化，请刷新后选择。")
        check(
          item.dependencies.every(
            (dep) => !byId.get(dep)?.view.update || requested.has(dep)
          ),
          "请选择需要更新的共享服务。"
        )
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
              builds[kind] = await this.stage(pin, kind, signal)
          }
          prepared.set(id, builds)
        } catch (error) {
          errors.set(id, safeError(error))
        }
      }
      const service = prepared.get("moon-workbench")?.plugin
      const pages = ordered
        .map((id) => byId.get(id))
        .filter((item) => item.dependencies.includes("moon-workbench"))
      const grouped = new Set()
      if (service && pages.length) {
        const group = ["moon-workbench", ...pages.map((item) => item.id)]
        try {
          for (const id of group)
            if (errors.has(id)) throw new Error(errors.get(id))
          await this.applyGroup(service, pages, prepared, signal)
          for (const id of group)
            results.push({ id, ok: true, message: "已应用工作台组合" })
        } catch (error) {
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
          if (builds.backend)
            await this.host.applyPublication(
              builds.backend,
              signal,
              builds.expectation,
              builds.plugin
            )
          else if (builds.plugin)
            await this.host.applyPublication(
              builds.plugin,
              signal,
              builds.expectation
            )
          results.push({ id, ok: true, message: "已是所选构建" })
        } catch (error) {
          const message = safeError(error)
          errors.set(id, message)
          results.push({ id, ok: false, message })
        }
      }
      return results
    })
  }
}
