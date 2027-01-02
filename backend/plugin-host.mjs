import {
  createPluginRuntime,
  deniedPluginCapabilities,
} from "./plugin-capabilities.mjs"
import { createProcessApplication } from "./plugin-app-process.mjs"
import { bounded } from "./plugin-scope.mjs"
import { createProjectRegistry } from "./project-registry.mjs"
import {
  setTranslationEnabled,
  onTranslationRequest,
  sendTranslationResult,
  createTranslationDelivery,
} from "./native-translation.mjs"
import {
  setScreenPinHotkeysEnabled,
  onScreenPinHotkey,
  createScreenPinDelivery,
} from "./native-screen-pin.mjs"
import { onOverlayAction, overlayPanel } from "./native-overlay.mjs"
import { loadPiSdk } from "./pi-sdk.mjs"
import { watch } from "node:fs"
import { mkdir, readFile, stat, realpath, writeFile } from "node:fs/promises"
import {
  join,
  resolve,
  isAbsolute,
  relative,
  sep,
  basename,
  dirname,
  extname,
} from "node:path"
import { pathToFileURL } from "node:url"
import { createHash, randomUUID } from "node:crypto"
import { replaceJson, stageJson, withAcquiredLock } from "./atomic-file.mjs"
import lockfile from "proper-lockfile"
import { createWorkbenchSupervisor } from "./loopback-host.mjs"
import {
  assertPluginPair,
  pluginContributionRecords,
  unsupportedPluginSchema,
  validatePluginManifest,
  negotiatedFeatures,
} from "./plugin-contract.mjs"
import { ActivityLog } from "./activity-log.mjs"
import { operationError } from "./operation-issue.mjs"
import { check, identifier, safeError, samePath } from "./plugin-primitives.mjs"
import { createSharedToolGateway } from "./plugin-shared-tools.mjs"
import { createCapabilityRegistry } from "./plugin-capability-registry.mjs"
import { createResourceResolver } from "./plugin-resource-resolver.mjs"
import { createPluginObserver } from "./plugin-observer.mjs"
import {
  ECOSYSTEM_BRIDGE_ORIGIN,
  createPluginAgentBridge,
  describeBridgeTool,
  shouldEnableEcosystemBridge,
} from "./plugin-agent-bridge.mjs"
import {
  ORCHESTRATOR_EXTENSION_ORIGIN,
  describeOrchestratorTool,
} from "./project-orchestrator.mjs"
import {
  attachWorkbenchPageContext,
  createIntentRouter,
} from "./plugin-intent-router.mjs"
import { PublishedPlugins } from "./plugin-published.mjs"
import { prepareDevelopment } from "./plugin-development-build.mjs"
import { RepositoryDevelopment } from "./plugin-repository-development.mjs"
import { PluginCli } from "./plugin-cli.mjs"
import { PluginStaticServices } from "./plugin-static.mjs"
import {
  buildDiagnostic,
  checkHostRequirements,
  mergePluginContributions,
  workbenchModuleFor,
  developmentPackages,
  readDevelopmentBuild,
  diagnosticFile,
  PluginBuildStore,
  pruneDevelopmentBuilds,
  readPluginBuild,
  readyFile,
} from "./plugin-builds.mjs"
import {
  requestContext,
  currentTraceId,
  withRequestContext,
} from "./request-context.mjs"

const executedSources = new Set()

// Adapt saved configurations only. Older manifests may still declare this
// field, and unrelated unknown keys must still fail normal schema validation.
function savedPluginConfiguration(schema, text) {
  if (
    schema?.type !== "object" ||
    schema.additionalProperties !== false ||
    !schema.properties ||
    Object.hasOwn(schema.properties, "readOnly") ||
    typeof text !== "string" ||
    !text.includes('"readOnly"')
  )
    return text
  try {
    const value = JSON.parse(text)
    if (typeof value?.readOnly !== "boolean") return text
    delete value.readOnly
    return JSON.stringify(value)
  } catch {
    // A damaged configuration must remain visible and possible to disable.
    return text
  }
}

/** Generic app/Pi/web assembly. Tool definitions belong to native Pi modules. */
export class PluginHost {
  constructor(directory, ports) {
    this.directory = join(directory, "plugins")
    this.file = join(this.directory, "configuration.json")
    this.ports = ports
    this.projects = createProjectRegistry(directory, ports.workspaces)
    this.entries = new Map()
    this.webGeneration = Date.now()
    this.builds = new PluginBuildStore(join(directory, "plugin-packages"))
    this.published = new PublishedPlugins(this)
    this.cli = new PluginCli(this.directory)
    this.staticServices = new PluginStaticServices()
    this.buildWatchers = new Map()
    this.building = new Set()
    this.buildLifetime = new AbortController()
    this.repositoryDevelopment = null
    this.publicationQueue = Promise.resolve()
    this.safeMode = process.env.MOON_PLUGIN_SAFE_MODE === "1"
    this.toolOwners = new Map()
    this.closed = false
    this.frozen = false
    this.changing = false
    // 每插件至多一个包任务记录：运行中防并发，终态保留供 packageStatus 查询。
    this.packageTasks = new Map()
    this.logs = new ActivityLog(directory)
    this.workbench = createWorkbenchSupervisor(
      this.directory,
      this.logs,
      async (id, operation, payload, signal) => {
        await this.initialize()
        signal.throwIfAborted()
        if (id === "moon-host") {
          const input = JSON.parse(payload || "{}")
          const value = await this.handleWorkbenchHostRpc(
            operation,
            input,
            signal
          )
          return { payload: JSON.stringify({ value }) }
        }
        const entry = this.entryForIdentity(id)
        if (
          entry?.enabled &&
          entry.manifest?.workbenchModule &&
          operation === "status" &&
          this.repositoryDevelopment?.mode(entry) === "pending"
        )
          await this.repositoryDevelopment.prepare(entry, signal)
        if (
          entry?.enabled &&
          entry.state === "active" &&
          entry.manifest?.schemaVersion === 2
        ) {
          if (
            operation === "saveWorkbenchConfiguration" &&
            entry.manifest.workbenchModule &&
            entry.manifest.workbenchConfiguration === true
          ) {
            const { revision, configuration } = JSON.parse(payload)
            check(
              Number.isSafeInteger(revision) && revision === entry.revision,
              "配置已变化，请刷新后重试。"
            )
            const updated = await this.configure(
              entry.id,
              revision,
              true,
              JSON.stringify(configuration),
              signal,
              entry.generation,
              entry.webGeneration
            )
            return {
              payload: JSON.stringify({
                value: { revision: updated.revision },
              }),
            }
          }
          return this.dispatchFromPlugin(
            "pluginCall",
            { id, operation, payload },
            signal
          )
        }
      },
      () =>
        [...this.entries.values()]
          .filter((entry) => entry.manifest?.workbenchModule)
          .map((entry) => ({
            module: entry.manifest.workbenchModule,
            directory: this.dataDirectory(entry),
            enabled:
              entry.enabled &&
              !entry.incompatibleReason &&
              entry.state !== "failed",
          }))
    )
    // Phase 2 拆分：能力注册表、资源解析调度器、点对点意图路由器（独立模块，宿主仅做薄装配）
    this.capabilityDefaults = {}
    this.capabilityRegistry = createCapabilityRegistry({
      entries: this.entries,
      directory: this.directory,
      getDefaults: () => this.capabilityDefaults,
      setDefaults: async (next) => {
        await this.mutate(
          (doc) => {
            doc.capabilityDefaults = next
          },
          undefined,
          false
        )
        this.capabilityDefaults = next
      },
      logs: this.logs,
    })
    // G16 拆分：共享工具网关（②）独立模块；宿主仅保留薄委托，注入 capabilityRegistry 做声明式能力投影
    this.sharedToolGateway = createSharedToolGateway({
      entries: this.entries,
      logs: this.logs,
      lease: (entry, action) => this.lease(entry, action),
      capabilityRegistry: this.capabilityRegistry,
    })
    const wakeAndCall = async (targetId, operation, input, signal) => {
      const target = this.entryForIdentity(targetId)
      check(target?.enabled && target.state === "active", "目标插件未启用。")
      const reply = await this.call(
        target.id,
        operation,
        JSON.stringify(input ?? {}),
        undefined,
        target.generation,
        target.webGeneration,
        signal
      )
      return JSON.parse(reply.payload)
    }
    this.resourceResolver = createResourceResolver({
      entries: this.entries,
      capabilityRegistry: this.capabilityRegistry,
      wakeAndCall,
    })
    this.intentRouter = createIntentRouter({
      capabilityRegistry: this.capabilityRegistry,
      wakeAndCall,
      openWorkbenchPage: (
        pluginId,
        pageId,
        signal,
        expected,
        expectedWeb,
        context
      ) =>
        this.openWorkbenchPage(
          pluginId,
          pageId,
          signal,
          expected,
          expectedWeb,
          context
        ),
    })
    this.pluginObserver = createPluginObserver({
      entries: this.entries,
      capabilityRegistry: this.capabilityRegistry,
      getApplication: async (targetId, signal) => {
        const target = this.entryForIdentity(targetId)
        check(
          target?.enabled && target.state === "active",
          "观察提供者未启用。"
        )
        if (!target.application && target.starting) {
          signal?.throwIfAborted()
          await target.starting
        }
        check(
          target.enabled && target.state === "active" && target.application,
          "观察提供者未就绪。"
        )
        return target.application
      },
      logs: this.logs,
    })
  }
  async document() {
    try {
      const value = JSON.parse(await readFile(this.file, "utf8"))
      check(
        value.version === 1 &&
          value.entries &&
          typeof value.entries === "object" &&
          !Array.isArray(value.entries),
        "插件配置损坏，原文件保留；内置能力仍可使用。"
      )
      value.imports ??= []
      value.repositories ??= []
      check(
        Array.isArray(value.repositories) &&
          value.repositories.every(
            (path) => typeof path === "string" && isAbsolute(path)
          ),
        "开发仓库记录无效。"
      )
      value.development ??= {}
      value.aliases ??= {}
      value.capabilityDefaults ??= {}
      if (
        value.capabilityDefaults &&
        typeof value.capabilityDefaults === "object" &&
        !Array.isArray(value.capabilityDefaults)
      ) {
        this.capabilityDefaults = value.capabilityDefaults
      }
      check(
        Array.isArray(value.imports) &&
          value.imports.every(
            (item) =>
              identifier.test(item.id) &&
              typeof item.source === "string" &&
              ["local", "npm", "git"].includes(item.sourceKind)
          ),
        "已导入插件记录损坏，原文件保留。"
      )
      check(
        value.development &&
          typeof value.development === "object" &&
          !Array.isArray(value.development) &&
          Object.entries(value.development).every(
            ([id, record]) =>
              identifier.test(id) &&
              record &&
              isAbsolute(record.directory || "") &&
              (!record.dataDirectory || isAbsolute(record.dataDirectory))
          ),
        "开发插件关联记录损坏，原文件保留。"
      )
      check(
        value.aliases &&
          typeof value.aliases === "object" &&
          !Array.isArray(value.aliases) &&
          Object.entries(value.aliases).every(
            ([id, instance]) => identifier.test(id) && identifier.test(instance)
          ),
        "插件稳定身份映射损坏，原文件保留。"
      )
      return value
    } catch (error) {
      if (error.code === "ENOENT")
        return {
          version: 1,
          entries: {},
          imports: [],
          repositories: [],
          development: {},
          aliases: {},
        }
      throw error
    }
  }
  async discover() {
    this.discovery ??= this.load().catch((error) => {
      this.discovery = undefined
      throw error
    })
    await this.discovery
  }
  entry(id, source, sourceKind) {
    return {
      id,
      source,
      sourceKind,
      installed: sourceKind === "local",
      enabled: false,
      revision: 0,
      generation: 0,
      webGeneration: ++this.webGeneration,
      state: "disabled",
      error: "",
      configuration: "{}",
      leases: new Set(),
      operationCalls: new Set(),
      sharedCalls: new Set(),
      sharedPending: new Set(),
      tools: new Map(),
      registrations: { events: [], commands: [], providers: [] },
    }
  }
  async load() {
    let configuration
    try {
      configuration = await this.document()
    } catch (error) {
      this.storageError = safeError(error)
      configuration = { entries: {}, imports: [], development: {}, aliases: {} }
    }
    for (const imported of configuration.imports) {
      const entry = this.entry(
        imported.id,
        imported.source,
        imported.sourceKind
      )
      Object.assign(entry, configuration.entries[entry.id] || {})
      entry.savedIntegrity = imported.integrity
      entry.manifest = {
        name: imported.name || imported.source,
        description: "显式导入的 Pi 原生插件",
        version: "未提供",
        entries: {},
        configurationSchema: {
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
        },
      }
      this.entries.set(entry.id, entry)
      await this.resolveImport(entry).catch((error) => {
        entry.state = "failed"
        entry.error = safeError(error)
      })
    }
    if (!this.storageError)
      await this.restoreBuildSelections(configuration).catch((error) =>
        this.logs
          .append({
            source: "plugin-builds",
            status: "read_failed",
            error: safeError(error),
          })
          .catch(() => {})
      )
  }

  assertLocalManagement() {
    check(
      requestContext().source === "local",
      "forbidden：插件管理仅本机可用。"
    )
  }

  dataDirectory(entry) {
    return entry.activeDataDirectory || join(this.directory, entry.id)
  }

  // Project only validated, active native launchers, never plugin settings.
  // Keep the last selection when Moon exits so standalone clients can use it.
  async publishApplications(restoring = false) {
    if (this.closed) return
    const applications = Object.create(null)
    for (const entry of this.entries.values()) {
      const build =
        (restoring &&
          this.repositoryDevelopment?.originals.get(entry)?.backend) ||
        entry.backendBuild
      const launcher = build?.cli?.["open-application"]
      if (
        !launcher ||
        entry.switching ||
        !entry.enabled ||
        entry.state !== "active" ||
        entry.incompatibleReason ||
        entry.capabilityDenied
      )
        continue
      applications[build.id] = {
        executable: launcher.executable,
        buildId: build.buildId,
        version: build.manifest.version,
      }
    }
    const snapshot = JSON.stringify(applications)
    if (snapshot === this.applicationSnapshot) return this.applicationWrite
    this.applicationSnapshot = snapshot
    this.applicationWrite = (this.applicationWrite ?? Promise.resolve())
      .then(async () => {
        for (const delay of [0, 100, 400, 1000]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
          if (this.applicationSnapshot !== snapshot) return
          try {
            await replaceJson(
              join(this.directory, "native-applications.json"),
              {
                schemaVersion: 1,
                applications,
              }
            )
            return
          } catch (error) {
            if (delay === 1000) throw error
          }
        }
      })
      .catch(async (error) => {
        if (this.applicationSnapshot === snapshot)
          this.applicationSnapshot = undefined
        await this.logs
          .append({
            source: "native-applications",
            status: "write_failed",
            error: safeError(error),
          })
          .catch(() => {})
      })
    return this.applicationWrite
  }

  notifyBuildChange(event = "plugins-changed") {
    void this.publishApplications()
    void this.capabilityRegistry.publish()
    this.ports.notify?.({ operation: "$notify", event })
    this.ports.onPluginChange?.()
  }

  async listCapabilities(capability, includeInactive = false) {
    return this.#capabilityList(capability, includeInactive, false)
  }

  async #capabilityList(capability, includeInactive, includeInternal) {
    await this.initialize()
    return {
      defaults: { ...this.capabilityDefaults },
      providers: this.capabilityRegistry.providers(capability, {
        includeInactive,
        includeInternal,
      }),
    }
  }

  async setDefaultCapabilityProvider(capability, pluginId) {
    this.assertLocalManagement()
    await this.initialize()
    return this.capabilityRegistry.setDefaultProvider(capability, pluginId)
  }

  async dispatchIntent(intent, signal) {
    await this.initialize()
    return this.intentRouter.dispatch(intent, signal)
  }

  async resolveResource(ref, options, signal) {
    await this.initialize()
    return this.resourceResolver.resolve(ref, options, signal)
  }

  async resolveResources(refs, options, signal) {
    await this.initialize()
    return this.resourceResolver.resolveMany(refs, options, signal)
  }

  async handleWorkbenchHostRpc(operation, input, signal) {
    if (operation === "capabilities")
      // Trusted local backend compatibility until groups 05/06 migrate.
      return this.#capabilityList(
        input?.capability,
        input?.includeInactive,
        true
      )
    if (operation === "setDefaultCapability")
      return this.setDefaultCapabilityProvider(
        input?.capability,
        input?.pluginId
      )
    if (operation === "dispatchIntent")
      return this.dispatchIntent(
        { ...(input?.intent ?? input), callerId: "workbench" },
        signal
      )
    if (operation === "resolveResource")
      return this.resolveResource(
        input?.ref,
        { ...input?.options, callerId: "workbench" },
        signal
      )
    if (operation === "resolveResources")
      return this.resolveResources(
        input?.refs,
        { ...input?.options, callerId: "workbench" },
        signal
      )
    throw new Error(`未知的宿主能力 RPC 操作：${String(operation)}。`)
  }

  managedEntry(id) {
    const entry = this.entry(id, "", "local")
    entry.managed = true
    // 工作台随宿主提供基础服务，第一次替换制品时沿用其启用状态。
    if (id === "moon-workbench") entry.enabled = true
    entry.installed = false
    return entry
  }

  async publicationEntry(id, build) {
    const existing = this.entryForIdentity(id)
    check(
      !this.repositoryDevelopment?.originals.has(existing),
      "请先停止仓库开发环境，再更新该插件的正式版本。"
    )
    if (existing) return existing
    const entry = this.managedEntry(id)
    const saved = (await this.document()).entries[entry.id]
    if (saved) Object.assign(entry, saved)
    else
      entry.configuration = JSON.stringify(
        build?.manifest.defaultConfiguration ?? {}
      )
    return entry
  }

  validateBuild(build, entry) {
    this.validateContributions(build.manifest.contributionRecords || [])
    check(
      !(build.manifest.contributionRecords || []).some(
        (item) => item.kind === "session-tab" && item.id === "pi-interaction"
      ),
      "插件不能占用宿主交互入口。"
    )
    check(
      !entry || build.id === entry.id || build.id === entry.declaredId,
      "开发包的稳定 ID 与当前插件不匹配。"
    )
  }

  baseBuild(entry) {
    return (
      (entry.publishedBuild?.manifest.frontendOnly !== true &&
        entry.publishedBuild) ||
      entry.originalBuild
    )
  }

  baseWebBuild(entry) {
    const base = this.baseBuild(entry)
    return (
      entry.publishedFrontendBuild ||
      (entry.publishedBuild?.manifest.webEntry && entry.publishedBuild) ||
      (base?.manifest.webEntry ? base : undefined)
    )
  }

  rememberBase(entry) {
    if (entry.managed || entry.originalBuild) return
    entry.originalBuild = {
      root: entry.packageRoot || entry.source,
      manifest: entry.manifest,
      buildId: "imported",
      paths: entry.paths,
    }
  }

  entryForIdentity(id) {
    const direct = this.entries.get(id)
    if (direct) return direct
    const aliases = [...this.entries.values()].filter(
      (entry) => entry.declaredId === id
    )
    check(
      aliases.length < 2,
      "同一稳定 ID 有多条旧导入记录，请先处理重复来源。"
    )
    return aliases[0]
  }

  useWebBuild(entry, build) {
    const candidate =
      build && !entry.incompatibleReason && !build.incompatibleReason
        ? build.manifest.webEntry || build.manifest.frontendOnly
          ? build
          : this.baseWebBuild(entry)
        : undefined
    try {
      assertPluginPair(candidate, entry.backendBuild || this.baseBuild(entry))
      const denied = deniedPluginCapabilities(candidate?.manifest.capabilities)
      entry.webCapabilityDenied = denied.length ? denied : undefined
      if (denied.length) {
        throw operationError(
          "plugin_capability_denied",
          `插件能力未获授：${denied.join("、")}`,
          "settings"
        )
      }
      entry.webBuild = candidate
      entry.buildIssue = undefined
    } catch (error) {
      entry.webBuild = undefined
      entry.buildError = safeError(error)
      if (error.issue) {
        const { code, summary, recovery, details } = error.issue
        entry.buildIssue = { code, summary, recovery, details }
      }
    }
    entry.webGeneration = ++this.webGeneration
  }

  useBackendBuild(entry, build, dataDirectory) {
    if (build?.manifest.frontendOnly === true) {
      build = this.baseBuild(entry)
      check(build, "前端制品需要对应的已安装应用。")
    }
    entry.backendBuild = build
    entry.packageRoot = build?.root
    entry.manifest = build?.manifest
    entry.paths = build?.paths ?? []
    entry.activeDataDirectory = dataDirectory
    entry.restartRequired = false
    entry.installed = !!build
    entry.incompatibleReason = build?.incompatibleReason
    entry.capabilityDenied = undefined
    if (entry.incompatibleReason) {
      entry.state = "incompatible"
      entry.error = "版本不兼容，请更新或重新安装"
    } else if (entry.state === "incompatible") {
      entry.state = "disabled"
      entry.error = ""
    }
  }

  async restoreFrontendSelection(id, selection) {
    if (!selection?.frontendBuildId) return
    const entry = this.entryForIdentity(id)
    if (!entry || !this.baseBuild(entry)) return
    const load = async (buildId) => {
      const build = await readPluginBuild(this.builds.release(id, buildId))
      this.validateBuild(build, entry)
      if (build.incompatibleReason) {
        throw operationError(
          build.incompatibleReason,
          "版本不兼容，请更新或重新安装",
          "settings"
        )
      }
      check(build.manifest.frontendOnly === true, "已安装前端制品类型无效。")
      assertPluginPair(build, this.baseBuild(entry))
      return build
    }
    try {
      const frontend = await load(selection.frontendBuildId).catch((error) => {
        entry.buildError = safeError(error)
        if (!selection.previousFrontendBuildId) throw error
        return load(selection.previousFrontendBuildId)
      })
      this.entries.set(entry.id, entry)
      entry.publishedFrontendBuild = frontend
      entry.previousFrontendBuildId =
        frontend.buildId === selection.frontendBuildId
          ? selection.previousFrontendBuildId
          : undefined
      entry.paired = selection.paired
      entry.lastPublication = selection.lastPublication
      this.useWebBuild(entry, frontend)
    } catch (error) {
      entry.buildError = safeError(error)
      if (
        error.issue?.code === unsupportedPluginSchema &&
        !entry.incompatibleReason
      ) {
        entry.incompatibleReason = unsupportedPluginSchema
        entry.state = "incompatible"
        entry.error = entry.buildError
      }
      if (error.issue) {
        const { code, summary, recovery, details } = error.issue
        entry.buildIssue = { code, summary, recovery, details }
      }
      this.entries.set(entry.id, entry)
    }
  }

  async restoreBuildSelections(configuration) {
    const serviceSelection = await this.builds.selection("moon-workbench")
    if (serviceSelection.pendingTarget) {
      try {
        await this.reconcileWorkbenchUpgrade(serviceSelection)
      } catch {
        this.workbench.blockUnverifiedData()
      }
    }
    await this.published.recoverGroup()
    for (const [id, instance] of Object.entries(configuration.aliases)) {
      const entry = this.entries.get(instance)
      if (entry) entry.declaredId = id
    }
    for (const [id, savedSelection] of await this.builds.selections()) {
      const selection = savedSelection
      if (selection?.issue) {
        const entry = this.entryForIdentity(id) || this.managedEntry(id)
        const saved = configuration.entries[entry.id]
        if (saved) Object.assign(entry, saved)
        entry.buildError = selection.issue
        this.entries.set(entry.id, entry)
        continue
      }
      if (!selection?.buildId) {
        await this.restoreFrontendSelection(id, selection)
        continue
      }
      try {
        const entry = this.entryForIdentity(id) || this.managedEntry(id)
        const load = async (buildId) => {
          const build = await readPluginBuild(this.builds.release(id, buildId))
          this.validateBuild(build, entry)
          return build
        }
        const build = await load(selection.buildId).catch(async (error) => {
          entry.buildError = safeError(error)
          if (selection.previousBuildId) return load(selection.previousBuildId)
          throw error
        })
        this.rememberBase(entry)
        const saved = configuration.entries[entry.id]
        if (saved) Object.assign(entry, saved)
        else if (entry.managed)
          entry.configuration = JSON.stringify(
            build.manifest.defaultConfiguration ?? {}
          )
        entry.publishedBuild = build
        entry.paired = selection.paired
        entry.lastPublication = selection.lastPublication
        entry.previousBuildId =
          build.buildId === selection.buildId
            ? selection.previousBuildId
            : undefined
        this.useBackendBuild(entry, build)
        this.useWebBuild(entry, build)
        this.entries.set(entry.id, entry)
      } catch (error) {
        const entry = this.entries.get(id) || this.managedEntry(id)
        const saved = configuration.entries[entry.id]
        if (saved) Object.assign(entry, saved)
        entry.buildError = safeError(error)
        this.entries.set(id, entry)
      }
      await this.restoreFrontendSelection(id, selection)
    }
    await Promise.all(
      [...this.entries.values()].map((entry) => this.refreshRollback(entry))
    )
    for (const [id, record] of Object.entries(configuration.development)) {
      const entry = this.entries.get(id) || this.managedEntry(id)
      this.rememberBase(entry)
      if (record.inactive) {
        const saved = configuration.entries[id]
        if (saved) Object.assign(entry, saved)
        entry.savedDevelopment = record
        this.entries.set(id, entry)
        continue
      }
      entry.development = record
      entry.declaredId = record.id
      this.entries.set(id, entry)
      if (this.safeMode) continue
      try {
        const build = await readDevelopmentBuild(record, true)
        this.validateBuild(build, entry)
        if (this.baseBuild(entry) && build.incompatibleReason)
          throw new Error("开发版本不兼容，已保留正式版。")
        if (record.dataDirectory && build.manifest.workbenchModule)
          await this.workbench.checkDirectory(
            build.manifest.workbenchModule,
            record.dataDirectory
          )
        const saved = configuration.entries[id]
        if (saved) Object.assign(entry, saved)
        else if (!this.baseBuild(entry))
          entry.configuration = JSON.stringify(
            build.manifest.defaultConfiguration ?? {}
          )
        entry.development = record
        this.useBackendBuild(entry, build, record.dataDirectory)
        this.useWebBuild(entry, build)
      } catch (error) {
        const saved = configuration.entries[id]
        if (saved) Object.assign(entry, saved)
        entry.developmentError = safeError(error)
      }
      this.watchDevelopment(entry)
    }
    // Only successful development overlays determine the live database paths.
    for (const entry of this.entries.values()) {
      if (!entry.enabled || !entry.backendBuild?.standalone) continue
      try {
        await this.workbench.selectRelease(entry.backendBuild.standalone, {
          startup: true,
        })
      } catch (error) {
        entry.buildError = safeError(error)
        entry.incompatibleReason = "workbench_data_incompatible"
      }
    }
    await this.builds.pending()
    this.watchBuildFiles(
      "inbox",
      this.builds.inbox,
      (name) => name.endsWith(".ready.json"),
      () => this.consumeDeliveries()
    )
  }

  watchBuildFiles(key, directory, matches, inspect) {
    this.buildWatchers.get(key)?.()
    let watcher
    let timer
    let retry
    let delay = 250
    let disposed = false
    const reconnect = () => {
      if (disposed || retry) return
      watcher?.close()
      retry = setTimeout(() => {
        retry = undefined
        connect()
      }, delay)
      retry.unref()
      delay = Math.min(delay * 2, 5000)
    }
    const connect = () => {
      if (disposed) return
      try {
        watcher = watch(directory, { persistent: false }, (event, name) => {
          if (name && !matches(String(name))) {
            if (event === "rename" && String(name) === basename(directory))
              reconnect()
            return
          }
          clearTimeout(timer)
          timer = setTimeout(() => this.queueBuildAction(inspect), 150)
          timer.unref()
        })
        watcher.once("error", reconnect)
        delay = 250
        this.queueBuildAction(inspect)
      } catch {
        reconnect()
      }
    }
    this.buildWatchers.set(key, () => {
      disposed = true
      clearTimeout(retry)
      clearTimeout(timer)
      watcher?.close()
      this.buildWatchers.delete(key)
    })
    connect()
  }

  queueBuildAction(action) {
    const task = setTimeout(() => {
      if (this.closed) return
      if (this.changing || this.frozen) {
        this.queueBuildAction(action)
        return
      }
      void withRequestContext(
        { source: "local", clientId: "plugin-build-watcher" },
        async () => action()
      ).catch(() => {})
    }, 200)
    task.unref()
  }

  watchDevelopment(entry) {
    const record = entry.development
    this.buildWatchers.get(`development-web:${entry.id}`)?.()
    if (record.webDirectory)
      this.watchBuildFiles(
        `development-web:${entry.id}`,
        record.webDirectory,
        (name) => [readyFile, diagnosticFile].includes(name),
        () =>
          entry.development?.webDirectory === record.webDirectory &&
          this.refreshDevelopment(entry, entry.development)
      )
    this.watchBuildFiles(
      `development:${entry.id}`,
      record.directory,
      (name) => [readyFile, diagnosticFile].includes(name),
      () =>
        entry.development?.directory === record.directory &&
        this.refreshDevelopment(entry, entry.development)
    )
  }

  async developmentCatalog(source) {
    this.assertLocalManagement()
    const issues = []
    const packages = await developmentPackages(source, issues)
    return [...packages, ...issues]
  }

  async publishedSources(action, source, signal) {
    return this.published.sources(action, source, signal)
  }
  async publishedCatalog(signal) {
    const { tag, items } = await this.published.catalog(signal)
    return { tag, items: items.map((item) => item.view) }
  }
  publishedInstall(tag, selection) {
    return this.published.start(tag, selection)
  }
  publishedInstallStatus() {
    this.assertLocalManagement()
    return this.published.install ?? null
  }
  publishedInstallCancel(taskId) {
    this.assertLocalManagement()
    this.published.cancel(taskId)
    return this.publishedInstallStatus()
  }

  async developmentRepositories(action, directory, signal) {
    this.assertLocalManagement()
    if (action === "list") return (await this.document()).repositories
    check(
      typeof directory === "string" && isAbsolute(directory),
      "请选择仓库绝对路径。"
    )
    const root = action === "add" ? await realpath(directory) : directory
    if (action === "add") await developmentPackages(root)
    return this.mutate(
      (document) => {
        if (action === "add") {
          if (!document.repositories.some((path) => samePath(path, root)))
            document.repositories.push(root)
        } else {
          check(action === "remove", "未知的仓库操作。")
          check(
            !this.changingEnvironment &&
              !samePath(this.repositoryDevelopment?.repository, root),
            "请先停止该仓库的开发环境。"
          )
          const affected = Object.entries(document.development)
            .filter(
              ([, record]) =>
                record.repository && samePath(record.repository, root)
            )
            .map(([id]) => id)
          check(!affected.length, "请先解除开发关联：" + affected.join("、"))
          document.repositories = document.repositories.filter(
            (path) => !samePath(path, root)
          )
        }
        return document.repositories
      },
      signal,
      false
    )
  }

  async pickBuildDirectory(signal) {
    this.assertLocalManagement()
    return (await this.ports.workspaces.pickDirectory(signal)) || null
  }

  checkBuildExpectation(entry, generation, webGeneration) {
    if (
      (entry?.generation ?? 0) !== generation ||
      (entry?.webGeneration ?? 0) !== webGeneration
    )
      throw operationError(
        "plugin_build_conflict",
        "插件版本已变化，请刷新后重新提交。",
        "reload"
      )
  }

  startBuildTask(id, signal, run) {
    this.assertLocalManagement()
    signal?.throwIfAborted()
    const current = this.packageTasks.get(id)
    check(!current || current.terminal, "该插件已有任务正在进行。")
    check(
      !this.published.installController ||
        !this.published.install.ids.includes(id),
      "插件正在安装或更新，请稍后再试。"
    )
    check(
      !this.closed && !this.frozen && !this.safeMode,
      "当前无法构建开发插件。"
    )
    const controller = new AbortController()
    const task = {
      action: "build",
      taskId: randomUUID(),
      phase: "running",
      controller,
    }
    this.packageTasks.delete(id)
    this.packageTasks.set(id, task)
    // Failed first associations have no entry to remove their task on uninstall.
    if (this.packageTasks.size > 128) {
      for (const [key, prior] of this.packageTasks) {
        if (prior.terminal && !this.entries.has(key))
          this.packageTasks.delete(key)
        if (this.packageTasks.size <= 128) break
      }
    }
    // Transport cancellation after acceptance must not abort the build.
    task.promise = Promise.resolve().then(async () => {
      try {
        await run(
          AbortSignal.any([controller.signal, this.buildLifetime.signal]),
          task
        )
        task.phase = "done"
      } catch (error) {
        task.phase = controller.signal.aborted ? "cancelled" : "failed"
        task.error = controller.signal.aborted
          ? "已取消构建。"
          : safeError(error)
        if (error.issue?.code === "plugin_build_failed")
          task.details = error.issue.details
      } finally {
        task.terminal = true
        delete task.script
        delete task.controller
        this.notifyBuildChange()
      }
    })
    return this.taskSnapshot(id, task)
  }

  async prepareDevelopment(record, signal, task, force = false) {
    this.assertLocalManagement()
    check(
      !this.safeMode && !this.closed && !this.frozen,
      "当前无法构建开发插件。"
    )
    check(!this.building.has(record.id), "该插件正在构建，请稍后重试。")
    this.building.add(record.id)
    const progress = (script) => {
      task.script = script
    }
    try {
      const result = await prepareDevelopment(
        record,
        join(this.directory, ".development-builds"),
        force,
        signal,
        progress
      )
      signal.throwIfAborted()
      task.phase = "applying"
      return result
    } finally {
      this.building.delete(record.id)
      delete task.script
    }
  }

  async changeBuild(
    action,
    id,
    generation,
    webGeneration,
    directory,
    dataDirectory,
    signal
  ) {
    this.assertLocalManagement()
    await this.discover()
    const input = { generation, webGeneration }
    check(!this.changingEnvironment, "开发环境正在切换，请稍后重试。")
    const session = this.repositoryDevelopment
    const target = this.entries.get(id)
    if (session?.mode(target)) {
      this.checkBuildExpectation(target, generation, webGeneration)
      check(
        ["prepare", "reload", "rebuild"].includes(action),
        "该插件正由仓库开发环境管理，请先停止开发环境再更改来源。"
      )
      return this.taskSnapshot(
        id,
        session.start(target, signal, action === "rebuild")
      )
    }
    check(action !== "prepare", "开发环境已变化，请刷新插件列表。")
    if (["attach", "develop", "reload", "rebuild"].includes(action))
      return this.startBuildTask(id, signal, (lifetime, task) =>
        this.applyBuildAction(
          action,
          id,
          input,
          directory,
          dataDirectory,
          lifetime,
          task
        )
      )
    const current = this.packageTasks.get(id)
    check(!current || current.terminal, "该插件已有任务正在进行。")
    return this.applyBuildAction(
      action,
      id,
      input,
      directory,
      dataDirectory,
      signal
    )
  }

  async applyBuildAction(
    action,
    id,
    input,
    directory,
    dataDirectory,
    signal,
    task
  ) {
    const { generation, webGeneration } = input
    let entry = this.entries.get(id)
    if (action === "attach") {
      check(
        typeof directory === "string" && isAbsolute(directory),
        "请选择开发仓库绝对路径。"
      )
      const repository = await realpath(directory)
      const issues = []
      const packages = await developmentPackages(repository, issues)
      const selected =
        packages.find((item) => item.id === (entry?.declaredId || id)) ??
        (!issues.length && packages.length === 1 && packages[0])
      check(selected, "仓库中未找到选择的插件。")
      if (entry?.development)
        check(
          samePath(entry.development.directory, selected.directory) ||
            (selected.webDirectory &&
              samePath(entry.development.directory, selected.webDirectory)),
          "稳定 ID 已关联其他来源，请先解除关联。"
        )
      this.checkBuildExpectation(entry, generation, webGeneration)
      if (selected.workbenchModule)
        check(
          await this.workbenchAvailable(),
          "请先启用工作台基座或连接开发服务。"
        )
      check(
        selected.id === (entry?.declaredId || id) ||
          entry?.id.startsWith("pi-"),
        "请选择正确的插件。"
      )
      const { build } = await this.prepareDevelopment(
        { ...selected, repository },
        signal,
        task
      )
      if (!entry)
        entry = [...this.entries.values()].find(
          (item) =>
            item.sourceKind === "local" &&
            samePath(item.packageRoot || item.source, build.root)
        )
      this.checkBuildExpectation(entry, generation, webGeneration)
      entry ??= this.managedEntry(id)
      check(
        build.id === id ||
          (entry.id === id &&
            (!entry.declaredId || entry.declaredId === build.id) &&
            entry.id.startsWith("pi-")),
        "插件声明 ID 与选择项不一致。"
      )
      const duplicate = [...this.entries.values()].find(
        (item) =>
          item !== entry &&
          (item.id === build.id || item.declaredId === build.id)
      )
      check(!duplicate, "该稳定 ID 已关联到另一个插件实例。")
      check(
        !this.safeMode,
        "安全模式仅允许解除开发关联，请正常启动 Moon 后关联。"
      )
      if (dataDirectory)
        check(
          isAbsolute(dataDirectory) &&
            !samePath(dataDirectory, join(this.directory, entry.id)),
          "请选择独立数据目录的绝对路径。"
        )
      const record = {
        id: build.id,
        directory: build.root,
        repository,
        webDirectory: selected.webDirectory,
        dataDirectory: dataDirectory || undefined,
        applied: build.marker,
      }
      await this.applyDevelopment(entry, record, build, input, signal)
      if (entry.development) this.watchDevelopment(entry)
    } else {
      check(entry, "未找到插件。")
      this.checkBuildExpectation(entry, generation, webGeneration)
      if (action === "uninstall") {
        return this.queuePublication(() =>
          this.uninstallBuild(entry, input, signal)
        )
      }
      if (action === "develop") {
        const record = entry.savedDevelopment
        check(record && !this.safeMode, "没有可启用的本地开发关联。")
        const { build, selected } = await this.prepareDevelopment(
          record,
          signal,
          task
        )
        check(entry.savedDevelopment === record, "开发关联已变化，请重新选择。")
        await this.applyDevelopment(
          entry,
          {
            ...record,
            webDirectory: selected.webDirectory,
            inactive: false,
            applied: build.marker,
          },
          build,
          input,
          signal
        )
        this.watchDevelopment(entry)
      } else if (action === "detach" && entry.savedDevelopment) {
        await this.mutate((document) => {
          this.checkBuildExpectation(entry, generation, webGeneration)
          delete document.development[entry.id]
        }, signal)
        entry.savedDevelopment = undefined
      } else if (action === "detach" || action === "market") {
        if (action === "market")
          check(this.baseBuild(entry), "请先安装正式版。")
        check(entry.development, "插件没有关联开发目录。")
        await this.applyDevelopment(
          entry,
          undefined,
          this.baseBuild(entry),
          input,
          signal,
          entry.development,
          action === "market"
        )
        this.buildWatchers.get(`development:${entry.id}`)?.()
        this.buildWatchers.get(`development-web:${entry.id}`)?.()
      } else if (action === "rebuild") {
        check(entry.development && !this.safeMode, "未关联开发版。")
        const record = entry.development
        const { build, selected } = await this.prepareDevelopment(
          record,
          signal,
          task,
          true
        )
        await this.applyDevelopment(
          entry,
          {
            ...record,
            webDirectory: selected.webDirectory,
            applied: build.marker,
          },
          build,
          input,
          signal,
          record
        )
        this.watchDevelopment(entry)
      } else if (action === "reload") {
        const record = entry.development
        check(record && !this.safeMode, "插件没有可加载的开发关联。")
        await this.prepareDevelopment(record, signal, task)
        check(entry.development === record, "开发关联已变化，请刷新。")
        await this.refreshDevelopment(entry, record, input, signal)
      } else if (action === "cancel") {
        check(entry.waitingBuild, "当前没有等待中的开发更新。")
        this.checkBuildExpectation(entry, generation, webGeneration)
        entry.cancelledBuildId = entry.candidateBuildId
        entry.waitingBuild = undefined
        entry.candidateBuildId = undefined
        entry.buildError = ""
      } else if (action === "rollback") {
        await this.queuePublication(async () => {
          this.checkBuildExpectation(entry, generation, webGeneration)
          check(!entry.development, "请先解除开发关联。")
          const { build, web } = await this.readRollback(entry)
          return this.applyPublication(build, signal, input, web)
        })
      }
    }
    this.notifyBuildChange()
    return this.descriptor(entry)
  }

  async uninstallBuild(entry, expectation, signal) {
    const module = entry.manifest?.workbenchModule
    const result = await this.workbench.withIdle(module, () =>
      this.removeBuild(entry, expectation, signal)
    )
    if (module) await this.workbench.releaseUnused()
    return result
  }

  async removeBuild(entry, expectation, signal) {
    const id = entry.declaredId || entry.id
    const standalone = id === "moon-workbench"
    await this.published.recoverGroup(true)
    await this.mutate(
      async (document) => {
        this.checkBuildExpectation(
          this.entries.get(entry.id),
          expectation.generation,
          expectation.webGeneration
        )
        check(
          entry.publishedBuild || entry.publishedFrontendBuild,
          "没有可卸载的已安装构建。"
        )
        check(!this.published.isBlocked(entry), "请先完成工作台恢复。")
        const reason = this.buildWaitReason(entry)
        check(!reason, reason)
        check(
          ![...this.cli.running.values()].some(
            (item) => item.pluginId === entry.id
          ),
          "请等待插件命令结束。"
        )
        if (standalone) {
          const modules = [...this.entries.values()].filter(
            (item) =>
              item !== entry &&
              (item.manifest?.workbenchModule ||
                item.publishedBuild?.manifest.workbenchModule)
          )
          check(
            !modules.length,
            "以下插件仍依赖共享工作台：" +
              modules.map((item) => item.id).join("、")
          )
          await this.workbench.assertGroupIdle()
          check(
            !(await this.builds.selection(id)).pendingTarget,
            "请先完成工作台迁移。"
          )
        }
        await this.stop(entry)
        await this.staticServices.retire(entry.id)
        if (standalone) await this.workbench.removeInstalledRelease()
        delete document.development[entry.id]
        document.entries[entry.id] = {
          enabled: false,
          policyOverride: entry.policyOverride,
          revision: entry.revision + 1,
          configuration: entry.configuration,
        }
      },
      signal,
      true,
      async () => {
        // Persist the disabled state first. A failed removal can then be retried safely.
        entry.enabled = false
        entry.revision++
        this.buildWatchers.get(`development:${entry.id}`)?.()
        this.buildWatchers.get(`development-web:${entry.id}`)?.()
        entry.development = undefined
        entry.savedDevelopment = undefined
        try {
          await this.builds.removeSelection(id)
          this.packageTasks.delete(entry.id)
          entry.publishedBuild = undefined
          entry.publishedFrontendBuild = undefined
          entry.previousBuildId = undefined
          entry.previousFrontendBuildId = undefined
          entry.paired = false
          entry.rollbackFailure = undefined
          entry.lastPublication = undefined
          entry.candidateBuildId = undefined
          entry.waitingBuild = undefined
          entry.buildError = ""
        } finally {
          this.useBackendBuild(entry, this.baseBuild(entry))
          this.useWebBuild(entry, this.baseWebBuild(entry))
          if (!entry.installed) this.entries.delete(entry.id)
          this.notifyBuildChange()
        }
        await this.builds.pruneReleases(id, [])
      }
    )
    return this.descriptor(entry)
  }

  rollbackTarget(entry) {
    if (!entry.previousBuildId && !entry.previousFrontendBuildId) return {}
    if (!["frontend", "backend"].includes(entry.lastPublication))
      return { reason: "缺少发布顺序，无法确定回退版本。" }
    if (
      entry.paired &&
      (!entry.previousFrontendBuildId || !entry.previousBuildId)
    )
      return { reason: "上一版本缺少配套文件，无法回退。" }
    const frontend = entry.lastPublication === "frontend"
    return {
      previous: frontend
        ? entry.previousFrontendBuildId
        : entry.previousBuildId,
      published: frontend ? entry.publishedFrontendBuild : entry.publishedBuild,
    }
  }

  async readRollback(entry) {
    const { previous, published, reason } = this.rollbackTarget(entry)
    check(!reason && previous && published, reason || "没有可回退的上一版本。")
    const pointer = await this.builds.selection(published.id)
    const frontend = entry.lastPublication === "frontend"
    check(
      pointer.lastPublication === entry.lastPublication &&
        (frontend
          ? pointer.previousFrontendBuildId
          : pointer.previousBuildId) === previous &&
        (frontend ? pointer.frontendBuildId : pointer.buildId) ===
          published.buildId &&
        !!pointer.paired === !!entry.paired &&
        (!pointer.paired ||
          pointer.previousFrontendBuildId === entry.previousFrontendBuildId),
      "回退版本已变化，请刷新后重试。"
    )
    const load = async (buildId, web) => {
      const build = await readPluginBuild(
        this.builds.release(published.id, buildId)
      )
      check(
        build.id === published.id &&
          build.buildId === buildId &&
          !build.incompatibleReason &&
          !!build.manifest.frontendOnly === web,
        "上一版本的文件不匹配，无法回退。"
      )
      return build
    }
    const build = await load(previous, frontend)
    if (build.standalone)
      await this.workbench.checkCompatibleData(build.standalone)
    const web = pointer.paired
      ? await load(pointer.previousFrontendBuildId, true)
      : undefined
    assertPluginPair(
      frontend ? build : (web ?? entry.publishedFrontendBuild),
      frontend ? this.baseBuild(entry) : build
    )
    return { build, web }
  }

  async refreshRollback(entry) {
    const target = this.rollbackTarget(entry)
    entry.rollbackFailure = undefined
    if (!target.previous || !target.published || target.reason) return
    try {
      await this.readRollback(entry)
    } catch {
      if (target.published === this.rollbackTarget(entry).published)
        entry.rollbackFailure = target.published.standalone
          ? "上一版本的工作台文件缺失或与当前数据版本不兼容，无法回退。"
          : "上一版本的文件缺失或不兼容，无法回退。"
    }
  }

  async refreshDevelopment(entry, record, expectation, signal) {
    if (
      this.repositoryDevelopment?.mode(entry) ||
      this.safeMode ||
      this.building.has(record.id) ||
      entry.development !== record
    )
      return
    try {
      const build = await readDevelopmentBuild(record)
      if (
        this.repositoryDevelopment?.mode(entry) ||
        this.building.has(record.id) ||
        entry.development !== record
      )
        return
      // A delayed watcher event must not persist the session's build after stop.
      if (!expectation && entry.sessionBuildId === build.buildId) return
      entry.sessionBuildId = undefined
      entry.buildError =
        (await buildDiagnostic(record.directory)) ||
        (record.webDirectory && (await buildDiagnostic(record.webDirectory)))
      if (entry.cancelledBuildId === build.buildId && !expectation) return
      if (expectation) entry.cancelledBuildId = undefined
      // 后端独立开发时，界面可以一直使用正式版，须按本次开发包的入口判断。
      const active = build.manifest.webEntry
        ? entry.webBuild
        : entry.backendBuild
      const applied =
        active?.buildId === build.buildId && samePath(active.root, build.root)
      if (
        applied ||
        (build.buildId === entry.candidateBuildId && !entry.waitingBuild)
      ) {
        if (expectation && applied && build.manifest.webEntry)
          entry.webGeneration = ++this.webGeneration
      } else {
        await this.applyDevelopment(
          entry,
          { ...record, applied: build.marker },
          build,
          expectation,
          signal,
          record
        )
      }
    } catch (error) {
      entry.buildError = safeError(error)
      if (expectation) throw error
    } finally {
      this.notifyBuildChange()
    }
  }

  async applyDevelopment(entry, record, build, ...options) {
    const module =
      build?.manifest.workbenchModule || entry.manifest?.workbenchModule
    await this.workbench.withIdle(module, async () => {
      if (module)
        await this.workbench.checkDirectory(
          module,
          record?.dataDirectory || join(this.directory, entry.id)
        )
      await this.switchDevelopment(entry, record, build, ...options)
    })
    if (module && !entry.enabled) await this.workbench.releaseUnused()
  }

  // Keep the normal exclusion and activation/rollback path, without committing
  // session-only associations or aliases to configuration.json.
  async changeDevelopment(temporary, action, signal) {
    if (!temporary) return this.mutate(action, signal, false)
    this.assertLocalManagement()
    this.assertRunAllowed()
    signal?.throwIfAborted()
    this.changing = true
    try {
      await action(null)
    } finally {
      this.changing = false
    }
  }

  async switchDevelopment(
    entry,
    record,
    build,
    expectation,
    signal,
    previous = entry.development,
    rememberDirectory = false
  ) {
    if (build)
      this.validateBuild(build, {
        id: entry.id,
        declaredId: record?.id ?? entry.declaredId,
      })
    this.rememberBase(entry)
    if (build?.manifest.frontendOnly === true)
      check(
        entry.backendBuild || entry.originalBuild,
        "前端制品需要对应的已安装应用。"
      )
    if (record && !expectation?.restore && build?.manifest.workbenchModule)
      check(
        await this.workbenchAvailable(),
        "请先启用工作台基座或连接开发服务。"
      )
    const temporary = expectation?.temporary
    const restore = expectation?.restore
    const targetData = restore ? restore.dataDirectory : record?.dataDirectory
    const nextConfiguration =
      !this.baseBuild(entry) &&
      entry.configuration === "{}" &&
      entry.revision === 0
        ? JSON.stringify(build?.manifest.defaultConfiguration ?? {})
        : entry.configuration
    if (build && entry.enabled) {
      const { validatePluginValue } = await import("./plugin-helpers.mjs")
      const schema = build.manifest.configurationSchema
      if (schema)
        validatePluginValue(
          schema,
          JSON.parse(savedPluginConfiguration(schema, nextConfiguration))
        )
    }
    const purelyWeb = restore
      ? entry.backendBuild === restore.backend
      : !!entry.manifest &&
        targetData === entry.activeDataDirectory &&
        ((record &&
          build.changedEntries?.length === 1 &&
          build.changedEntries[0] === "web" &&
          (build.manifest.frontendOnly === true ||
            (previous &&
              samePath(previous.directory, record.directory) &&
              Boolean(build.manifest.entries.app) ===
                Boolean(entry.manifest.entries.app) &&
              Boolean(build.manifest.entries.pi) ===
                Boolean(entry.manifest.entries.pi)))) ||
          (!record && (entry.backendBuild || entry.originalBuild) === build))
    const restart = !purelyWeb && this.requiresRestart(entry)
    if (temporary) {
      check(!restart, "该插件需重启 Moon 才能切换，已保留当前版本。")
      check(!build?.incompatibleReason, "开发版本不兼容，已保留当前版本。")
      const web = restore
        ? restore.web
        : build.manifest.webEntry
          ? build
          : this.baseWebBuild(entry)
      assertPluginPair(
        web,
        build.manifest.frontendOnly ? this.baseBuild(entry) : build
      )
      check(
        !deniedPluginCapabilities(web?.manifest.capabilities).length,
        "开发前端所需能力未获授权。"
      )
    }
    const hot =
      !purelyWeb &&
      !restart &&
      entry.state === "active" &&
      (temporary || build?.manifest.appRuntime === "on-demand-process")
    if (hot) {
      const reason = this.buildWaitReason(entry)
      if (reason) {
        if (temporary)
          throw operationError("plugin_build_waiting", reason, "retry")
        check(
          previous && record && samePath(previous.directory, record.directory),
          reason
        )
        entry.waitingBuild = reason
        entry.candidateBuildId = build.buildId
        this.queueBuildAction(() => this.refreshDevelopment(entry, previous))
        return
      }
    }
    // A frontend-only build may be applied while a chat is running.
    if (
      !purelyWeb &&
      !restart &&
      entry.state === "active" &&
      entry.manifest?.piTools?.length
    )
      this.assertPluginIdle(entry)
    const hadWorker = Boolean(entry.application?.workerSummary?.(entry.id))
    const oldBackend = entry.backendBuild
    const oldWeb = entry.webBuild
    const oldData = entry.activeDataDirectory
    const oldConfiguration = entry.configuration
    let displaced = false
    try {
      await this.changeDevelopment(
        temporary,
        async (document) => {
          if (expectation)
            this.checkBuildExpectation(
              this.entries.get(entry.id),
              expectation.generation,
              expectation.webGeneration
            )
          check(
            entry.development === previous,
            "开发关联已变化，请刷新后重试。"
          )
          if (hot)
            check(
              !this.buildWaitReason(entry),
              "插件刚收到新调用，请稍后重试。"
            )
          if (document && record) {
            document.development[entry.id] = record
            if (record.id !== entry.id) document.aliases[record.id] = entry.id
          } else if (document && rememberDirectory) {
            document.development[entry.id] = { ...previous, inactive: true }
          } else if (document) delete document.development[entry.id]
          if (document && !this.baseBuild(entry) && !record) {
            document.entries[entry.id] = {
              enabled: false,
              policyOverride: entry.policyOverride,
              configuration: entry.configuration,
              revision: entry.revision,
            }
          }
          if (!purelyWeb && !restart && entry.state !== "disabled")
            await this.stop(entry)
          if (hot) {
            displaced = true
            entry.switching = true
            entry.configuration = nextConfiguration
            this.useBackendBuild(entry, build, targetData)
            entry.warmBuild =
              !restore && (hadWorker || (temporary && !!this.runPolicy(entry)))
            try {
              await this.start(entry)
            } finally {
              entry.warmBuild = false
            }
            check(
              entry.state === "active",
              entry.error || "候选后台未通过激活。"
            )
          }
        },
        signal
      )
    } catch (error) {
      if (displaced) {
        if (entry.state !== "disabled") await this.stop(entry)
        entry.configuration = oldConfiguration
        this.useBackendBuild(
          entry,
          oldBackend || this.baseBuild(entry),
          oldData
        )
        this.useWebBuild(entry, oldWeb)
        await this.start(entry)
      }
      throw error
    } finally {
      entry.switching = false
      if (hot) await this.publishApplications()
    }
    entry.savedDevelopment = rememberDirectory ? previous : undefined
    entry.development = record
    entry.developmentError = undefined
    if (record) entry.declaredId = record.id
    entry.waitingBuild = undefined
    entry.buildError = ""
    entry.candidateBuildId = undefined
    this.entries.set(entry.id, entry)
    if (restart) {
      entry.candidateBuildId = build?.buildId || "disabled"
      entry.buildError = "原生 Pi 或进程内入口将在重启 Moon 后应用。"
      return
    }
    if (!purelyWeb && !hot) {
      entry.configuration = nextConfiguration
      if (!build) entry.enabled = false
      this.useBackendBuild(entry, build, targetData)
    }
    this.useWebBuild(
      entry,
      restore ? restore.web : record ? build : this.baseWebBuild(entry) || build
    )
    if (!purelyWeb) await this.staticServices.retire(entry.id, build?.buildId)
    if (!purelyWeb && !hot && entry.enabled) await this.start(entry)
    if (record && !restore) {
      const original = this.repositoryDevelopment?.originals.get(entry)
      const cliBuilds = [...this.cli.running.values()]
        .filter((item) => item.pluginId === entry.id)
        .map((item) => item.build.buildRoot)
      if (record.webDirectory)
        await pruneDevelopmentBuilds(record.webDirectory, [
          entry.webBuild?.webRoot,
          oldWeb?.webRoot,
          original?.web?.webRoot,
        ]).catch(() => {})
      await pruneDevelopmentBuilds(record.directory, [
        entry.backendBuild?.buildRoot,
        entry.webBuild?.buildRoot,
        oldBackend?.buildRoot,
        oldWeb?.buildRoot,
        original?.backend?.buildRoot,
        original?.web?.buildRoot,
        ...cliBuilds,
      ]).catch(() => {})
    }
  }

  async installBuild(directory, signal) {
    this.assertLocalManagement()
    check(isAbsolute(directory), "请选择插件产物目录的绝对路径。")
    await this.discover()
    return this.queuePublication(async () => {
      const build = await this.builds.stage(directory, undefined, (candidate) =>
        this.validateBuild(candidate)
      )
      signal?.throwIfAborted()
      return this.applyPublication(build, signal)
    })
  }

  queuePublication(action) {
    const result = this.publicationQueue.then(action)
    this.publicationQueue = result.catch(() => {})
    return result
  }

  async runCli(id, name, args, callId, generation, webGeneration, signal) {
    this.assertLocalManagement()
    await this.initialize()
    const entry = this.entries.get(id)
    if (
      name === "open-application" &&
      this.repositoryDevelopment?.mode(entry)
    ) {
      this.checkBuildExpectation(entry, generation, webGeneration)
      await this.repositoryDevelopment.prepare(entry, signal)
      generation = entry.generation
      webGeneration = entry.webGeneration
    }
    const build = entry?.backendBuild
    const validate = () => {
      this.checkBuildExpectation(entry, generation, webGeneration)
      check(
        entry?.state === "active" &&
          entry.backendBuild === build &&
          !this.closed &&
          !this.frozen,
        "插件已停用或切换，请重新读取后发起调用。"
      )
    }
    validate()
    check(build, "插件没有可执行构建。")
    return this.cli.run(entry, build, name, args, callId, validate, signal)
  }

  async cliStatus(callId) {
    this.assertLocalManagement()
    return this.cli.status(callId)
  }

  async openStatic(id, generation, webGeneration) {
    this.assertLocalManagement()
    await this.initialize()
    const entry = this.entries.get(id)
    if (this.repositoryDevelopment?.mode(entry)) {
      this.checkBuildExpectation(entry, generation, webGeneration)
      await this.repositoryDevelopment.prepare(entry)
      generation = entry.generation
      webGeneration = entry.webGeneration
    }
    const build = entry?.backendBuild
    this.checkBuildExpectation(entry, generation, webGeneration)
    check(
      entry?.state === "active" &&
        build?.staticRoot &&
        !this.closed &&
        !this.frozen,
      "请启用包含静态站点的插件。"
    )
    const url = await this.staticServices.open(
      id,
      build.buildId,
      build.staticRoot
    )
    this.checkBuildExpectation(entry, generation, webGeneration)
    return { url, buildId: build.buildId }
  }

  async openWorkbenchPage(
    pluginId,
    pageId,
    signal,
    expected,
    expectedWeb,
    context
  ) {
    this.assertLocalManagement()
    await this.initialize()
    signal?.throwIfAborted()
    const entry = this.entryForIdentity(pluginId)
    if (expected !== undefined || expectedWeb !== undefined)
      this.checkBuildExpectation(entry, expected, expectedWeb)
    // A notification carries a pinned generation. Never silently retarget it.
    else if (entry?.enabled && this.repositoryDevelopment?.mode(entry))
      await this.repositoryDevelopment.prepare(entry, signal)
    if (
      pluginId === "moon-workbench" &&
      pageId === "home" &&
      !entry?.backendBuild?.standalone
    ) {
      check(await this.workbenchAvailable(), "请先安装工作台或连接开发服务。")
      const result = await this.workbench.openPage("/")
      return context
        ? { ...result, url: attachWorkbenchPageContext(result.url, context) }
        : result
    }
    const page =
      entry?.backendBuild?.standalone && pageId === "home"
        ? { path: "/" }
        : entry &&
          mergePluginContributions(
            entry.manifest,
            entry.webBuild?.manifest
          ).find(
            (item) =>
              item.kind === "page" &&
              item.id === pageId &&
              item.host === "workbench"
          )
    check(
      entry?.enabled && entry.state === "active" && page,
      "请启用插件并选择已声明的工作台页面。"
    )
    check(await this.workbenchAvailable(), "请先更新并启用共享工作台插件。")
    const generation = entry.generation
    if (this.runPolicy(entry)) await entry.application?.warm?.()
    const result = await this.workbench.openPage(page.path)
    signal?.throwIfAborted()
    if (expected !== undefined || expectedWeb !== undefined)
      this.checkBuildExpectation(
        this.entryForIdentity(pluginId),
        expected,
        expectedWeb
      )
    check(
      entry.enabled &&
        entry.state === "active" &&
        entry.generation === generation,
      "插件状态已变化，请重试。"
    )
    return context
      ? { ...result, url: attachWorkbenchPageContext(result.url, context) }
      : result
  }

  async workbenchService(action, port, revision, signal) {
    this.assertLocalManagement()
    await this.discover()
    const entry = this.entries.get("moon-workbench")
    check(
      entry?.enabled && entry.backendBuild?.standalone,
      "请先安装并启用共享工作台插件。"
    )
    if (action === "save")
      check(
        Number.isInteger(port) && Number.isInteger(revision),
        "请提供工作台端口与配置修订号。"
      )
    return this.workbench.serviceControl(action, { port, revision }, signal)
  }

  async workbenchAvailable() {
    if (this.workbench.developmentConnected) return true
    const service = this.entries.get("moon-workbench")
    if (service?.backendBuild?.standalone)
      return service.enabled && !service.incompatibleReason
    return !!(await this.workbench.installedBuildId())
  }

  async syncWorkbenchModules() {
    const available = await this.workbenchAvailable()
    for (const entry of this.entries.values()) {
      if (!entry.manifest?.workbenchModule || !entry.enabled) continue
      if (!available) await this.stop(entry)
      else if (!this.published.isBlocked(entry)) await this.start(entry)
    }
    this.notifyBuildChange()
  }

  async workbenchDependency() {
    this.assertLocalManagement()
    await this.discover()
    const status = await this.workbench.dependencyStatus()
    if (this.repositoryDevelopment)
      status.managedRepository = this.repositoryDevelopment.repository
    return status
  }

  async workbenchDevelopment(action, address, repository, instance) {
    this.assertLocalManagement()
    check(!this.changingEnvironment, "开发环境正在切换，请稍后重试。")
    this.changingEnvironment = true
    try {
      return await this.changeEnvironment(action, address, repository, instance)
    } finally {
      this.changingEnvironment = false
    }
  }

  async changeEnvironment(action, address, repository, instance) {
    await this.discover()
    if (action === "start") {
      this.assertRunAllowed()
      check(!this.safeMode, "安全模式下不能启动仓库开发环境。")
      const roots = (await this.document()).repositories
      check(
        typeof repository === "string" &&
          isAbsolute(repository) &&
          roots.includes(repository),
        "请先添加可信的本地开发仓库。"
      )
      if (this.repositoryDevelopment) {
        check(
          samePath(this.repositoryDevelopment.repository, repository),
          "请先停止当前仓库的开发环境。"
        )
      } else {
        check(!this.workbench.developmentConnected, "请先断开外部工作台。")
        check(
          samePath(await realpath(repository), repository),
          "仓库路径已变化，请重新添加。"
        )
        const session = new RepositoryDevelopment(
          this,
          repository,
          await developmentPackages(repository)
        )
        check(
          ![...session.targets.keys()].some((target) => {
            const task = this.packageTasks.get(target.id)
            return task && !task.terminal
          }),
          "仓库中的插件任务尚未完成，请稍后重试。"
        )
        const directory = join(repository, "apps", "workbench")
        const entry = join(directory, "dev.mjs")
        const script = await realpath(entry).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
        if (script) {
          check(
            samePath(script, entry) &&
              JSON.parse(
                await readFile(join(directory, "package.json"), "utf8")
              ).name === "@moon/workbench",
            "共享工作台源码路径或包名不匹配。"
          )
          await this.workbench.connectDevelopment(19831, undefined, repository)
        } else {
          check(
            session.targets.size,
            "未找到可开发的已安装插件或共享工作台源码。"
          )
          if (
            [...session.targets.values()].some((item) => item.workbenchModule)
          )
            check(
              await this.workbenchAvailable(),
              "仓库不含工作台源码，请先启用已安装的共享工作台。"
            )
        }
        this.repositoryDevelopment = session
      }
    } else if (action === "connect") {
      check(!this.repositoryDevelopment, "请先停止仓库开发环境。")
      const match =
        typeof address === "string" &&
        /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{3,4})\/?$/i.exec(
          address.trim()
        )
      const port = Number(match && match[1])
      check(
        port >= 1024 && port <= 65535,
        "请输入本机工作台地址，例如 http://127.0.0.1:19831。"
      )
      await this.workbench.connectDevelopment(port)
    } else {
      check(
        action === "disconnect" || action === "stopManaged",
        "未知的工作台连接操作。"
      )
      const session = this.repositoryDevelopment
      if (action === "stopManaged" && !session)
        return this.workbench.runtimeSnapshot()
      if (session) await session.drain()
      try {
        if (session && !this.workbench.developmentConnected) {
          const hasModule = [...session.originals.keys()].some(
            (entry) => entry.manifest?.workbenchModule
          )
          await this.workbench.withIdle(hasModule ? "*" : undefined, () =>
            session.restore()
          )
        } else {
          await this.workbench.connectDevelopment(
            null,
            instance,
            undefined,
            session && (() => session.restore())
          )
        }
        this.repositoryDevelopment = null
      } finally {
        if (session) session.stopping = false
      }
    }
    await this.syncWorkbenchModules()
    return this.workbench.runtimeSnapshot()
  }

  async consumeDeliveries() {
    return this.queuePublication(() => this.consumeQueuedDeliveries())
  }

  async consumeQueuedDeliveries() {
    let retry = false
    const waiting = new Set()
    for (const delivery of await this.builds.pending()) {
      const receipt = await this.builds.receipt(delivery)
      if (["done", "failed", "cancelled"].includes(receipt?.phase)) continue
      try {
        const build = await this.builds.stage(
          join(this.builds.inbox, delivery),
          delivery,
          (candidate) => this.validateBuild(candidate)
        )
        if (waiting.has(build.id)) continue
        if (this.entries.get(build.id)?.cancelledBuildId === build.buildId) {
          await this.builds.record(delivery, {
            phase: "cancelled",
            id: build.id,
            buildId: build.buildId,
          })
          continue
        }
        if (build.standalone) {
          const marker = await readFile(
            join(this.builds.inbox, delivery + ".ready.json"),
            "utf8"
          )
          const expected = JSON.parse(marker.trim() || "{}")?.expectedBuildId
          if (expected !== undefined) {
            const active =
              this.entries.get(build.id)?.publishedBuild?.buildId ?? ""
            check(
              active === expected || active === build.buildId,
              "工作台正式版本已经变化，请重新确认发布范围。"
            )
          }
        }
        await this.applyPublication(build)
        await this.builds.record(delivery, {
          phase: "done",
          id: build.id,
          buildId: build.buildId,
        })
      } catch (error) {
        if (this.changing || this.frozen) {
          retry = true
          break
        }
        const current = await this.builds.receipt(delivery)
        if (error.issue?.code === "plugin_build_waiting") {
          waiting.add(current?.id)
          retry = true
          continue
        }
        const entry = this.entries.get(current?.id)
        if (entry) entry.buildError = safeError(error)
        await this.builds.record(delivery, {
          ...current,
          phase: "failed",
          error: safeError(error),
        })
        this.notifyBuildChange()
      }
    }
    if (retry) this.queueBuildAction(() => this.consumeDeliveries())
  }

  workbenchJournal(buildId, previousBuildId, signal) {
    return {
      set: (intent, expected) =>
        this.builds.updatePending("moon-workbench", intent, { expected }),
      commit: () =>
        this.builds.select("moon-workbench", buildId, previousBuildId, signal),
    }
  }

  async reconcileWorkbenchUpgrade(selection, action = "startup") {
    const intent = selection.pendingTarget
    let target
    try {
      target = (
        await readPluginBuild(
          this.builds.release("moon-workbench", intent.buildId)
        )
      ).standalone
    } catch {
      // Recovery can still restore the snapshot if the candidate is missing.
    }
    return this.workbench.reconcileUpgrade(
      intent,
      target,
      this.workbenchJournal(intent.buildId, selection.buildId),
      action
    )
  }

  async workbenchRecovery(action, transactionId) {
    this.assertLocalManagement()
    await this.discover()
    if (action === "status") return { pending: this.workbench.recoveryStatus() }
    return this.queuePublication(async () => {
      if (this.ports.assertIdle) this.ports.assertIdle()
      const selection = await this.builds.selection("moon-workbench")
      check(
        transactionId && selection.pendingTarget?.id === transactionId,
        "迁移记录已变化，请重新读取。"
      )
      const mode = await this.reconcileWorkbenchUpgrade(selection, action)
      if (mode === "target" || mode === "previous") {
        const current = await this.builds.selection("moon-workbench")
        const entry = this.entries.get("moon-workbench")
        const build =
          current.buildId &&
          (await readPluginBuild(
            this.builds.release("moon-workbench", current.buildId)
          ))
        if (entry && build) {
          entry.publishedBuild = build
          entry.lastPublication = current.lastPublication
          entry.previousBuildId = current.previousBuildId
          await this.refreshRollback(entry)
          this.useBackendBuild(entry, build)
          this.useWebBuild(entry, build)
        }
        if (mode === "previous")
          await this.workbench.selectRelease(build?.standalone ?? null, {
            startup: true,
          })
      }
      if (mode === "target" || mode === "previous")
        await this.published.recoverGroup(true)
      this.notifyBuildChange()
      return { pending: this.workbench.recoveryStatus() }
    })
  }

  async applyFrontendPublication(entry, build, signal, expectation) {
    check(this.baseBuild(entry), "前端制品需要对应的已安装应用。")
    assertPluginPair(build, this.baseBuild(entry))
    const previous = entry.publishedFrontendBuild?.buildId
    if (previous === build.buildId) return this.descriptor(entry)
    await this.mutate(
      async () => {
        if (expectation)
          this.checkBuildExpectation(
            this.entryForIdentity(build.id),
            expectation.generation,
            expectation.webGeneration
          )
        await this.builds.selectFrontend(
          build.id,
          build.buildId,
          previous,
          signal
        )
      },
      signal,
      false
    )
    this.entries.set(entry.id, entry)
    const clearsIncompatible =
      entry.incompatibleReason && !entry.backendBuild?.incompatibleReason
    if (clearsIncompatible) {
      entry.incompatibleReason = undefined
      entry.state = "disabled"
      entry.error = ""
    }
    entry.publishedFrontendBuild = build
    entry.paired = false
    entry.lastPublication = "frontend"
    entry.previousFrontendBuildId = previous
    await this.refreshRollback(entry)
    entry.buildError = ""
    if (!this.usesDevelopment(entry)) this.useWebBuild(entry, build)
    if (clearsIncompatible && entry.enabled) await this.start(entry)
    this.notifyBuildChange()
    await this.builds
      .pruneReleases(build.id, [
        entry.backendBuild?.buildId,
        entry.webBuild?.buildId,
      ])
      .catch(() => {})
    return this.descriptor(entry)
  }

  async applyPublication(build, signal, expectation, pairedWeb, group) {
    if (pairedWeb) {
      check(
        pairedWeb.id === build.id &&
          pairedWeb.manifest.frontendOnly === true &&
          !build.standalone,
        "组合发布的前后端身份或类型不匹配。"
      )
      this.validateBuild(pairedWeb)
      assertPluginPair(pairedWeb, build)
    }
    const entry = await this.publicationEntry(build.id, build)
    const task = this.packageTasks.get(entry.id)
    check(!task || task.terminal, "插件任务尚未完成，请稍后再安装。")
    this.validateBuild(build, entry)
    if (!build.incompatibleReason && !pairedWeb && !build.manifest.frontendOnly)
      assertPluginPair(entry.publishedFrontendBuild, build)
    this.rememberBase(entry)
    if (build.manifest.frontendOnly === true)
      return this.applyFrontendPublication(entry, build, signal, expectation)
    if (entry.publishedBuild?.buildId === build.buildId)
      return pairedWeb
        ? this.applyFrontendPublication(entry, pairedWeb, signal, expectation)
        : this.descriptor(entry)
    const previous = entry.publishedBuild?.buildId
    const webOnly =
      !!entry.manifest &&
      build.changedEntries.length === 1 &&
      build.changedEntries[0] === "web" &&
      (build.manifest.frontendOnly === true ||
        (Boolean(build.manifest.entries.app) ===
          Boolean(entry.manifest.entries.app) &&
          Boolean(build.manifest.entries.pi) ===
            Boolean(entry.manifest.entries.pi)))
    const restart = !webOnly && this.requiresRestart(entry)
    const applyNow = !this.usesDevelopment(entry)
    const needsDrain =
      applyNow &&
      !webOnly &&
      !restart &&
      ((entry.state === "active" &&
        entry.manifest?.appRuntime === "on-demand-process") ||
        (entry.enabled && build.standalone))
    if (needsDrain) {
      const affected = build.standalone
        ? [
            entry,
            ...[...this.entries.values()].filter(
              (item) => item.id !== entry.id && item.manifest?.workbenchModule
            ),
          ]
        : [entry]
      const reason = affected
        .map((item) => this.buildWaitReason(item))
        .find(Boolean)
      if (reason) {
        entry.candidateBuildId = build.buildId
        entry.waitingBuild = reason
        this.notifyBuildChange()
        throw operationError("plugin_build_waiting", reason, "retry")
      }
    }
    const previousBackend = entry.backendBuild || this.baseBuild(entry)
    const hadWorker = Boolean(entry.application?.workerSummary?.(entry.id))
    const wasActive = entry.state === "active"
    const shouldWarm =
      applyNow &&
      !webOnly &&
      !restart &&
      entry.enabled &&
      build.manifest.appRuntime === "on-demand-process"
    let stopped = false
    let warmed = false
    try {
      await this.mutate(
        async () => {
          if (expectation)
            this.checkBuildExpectation(
              this.entryForIdentity(build.id),
              expectation.generation,
              expectation.webGeneration
            )
          if (applyNow && !webOnly && !restart && entry.state !== "disabled") {
            if (needsDrain && !build.standalone) {
              const reason = this.buildWaitReason(entry)
              if (reason)
                throw operationError("plugin_build_waiting", reason, "retry")
            }
            entry.switching = true
            stopped = true
            await this.stop(entry)
          }
          if (shouldWarm) {
            entry.switching = true
            warmed = true
            this.useBackendBuild(entry, build)
            entry.warmBuild = hadWorker
            try {
              await this.start(entry)
            } finally {
              entry.warmBuild = false
            }
            check(
              entry.state === "active",
              entry.error || "候选后台未通过激活。"
            )
          }
          if (group) {
            await this.workbench.assertGroupIdle()
            await group.stopPrevious()
          }
          if (build.standalone && entry.enabled) {
            await this.workbench.selectRelease(build.standalone, {
              journal: this.workbenchJournal(build.buildId, previous, signal),
              group,
            })
          } else {
            // A disabled base updates the installed builds without starting its modules.
            if (group) await group.activate(false)
            if (build.id === "moon-workbench") {
              const selection = await this.builds.selection(build.id)
              check(
                !selection.pendingTarget,
                "请先处理待恢复的共享工作台迁移。"
              )
            }
            await this.builds.select(
              build.id,
              build.buildId,
              previous,
              signal,
              pairedWeb
            )
          }
        },
        undefined,
        false
      )
    } catch (error) {
      if (warmed && entry.state !== "disabled")
        await this.stop(entry).catch(() => {})
      if (warmed || stopped) {
        this.useBackendBuild(entry, previousBackend)
        if (wasActive) await this.start(entry)
      }
      entry.candidateBuildId = build.buildId
      entry.buildError = safeError(error)
      this.notifyBuildChange()
      throw error
    } finally {
      entry.switching = false
      if (warmed || stopped) await this.publishApplications()
    }
    if (pairedWeb) {
      entry.previousFrontendBuildId = entry.publishedFrontendBuild?.buildId
      entry.publishedFrontendBuild = pairedWeb
    }
    entry.publishedBuild = build
    entry.paired = !!pairedWeb
    entry.lastPublication = "backend"
    entry.previousBuildId = previous
    await this.refreshRollback(entry)
    entry.buildError = ""
    entry.waitingBuild = undefined
    entry.candidateBuildId = undefined
    this.entries.set(entry.id, entry)
    if (applyNow) {
      if (restart) {
        entry.candidateBuildId = build.buildId
        entry.buildError = "原生 Pi 或进程内入口将在重启 Moon 后应用。"
      } else {
        if (!webOnly && !warmed) this.useBackendBuild(entry, build)
        this.useWebBuild(entry, entry.publishedFrontendBuild || build)
        if (!webOnly) await this.staticServices.retire(entry.id, build.buildId)
        if (!webOnly && !warmed && entry.enabled) await this.start(entry)
      }
    }
    this.notifyBuildChange()
    const protectedIds = [
      entry.backendBuild?.buildId,
      entry.webBuild?.buildId,
      ...[...this.cli.running.values()]
        .filter((item) => item.pluginId === entry.id)
        .map((item) => item.build.buildId),
    ]
    await this.builds.pruneReleases(build.id, protectedIds).catch(() => {})
    return this.descriptor(entry)
  }

  requiresRestart(entry) {
    return (
      entry.enabled &&
      ["active", "loading"].includes(entry.state) &&
      Boolean(
        entry.manifest?.entries.pi ||
        (entry.manifest?.entries.app &&
          entry.manifest.appRuntime !== "on-demand-process")
      )
    )
  }

  dispatchFromPlugin(operation, input, signal) {
    if (operation === "pluginCall" && input?.id) {
      const target = this.entryForIdentity(input.id)
      if (target)
        input = {
          ...input,
          id: target.id,
          generation: target.generation,
          webGeneration: target.webGeneration,
        }
    }
    return this.ports.dispatch(operation, input, signal)
  }

  assertPluginIdle(entry) {
    const tools =
      entry.manifest?.entries?.pi || entry.manifest?.sessionHooks?.shutdown
        ? undefined
        : new Set(
            (entry.manifest?.piTools ?? [])
              .filter((tool) => tool.pi !== false)
              .map((tool) => tool.name)
          )
    this.ports.assertIdle(tools)
  }

  buildWaitReason(entry) {
    if (entry.manifest?.piTools?.length || entry.manifest?.entries?.pi) {
      try {
        this.assertPluginIdle(entry)
      } catch {
        return "等待当前 Agent 轮次或审批完成。"
      }
    }
    if (entry.sharedPending.size) return "等待 MCP 工具调用完成。"
    if (entry.leases.size) return "等待已受理的工具或操作完成。"
    if (entry.application?.blocksUpdate ?? entry.application?.keepAlive)
      return "等待插件后台任务完成。"
  }

  async manager(sources = []) {
    const { DefaultPackageManager, SettingsManager } = await loadPiSdk()
    return new DefaultPackageManager({
      cwd: this.directory,
      agentDir: join(this.directory, "pi"),
      settingsManager: SettingsManager.inMemory({ packages: sources }),
    })
  }
  async resolveImport(entry) {
    const manager = await this.manager()
    const path =
      entry.sourceKind === "local"
        ? entry.source
        : await manager.getInstalledPath(entry.source, "user")
    // resolveExtensionSources installs missing packages by default. Never use it
    // before verifying explicit installation; listing/enabling is not install.
    check(
      path &&
        (await stat(path).then(
          () => true,
          () => false
        )),
      "插件来源不存在或尚未安装，请明确安装后再启用。"
    )
    const resolved = await manager.resolveExtensionSources([path], {
      temporary: true,
    })
    entry.paths = resolved.extensions
      .filter((item) => item.enabled)
      .map((item) => item.path)

    entry.installed = true
    const manifestPath = (await stat(path)).isDirectory()
      ? join(path, "package.json")
      : join(resolve(path, ".."), "package.json")
    try {
      const metadata = JSON.parse(await readFile(manifestPath, "utf8"))
      entry.manifest.version = metadata.version || "未提供"
      entry.packageRoot = (await stat(path)).isDirectory()
        ? path
        : dirname(path)
      const moon = metadata.moon
      if (moon) {
        if (typeof moon.id === "string" && identifier.test(moon.id))
          entry.declaredId ??= moon.id
        if (moon.schemaVersion !== 2) {
          entry.incompatibleReason = unsupportedPluginSchema
          entry.state = "incompatible"
          entry.error = "版本不兼容，请更新或重新安装"
          entry.paths = []
          return
        }
        validatePluginManifest(moon, metadata)
        await checkHostRequirements(moon)
        const contributionRecords = pluginContributionRecords(moon)
        this.validateContributions(contributionRecords)
        const pi = moon.pi
        if (moon.appRuntime === "on-demand-process")
          check(pi, "按需应用请使用关联开发目录或安装产物入口。")
        const app =
          moon.appRuntime === "on-demand-process" ? undefined : moon.app
        for (const file of [moon.web, app, pi].filter(Boolean))
          check(
            typeof file === "string" &&
              !isAbsolute(file) &&
              !file.split(/[\\/]/).includes(".."),
            "插件资源入口须位于包内。"
          )
        Object.assign(entry.manifest, {
          name: metadata.displayName || metadata.name || entry.id,
          description: metadata.description || "Pi与Moon插件",
          webApiVersion: 1,
          webEntry: moon.web || "",
          entries: {
            ...(app ? { app } : {}),
            ...(pi ? { pi } : {}),
          },
          schemaVersion: moon.schemaVersion,
          ui: moon.ui,
          requires: moon.requires,
          optional: moon.optional,
          capabilities: moon.capabilities,
          dependencies: moon.dependencies,
          compatibility: moon.compatibility,
          workbenchModule: workbenchModuleFor(moon),
          workbenchConfiguration: moon.workbenchConfiguration === true,
          contributionRecords,
          effects: moon.effects || [],
          configurationSchema:
            moon.configurationSchema || entry.manifest.configurationSchema,
        })
        if (
          entry.revision === 0 &&
          entry.configuration === "{}" &&
          moon.defaultConfiguration
        )
          entry.configuration = JSON.stringify(moon.defaultConfiguration)
      }
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error
      /* A single Pi source has no Moon frontend. */
    }
    for (const file of [
      entry.manifest.entries.pi,
      entry.manifest.entries.app,
    ].filter(Boolean)) {
      const absolute = resolve(entry.packageRoot || entry.source, file)
      if (!entry.paths.some((path) => samePath(path, absolute)))
        entry.paths.push(absolute)
    }
    if (
      !entry.loadedSignature &&
      entry.paths.some((path) => executedSources.has(path))
    )
      entry.restartRequired = true
    // 来源完整性指纹：路径+大小+mtime+内容 sha256；超过 32MiB 的文件
    // 记为 unhashed 并如实展示。内容哈希使保留 mtime 的篡改也能被发现。
    entry.sourceSignature = JSON.stringify(
      await Promise.all(
        entry.paths.map(async (path) => {
          const metadata = await stat(path)
          if (!metadata.isFile() || metadata.size > 32 * 1024 * 1024)
            return [path, metadata.size, metadata.mtimeMs, "unhashed"]
          const data = await readFile(path)
          return [
            path,
            metadata.size,
            metadata.mtimeMs,
            createHash("sha256").update(data).digest("hex"),
          ]
        })
      )
    )
    if (
      entry.loadedSignature &&
      entry.loadedSignature !== entry.sourceSignature &&
      entry.paths.some((path) => /\.(?:m?js|cjs)$/i.test(path))
    )
      entry.restartRequired = true
    // 来源完整性指纹：记录导入时的文件签名摘要，来源变化后如实提示。
    entry.integrity = createHash("sha256")
      .update(entry.sourceSignature)
      .digest("hex")
    if (entry.savedIntegrity && entry.savedIntegrity !== entry.integrity)
      entry.integrityChanged = true
    check(
      entry.paths.length > 0 ||
        entry.manifest.webEntry ||
        entry.manifest.entries.app,
      "该来源没有Pi或Moon插件入口。"
    )
  }
  validateContributions(items) {
    const keys = new Set()
    for (const item of items) {
      check(
        item &&
          identifier.test(item.id) &&
          ["page", "session-tab", "delivery"].includes(item.kind) &&
          typeof item.title === "string" &&
          Number.isInteger(item.version) &&
          item.version > 0 &&
          typeof item.remote === "boolean",
        "插件界面贡献声明无效。"
      )
      const key = `${item.kind}:${item.id}:${item.version}`
      check(!keys.has(key), "插件贡献重复。")
      keys.add(key)
    }
  }
  async resource(id, path, generation, webGeneration, signal) {
    await this.initialize()
    const entry = this.entries.get(id)
    check(
      entry?.state === "active" &&
        (webGeneration === undefined
          ? !entry.webBuild && entry.generation === generation
          : entry.webGeneration === webGeneration),
      "插件已停用或资源代次已变化。"
    )
    check(
      requestContext().source !== "remote" ||
        mergePluginContributions(entry.manifest, entry.webBuild?.manifest).some(
          (item) => item.remote
        ),
      "forbidden：该插件没有授权远端界面。"
    )
    check(
      typeof path === "string" &&
        path.length &&
        !isAbsolute(path) &&
        !path.split(/[\\/]/).includes(".."),
      "插件资源路径无效。"
    )
    const root = await realpath(
      entry.webBuild?.webRoot || entry.packageRoot || entry.source
    )
    const file = await realpath(resolve(root, path))
    const local = relative(root, file)
    check(
      local &&
        !isAbsolute(local) &&
        local !== ".." &&
        !local.startsWith(`..${sep}`),
      "插件资源不能越出安装目录。"
    )
    const size = await stat(file)
    check(
      size.isFile() && size.size <= 8 * 1024 * 1024,
      "插件资源超过8MiB或不是文件。"
    )
    const data = await readFile(file, { signal })
    check(
      entry.state === "active" &&
        (webGeneration === undefined
          ? !entry.webBuild && entry.generation === generation
          : entry.webGeneration === webGeneration),
      "插件资源代次已变化，请重新读取。"
    )
    const mime =
      {
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".woff2": "font/woff2",
      }[extname(file)] || "application/octet-stream"
    return { data: data.toString("base64"), mime }
  }
  async initialize() {
    await this.discover()
    await Promise.allSettled(
      [...this.entries.values()]
        .filter(
          (entry) =>
            entry.enabled && entry.manifest && !this.published.isBlocked(entry)
        )
        .map((entry) => this.start(entry))
    )
    await this.publishApplications()
  }
  async start(entry) {
    if (
      entry.state === "disabled" &&
      entry.enabled &&
      entry.manifest?.workbenchModule &&
      !(await this.workbenchAvailable())
    )
      return
    if (entry.starting) return entry.starting
    if (entry.incompatibleReason) return
    if (
      entry.state !== "disabled" ||
      entry.application ||
      entry.closing ||
      entry.stopping ||
      !entry.enabled ||
      this.closed ||
      this.frozen
    )
      return
    entry.state = "loading"
    entry.generation++
    entry.webGeneration = ++this.webGeneration
    const generation = entry.generation
    const configuration = entry.configuration
    const current = () =>
      entry.generation === generation &&
      entry.state === "loading" &&
      entry.enabled &&
      entry.configuration === configuration &&
      !this.closed &&
      !this.frozen
    const inactive = () => {
      if (current()) return false
      if (entry.generation === generation && entry.state === "loading")
        entry.state = "disabled"
      return true
    }
    const starting = (async () => {
      let application
      let activating
      try {
        if (!entry.backendBuild && !entry.managed)
          await this.resolveImport(entry)
        check(
          !entry.restartRequired,
          "来源已更新，但Pi当前进程可能仍缓存旧JavaScript模块；请重启Moon后启用，当前未应用新代码。"
        )
        if (entry.incompatibleReason || inactive()) return
        const capabilities = this.declaredCapabilities(entry)
        const denied = [
          ...new Set([
            ...deniedPluginCapabilities(capabilities),
            ...(entry.webCapabilityDenied ?? []),
          ]),
        ]
        if (denied.length) {
          entry.capabilityDenied = denied
          throw operationError(
            "plugin_capability_denied",
            `插件能力未获授：${denied.join("、")}`,
            "settings"
          )
        }
        entry.capabilityDenied = undefined
        const app = entry.manifest.entries.app
        if (app) {
          const url = pathToFileURL(
            join(entry.packageRoot || entry.source, app)
          ).href
          const directory = this.dataDirectory(entry)
          await mkdir(directory, { recursive: true })
          if (inactive()) return
          const workbenchKind = entry.manifest?.workbenchModule
          const overlay = capabilities.backend?.includes("desktop.petOverlay")
          const workbenchState = () => ({
            operation: "$workbenchModules",
            running: this.workbench.availableForEvents,
            modules: [...this.entries.values()]
              .filter(
                (item) =>
                  item.enabled &&
                  item.state === "active" &&
                  item.manifest?.workbenchModule
              )
              .map((item) => item.manifest.workbenchModule),
          })
          let overlayListener
          let ownsOverlay = false
          const common = {
            directory,
            configuration: JSON.parse(
              savedPluginConfiguration(
                entry.manifest.configurationSchema,
                configuration
              )
            ),
            generation,
            dispatch: (operation, input, signal) =>
              this.dispatchFromPlugin(operation, input, signal),
            materials: this.ports.materials,
            workspaces: this.ports.workspaces,
            capabilityRegistry: this.capabilityRegistry,
            intentRouter: this.intentRouter,
            resourceResolver: this.resourceResolver,
            pluginObserver: this.pluginObserver,
            emit: (event, payload) => {
              if (
                typeof event !== "string" ||
                !event ||
                entry.generation !== generation ||
                !entry.enabled ||
                this.closed ||
                this.frozen
              )
                return
              if (
                event === "desktop.error" &&
                (hostDesktop || (overlay && ownsOverlay)) &&
                typeof payload === "string" &&
                entry.runtime?.scope.phase === "active"
              ) {
                this.ports.notify?.({
                  operation: "$desktopPluginError",
                  pluginId: entry.id,
                  message: payload.slice(0, 500),
                })
                return
              }
              if (event === "workbench.notice") {
                if (
                  typeof payload?.target !== "string" ||
                  !/^[\w.-]{1,128}$/.test(payload.target) ||
                  typeof payload.message !== "string" ||
                  payload.message.length > 180 ||
                  !Number.isSafeInteger(payload.revision) ||
                  payload.revision < 1 ||
                  !mergePluginContributions(
                    entry.manifest,
                    entry.webBuild?.manifest
                  ).some(
                    (item) =>
                      item.kind === "page" &&
                      item.host === "workbench" &&
                      item.id === payload.pageId
                  )
                )
                  return
                payload = {
                  pageId: payload.pageId,
                  target: payload.target,
                  message: payload.message.trim(),
                  revision: payload.revision,
                  resolved: payload.resolved === true,
                  restored: payload.restored === true,
                }
              }
              this.ports.notify?.({
                operation: "$notify",
                event: {
                  type: "plugin-event",
                  pluginId: entry.id,
                  ...(overlay && { generation }),
                  ...(event === "workbench.notice" && {
                    generation,
                    webGeneration: entry.webGeneration,
                  }),
                  event,
                  payload,
                },
              })
            },
          }
          const hostDesktop =
            entry.backendBuild && entry.manifest.desktopActivation === "host"
          const delivery =
            hostDesktop && capabilities.backend?.includes("desktop.screenPin")
              ? createScreenPinDelivery()
              : undefined
          const translationDelivery =
            hostDesktop && capabilities.backend?.includes("desktop.translation")
              ? createTranslationDelivery()
              : undefined
          entry.runtime = createPluginRuntime(entry, common, {
            setTranslationEnabled: hostDesktop
              ? undefined
              : setTranslationEnabled,
            onTranslationRequest:
              translationDelivery?.subscribe ?? onTranslationRequest,
            replyTranslation: sendTranslationResult,
            setScreenPinHotkeysEnabled: hostDesktop
              ? undefined
              : setScreenPinHotkeysEnabled,
            onScreenPinHotkey: delivery?.subscribe ?? onScreenPinHotkey,
            onOverlayAction: (listener) => {
              check(
                ownsOverlay && !overlayListener,
                "桌面浮窗监听已失效或重复。"
              )
              overlayListener = listener
              listener(workbenchState())
              return () => {
                if (overlayListener === listener) overlayListener = undefined
              }
            },
            agentActivitySummary: () =>
              this.petActivity(this.ports.agentActivitySummary()),
            onAgentRunFinished: (listener) =>
              this.ports.onAgentRunFinished?.((event) => {
                void this.petRunFinished(event)
                  .then((value) => listener(value))
                  .catch(() => listener(event))
              }),
            onAgentActivityChange: (listener) => {
              let revision = 0
              const stop = this.ports.onAgentActivityChange?.((summary) => {
                const current = ++revision
                void this.petActivity(summary)
                  .then((value) => {
                    if (revision === current) listener(value)
                  })
                  .catch(() => {})
              })
              return () => {
                revision++
                stop?.()
              }
            },
            overlayPanel: process.env.MOON_DESKTOP_PID
              ? async (action, params) => {
                  if (
                    !ownsOverlay &&
                    ["destroy", "typing.disable", "bubble.hide"].includes(
                      action
                    )
                  )
                    return
                  check(ownsOverlay, "浮窗提供者已变更。")
                  if (action === "session.open") {
                    check(
                      typeof params?.id === "string" &&
                        /^[a-zA-Z0-9:_-]{8,160}$/.test(params.id),
                      "无效的会话标识。"
                    )
                    const sessions = [...this.entries.values()].find(
                      (item) =>
                        item.enabled &&
                        item.state === "active" &&
                        item.manifest?.workbenchModule === "sessions"
                    )
                    check(sessions, "请先启用会话工作台。")
                    const sessionGeneration = sessions.generation
                    await sessions.application?.warm?.()
                    const { url } = await this.workbench.openPage(
                      "/sessions/" + encodeURIComponent(params.id)
                    )
                    check(
                      ownsOverlay && entry.generation === generation,
                      "浮窗提供者已变更。"
                    )
                    check(
                      sessions.state === "active" &&
                        sessions.generation === sessionGeneration,
                      "会话工作台已变化，请重试。"
                    )
                    return overlayPanel("browser.open", { url })
                  }
                  check(action !== "browser.open", "请使用会话打开入口。")
                  if (
                    action === "hotkeys.enable" ||
                    action === "hotkeys.disable"
                  )
                    return
                  if (action === "main.open" && params?.route === "project") {
                    const project = await this.petProjectForTarget(
                      params.projectId,
                      params.cwd
                    )
                    check(
                      ownsOverlay && entry.generation === generation,
                      "浮窗提供者已变更。"
                    )
                    await overlayPanel(
                      "main.open",
                      project
                        ? {
                            route: "plugin-page",
                            alias: project.alias,
                            pluginId: project.pluginId,
                            ...(project.id ? { projectId: project.id } : {}),
                          }
                        : { route: "main" }
                    )
                    check(
                      project?.id,
                      "未定位到已登记项目，请检查项目管理插件及项目目录。"
                    )
                    return
                  }
                  if (
                    action !== "main.open" ||
                    params?.route !== "active-project"
                  ) {
                    return overlayPanel(action, params)
                  }
                  const project = await this.petProject(true)
                  check(
                    ownsOverlay && entry.generation === generation,
                    "浮窗提供者已变更。"
                  )
                  return overlayPanel(
                    "main.open",
                    project
                      ? {
                          route: "plugin-page",
                          alias: project.alias,
                          pluginId: project.pluginId,
                          projectId: project.id,
                        }
                      : { route: "main" }
                  )
                }
              : undefined,
            workbenchSessionUrl: this.workbench.verifiedSessionUrl,
            workbench: (operations) =>
              workbenchKind
                ? this.workbench.forModule(workbenchKind, operations)
                : undefined,
            mcp: this.ports.projectMcp,
            projects: this.projects,
            diagnostics: this.ports.diagnostics,
          })
          if (overlay) {
            check(process.env.MOON_DESKTOP_PID, "桌面浮窗需要 Moon 桌面宿主。")
            const switches = this.ports.switchControl
            const scope = entry.runtime.scope
            const owner = switches.createSwitchOwner(entry.id, generation)
            const available = () =>
              ownsOverlay &&
              entry.enabled &&
              entry.generation === generation &&
              scope.phase === "active" &&
              !this.closed &&
              !this.frozen
            let pending = Promise.resolve()
            let unsubscribe
            let stopModules
            await switches.enablePluginSwitch(
              "overlayHotkeys",
              owner,
              async (enabled) => {
                ownsOverlay = enabled
                if (!enabled) {
                  unsubscribe?.()
                  stopModules?.()
                  overlayListener = undefined
                  const results = await Promise.allSettled([
                    overlayPanel("hotkeys.disable"),
                    overlayPanel("destroy"),
                  ])
                  const errors = results
                    .filter((r) => r.status === "rejected")
                    .map((r) => safeError(r.reason))
                  if (errors.length) throw new Error(errors.join("。"))
                  return
                }
                unsubscribe = onOverlayAction((message) => {
                  if (!available()) return
                  if (!["pet.panel", "pet.shape"].includes(message.action)) {
                    overlayListener?.(message)
                    return
                  }
                  pending = pending
                    .then(async () => {
                      if (!available()) return
                      if (!entry.application && entry.starting)
                        await entry.starting
                      if (!available()) return
                      const target = entry.application ?? application
                      await target?.warm?.()
                      if (!available()) return
                      check(overlayListener, "桌面浮窗尚未就绪。")
                      overlayListener(message)
                    })
                    .catch((error) => {
                      if (available())
                        common.emit("desktop.error", safeError(error))
                    })
                })
                stopModules = this.workbench.observeAvailability(() => {
                  if (available()) overlayListener?.(workbenchState())
                })
                await overlayPanel("hotkeys.enable")
              },
              scope
            )
          }
          const timeout = Math.min(
            Math.max(entry.manifest.activationTimeout ?? 30000, 1000),
            120000
          )
          if (
            entry.backendBuild &&
            entry.manifest.appRuntime === "on-demand-process"
          ) {
            application = createProcessApplication(
              entry.backendBuild,
              entry.runtime,
              {
                url,
                timeout,
                policy: this.runPolicy(entry),
                overlay,
                switchControl: this.ports.switchControl,
              }
            )
            if (hostDesktop) {
              const scope = entry.runtime.scope
              const switches = this.ports.switchControl
              const owner = switches.createSwitchOwner(entry.id, generation)
              if (translationDelivery) {
                const available = () =>
                  entry.enabled &&
                  entry.generation === generation &&
                  scope.phase === "active" &&
                  !this.closed &&
                  !this.frozen
                const deliver = (request) =>
                  translationDelivery.deliver(
                    request,
                    () => application.warm(),
                    available
                  )
                const configureTranslation = (enabled) => {
                  if (enabled) {
                    scope.onDispose(
                      onTranslationRequest((request) => {
                        void deliver(request).catch((error) => {
                          sendTranslationResult(request.id, {
                            error: safeError(error),
                          })
                        })
                      })
                    )
                  }
                  return setTranslationEnabled(enabled)
                }
                await switches.enablePluginSwitch(
                  "setTranslationEnabled",
                  owner,
                  configureTranslation,
                  scope
                )
              }
              if (delivery) {
                const available = () =>
                  entry.enabled &&
                  entry.generation === generation &&
                  scope.phase === "active" &&
                  !this.closed &&
                  !this.frozen
                let pending = Promise.resolve()
                let deliveryError
                const deliver = (action) => {
                  pending = pending.then(async () => {
                    try {
                      await delivery.deliver(
                        action,
                        () => application.warm(),
                        available
                      )
                      if (deliveryError && entry.error === deliveryError)
                        entry.error = ""
                      deliveryError = undefined
                    } catch (error) {
                      if (!available()) return
                      deliveryError = safeError(error)
                      entry.error = deliveryError
                      this.ports.notify?.({
                        operation: "$desktopPluginError",
                        pluginId: entry.id,
                        message: deliveryError,
                      })
                    }
                  })
                  return pending
                }
                const configure = (enabled) => {
                  if (enabled) {
                    // Subscribe after acquiring the switch and before Rust registers the keys.
                    scope.onDispose(
                      onScreenPinHotkey((action) => {
                        void deliver(action)
                      })
                    )
                  }
                  return setScreenPinHotkeysEnabled(enabled)
                }
                await switches.enablePluginSwitch(
                  "setScreenPinHotkeysEnabled",
                  owner,
                  configure,
                  scope
                )
                const marker = join(directory, "desktop-restore.json")
                const restore = await stat(marker).then(
                  (file) => file.isFile(),
                  (error) => error.code !== "ENOENT"
                )
                if (restore) await deliver("restore")
              }
            }
            if (entry.warmBuild || this.runPolicy(entry) === "startup")
              await application.warm()
          } else {
            this.recordExecution(entry)
            activating = import(url).then((module) =>
              module.activate(entry.runtime.capabilities)
            )
          }
          // 有界激活：单个插件挂死不得拖住全部插件 RPC；超时上限供清单覆盖。
          application ??= await bounded(
            activating,
            timeout,
            "插件启动超时，请在插件页停用该插件并反馈。"
          )
          check(
            application && typeof application.close === "function",
            "应用入口须声明实际资源释放方法。"
          )
          this.validateSharedTools(application.sharedTools || [])
        }
        if (!app && entry.manifest.workbenchModule) {
          const supervisor = this.workbench.forModule(
            entry.manifest.workbenchModule,
            {
              status: {
                readOnly: true,
                input: {
                  type: "object",
                  properties: {},
                  additionalProperties: false,
                },
                output: {
                  type: "object",
                  required: ["value"],
                  properties: {
                    value: {
                      type: "object",
                      required: [
                        "running",
                        "url",
                        "port",
                        "revision",
                        "issue",
                        "logIssue",
                      ],
                      properties: {
                        running: { type: "boolean" },
                        url: { type: "string" },
                        port: { type: "integer" },
                        revision: { type: "integer" },
                        issue: { type: "string" },
                        logIssue: { type: "string" },
                      },
                      additionalProperties: false,
                    },
                  },
                  additionalProperties: false,
                },
              },
            }
          )
          application = {
            operations: { status: supervisor.baseOperations.status },
            close: supervisor.close,
            quiesce: supervisor.quiesce,
            resume: supervisor.resume,
            status: supervisor.statusText,
          }
        }
        if (!current()) {
          if (entry.runtime?.scope.isClosed())
            await bounded(application?.close())
          else
            await (entry.runtime
              ? entry.runtime.close(() => application?.close())
              : application?.close())
          application = undefined
          if (entry.generation === generation) entry.state = "disabled"
          return
        }
        entry.application = application
        entry.applicationGeneration = generation
        entry.state = "active"
        entry.error = ""
        this.sharedChanged()
        if (entry.backendBuild?.cli?.["open-application"])
          await this.publishApplications()
      } catch (error) {
        let failure = error
        if (!application && activating) {
          // 启动超时等场景的迟到实例：落定后立即释放，避免泄漏。
          void activating
            .then(
              (late) => late?.close?.(),
              () => {}
            )
            .catch((cleanup) => {
              entry.error = safeError(cleanup)
            })
        }
        try {
          await (entry.runtime
            ? entry.runtime.close(() => application?.close())
            : application?.close())
          application = undefined
        } catch (cleanup) {
          // Keep the actual late instance reachable for the next close attempt.
          entry.application = application
          entry.applicationGeneration = generation
          failure = new AggregateError(
            [error, cleanup],
            "插件启动后的资源释放未确认，请重启Moon。",
            { cause: cleanup }
          )
        }
        if (entry.generation !== generation && !application) return
        entry.state = "failed"
        entry.error = safeError(failure)
        if (application) throw failure
      }
    })()
    entry.starting = starting
    try {
      await starting
    } finally {
      if (entry.starting === starting) entry.starting = undefined
    }
  }
  declaredCapabilities(entry) {
    return {
      ...entry.manifest?.capabilities,
      web: [
        ...new Set([
          ...(entry.manifest?.capabilities?.web ?? []),
          ...(entry.webBuild?.manifest.capabilities?.web ?? []),
        ]),
      ],
    }
  }

  usesDevelopment(entry) {
    // A remembered directory may have failed to load or been skipped in safe mode.
    return (
      !!entry.development &&
      !this.safeMode &&
      [entry.backendBuild, entry.webBuild].some(
        (build) =>
          build?.root && samePath(build.root, entry.development.directory)
      )
    )
  }

  descriptor(entry) {
    const display = entry.webBuild?.manifest ?? entry.manifest
    const rollback = this.rollbackTarget(entry)
    const fromDevelopment = this.usesDevelopment(entry)
    const baseInstalled =
      !!this.baseBuild(entry) ||
      (!entry.managed && entry.installed && !fromDevelopment)
    return {
      id: entry.id,
      stableId: entry.declaredId || entry.id,
      repositoryMode:
        requestContext().source === "local"
          ? this.repositoryDevelopment?.mode(entry)
          : undefined,
      name: display?.name || entry.id,
      description:
        display?.ui?.summary ||
        entry.manifest?.description ||
        "插件清单无法读取",
      schemaVersion: display?.schemaVersion,
      ui: display?.ui,
      capabilities: this.declaredCapabilities(entry),
      compatibility: display?.compatibility,
      dependencies: display?.dependencies,
      incompatibleReason: entry.incompatibleReason,
      capabilityDenied: entry.capabilityDenied ?? entry.webCapabilityDenied,
      buildIssue:
        requestContext().source === "local" ? entry.buildIssue : undefined,
      version:
        entry.webBuild?.manifest.version || entry.manifest?.version || "未提供",
      source:
        requestContext().source === "remote"
          ? ""
          : entry.webBuild?.root || entry.backendBuild?.root || entry.source,
      sourceKind: entry.webBuild ? "local" : entry.sourceKind,
      installed: entry.installed,
      baseInstalled,
      activeSource: !entry.installed
        ? "none"
        : fromDevelopment
          ? "development"
          : "installed",
      enabled: entry.enabled,
      revision: entry.revision,
      generation: entry.generation,
      webGeneration: entry.webGeneration,
      workbenchModule: entry.manifest?.workbenchModule,
      workbenchService: Boolean(entry.backendBuild?.standalone),
      runPolicy: this.runPolicy(entry),
      ...(entry.development ||
      entry.publishedBuild ||
      entry.publishedFrontendBuild ||
      entry.managed
        ? {
            development:
              requestContext().source === "local"
                ? entry.development?.directory
                : undefined,
            savedDevelopment:
              requestContext().source === "local"
                ? entry.savedDevelopment?.directory
                : undefined,
            removableBuild: !!(
              entry.publishedBuild || entry.publishedFrontendBuild
            ),
            safeMode: this.safeMode,
            buildId:
              entry.webBuild?.buildId || entry.backendBuild?.buildId || "",
            backendBuildId: entry.backendBuild?.buildId || "",
            installedBuildId:
              entry.publishedFrontendBuild?.buildId ||
              entry.publishedBuild?.buildId ||
              "",
            previousBuildId: rollback.previous,
            canRollback: !!(
              !entry.development &&
              rollback.previous &&
              rollback.published &&
              !rollback.reason &&
              !entry.rollbackFailure
            ),
            rollbackReason: rollback.reason || entry.rollbackFailure,
            candidateBuildId: entry.candidateBuildId,
            waitingBuild: entry.waitingBuild,
            buildError:
              requestContext().source === "local"
                ? this.repositoryDevelopment?.errors.get(entry) ||
                  (entry.development && !fromDevelopment
                    ? entry.developmentError || entry.buildError
                    : entry.buildError)
                : undefined,
            restartRequired: entry.restartRequired === true,
            dataDirectory:
              requestContext().source === "local"
                ? this.dataDirectory(entry)
                : undefined,
          }
        : {}),
      state: entry.incompatibleReason
        ? "incompatible"
        : entry.switching
          ? "loading"
          : entry.state,
      businessState: entry.application?.status?.() || "",
      error: entry.error,
      integrityChanged: entry.integrityChanged === true,
      configuration: savedPluginConfiguration(
        entry.manifest?.configurationSchema,
        entry.configuration
      ),
      configurationSchema: JSON.stringify(
        entry.manifest?.configurationSchema || {
          type: "object",
          properties: {},
          additionalProperties: false,
        }
      ),
      contributions: mergePluginContributions(
        entry.manifest,
        entry.webBuild?.manifest
      ).filter((item) => requestContext().source !== "remote" || item.remote),
      webEntry:
        entry.webBuild?.manifest.webEntry ?? entry.manifest?.webEntry ?? "",
      webStyle: entry.webBuild?.manifest.webStyle || "",
      webPluginId: entry.webBuild?.id,
      cliCommands: Object.keys(entry.backendBuild?.cli || {}),
      staticService: Boolean(entry.backendBuild?.staticRoot),
      hostFeatures: negotiatedFeatures(
        entry.webBuild?.manifest ?? entry.manifest?.webRequirements ?? entry.manifest
      ),
      webApiVersion: 1,
      effects: entry.manifest?.effects || [],
      registrations: entry.registrations || {
        events: [],
        commands: [],
        providers: [],
      },
      tools: [...entry.tools.values()].map((tool) => ({
        id: tool.name,
        name: tool.label || tool.name,
        description: tool.description || "",
        detail: tool.description || "",
        group: entry.manifest.name,
        available: entry.state === "active" && !entry.conflicts?.has(tool.name),
        unavailableReason: entry.conflicts?.has(tool.name)
          ? "同名工具由Pi更早注册的来源提供，此实现未生效。"
          : entry.state === "active"
            ? ""
            : "所属插件未启用或加载失败。",
      })),
    }
  }
  runPolicy(entry) {
    const spec = entry.manifest
    if (spec?.appRuntime !== "on-demand-process" || spec.desktopActivation)
      return
    if (["demand", "background", "startup"].includes(entry.policyOverride))
      return entry.policyOverride
    return spec.appPolicy ?? "demand"
  }

  async setRunPolicy(id, generation, policy, signal) {
    this.assertLocalManagement()
    await this.discover()
    const entry = this.entries.get(id)
    check(entry && this.runPolicy(entry), "该插件不支持后台运行策略。")
    await this.mutate(
      (document) => {
        check(
          entry.generation === generation && this.entries.get(id) === entry,
          "插件已更新，请刷新。"
        )
        const saved = (document.entries[id] ??= {
          enabled: entry.enabled,
          configuration: entry.configuration,
          revision: entry.revision,
        })
        saved.policyOverride = policy
      },
      signal,
      false
    )
    entry.policyOverride = policy
    try {
      await entry.application?.setPolicy?.(policy)
    } finally {
      this.notifyBuildChange({
        type: "plugin-updated",
        plugin: this.descriptor(entry),
      })
    }
    return this.descriptor(entry)
  }

  workerSummary(entry) {
    const worker = entry.application?.workerSummary?.(entry.id)
    if (!worker) return
    const tasks = entry.runtime.tasks
      .summary()
      .filter((task) => !task.terminal).length
    worker.tasks += tasks
    worker.busy ||= Boolean(
      tasks ||
      entry.leases.size ||
      entry.operationCalls.size ||
      entry.sharedCalls.size ||
      entry.sharedPending.size ||
      entry.switching ||
      entry.runtime.processes
        .summary()
        .some((item) => item.kind === "exec" && item.state === "running")
    )
    return worker
  }

  async stopRuntime(id, instance, confirmed) {
    this.assertLocalManagement()
    check(
      !this.changing && !this.frozen && !this.closed,
      "插件正在变更，请稍后重试。"
    )
    if (id === "moon-workbench") {
      check(confirmed, "请先确认停止共享工作台。")
      if (this.workbench.developmentConnected) {
        await this.workbenchDevelopment(
          "disconnect",
          undefined,
          undefined,
          instance
        )
      } else await this.workbench.stopManaged(instance)
    } else {
      const entry = this.entries.get(id)
      const worker = entry && this.workerSummary(entry)
      check(
        worker && worker.instance === instance && entry.state === "active",
        "运行实例已变化，请刷新。"
      )
      check(!worker.busy || confirmed, "插件仍在工作，请确认后再停止。")
      await entry.application.stopWorker(instance)
    }
    return this.runtimeSnapshot()
  }

  runtimeSnapshot() {
    check(requestContext().source === "local", "仅本机可读取插件运行态。")
    const runtimes = [...this.entries.values()]
      .map((entry) => entry.runtime)
      .filter(Boolean)
    return {
      capturedAt: new Date().toISOString(),
      workers: [...this.entries.values()].flatMap(
        (entry) => this.workerSummary(entry) ?? []
      ),
      processes: runtimes.flatMap((r) => r.processes.summary()),
      tasks: [
        ...runtimes.flatMap((r) => r.tasks.summary()),
        ...[...this.entries.values()].flatMap(
          (entry) => entry.application?.taskSummary?.() || []
        ),
      ],
      sharedServices: this.workbench.runtimeSnapshot(),
    }
  }
  petProjectManagerPlugin() {
    const entry = [...this.entries.values()].find(
      (item) =>
        item.enabled &&
        item.state === "active" &&
        item.manifest?.capabilities?.backend?.includes("projects.write") &&
        item.manifest.contributionRecords?.some(
          (page) => page.kind === "page" && page.deepLinkAliases?.length
        )
    )
    if (!entry || this.descriptor(entry).state !== "active") return
    const alias = entry.manifest.contributionRecords.find(
      (page) => page.kind === "page" && page.deepLinkAliases?.length
    ).deepLinkAliases[0]
    return { pluginId: entry.id, alias }
  }

  async petProjectForTarget(projectId, cwd) {
    try {
      const targetPlugin = this.petProjectManagerPlugin()
      if (!targetPlugin) return
      if (
        projectId &&
        (await this.projects.list()).some((item) => item.id === projectId)
      ) {
        return { id: projectId, ...targetPlugin }
      }
      if (cwd) {
        const matched = await this.projects.match(cwd)
        if (matched) return { ...matched, ...targetPlugin }
      }
      return targetPlugin
    } catch {
      return undefined
    }
  }

  async petProject(recent) {
    try {
      const targetPlugin = this.petProjectManagerPlugin()
      if (!targetPlugin) return
      const directory = await this.ports.petProjectDirectory?.(recent)
      const project = directory && (await this.projects.match(directory))
      if (project) {
        return { ...project, ...targetPlugin }
      }
    } catch {
      // Desktop activation still works if a project was removed or is inaccessible.
    }
  }

  async petActivity(summary) {
    const project = await this.petProject(false)
    const activeSessions = Array.isArray(summary?.activeSessions)
      ? await Promise.all(
          summary.activeSessions.map(async (item) => {
            try {
              const matched = item.cwd && (await this.projects.match(item.cwd))
              if (matched) {
                return {
                  ...item,
                  projectId: matched.id,
                  projectName: matched.name,
                }
              }
            } catch {
              // ignore unmatched cwd
            }
            return item
          })
        )
      : []
    return {
      ...summary,
      activeSessions,
      ...(project
        ? { activeProjectName: project.name, activeProjectId: project.id }
        : {}),
    }
  }

  async petRunFinished(event) {
    if (!event?.cwd) return event
    try {
      const matched = await this.projects.match(event.cwd)
      if (matched) {
        return {
          ...event,
          projectId: matched.id,
          projectName: matched.name,
        }
      }
    } catch {
      // ignore unmatched cwd
    }
    return event
  }

  async list(signal) {
    signal?.throwIfAborted()
    await this.initialize()
    signal?.throwIfAborted()
    return {
      plugins: [...this.entries.values()].map((entry) =>
        this.descriptor(entry)
      ),
      builds:
        requestContext().source === "local"
          ? [...this.packageTasks]
              .filter(([, task]) => task.action === "build")
              .slice(-128)
              .map(([id, task]) => ({ id, task: this.taskSnapshot(id, task) }))
          : [],
      configCorrupted: Boolean(this.storageError),
    }
  }
  assertRunAllowed() {
    check(
      !this.changing && !this.frozen && !this.closed,
      "插件正在变更或维护，请完成后再开始执行。"
    )
  }
  async captureRequestContext(context, sessionId) {
    if (!sessionId || context.foreground === false) return context
    const candidates = [...this.entries.values()].filter(
      (entry) => entry.state === "active" && entry.application?.captureTarget
    )
    const targets = await Promise.all(
      candidates.map(async (entry) => {
        const value = await this.lease(entry, () =>
          entry.application.captureTarget(context, sessionId)
        ).catch(() => null)
        return [entry.id, value]
      })
    )
    return { ...context, targets: Object.fromEntries(targets) }
  }
  async mutate(action, signal, idle = true, afterCommit, transition) {
    check(
      requestContext().source === "local",
      "forbidden：插件管理仅本机可用。"
    )
    check(
      !this.changing && !this.closed && !this.frozen,
      "插件正在变更，请重新读取。"
    )
    if (idle) this.ports.assertIdle()
    this.changing = true
    try {
      signal?.throwIfAborted()
      await mkdir(this.directory, { recursive: true })
      const unlock = await lockfile.lock(this.file, {
        realpath: false,
        retries: 5,
      })
      return await withAcquiredLock(unlock, async (committed) => {
        const document = await this.document()
        const result = await action(document)
        if (transition) {
          const staged = await stageJson(this.file, document, { signal })
          try {
            signal?.throwIfAborted()
            await transition.apply()
            await staged.commit()
          } catch (error) {
            const failures = [error]
            await staged.discard().catch((failure) => failures.push(failure))
            await transition
              .restore()
              .catch((failure) => failures.push(failure))
            if (failures.length > 1)
              throw new AggregateError(
                failures,
                failures.map(safeError).join("；"),
                { cause: error }
              )
            throw error
          }
        } else await replaceJson(this.file, document, { signal })
        committed()
        await afterCommit?.()
        return result
      })
    } finally {
      this.changing = false
    }
  }
  async configure(
    id,
    revision,
    enabled,
    configuration,
    signal,
    generation,
    webGeneration
  ) {
    await this.discover()
    const entry = this.entries.get(id)
    const apply = (lifetime, task) =>
      this.applyConfiguration(
        id,
        revision,
        enabled,
        configuration,
        lifetime,
        generation,
        webGeneration,
        task
      )
    if (
      enabled &&
      entry?.development &&
      !entry.enabled &&
      !this.safeMode &&
      !this.repositoryDevelopment?.mode(entry)
    )
      return this.startBuildTask(id, signal, apply)
    return apply(signal)
  }

  async applyConfiguration(
    id,
    revision,
    enabled,
    configuration,
    signal,
    generation,
    webGeneration,
    task
  ) {
    check(
      !this.published.isBlocked(this.entries.get(id) || { id }),
      "请等待工作台组合更新或恢复完成。"
    )
    const assertBuild = () => {
      if (generation !== undefined || webGeneration !== undefined)
        this.checkBuildExpectation(
          this.entries.get(id),
          generation,
          webGeneration
        )
    }
    assertBuild()
    const entry = this.entries.get(id)
    check(entry?.manifest, "插件清单无效。")
    if (entry.incompatibleReason)
      throw operationError(
        entry.incompatibleReason,
        "版本不兼容，请更新或重新安装",
        "settings"
      )
    const packageTask = this.packageTasks.get(id)
    check(
      !packageTask || packageTask.terminal || packageTask === task,
      "该插件正在安装或更新，请等待任务结束后再更改。"
    )
    if (enabled && entry.manifest.workbenchModule)
      check(await this.workbenchAvailable(), "请先安装并启用工作台基座。")
    if (task) {
      check(entry.development && !entry.enabled, "开发关联已变化，请刷新。")
      check(entry.revision === revision, "插件配置已变化，请刷新。")
      const record = entry.development
      const { build, selected } = await this.prepareDevelopment(
        record,
        signal,
        task
      )
      assertBuild()
      const current = build.manifest.webEntry
        ? entry.webBuild
        : entry.backendBuild
      if (
        !current ||
        build.buildId !== current.buildId ||
        entry.developmentError
      ) {
        await this.applyDevelopment(
          entry,
          {
            ...record,
            webDirectory: selected.webDirectory,
            applied: build.marker,
          },
          build,
          { generation: entry.generation, webGeneration: entry.webGeneration },
          signal,
          record
        )
        generation = entry.generation
        webGeneration = entry.webGeneration
        this.watchDevelopment(entry)
      }
    }
    // A failed plugin can be disabled without rewriting its damaged saved
    // configuration. New configuration and every enable still validate fully.
    if (enabled || configuration !== entry.configuration) {
      const { validatePluginValue } = await import("./plugin-helpers.mjs")
      const schema = entry.manifest.configurationSchema
      if (configuration === entry.configuration)
        configuration = savedPluginConfiguration(schema, configuration)
      validatePluginValue(schema, JSON.parse(configuration))
    }
    const module = entry.manifest?.workbenchModule
    const release = entry.backendBuild?.standalone
    let previous
    let stopped = false
    let selected = false
    let wasRunning = false
    await this.workbench.withIdle(module, () =>
      this.mutate(
        async (document) => {
          assertBuild()
          if (
            enabled &&
            this.declaredCapabilities(entry).backend?.includes(
              "desktop.petOverlay"
            )
          ) {
            const other = [...this.entries.values()].find(
              (candidate) =>
                candidate !== entry &&
                candidate.manifest &&
                (document.entries[candidate.id]?.enabled ??
                  candidate.enabled) &&
                this.declaredCapabilities(candidate).backend?.includes(
                  "desktop.petOverlay"
                )
            )
            check(
              !other,
              "已有桌面浮窗提供者，请先停用 " +
                (other?.manifest?.name || other?.id || "当前插件") +
                "。"
            )
          }
          if ((document.entries[id]?.revision || 0) !== revision) {
            const latest = document.entries[id]
            if (latest) Object.assign(entry, latest)
            else entry.revision = 0
            this.notifyBuildChange({
              type: "plugin-updated",
              plugin: this.descriptor(entry),
            })
            throw operationError(
              "plugin_revision_conflict",
              "插件配置已变化，请重新读取。",
              "reload"
            )
          }
          if (enabled && !entry.managed && !entry.backendBuild) {
            await this.resolveImport(entry)
            // 内容指纹随启用落库：下次加载据此核对来源是否变化。
            const record = document.imports.find((item) => item.id === id)
            if (record && entry.integrity) record.integrity = entry.integrity
          }
          document.entries[id] = {
            policyOverride: entry.policyOverride,
            enabled,
            configuration,
            revision: revision + 1,
          }
        },
        signal,
        true,
        async () => {
          Object.assign(entry, {
            enabled,
            configuration,
            revision: revision + 1,
            error: "",
            state: "disabled",
          })
          if (enabled) await this.start(entry)
          else await this.staticServices.retire(entry.id)
        },
        {
          apply: async () => {
            if (release) {
              await this.workbench.assertGroupIdle()
              wasRunning = this.workbench.managedRunning
            }
            previous = {
              state: entry.state,
              error: entry.error,
              enabled: entry.enabled,
            }
            await this.stop(entry)
            stopped = true
            if (release) {
              await this.workbench.selectRelease(enabled ? release : null)
              selected = true
            }
          },
          restore: async () => {
            if (!stopped) return
            try {
              if (selected) {
                await this.workbench.selectRelease(
                  previous.enabled ? release : null
                )
                if (wasRunning) await this.workbench.resumeManaged()
              }
              if (previous.state === "active") {
                await this.start(entry)
                check(
                  entry.state === "active",
                  entry.error || "原插件未能恢复。"
                )
              } else if (previous.state === "failed")
                Object.assign(entry, previous)
            } catch (error) {
              entry.state = "failed"
              entry.error = safeError(error)
              throw error
            } finally {
              this.notifyBuildChange()
            }
          },
        }
      )
    )
    if (module && !enabled) await this.workbench.releaseUnused()
    if (entry.backendBuild?.standalone) await this.syncWorkbenchModules()
    const plugin = this.descriptor(entry)
    this.notifyBuildChange({ type: "plugin-updated", plugin })
    return plugin
  }
  async add(source, signal) {
    await this.discover()
    source = source.trim()
    const sourceKind = (await this.manager()).parseSource(source).type
    if (sourceKind === "local") {
      check(isAbsolute(source), "本地导入须使用实际绝对路径。")
      await stat(source)
    }
    const entry = this.entry(`pi-${randomUUID()}`, source, sourceKind)
    entry.manifest = {
      name: source,
      description: "显式导入的 Pi 插件",
      version: "未提供",
      entries: {},
      configurationSchema: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
    }
    await this.mutate(async (document) => {
      check(
        !document.imports.some((item) => item.source === source),
        "该来源已导入。"
      )
      document.imports.push({ id: entry.id, source, sourceKind })
      document.entries[entry.id] = {
        enabled: false,
        configuration: "{}",
        revision: 0,
      }
    }, signal)
    this.entries.set(entry.id, entry)
    if (sourceKind === "local")
      await this.resolveImport(entry).catch((error) => {
        entry.state = "failed"
        entry.error = safeError(error)
      })
    if (entry.integrity)
      await this.mutate(async (document) => {
        const record = document.imports.find((item) => item.id === entry.id)
        if (record) record.integrity = entry.integrity
      }, signal)
    const plugin = this.descriptor(entry)
    this.notifyBuildChange({ type: "plugin-updated", plugin })
    return plugin
  }
  notifyPackageTask(entry, task) {
    this.notifyBuildChange({
      type: "plugin-task",
      plugin: this.descriptor(entry),
      task: this.taskSnapshot(entry.id, task),
    })
  }
  taskSnapshot(id, task = this.packageTasks.get(id)) {
    if (!task) return { phase: "none" }
    return {
      phase: task.phase,
      action: task.action,
      ...(task.taskId && { taskId: task.taskId }),
      ...(task.script && { script: task.script }),
      ...(task.details && { details: task.details }),
      ...(task.error ? { error: task.error } : {}),
      ...(task.failedAt ? { failedAt: task.failedAt } : {}),
    }
  }
  async packageAction(id, action, signal) {
    await this.discover()
    const entry = this.entries.get(id)
    check(
      entry && ["local", "npm", "git"].includes(entry.sourceKind),
      "只能管理明确导入的来源。"
    )
    const current = this.packageTasks.get(id)
    check(
      !current || current.terminal,
      "该插件已有安装或更新任务在进行，请等待其结束。"
    )
    if (action === "remove") {
      await this.mutate(async (document) => {
        await this.stop(entry)
        if (entry.sourceKind !== "local" && entry.installed)
          await (await this.manager()).remove(entry.source)
        document.imports = document.imports.filter((item) => item.id !== id)
        delete document.entries[id]
      }, signal)
      this.entries.delete(id)
      this.packageTasks.delete(id)
      for (const [name, owner] of this.toolOwners)
        if (owner === entry) this.toolOwners.delete(name)
      this.notifyBuildChange({ type: "plugin-removed", pluginId: id })
      return this.taskSnapshot(id, { action, phase: "done" })
    }
    check(action === "install" || action === "update", "包管理动作无效。")
    check(
      entry.sourceKind !== "local",
      "本地文件直接引用原路径，由外部编辑器更新。"
    )
    check(
      !this.changing && !this.frozen && !this.closed,
      "插件正在变更，请稍后再试。"
    )
    this.ports.assertIdle()
    // 同步段仅停用入口；包管理器在锁外运行，Rust 60s 传输超时不再卡死安装。
    this.changing = true
    try {
      signal?.throwIfAborted()
      await this.stop(entry)
    } finally {
      this.changing = false
    }
    const task = {
      action,
      phase: "running",
      error: "",
      failedAt: undefined,
      terminal: false,
      cancelled: false,
    }
    task.promise = (async () => {
      let stage = "install"
      try {
        const manager = await this.manager([entry.source])
        manager.setProgressCallback?.((event) => {
          if (!task.cancelled && event?.type === "start") task.phase = "running"
        })
        await (action === "update"
          ? manager.update(entry.source)
          : manager.install(entry.source))
        if (task.cancelled) {
          task.phase = "cancelled"
          task.error = "已取消：包管理器在取消请求后结束，结果未应用。"
          entry.state = "disabled"
          entry.error = task.error
          return
        }
        task.phase = "applying"
        this.notifyPackageTask(entry, task)
        stage = "resolve"
        await this.resolveImport(entry)
        // Node's ESM module cache also covers imported dependencies. A package
        // already executed in this host cannot truthfully promise hot replacement.
        if (action === "update" && entry.loadedSignature)
          entry.restartRequired = true
        // 内容指纹随安装/更新落库；仅写配置文件，不重断言会话空闲
        // （长任务期间用户可能已开始新会话，误报会让成功的安装显示失败）。
        await this.mutate(
          async (document) => {
            const record = document.imports.find((item) => item.id === id)
            if (record && entry.integrity) record.integrity = entry.integrity
          },
          undefined,
          false
        )
        stage = "apply"
        entry.state = "disabled"
        entry.error = ""
        if (entry.enabled) await this.start(entry)
        task.phase = "done"
      } catch (error) {
        task.error = safeError(error)
        task.phase = task.cancelled ? "cancelled" : "failed"
        task.failedAt = task.cancelled ? undefined : stage
        if (!task.cancelled) {
          entry.state = "failed"
          entry.error = task.error
        }
      } finally {
        task.terminal = true
        this.notifyPackageTask(entry, task)
      }
    })()
    this.packageTasks.set(id, task)
    this.notifyPackageTask(entry, task)
    void task.promise.catch(() => {})
    return this.taskSnapshot(id, task)
  }
  async packageStatus(id) {
    await this.discover()
    const task = this.packageTasks.get(id)
    if (task?.action === "build") {
      this.assertLocalManagement()
      const entry = this.entries.get(id)
      const snapshot = this.taskSnapshot(id, task)
      if (entry && task.phase === "done")
        snapshot.plugin = this.descriptor(entry)
      return snapshot
    }
    check(this.entries.has(id), "插件不存在或已被移除。")
    return this.taskSnapshot(id)
  }
  async packageCancel(id) {
    await this.discover()
    check(
      requestContext().source === "local",
      "forbidden：插件管理仅本机可用。"
    )
    const task = this.packageTasks.get(id)
    check(task?.phase === "running", "该插件没有可取消的包任务。")
    if (task.action === "build") {
      task.phase = "cancelling"
      task.controller.abort()
      return this.taskSnapshot(id, task)
    }
    // Pi 包管理器不支持中断子进程：尽力取消=标记放弃，任务结束后不应用结果。
    task.cancelled = true
    task.phase = "cancelling"
    this.notifyPackageTask(this.entries.get(id), task)
    return this.taskSnapshot(id, task)
  }
  async recover(signal) {
    check(
      requestContext().source === "local",
      "forbidden：插件管理仅本机可用。"
    )
    check(
      !this.changing && !this.frozen && !this.closed,
      "插件正在变更，请稍后再试。"
    )
    check(
      [...this.packageTasks.values()].every((task) => task.terminal),
      "有安装或更新任务在进行，请等待其结束。"
    )
    let healthy = false
    try {
      await this.document()
      healthy = true
    } catch {
      /* 配置损坏正是本操作的目标场景。 */
    }
    check(!healthy, "插件配置可以读取，无需恢复。")
    // 原文备份后重建空配置：内置插件回默认状态，已导入来源需重新添加。
    await writeFile(
      `${this.file}.broken-${Date.now()}`,
      await readFile(this.file, "utf8")
    )
    await replaceJson(
      this.file,
      { version: 1, entries: {}, imports: [] },
      { signal }
    )
    this.storageError = undefined
    this.discovery = undefined
    this.entries.clear()
    await this.load()
    this.notifyBuildChange()
    return this.list(signal)
  }
  async lease(entry, action) {
    check(!this.published.isBlocked(entry), "工作台组合正在切换。")
    check(
      entry.state === "active" && !this.closed && !this.frozen,
      "插件已停用或正在释放。"
    )
    const pending = Promise.resolve().then(action)
    entry.leases.add(pending)
    try {
      return await pending
    } finally {
      entry.leases.delete(pending)
    }
  }
  releaseApplication(entry, action) {
    const application = entry.application
    if (!application) return Promise.resolve()
    const field = action === "close" ? "closing" : "quiescing"
    const previous = entry[field]
    // A timeout does not settle the underlying release. Wait for that same
    // instance until it confirms completion; only an explicit rejection retries.
    if (previous?.application === application && previous.state !== "rejected")
      return previous.promise
    const release = {
      application,
      generation: entry.applicationGeneration,
      state: "pending",
    }
    release.promise = Promise.resolve().then(() => application[action]?.())
    entry[field] = release
    void release.promise.then(
      () => {
        release.state = "fulfilled"
      },
      () => {
        release.state = "rejected"
      }
    )
    return release.promise
  }
  async stop(entry) {
    if (entry.stopping) return entry.stopping
    entry.runtime?.beginClose()
    entry.state = "stopping"
    entry.generation++
    entry.webGeneration = ++this.webGeneration
    for (const controller of entry.operationCalls) controller.abort()
    for (const controller of entry.sharedCalls) controller.abort()
    void this.pluginObserver.closeForCaller(entry.id)
    void this.pluginObserver.closeForProvider(
      entry.id,
      `插件「${entry.id}」已停止。`
    )
    this.sharedChanged()
    const stopping = (async () => {
      if (entry.backendBuild?.cli?.["open-application"])
        await this.publishApplications()
      const application = entry.application
      const closeApplication = () => this.releaseApplication(entry, "close")
      const closing = entry.runtime
        ? entry.runtime.close(closeApplication)
        : closeApplication()
      const quiesced = entry.runtime
        ? Promise.resolve()
        : this.releaseApplication(entry, "quiesce")
      try {
        await bounded(
          (async () => {
            const settled = await Promise.allSettled([
              closing,
              quiesced,
              entry.starting,
              ...entry.leases,
              ...entry.sharedPending,
            ])
            const releases = settled.slice(0, 3)
            // activate may finish after stop began. Its failed cleanup must remain
            // owned and must also be confirmed before this entry can be disabled.
            if (entry.application && entry.application !== application) {
              releases.push(
                ...(await Promise.allSettled([
                  this.releaseApplication(entry, "close"),
                  this.releaseApplication(entry, "quiesce"),
                ]))
              )
            }
            const failures = releases.filter(
              (result) => result.status === "rejected"
            )
            if (failures.length)
              throw new AggregateError(
                failures.map((result) => result.reason),
                "插件资源释放未确认，请重新停用；仍未确认时请重启Moon。"
              )
          })(),
          Math.max(12000, (entry.manifest?.appCloseMs ?? 0) + 8000)
        )
        entry.runtime = undefined
        entry.application = undefined
        entry.applicationGeneration = undefined
        entry.closing = undefined
        entry.quiescing = undefined
        entry.state = "disabled"
        entry.error = ""
      } catch (error) {
        entry.state = "failed"
        entry.error = safeError(error)
        throw error
      }
    })()
    entry.stopping = stopping
    try {
      return await stopping
    } finally {
      if (entry.stopping === stopping) entry.stopping = undefined
    }
  }
  async context(sessionId, signal, base = requestContext()) {
    signal?.throwIfAborted()
    if (!sessionId) return Object.freeze({ ...base })
    return Object.freeze({
      ...base,
      ...(await this.ports.authorizeSession(sessionId, base)),
    })
  }
  validateSharedTools(tools) {
    this.sharedToolGateway.validateSharedTools(tools)
  }
  sharedChanged() {
    this.workbench.notifyAvailability()
    this.sharedToolGateway.changed()
  }
  sharedToolCatalog() {
    return this.sharedToolGateway.catalog()
  }
  callSharedTool(name, ...args) {
    return this.sharedToolGateway.call(name, ...args)
  }
  async executeSharedTool(name, input, options) {
    return this.sharedToolGateway.executeSharedTool(name, input, options)
  }

  cancelRemoteCallOnDisconnect({ id, operation } = {}) {
    const operations = this.entries.get(id)?.application?.operations
    const definition =
      operations && Object.hasOwn(operations, operation)
        ? operations[operation]
        : undefined
    return definition?.remote === true && definition.cancelOnDisconnect === true
  }

  async taskProviders() {
    await this.discover()
    const providers = [...this.entries.values()].filter(
      (entry) =>
        entry.enabled &&
        !entry.switching &&
        !this.published.isBlocked(entry) &&
        entry.backendBuild?.manifest.appRuntime === "on-demand-process" &&
        Object.values(entry.backendBuild.manifest.operations ?? {}).some(
          (operation) => operation.action
        )
    )
    // Creating an on-demand proxy does not run the plugin worker.
    await Promise.allSettled(providers.map((entry) => this.start(entry)))
    return providers.filter(
      (entry) =>
        entry.state === "active" && !entry.switching && entry.application
    )
  }

  async call(
    id,
    operation,
    payload,
    sessionId,
    generation,
    webGeneration,
    signal,
    task
  ) {
    if (!task) await this.initialize()
    const entry = this.entries.get(id)
    check(entry?.state === "active", "请先启用插件。")
    check(!entry.switching, "请等待插件构建切换完成。")
    check(
      (generation === undefined || generation === entry.generation) &&
        (webGeneration === undefined || webGeneration === entry.webGeneration),
      "插件已重新激活，请重新读取。"
    )
    const application = entry.application
    const admittedGeneration = entry.generation
    const definition = application?.operations?.[operation]
    if (task) {
      check(
        task.entry === entry &&
          generation === entry.generation &&
          webGeneration === entry.webGeneration &&
          definition?.action?.major === task.major &&
          definition.scope !== "session" &&
          (task.context.trigger === "manual" ||
            definition.action.unattended === true),
        "任务动作已失效。"
      )
    } else check(!definition?.actionOnly, "此操作仅供任务调用。")
    check(definition && definition.toolOnly !== true, "插件未注册此操作。")
    if (
      (entry.managed ||
        entry.development ||
        entry.publishedBuild ||
        entry.publishedFrontendBuild) &&
      !task &&
      definition.readOnly !== true &&
      (generation === undefined || webGeneration === undefined)
    )
      throw operationError(
        "plugin_web_generation_required",
        "此页面版本过旧，请刷新后重新提交。",
        "reload"
      )
    const context = task
      ? Object.freeze({ source: "local", task: task.context })
      : await this.context(sessionId, signal)
    check(
      context.source !== "remote" || definition.remote === true,
      "forbidden：此操作仅本机可用。"
    )
    check(
      definition.scope !== "session" || context.sessionId,
      "此操作需要真实会话。"
    )
    const { validatePluginValue } = await import("./plugin-helpers.mjs")
    signal?.throwIfAborted()
    const input =
      task?.preflight && definition.action?.preflight === "environment"
        ? {}
        : validatePluginValue(definition.input, JSON.parse(payload))
    const currentApplication = () =>
      this.entries.get(id) === entry &&
      entry.state === "active" &&
      entry.application === application &&
      entry.generation === admittedGeneration
    const controller = new AbortController()
    const operationSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal
    entry.operationCalls.add(controller)
    const stopped = () =>
      operationError(
        "result_unknown",
        "插件执行期间已停止；请核对操作实际结果。",
        "none"
      )
    let result
    try {
      result = await this.lease(entry, () => {
        check(
          currentApplication() &&
            (webGeneration === undefined ||
              entry.webGeneration === webGeneration),
          "插件实例或页面已变化，请重新读取后操作。"
        )
        operationSignal.throwIfAborted()
        if (task?.preflight) {
          check(
            definition.action?.preflight &&
              typeof definition.preflight === "function",
            "该动作未注册执行前检查。"
          )
          return definition.preflight(input, context, operationSignal)
        }
        return definition.execute(input, context, operationSignal)
      })
    } catch (error) {
      if (controller.signal.aborted) throw stopped()
      throw error
    } finally {
      entry.operationCalls.delete(controller)
    }
    if (!currentApplication()) throw stopped()
    if (task?.preflight) {
      check(
        typeof result?.fingerprint === "string" &&
          /^[a-f0-9]{64}$/.test(result.fingerprint),
        "执行前检查返回值无效。"
      )
      const summary =
        typeof result.summary === "string"
          ? result.summary.trim().slice(0, 500)
          : ""
      return {
        payload: JSON.stringify({ fingerprint: result.fingerprint, summary }),
        generation: admittedGeneration,
      }
    }
    validatePluginValue(definition.output, result)
    // A 2MiB UTF-8 page can expand to 12MiB in JSON (control characters).
    // This bound includes that encoding; source-page limits remain unchanged.
    check(
      Buffer.byteLength(JSON.stringify(result)) <= 16 * 1024 * 1024,
      "插件返回超过编码后传输上限。"
    )
    return { payload: JSON.stringify(result), generation: admittedGeneration }
  }
  async extensionPaths() {
    await this.initialize()
    return [...this.entries.values()]
      .filter((entry) => entry.state === "active")
      .flatMap((entry) =>
        (entry.paths || []).filter(
          (path) =>
            ![entry.manifest.entries.pi, entry.manifest.entries.app]
              .filter(Boolean)
              .some((file) =>
                samePath(resolve(entry.packageRoot || entry.source, file), path)
              )
        )
      )
  }
  async factories(cwd, scope) {
    await this.initialize()
    const factories = [...this.entries.values()]
      .filter(
        (entry) =>
          entry.state === "active" &&
          (entry.manifest.entries.pi ||
            entry.manifest.sessionHooks?.shutdown ||
            entry.manifest.piTools?.some((tool) => tool.pi !== false))
      )
      .map((entry) => ({
        name: `moon-plugin-${entry.id}`,
        factory: async (pi) => {
          const generation = entry.generation
          let module
          let lastToolContext
          if (entry.manifest.entries.pi) {
            this.recordExecution(entry)
            module = await import(
              pathToFileURL(
                join(
                  entry.packageRoot || entry.source,
                  entry.manifest.entries.pi
                )
              ).href
            )
          }
          const native = new Proxy(pi, {
            get: (target, key) =>
              key === "registerTool"
                ? (definition) => {
                    entry.tools.set(definition.name, definition)
                    const policy =
                      module?.toolPolicy?.(definition.name) ||
                      entry.manifest.piTools?.find(
                        (tool) => tool.name === definition.name
                      )
                    if (policy)
                      (entry.policies ??= new Map()).set(
                        definition.name,
                        policy
                      )
                    target.registerTool({
                      ...definition,
                      execute: async (...args) => {
                        check(
                          entry.generation === generation,
                          "插件配置已变化，请在空闲时重新加载会话。"
                        )
                        return this.lease(entry, async () => {
                          // 内部 Pi 的受信上下文由宿主注入到 Pi SDK 五参签名之后的附加位；
                          // 插件工具不能自报 actor。
                          const result = await definition.execute(...args, {
                            callId: randomUUID(),
                            source: "pi",
                            traceId: currentTraceId() || randomUUID(),
                            sessionId: scope.sessionId || "",
                            actorId: "internal-pi",
                          })
                          return {
                            ...result,
                            details: {
                              ...result.details,
                              moonPlugin: { id: entry.id, generation },
                            },
                          }
                        })
                      },
                    })
                  }
                : Reflect.get(target, key),
          })
          const toolContext = () =>
            this.context(
              scope.sessionId,
              undefined,
              scope.clientContext?.() || requestContext()
            )
          for (const tool of entry.manifest.piTools || []) {
            if (tool.pi === false) continue
            const definition = entry.application.operations[tool.operation]
            native.registerTool({
              name: tool.name,
              label: tool.label || tool.name,
              description: tool.description,
              parameters: definition.input,
              async execute(
                _callId,
                input,
                signal,
                onUpdate,
                _context,
                identity
              ) {
                const { validatePluginValue } =
                  await import("./plugin-helpers.mjs")
                validatePluginValue(definition.input, input)
                lastToolContext = { ...(await toolContext()), ...identity }
                const result = await definition.execute(
                  input,
                  { ...lastToolContext, onUpdate },
                  signal
                )
                return validatePluginValue(definition.output, result)
              },
            })
          }
          const shutdownOp = entry.manifest.sessionHooks?.shutdown
          if (shutdownOp) {
            native.on("session_shutdown", async () => {
              if (entry.state !== "active" || entry.generation !== generation)
                return
              const finish = entry.application?.operations?.[shutdownOp]
              if (lastToolContext && finish)
                await finish.execute({}, lastToolContext)
            })
          }
          await module?.default(native, {
            application: entry.application,
            configuration: JSON.parse(
              savedPluginConfiguration(
                entry.manifest?.configurationSchema,
                entry.configuration
              )
            ),
            cwd,
            context: toolContext,
            lastToolContext: () => lastToolContext,
            currentApplication: () =>
              entry.state === "active" && entry.generation === generation
                ? entry.application
                : undefined,
            scope,
          })
        },
      }))
    if (shouldEnableEcosystemBridge(scope)) {
      this.agentBridge ??= createPluginAgentBridge({
        resourceResolver: this.resourceResolver,
        intentRouter: this.intentRouter,
        sharedToolGateway: this.sharedToolGateway,
      })
      factories.push(this.agentBridge.piExtension())
    }
    if (this.projectOrchestrator)
      factories.push(this.projectOrchestrator.piExtension(cwd, scope))
    return factories
  }
  setProjectOrchestrator(orchestrator) {
    this.projectOrchestrator = orchestrator
  }
  prepareNative(result, scope = {}) {
    for (const extension of result.extensions) {
      const entry = [...this.entries.values()].find(
        (candidate) =>
          candidate.paths?.some(
            (path) =>
              samePath(path, extension.path) ||
              samePath(path, extension.resolvedPath)
          ) || extension.path === `<inline:moon-plugin-${candidate.id}>`
      )
      if (!entry) continue
      entry.registrations = {
        ...entry.registrations,
        events: [
          ...new Set([
            ...(entry.registrations?.events || []),
            ...extension.handlers.keys(),
          ]),
        ],
        commands: [
          ...new Set([
            ...(entry.registrations?.commands || []),
            ...extension.commands.keys(),
          ]),
        ],
        providers: [
          ...new Set(
            [
              ...(result.runtime.pendingProviderRegistrations || []),
              ...(result.runtime.pendingNativeProviderRegistrations || []),
              ...(result.runtime.pendingVirtualModelRegistrations || []),
            ]
              .filter((item) => item.extensionPath === extension.path)
              .map((item) =>
                String(
                  item.name ||
                    item.provider?.id ||
                    item.definition?.id ||
                    "自定义提供方"
                )
              )
          ),
        ],
      }
      const context = (ctx) =>
        scope.uiFor ? { ...ctx, ui: scope.uiFor(entry.id) } : ctx
      for (const [event, handlers] of extension.handlers)
        extension.handlers.set(
          event,
          handlers.map((handler) => async (value, ctx) => {
            const answer = await handler(value, context(ctx))
            return answer?.details
              ? {
                  ...answer,
                  details: this.deliveryDetails(entry, answer.details),
                }
              : answer
          })
        )
      for (const registered of extension.tools.values()) {
        const execute = registered.definition.execute
        registered.definition.execute = async (...args) => {
          args[4] = context(args[4])
          const value = await execute(...args)
          return {
            ...value,
            details: this.deliveryDetails(entry, value.details),
          }
        }
      }
      for (const command of extension.commands.values()) {
        const handler = command.handler
        command.handler = (args, ctx) => handler(args, context(ctx))
      }
    }
    return this.observeNative(result)
  }
  deliveryDetails(entry, details) {
    const value = details?.moonDelivery
    if (!value) return details
    check(
      entry.manifest.contributionRecords?.some(
        (c) =>
          c.kind === "delivery" &&
          c.id === value.kind &&
          c.version === value.version
      ),
      "交付类型未在插件清单中声明。"
    )
    check(
      typeof value.summary === "string" &&
        value.summary.length <= 16000 &&
        typeof value.payload === "string" &&
        value.payload.length <= 65536,
      "交付数据或摘要无效。"
    )
    JSON.parse(value.payload)
    return {
      ...details,
      moonDelivery: {
        ...value,
        pluginId: entry.id,
        source: entry.manifest.name,
      },
    }
  }
  recordExecution(entry) {
    entry.loadedSignature = entry.sourceSignature
    for (const path of entry.paths || []) executedSources.add(path)
  }
  observeNative(result) {
    const winners = new Map()
    this.toolOwners.clear()
    for (const extension of result.extensions) {
      const entry = [...this.entries.values()].find(
        (entry) =>
          entry.paths?.some(
            (path) =>
              samePath(path, extension.path) ||
              samePath(path, extension.resolvedPath)
          ) || extension.path === `<inline:moon-plugin-${entry.id}>`
      )
      if (entry) this.recordExecution(entry)
      for (const [name, tool] of extension.tools) {
        if (entry) entry.tools.set(name, tool.definition)
        if (winners.has(name)) {
          if (entry) (entry.conflicts ??= new Set()).add(name)
          continue
        }
        if (entry) {
          entry.conflicts?.delete(name)
          this.toolOwners.set(name, entry)
        }
        winners.set(name, {
          definition: tool.definition,
          entry,
          external: true,
          origin: extension.path,
          source: entry?.manifest.name || "插件",
          ...entry?.policies?.get(name),
        })
      }
    }
    for (const failure of result.errors) {
      const entry = [...this.entries.values()].find(
        (entry) =>
          entry.paths?.includes(failure.path) ||
          failure.path === `<inline:moon-plugin-${entry.id}>`
      )
      if (entry) {
        entry.state = "failed"
        entry.error = "Pi 原生插件加载失败，请核对来源与版本。"
      }
    }
    if (result.errors.length) void this.publishApplications()
    return winners
  }
  currentTool(tool, definition) {
    if (!tool || tool.sourceInfo?.source === "builtin") return
    const origin = tool.sourceInfo?.path
    if (origin === ECOSYSTEM_BRIDGE_ORIGIN) {
      const policy = describeBridgeTool(tool.name)
      if (!policy) return
      return { definition, external: false, origin, ...policy }
    }
    if (origin === ORCHESTRATOR_EXTENSION_ORIGIN) {
      const policy = describeOrchestratorTool(tool.name)
      if (!policy) return
      return { definition, external: false, origin, ...policy }
    }
    const entry = [...this.entries.values()].find(
      (candidate) =>
        candidate.paths?.some((path) => samePath(path, origin)) ||
        origin === `<inline:moon-plugin-${candidate.id}>`
    )
    return {
      definition,
      entry,
      external: true,
      origin,
      source: entry?.manifest.name || "插件",
      ...entry?.policies?.get(tool.name),
    }
  }
  toolEffect(name, scope) {
    const bridge = describeBridgeTool(name)
    if (bridge && !this.toolOwners.has(name))
      return { ...bridge, available: shouldEnableEcosystemBridge(scope) }
    const orchestrator = describeOrchestratorTool(name)
    if (orchestrator && !this.toolOwners.has(name))
      return {
        ...orchestrator,
        available: !!this.projectOrchestrator?.allowed(scope),
      }
    const entry = this.toolOwners.get(name)
    if (entry)
      return {
        ...entry.policies?.get(name),
        available: entry.state === "active",
      }
  }
  toolSource(name, result) {
    return (
      this.entries.get(result?.details?.moonPlugin?.id) ||
      this.toolOwners.get(name)
    )?.manifest.name
  }
  presentation(result, name) {
    const entry =
      this.entries.get(result?.details?.moonPlugin?.id) ||
      this.toolOwners.get(name)
    const value = result?.details?.moonDelivery
    if (
      !value ||
      typeof value.kind !== "string" ||
      !Number.isInteger(value.version) ||
      typeof value.payload !== "string" ||
      value.payload.length > 65536
    )
      return
    const summary =
      typeof value.summary === "string"
        ? value.summary
        : (result.content || [])
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("\n")
            .slice(0, 16000)
    return {
      kind: value.kind,
      version: value.version,
      payload: value.payload,
      summary,
      ...(value.pluginId || entry?.id
        ? { pluginId: value.pluginId || entry.id }
        : {}),
      source: value.source || entry?.manifest.name || "插件交付",
    }
  }
  fingerprint(toolIds) {
    const selected = Array.isArray(toolIds) ? new Set(toolIds) : null
    return JSON.stringify(
      [...this.entries.values()]
        .filter(
          (entry) =>
            entry.state === "active" &&
            (entry.manifest?.entries.pi ||
              entry.manifest?.sessionHooks?.shutdown ||
              entry.paths?.length ||
              entry.manifest?.piTools?.some(
                (tool) =>
                  tool.pi !== false && (!selected || selected.has(tool.name))
              ))
        )
        .map((entry) => [entry.id, entry.generation, entry.revision])
    )
  }
  async close({ strict = false } = {}) {
    if (this.repositoryDevelopment) void this.publishApplications(true)
    this.closed = true
    this.buildLifetime.abort()
    await this.pluginObserver.closeAll("宿主已关闭。")
    await this.applicationWrite
    this.published.cancel(this.published.install?.taskId)
    await this.published.installFinished
    for (const dispose of this.buildWatchers.values()) dispose()
    this.buildWatchers.clear()
    // 进行中的包任务先落定（有界）：避免关闭时 node_modules 处于半写状态。
    await Promise.allSettled(
      [...this.packageTasks.values()].map((task) =>
        bounded(task.promise, 60000, "插件包任务收尾超时，已放弃等待。")
      )
    )
    const results = await Promise.allSettled(
      [...this.entries.values()].reverse().map((entry) => this.stop(entry))
    )
    results.push(
      ...(await Promise.allSettled([
        this.workbench.close(),
        this.cli.close(),
        this.staticServices.retire(),
      ]))
    )
    const logging = await Promise.allSettled([this.logs.close()])
    results.push(...logging)
    if (strict && results.some((result) => result.status === "rejected"))
      throw new Error("插件资源释放未确认，请重启Moon。")
  }
  async freeze() {
    this.frozen = true
    this.published.cancel(this.published.install?.taskId)
    await this.published.installFinished
    await this.pluginObserver.closeAll("宿主进入维护冻结。")
    for (const entry of this.entries.values()) entry.runtime?.beginFreeze()
    for (const entry of this.entries.values())
      for (const controller of entry.sharedCalls) controller.abort()
    this.sharedChanged()
    const results = await Promise.allSettled(
      [...this.entries.values()].map(async (entry) => {
        await bounded(
          Promise.all([
            entry.runtime
              ? entry.runtime.freeze(entry.application)
              : Promise.resolve().then(() => entry.application?.quiesce?.()),
            entry.starting,
            Promise.allSettled(entry.sharedPending),
          ])
        )
        entry.runtime?.finishFreeze()
      })
    )
    const failures = results.filter((result) => result.status === "rejected")
    if (failures.length)
      throw new AggregateError(
        failures.map((item) => item.reason),
        "插件维护准备失败。",
        { cause: failures[0].reason }
      )
  }
  async resume() {
    for (const entry of this.entries.values())
      await (entry.runtime
        ? entry.runtime.resume(entry.application)
        : entry.application?.resume?.())
    this.frozen = false
    this.sharedChanged()
    for (const entry of this.entries.values()) {
      if (
        entry.enabled &&
        entry.state === "active" &&
        entry.application?.restoreOverlay
      ) {
        try {
          await entry.application.restoreOverlay()
        } catch (error) {
          entry.error = safeError(error)
          this.ports.notify?.({
            operation: "$desktopPluginError",
            pluginId: entry.id,
            message: entry.error,
          })
        }
      }
    }
    await this.initialize()
  }
}
