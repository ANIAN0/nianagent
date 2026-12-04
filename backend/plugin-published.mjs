import { mkdir, readFile, rm } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { check, identifier, samePath, safeError } from "./plugin-primitives.mjs"
import { replaceJson } from "./atomic-file.mjs"
import { fetchPinnedPlugin } from "./plugin-artifacts.mjs"
import { readPluginBuild } from "./plugin-builds.mjs"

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
const catalogMeta = {
  "moon-workbench": {
    name: "共享工作台服务",
    description: "为笔记、Skill 与会话工作台提供统一的本机页面与数据服务。",
  },
  "notes-workbench": {
    name: "笔记工作台",
    description: "管理本机笔记、知识条目与 AI 读写工具。",
  },
  "skill-workbench": {
    name: "Skill 工作台",
    description: "管理、导入、编辑与向项目安装 Agent Skills。",
  },
  "session-workbench": {
    name: "会话工作台",
    description: "按项目与时间线浏览、检索并复盘历史会话。",
  },
  "file-workbench": {
    name: "文件工作台",
    description: "在会话侧栏浏览工作区文件、Git 变更、源码与 PDF。",
  },
  "project-manager": {
    name: "项目管理",
    description: "集中管理本地项目目录、MCP 配置与 AGENTS.md 规则。",
  },
  "agents-md": {
    name: "AGENTS.md 规则管理",
    description: "组合、预览并向项目写入 AGENTS.md 协作规范。",
  },
  "git-repos": {
    name: "Git 仓库管理",
    description: "扫描、克隆并管理本机 Git 仓库与上游状态。",
  },
  board: {
    name: "任务看板",
    description: "通过看板追踪任务进度并支持 AI 读写卡片。",
  },
  memos: {
    name: "Memos 备忘录",
    description: "连接本机或远端 Memos 服务，支持检索与记录闪念。",
  },
  filebrowser: {
    name: "FileBrowser 远程文件",
    description: "连接 FileBrowser 管理远程文件上传、下载与目录浏览。",
  },
  keydex: {
    name: "Keydex 凭据管理",
    description: "接入 Keydex 安全管理本地密钥与服务凭据。",
  },
  opencli: {
    name: "OpenCLI 终端工具",
    description: "在 Moon 中接入并管理 OpenCLI 扩展命令能力。",
  },
  "android-control": {
    name: "Android 设备控制",
    description: "基于 ADB 与 scrcpy 查看界面树并操控 Android 设备。",
  },
  "desktop-control": {
    name: "桌面自动化控制",
    description: "截屏、识别界面元素并执行桌面自动化操作。",
  },
  "example-note": {
    name: "短记录样例",
    description: "用于演示和验证插件独立开发与热更新的轻量示例插件。",
  },
}
const firstText = (...values) =>
  values.find((value) => typeof value === "string" && value.trim())?.trim() ??
  ""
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
      const meta = catalogMeta[id]
      const hostVersion = await currentHostVersion()
      const requiredVersions = Object.values(pins)
        .map((pin) => pin.minHostVersion)
        .filter((value) => typeof value === "string" && value.trim())
      const unsatisfiedVersion = requiredVersions.find(
        (minimum) => !satisfiesMinVersion(hostVersion, minimum)
      )
      const compatible = !unsatisfiedVersion
      const incompatibleReason = unsatisfiedVersion
        ? `需要 Moon ${unsatisfiedVersion} 及以上版本（当前 ${hostVersion}）`
        : ""
      const displayName = firstText(
        primaryPin?.name,
        entry?.manifest?.name,
        meta?.name,
        id
      )
      const displayDescription = firstText(
        primaryPin?.description,
        entry?.manifest?.description,
        meta?.description
      )
      const candidateVersion = firstText(primaryPin?.version)
      items.push({
        id,
        pins,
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
          const entry = await this.host.workbenchBridge(id)
          check(
            entry && this.host.baseBuild(entry),
            "缺少工作台页面所需的宿主模块。"
          )
          const build = await readPluginBuild(
            this.host.builds.release(id, next.frontendBuildId)
          )
          this.host.entries.set(entry.id, entry)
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
      const entry = await this.host.workbenchBridge(item.id)
      check(
        entry &&
          this.host.baseBuild(entry) &&
          build.manifest.frontendOnly === true &&
          !prepared.get(item.id).backend,
        "共享工作台组合要求页面包声明独立前端，并已安装基础应用。"
      )
      const exp = prepared.get(item.id).expectation
      this.host.checkBuildExpectation(
        this.host.entryForIdentity(item.id),
        exp.generation,
        exp.webGeneration
      )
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
          else if (builds.plugin) {
            await this.host.applyPublication(
              builds.plugin,
              signal,
              builds.expectation
            )
          }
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
