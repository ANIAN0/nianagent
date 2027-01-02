import semver from "semver"
import { check, identifier } from "./plugin-primitives.mjs"
import { operationError } from "./operation-issue.mjs"
import {
  normalizeConsumedCapabilities,
  normalizeProvidedCapabilities,
} from "@moon/plugin-sdk/capabilities"

export const unsupportedPluginSchema = "schema_v1_unsupported"
const upgradeMessage = "版本不兼容，请更新或重新安装"

const record = (value) =>
  value && typeof value === "object" && !Array.isArray(value)
const text = (value) => typeof value === "string" && !!value.trim()
const stableId = (value) => typeof value === "string" && identifier.test(value)
const uniqueList = (items, validate, label) => {
  if (items === undefined) return
  check(
    Array.isArray(items) && items.length <= 128 && items.every(validate),
    `插件清单 ${label} 无效。`
  )
  const keys = items.map((item) => (record(item) ? item.id : item))
  check(keys.length === new Set(keys).size, `插件清单 ${label} 存在重复。`)
}

// Protocol versions describe available interfaces, never runtime grants.
const hostFeatures = Object.freeze({
  "pages.local": "1.0.0",
  "pages.workbench": "1.0.0",
  "service.shared": "2.0.0",
  "process.supervise": "1.0.0",
  "desktop.hotkey": "1.0.0",
  "desktop.selection": "1.0.0",
  "desktop.capture": "1.0.0",
  "desktop.overlay": "1.0.0",
  "desktop.clipboard": "1.0.0",
  "desktop.notification": "1.0.0",
  "desktop.dialog": "1.0.0",
  "ui.management": "1.0.0",
  "intents.dispatch": "1.0.0",
  "resources.resolve": "1.0.0",
  "observe.subscribe": "1.0.0",
})

function supports([name, range]) {
  return (
    Object.hasOwn(hostFeatures, name) &&
    semver.satisfies(hostFeatures[name], range)
  )
}

export function negotiatedFeatures(moon) {
  return Object.entries({ ...moon?.optional?.host, ...moon?.requires?.host })
    .filter(supports)
    .map(([name]) => name)
}

export function hostCompatibilityIssue(moon, version) {
  if (moon.schemaVersion !== 2) return upgradeMessage
  if (
    (moon.apiVersion !== undefined && moon.apiVersion !== 1) ||
    (moon.hostRange !== undefined && !semver.satisfies("1.0.0", moon.hostRange))
  )
    return "插件声明的宿主 API 范围不兼容。"
  const minimum = moon.minHostVersion
  if (
    minimum !== undefined &&
    (!semver.valid(minimum) || semver.lt(version, minimum))
  )
    return `需要 Moon ${minimum} 及以上版本（当前 ${version}）`
  if (
    moon.compatibility?.webSdk &&
    !semver.satisfies("2.0.0", moon.compatibility.webSdk)
  )
    return "插件需要兼容的 Moon Web SDK。"
  const minor = moon.webSdkMinor
  if (
    minor !== undefined &&
    (!Number.isSafeInteger(minor) || minor < 0 || minor > 4)
  )
    return "插件需要更新版本的 Moon Web SDK。"
  for (const group of [moon.requires, moon.optional]) {
    if (group === undefined) continue
    if (!record(group.host)) return "宿主能力声明需要 host 版本表。"
    for (const [name, range] of Object.entries(group.host)) {
      if (!text(range) || !semver.validRange(range))
        return `宿主能力 ${name} 版本范围无效。`
      if (group === moon.requires && !supports([name, range]))
        return `缺少宿主能力 ${name} ${range}。`
    }
  }
  return ""
}

export function validatePluginManifest(moon, metadata) {
  if (moon?.schemaVersion !== 2)
    throw operationError(unsupportedPluginSchema, upgradeMessage, "settings")
  check(moon.apiVersion === 1, "插件入口须声明 Moon API 1。")
  check(moon.appStartup === undefined, "请使用 appPolicy 声明启动策略。")
  check(moon.legacyPi === undefined, "插件入口已失效，请改用 pi。")
  check(
    stableId(moon.id) &&
      text(moon.name) &&
      semver.valid(moon.version) &&
      moon.version === metadata.version,
    "插件清单身份或版本无效。"
  )
  const { ui, capabilities, contributions, compatibility } = moon
  check(
    record(ui) &&
      text(ui.summary) &&
      (ui.icon === undefined || text(ui.icon)) &&
      (ui.category === undefined ||
        [
          "workspace",
          "automation",
          "integration",
          "desktop",
          "utility",
        ].includes(ui.category)) &&
      (ui.repository === undefined ||
        (typeof ui.repository === "string" &&
          /^https?:\/\/[^\s]+$/i.test(ui.repository))),
    "插件清单 ui 无效。"
  )
  check(
    capabilities === undefined || record(capabilities),
    "插件清单 capabilities 无效。"
  )
  uniqueList(capabilities?.backend, text, "capabilities.backend")
  uniqueList(capabilities?.web, text, "capabilities.web")
  uniqueList(
    capabilities?.interPluginCall,
    stableId,
    "capabilities.interPluginCall"
  )
  normalizeProvidedCapabilities(capabilities?.provides)
  normalizeConsumedCapabilities(capabilities?.consumes)
  uniqueList(
    moon.dependencies,
    (id) => stableId(id) && id !== moon.id,
    "dependencies"
  )
  check(
    contributions === undefined || record(contributions),
    "插件清单 contributions 无效。"
  )
  uniqueList(
    contributions?.hotkeys,
    (item) =>
      record(item) &&
      text(item.id) &&
      text(item.title) &&
      /^[a-z][a-z0-9.-]{0,127}$/.test(item.id) &&
      moon.appRuntime === "on-demand-process" &&
      capabilities?.backend?.includes("desktop.hotkey") &&
      (item.input === undefined
        ? text(item.operation)
        : ["selection", "capture"].includes(item.input) &&
          capabilities.backend.includes("desktop." + item.input)),
    "contributions.hotkeys"
  )
  if (contributions?.restore)
    check(
      contributions.hotkeys?.length &&
        text(contributions.restore.operation) &&
        /^[a-zA-Z0-9_-]+\.json$/.test(contributions.restore.marker),
      "插件恢复入口需声明数据目录内的标记文件和操作。"
    )
  uniqueList(
    contributions?.pages,
    (page) =>
      record(page) &&
      stableId(page.id) &&
      text(page.title) &&
      ["app", "workbench", "local"].includes(page.host) &&
      (page.host === "workbench"
        ? typeof page.path === "string" &&
          /^\/(?!api(?:\/|$))[a-z][a-z0-9-]*(?:\/[a-zA-Z0-9_-]+)*$/.test(
            page.path
          ) &&
          moon.dependencies?.includes("moon-workbench")
        : page.path === undefined) &&
      (page.role === undefined ||
        (page.host === "app" && ["main", "settings"].includes(page.role))) &&
      (page.operation === undefined ||
        (page.host === "local" &&
          typeof page.operation === "string" &&
          /^[a-z][a-zA-Z0-9_-]{0,63}$/.test(page.operation))) &&
      (page.default === undefined ||
        (typeof page.default === "boolean" &&
          !(page.default && page.role === "settings"))),
    "contributions.pages"
  )
  const pages = contributions?.pages ?? []
  for (const page of pages)
    uniqueList(page.deepLinkAliases, stableId, "deepLinkAliases")
  uniqueList(
    pages.flatMap((page) => page.deepLinkAliases ?? []),
    stableId,
    "deepLinkAliases"
  )
  check(
    pages.filter((page) => page.default).length <= 1,
    "插件只能声明一个默认页面。"
  )
  check(
    pages.filter((page) => page.role === "settings").length <= 1,
    "插件只能声明一个设置页面。"
  )
  uniqueList(
    contributions?.sessionTabs,
    (tab) =>
      record(tab) &&
      stableId(tab.id) &&
      text(tab.title) &&
      (tab.icon === undefined || text(tab.icon)),
    "contributions.sessionTabs"
  )
  uniqueList(contributions?.deliveries, stableId, "contributions.deliveries")
  for (const slot of ["piTools", "cli"])
    uniqueList(
      contributions?.[slot],
      (value) =>
        typeof value === "string" && /^[a-z][a-z0-9_-]{0,127}$/.test(value),
      `contributions.${slot}`
    )
  check(
    compatibility === undefined ||
      (record(compatibility) &&
        text(compatibility.webSdk) &&
        semver.validRange(compatibility.webSdk) &&
        (compatibility.backend === undefined ||
          (text(compatibility.backend) &&
            semver.validRange(compatibility.backend)))),
    "插件清单 compatibility 无效。"
  )
  if (moon.web) check(compatibility, "插件需要兼容的 Moon Web SDK。")
  if (moon.frontendOnly)
    check(compatibility?.backend, "独立前端必须声明所需后台版本范围。")
}

export function assertPluginPair(frontend, backend) {
  if (!frontend?.manifest.frontendOnly || frontend.manifest.schemaVersion !== 2)
    return
  const range = frontend.manifest.compatibility.backend
  if (
    backend?.manifest.schemaVersion !== 2 ||
    frontend.id !== backend.id ||
    !semver.satisfies(backend.manifest.version, range)
  )
    throw operationError(
      "plugin_backend_incompatible",
      `插件「${frontend.id}」需要后台版本 ${range}，当前为 ${backend?.manifest.version ?? "未安装"}。`,
      "settings"
    )
}

export function pluginContributionRecords(moon) {
  const {
    pages = [],
    sessionTabs = [],
    deliveries = [],
  } = moon.contributions ?? {}
  return [
    ...pages.map((page) => ({
      version: 1,
      remote: false,
      ...page,
      kind: "page",
    })),
    ...sessionTabs.map((tab) => ({
      version: 1,
      remote: false,
      ...tab,
      kind: "session-tab",
    })),
    ...deliveries.map((id) => ({
      id,
      title: id,
      version: 1,
      remote: false,
      ...moon.deliveryMetadata?.[id],
      kind: "delivery",
    })),
  ]
}

const s = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
})
const o = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const r = ($ref) => ({ $ref })
const a = (items) => ({ type: "array", items, maxItems: 128 })
const id = s("受信清单声明的稳定标识", {
  minLength: 1,
  maxLength: 128,
  pattern: "^[A-Za-z0-9_-]+$",
})
const json = s(
  "按所属插件原生操作schema验证的JSON对象；编码后最多16MiB，文件源字节限制独立",
  { maxLength: 16777216 }
)
export const pluginSchemas = {
  PublishedInstall: o({
    taskId: id,
    phase: s("任务状态", { enum: ["running", "done", "failed", "cancelled"] }),
    ids: a(id),
    plugin: s("当前插件"),
    stage: s("安装阶段"),
    received: { type: "integer", minimum: 0 },
    total: { type: "integer", minimum: 0 },
    error: s("任务错误"),
    results: a(o({ id, ok: { type: "boolean" }, message: s("应用结果") })),
  }),
  PluginDelivery: o(
    {
      originId: s("所属真实工具调用位置，跟随会话分支恢复"),
      pluginId: s("交付所属插件；卸载后仍保留身份"),
      source: s("交付插件名称"),
      summary: s("保存的可读交付摘要", { maxLength: 16000 }),
      kind: s(
        "声明中的稳定结果种类；按kind/version选择展示，不按工具或插件名称分支"
      ),
      version: {
        type: "integer",
        minimum: 1,
        description: "结果协议版本；不支持的版本仍呈现原始文本",
      },
      payload: s("插件显式提交的JSON展示数据，最多64KiB；不含宿主对象或函数", {
        maxLength: 65536,
      }),
    },
    ["kind", "version", "payload"]
  ),
  RuntimeProcessSummary: o(
    {
      id,
      pluginId: id,
      name: s("进程名称"),
      kind: s("类别", { enum: ["exec", "supervised"] }),
      pid: { type: "integer" },
      state: s("进程状态", {
        enum: ["starting", "running", "stopping", "stopped", "crashed"],
      }),
      managed: { type: "boolean" },
      onQuiesce: s("冻结策略", { enum: ["keep", "cancel", "stop"] }),
      startedAt: s("启动时间"),
      errorCategory: r("RuntimeErrorCategory"),
    },
    [
      "id",
      "pluginId",
      "name",
      "kind",
      "state",
      "managed",
      "onQuiesce",
      "startedAt",
      "errorCategory",
    ]
  ),
  RuntimeErrorCategory: s("故障分类", {
    enum: [
      "none",
      "port_in_use",
      "start_failed",
      "startup_timeout",
      "exited",
      "disconnected",
      "config_error",
      "unknown",
    ],
  }),
  RuntimeTaskSummary: o(
    {
      id,
      pluginId: id,
      kind: s("任务类型"),
      phase: s("状态", {
        enum: ["running", "cancelling", "done", "failed", "cancelled"],
      }),
      terminal: { type: "boolean" },
      safeSummary: s("安全摘要", { maxLength: 120 }),
      progress: { type: "number" },
      startedAt: s("开始时间"),
      finishedAt: s("完成时间"),
    },
    ["id", "pluginId", "kind", "phase", "terminal", "safeSummary", "startedAt"]
  ),
  WorkbenchRecovery: o(
    {
      transactionId: id,
      targetBuildId: id,
      phase: s("恢复进度", {
        enum: ["backing-up", "ready", "migrating", "validating", "restoring"],
      }),
      actualVersion: { type: "integer", minimum: 0 },
      canRestore: { type: "boolean" },
      readable: { type: "boolean" },
      reason: s("受控恢复说明"),
    },
    [
      "transactionId",
      "targetBuildId",
      "phase",
      "canRestore",
      "readable",
      "reason",
    ]
  ),
  WorkbenchRecoveryState: o({
    pending: { anyOf: [r("WorkbenchRecovery"), { type: "null" }] },
  }),
  WorkbenchDependency: o(
    {
      dataRoot: s("本地共享工作台使用的数据根目录"),
      installedBuildId: id,
      developmentId: id,
      developmentPort: { type: "integer", description: "开发服务监听端口" },
      developmentConnected: { type: "boolean" },
      managedRepository: s("当前由 Moon 托管的开发仓库"),
      running: { type: "boolean" },
      statusLabel: s("共享进程的当前状态"),
    },
    ["dataRoot", "developmentConnected", "running", "statusLabel"]
  ),
  RuntimeSharedServiceSummary: o(
    {
      name: s("服务名"),
      running: { type: "boolean" },
      external: { type: "boolean" },
      port: { type: "integer" },
      pid: { type: "integer" },
      startedAt: s("服务启动时间"),
      activeModules: a(s("使用模块")),
      errorCategory: r("RuntimeErrorCategory"),
      statusLabel: s("状态"),
      buildId: id,
      protocol: { type: "integer" },
      developmentId: id,
      recovery: r("WorkbenchRecovery"),
    },
    [
      "name",
      "running",
      "external",
      "activeModules",
      "errorCategory",
      "statusLabel",
    ]
  ),
  PluginRunPolicy: s("运行策略", { enum: ["demand", "background", "startup"] }),
  PluginWorkerSummary: o({
    pluginId: id,
    instance: s("后台实例"),
    policy: r("PluginRunPolicy"),
    busy: { type: "boolean" },
    tasks: { type: "integer" },
  }),
  PluginRuntimeSnapshot: o({
    workers: a(r("PluginWorkerSummary")),
    capturedAt: s("采集时间"),
    processes: { type: "array", items: r("RuntimeProcessSummary") },
    tasks: { type: "array", items: r("RuntimeTaskSummary") },
    sharedServices: a(r("RuntimeSharedServiceSummary")),
  }),
  PluginContribution: o(
    {
      id,
      kind: s("网页贡献类型", { enum: ["page", "session-tab", "delivery"] }),
      title: s("贡献名称"),
      version: { type: "integer", minimum: 1 },
      remote: { type: "boolean" },
      host: s("页面宿主", { enum: ["workbench", "app", "local"] }),
      role: s("页面角色", { enum: ["main", "settings"] }),
      operation: s("本地页面打开操作名"),
      path: s("共享工作台的本机路径"),
      default: { type: "boolean" },
      deepLinkAliases: a(id),
      icon: s("图标"),
    },
    ["id", "kind", "title", "version", "remote"]
  ),
  PluginDescriptor: o(
    {
      id,
      stableId: id,
      runPolicy: r("PluginRunPolicy"),
      name: s("名称"),
      description: s("用途"),
      version: s("代码版本"),
      schemaVersion: { type: "integer", enum: [2] },
      ui: o(
        {
          summary: s("简介"),
          icon: s("清单图标"),
          category: s("分类"),
          repository: s("仓库链接"),
        },
        ["summary"]
      ),
      capabilities: o(
        {
          backend: a(s("后台能力")),
          web: a(s("前端能力")),
          interPluginCall: a(id),
          provides: {
            type: "array",
            maxItems: 64,
            items: {
              anyOf: [
                s("声明提供的能力标识"),
                o(
                  {
                    capability: s("声明提供的能力标识"),
                    priority: {
                      type: "integer",
                      minimum: -1000,
                      maximum: 1000,
                    },
                    kinds: a(s("支持的资源类型")),
                    operations: {
                      type: "object",
                      additionalProperties: s("目标操作名"),
                    },
                  },
                  ["capability"]
                ),
              ],
            },
          },
          consumes: a(s("声明消费的能力标识")),
        },
        []
      ),
      compatibility: o(
        { webSdk: s("Web SDK 版本范围"), backend: s("后台版本范围") },
        ["webSdk"]
      ),
      dependencies: a(id),
      incompatibleReason: s("不兼容原因"),
      capabilityDenied: a(s("策略未授予的能力")),
      buildIssue: o(
        {
          code: s("构建诊断代码"),
          summary: s("摘要"),
          recovery: s("恢复方式"),
          details: s("详情"),
        },
        ["code", "summary", "recovery"]
      ),
      source: s("真实来源路径或包来源"),
      sourceKind: s("来源类型", {
        enum: ["local", "npm", "git"],
      }),
      installed: { type: "boolean" },
      enabled: { type: "boolean" },
      revision: { type: "integer", minimum: 0 },
      generation: { type: "integer", minimum: 0 },
      webGeneration: { type: "integer", minimum: 0 },
      workbenchModule: s("依赖共享工作台的模块"),
      workbenchService: { type: "boolean" },
      baseInstalled: { type: "boolean", description: "已安装非开发版本" },
      activeSource: s("实际生效来源", {
        enum: ["installed", "development", "none"],
      }),
      development: s("当前选择的本地开发目录"),
      repositoryMode: s("本次仓库开发会话中的加载状态", {
        enum: ["pending", "active"],
      }),
      savedDevelopment: s("可切回的本地开发目录"),
      removableBuild: { type: "boolean" },
      safeMode: { type: "boolean" },
      buildId: s("实际前端构建"),
      backendBuildId: s("实际后端构建"),
      installedBuildId: s("已安装来源构建"),
      canRollback: { type: "boolean" },
      rollbackReason: s("无法回退的原因"),
      previousBuildId: s("上一已安装构建"),
      candidateBuildId: s("等待应用的构建"),
      waitingBuild: s("等待安全切换的原因"),
      buildError: s("本地构建诊断"),
      restartRequired: { type: "boolean" },
      dataDirectory: s("实际数据目录"),
      state: s("应用激活状态", {
        enum: [
          "disabled",
          "loading",
          "active",
          "stopping",
          "failed",
          "incompatible",
        ],
      }),
      businessState: s("插件业务连接状态"),
      error: s("受控失败及恢复原因"),
      integrityChanged: { type: "boolean" },
      configuration: json,
      configurationSchema: json,
      contributions: a(r("PluginContribution")),
      tools: a(r("SessionTool")),
      webEntry: s("预构建单文件ES模块，相对插件包根目录"),
      webStyle: s("独立前端样式"),
      webPluginId: id,
      cliCommands: a(id),
      staticService: { type: "boolean" },
      hostFeatures: a(s("当前前端协商成功的宿主能力")),
      webApiVersion: { type: "integer", enum: [1] },
      effects: a(s("作者声明的文件、网络、浏览器或进程影响")),
      registrations: o({
        events: a(s("实际注册的Pi事件")),
        commands: a(s("实际注册的Pi命令")),
        providers: a(s("实际注册的模型提供方")),
      }),
    },
    [
      "id",
      "name",
      "description",
      "version",
      "source",
      "sourceKind",
      "baseInstalled",
      "activeSource",
      "installed",
      "enabled",
      "revision",
      "generation",
      "state",
      "hostFeatures",
      "businessState",
      "error",
      "configuration",
      "configurationSchema",
      "contributions",
      "tools",
    ]
  ),
  PluginResource: o({
    data: s("资源base64编码", { maxLength: 12000000 }),
    mime: s("资源MIME"),
  }),
  PluginDevelopmentPackage: o(
    {
      webDirectory: s("组合插件前端包目录"),
      id,
      name: s("包名称"),
      directory: s("包目录"),
      workbenchModule: s("依赖共享工作台的模块"),
    },
    ["id", "name", "directory"]
  ),
  PluginStaticLocation: o({ url: s("版本专属回环地址"), buildId: id }),
  PluginCliReceipt: o(
    {
      callId: id,
      pluginId: id,
      command: id,
      buildId: id,
      outcome: s("执行终态", {
        enum: ["running", "completed", "failed", "cancelled", "unknown"],
      }),
      code: { type: "integer" },
      stdout: s("标准输出"),
      stderr: s("错误输出"),
      durationMs: { type: "integer", minimum: 0 },
      message: s("异常或结果核对说明"),
    },
    ["callId", "pluginId", "command", "buildId", "outcome"]
  ),
  PluginPackageTask: o(
    {
      phase: s("包任务阶段", {
        enum: [
          "none",
          "running",
          "applying",
          "cancelling",
          "done",
          "failed",
          "cancelled",
        ],
      }),
      taskId: s("开发构建任务编号"),
      script: s("正在执行的构建脚本"),
      details: s("脱敏构建日志"),
      plugin: r("PluginDescriptor"),
      action: s("包管理动作", {
        enum: ["install", "update", "remove", "build"],
      }),
      error: s("受控失败原因"),
      failedAt: s("失败所在阶段", {
        enum: ["install", "resolve", "apply"],
      }),
    },
    ["phase"]
  ),
  PluginResponse: o({
    payload: json,
    generation: { type: "integer", minimum: 0 },
  }),
}
const common = {
  module: "插件宿主",
  errors:
    "未启用、加载失败、代次失效、schema不符、执行尚未空闲或释放失败；可选错误不阻断独立聊天。",
  condition: "认证客户端由宿主传输建立；管理仅本机可用，执行和审批空闲才生效。",
  effect:
    "原生Pi注册工具/命令/事件；可选应用入口注册操作，核心不解释业务载荷。",
}
const op = (
  method,
  args,
  request,
  response,
  title,
  example,
  recovery = "reload"
) => ({
  ...common,
  method,
  args,
  request,
  response,
  title,
  input: Object.keys(request.properties),
  result:
    response.$ref ||
    (response.items?.$ref ? `${response.items.$ref}[]` : "路径或 null"),
  example,
  transportRecovery: recovery,
})
export const pluginOperations = {
  pluginRunPolicy: op(
    "plugins.setRunPolicy",
    ["id", "generation", "policy", "$signal"],
    o({ id, generation: { type: "integer" }, policy: r("PluginRunPolicy") }),
    r("PluginDescriptor"),
    "设置本机插件后台运行策略",
    { id: "plugin-id", generation: 1, policy: "demand" },
    "reload"
  ),
  pluginStopRuntime: op(
    "plugins.stopRuntime",
    ["id", "instance", "confirmed"],
    o({ id, instance: s("当前运行实例"), confirmed: { type: "boolean" } }),
    r("PluginRuntimeSnapshot"),
    "停止指定运行实例，保留启用状态",
    { id: "plugin-id", instance: "instance", confirmed: false },
    "reload"
  ),
  pluginRuntimeSnapshot: op(
    "plugins.runtimeSnapshot",
    [],
    o({}),
    r("PluginRuntimeSnapshot"),
    "读取本机插件后台运行态",
    {}
  ),
  pluginResource: op(
    "plugins.resource",
    ["id", "path", "generation", "webGeneration", "$signal"],
    o(
      {
        id,
        path: s("插件包内相对资源路径", { maxLength: 4096 }),
        generation: { type: "integer", minimum: 0 },
        webGeneration: { type: "integer", minimum: 0 },
      },
      ["id", "path"]
    ),
    r("PluginResource"),
    "读取已启用插件的前端资源",
    { id: "plugin-id", path: "dist/moon.js", webGeneration: 1 }
  ),
  pluginList: op(
    "plugins.list",
    ["$signal"],
    o({}),
    o({
      plugins: a(r("PluginDescriptor")),
      builds: a(o({ id, task: r("PluginPackageTask") })),
      configCorrupted: { type: "boolean" },
    }),
    "读取插件及应用状态",
    {}
  ),
  pluginOpenWorkbenchPage: op(
    "plugins.openWorkbenchPage",
    ["pluginId", "pageId", "$signal", "generation", "webGeneration", "context"],
    o(
      {
        pluginId: id,
        pageId: id,
        generation: { type: "integer", minimum: 0 },
        webGeneration: { type: "integer", minimum: 0 },
        context: {
          type: "object",
          additionalProperties: true,
          description: "可选上下文载荷（如 workspaceId、intent、resourceRef）",
        },
      },
      ["pluginId", "pageId"]
    ),
    o({ url: s("工作台本机页面的一次性链接") }),
    "启动共享工作台并获取页面链接（支持可选上下文传递）",
    { pluginId: "plugin-id", pageId: "workbench" },
    "retry"
  ),
  pluginCapabilities: op(
    "plugins.listCapabilities",
    ["capability", "includeInactive"],
    o(
      {
        capability: s("按能力标识筛选，省略则返回全部"),
        includeInactive: { type: "boolean" },
      },
      []
    ),
    o(
      {
        defaults: { type: "object", additionalProperties: id },
        providers: { type: "array", items: { type: "object" } },
      },
      ["defaults", "providers"]
    ),
    "查询能力提供者目录及多提供者默认归属",
    { capability: "media.library" }
  ),
  pluginDispatchIntent: op(
    "plugins.dispatchIntent",
    ["intent", "$signal"],
    o(
      {
        intent: {
          type: "object",
          additionalProperties: true,
          description:
            "点对点意图请求（capability/action/targetPluginId/payload/context/openPage）",
        },
      },
      ["intent"]
    ),
    { type: "object", additionalProperties: true },
    "通过点对点 Intent Router 按需唤醒目标能力提供者",
    { intent: { capability: "media.library", action: "pick", payload: {} } },
    "none"
  ),
  pluginResolveResource: op(
    "plugins.resolveResource",
    ["ref", "options", "$signal"],
    o(
      {
        ref: {
          type: "object",
          additionalProperties: true,
          description: "稳定名片 ResourceRef",
        },
        options: o(
          {
            purpose: s("资源解析用途", {
              enum: ["preview", "read", "attach", "open"],
            }),
            maxEdge: { type: "integer", minimum: 16, maximum: 4096 },
          },
          ["purpose"]
        ),
      },
      ["ref", "options"]
    ),
    { type: "object", additionalProperties: true },
    "按 purpose 解析 ResourceRef 并返回明确状态",
    {
      ref: { version: 1, provider: "media-library", kind: "image", id: "demo" },
      options: { purpose: "read" },
    },
    "retry"
  ),
  pluginConfigure: op(
    "plugins.configure",
    [
      "id",
      "revision",
      "enabled",
      "configuration",
      "$signal",
      "generation",
      "webGeneration",
    ],
    o(
      {
        id,
        revision: { type: "integer", minimum: 0 },
        enabled: { type: "boolean" },
        configuration: json,
        generation: { type: "integer", minimum: 0 },
        webGeneration: { type: "integer", minimum: 0 },
      },
      ["id", "revision", "enabled", "configuration"]
    ),
    { anyOf: [r("PluginDescriptor"), r("PluginPackageTask")] },
    "启用开发插件返回构建任务，其余配置直接返回插件状态",
    { id: "plugin-id", revision: 0, enabled: false, configuration: "{}" },
    "check"
  ),
  pluginCall: op(
    "plugins.call",
    [
      "id",
      "operation",
      "payload",
      "sessionId",
      "generation",
      "webGeneration",
      "$signal",
    ],
    o(
      {
        id,
        operation: id,
        payload: json,
        sessionId: id,
        generation: { type: "integer", minimum: 0 },
        webGeneration: { type: "integer", minimum: 0 },
      },
      ["id", "operation", "payload"]
    ),
    r("PluginResponse"),
    "调用注册的插件操作",
    { id: "plugin-id", operation: "state", payload: "{}" },
    "none"
  ),
  pluginPublishedSources: op(
    "plugins.publishedSources",
    ["action", "source", "$signal"],
    o(
      {
        action: s("操作", { enum: ["list", "add", "remove"] }),
        source: s("官方 GitHub 仓库地址"),
      },
      ["action"]
    ),
    a(s("发布来源")),
    "管理插件发布仓库",
    { action: "list" },
    "check"
  ),
  pluginPublishedCatalog: op(
    "plugins.publishedCatalog",
    ["$signal"],
    o({}),
    o({
      tag: s("发布标签"),
      items: a(
        o(
          {
            id,
            name: s("插件名称"),
            description: s("插件简介"),
            version: s("候选版本"),
            category: s("发布清单分类"),
            icon: s("发布清单图标"),
            repository: s("发布清单仓库链接"),
            dependencies: a(id),
            installed: s("已装制品"),
            running: s("实际运行制品"),
            candidate: s("候选制品"),
            update: { type: "boolean" },
            compatible: { type: "boolean" },
            incompatibleReason: s("不兼容原因"),
            state: id,
          },
          [
            "id",
            "name",
            "description",
            "version",
            "dependencies",
            "installed",
            "running",
            "candidate",
            "update",
            "compatible",
            "incompatibleReason",
            "state",
          ]
        )
      ),
    }),
    "读取可选插件及更新",
    {}
  ),
  pluginPublishedInstall: op(
    "plugins.publishedInstall",
    ["tag", "selection"],
    o({ tag: s("目录版本"), selection: a(o({ id, state: id })) }),
    r("PublishedInstall"),
    "启动官方插件安装任务",
    { tag: "catalog-v1.0.0", selection: [] },
    "check"
  ),
  pluginPublishedInstallStatus: op(
    "plugins.publishedInstallStatus",
    [],
    o({}),
    { anyOf: [r("PublishedInstall"), { type: "null" }] },
    "读取最近的官方插件安装任务",
    {}
  ),
  pluginPublishedInstallCancel: op(
    "plugins.publishedInstallCancel",
    ["taskId"],
    o({ taskId: id }),
    { anyOf: [r("PublishedInstall"), { type: "null" }] },
    "取消正在准备的官方插件安装任务",
    { taskId: "task" },
    "check"
  ),
  pluginDevelopmentRepositories: op(
    "plugins.developmentRepositories",
    ["action", "directory", "$signal"],
    o(
      {
        action: s("仓库操作", { enum: ["list", "add", "remove"] }),
        directory: s("本机开发仓库绝对路径", { maxLength: 4096 }),
      },
      ["action"]
    ),
    a(s("已登记的本地仓库")),
    "管理本地开发仓库",
    { action: "list" },
    "check"
  ),
  pluginDevelopmentCatalog: op(
    "plugins.developmentCatalog",
    ["directory"],
    o({
      directory: s("本地开发包或多包仓库的绝对路径", {
        minLength: 1,
        maxLength: 4096,
      }),
    }),
    a({
      anyOf: [
        r("PluginDevelopmentPackage"),
        o({
          directory: s("不可用子包的相对目录"),
          error: s("子包读取失败原因"),
        }),
      ],
    }),
    "读取可用开发插件和被跳过的子包诊断",
    { directory: "H:/plugins" }
  ),
  pluginPickBuildDirectory: op(
    "plugins.pickBuildDirectory",
    ["$signal"],
    o({}),
    { anyOf: [s("用户选择的本机目录"), { type: "null" }] },
    "选择本机插件目录",
    {}
  ),
  pluginChangeBuild: op(
    "plugins.changeBuild",
    [
      "action",
      "id",
      "generation",
      "webGeneration",
      "directory",
      "dataDirectory",
      "$signal",
    ],
    o(
      {
        action: s(
          "关联开发目录、切换开发或安装版、解除关联、卸载安装版或管理构建",
          {
            enum: [
              "attach",
              "detach",
              "market",
              "develop",
              "prepare",
              "uninstall",
              "reload",
              "rebuild",
              "rollback",
              "cancel",
            ],
          }
        ),
        id,
        generation: { type: "integer", minimum: 0 },
        webGeneration: { type: "integer", minimum: 0 },
        directory: s("开发包绝对路径", { minLength: 1, maxLength: 4096 }),
        dataDirectory: s("可选的独立开发数据目录", {
          minLength: 1,
          maxLength: 4096,
        }),
      },
      ["action", "id", "generation", "webGeneration"]
    ),
    { anyOf: [r("PluginDescriptor"), r("PluginPackageTask")] },
    "关联、启用开发版、按需准备仓库插件、重载或重建返回任务，其余操作返回插件状态",
    {
      action: "attach",
      id: "board",
      directory: "H:/plugins/board",
      generation: 0,
      webGeneration: 0,
    },
    "check"
  ),
  pluginInstallBuild: op(
    "plugins.installBuild",
    ["directory", "$signal"],
    o({
      directory: s("完整的插件产物绝对目录", { minLength: 1, maxLength: 4096 }),
    }),
    r("PluginDescriptor"),
    "安装本机插件产物",
    { directory: "H:/releases/board" },
    "check"
  ),
  pluginRunCli: op(
    "plugins.runCli",
    [
      "id",
      "command",
      "args",
      "callId",
      "generation",
      "webGeneration",
      "$signal",
    ],
    o({
      id,
      command: id,
      args: {
        type: "array",
        items: s("单个 CLI 参数", { maxLength: 4096 }),
        maxItems: 64,
      },
      callId: id,
      generation: { type: "integer", minimum: 0 },
      webGeneration: { type: "integer", minimum: 0 },
    }),
    r("PluginCliReceipt"),
    "按调用代次执行本机插件 CLI",
    {
      id: "board",
      command: "preview",
      args: [],
      callId: "f5d46ea1-65fa-4ec1-9e30-4c25a5544d28",
      generation: 1,
      webGeneration: 1,
    },
    "none"
  ),
  pluginCliStatus: op(
    "plugins.cliStatus",
    ["callId"],
    o({ callId: id }),
    r("PluginCliReceipt"),
    "查询已受理 CLI 调用的回执",
    { callId: "f5d46ea1-65fa-4ec1-9e30-4c25a5544d28" }
  ),
  pluginOpenStatic: op(
    "plugins.openStatic",
    ["id", "generation", "webGeneration"],
    o({
      id,
      generation: { type: "integer", minimum: 0 },
      webGeneration: { type: "integer", minimum: 0 },
    }),
    r("PluginStaticLocation"),
    "按需提供本机插件的版本化静态站点",
    { id: "example-site", generation: 1, webGeneration: 1 }
  ),
  pluginWorkbenchRecovery: op(
    "plugins.workbenchRecovery",
    ["action", "transactionId"],
    o(
      {
        action: s("读取状态、恢复备份或重试候选", {
          enum: ["status", "restore", "resume"],
        }),
        transactionId: id,
      },
      ["action"]
    ),
    r("WorkbenchRecoveryState"),
    "处理共享工作台数据迁移状态",
    { action: "status" },
    "check"
  ),
  pluginWorkbenchService: op(
    "plugins.workbenchService",
    ["action", "port", "revision", "$signal"],
    o(
      {
        action: s("共享工作台服务操作", { enum: ["status", "reload", "save"] }),
        port: { type: "integer", minimum: 1024, maximum: 65535 },
        revision: { type: "integer", minimum: 0 },
      },
      ["action"]
    ),
    o(
      {
        running: { type: "boolean" },
        port: { type: "integer" },
        revision: { type: "integer" },
        issue: s("运行诊断"),
        logIssue: s("日志诊断"),
        url: s("工作台链接"),
        version: { type: "integer" },
      },
      []
    ),
    "管理共享工作台服务",
    { action: "status" },
    "check"
  ),
  pluginWorkbenchDependency: op(
    "plugins.workbenchDependency",
    [],
    o({}),
    r("WorkbenchDependency"),
    "读取共享工作台正式构建和本地开发连接",
    {},
    "reload"
  ),
  pluginWorkbenchDevelopment: op(
    "plugins.workbenchDevelopment",
    ["action", "address", "repository"],
    o(
      {
        action: s("启动仓库开发环境、连接外部工作台或断开并恢复原版本", {
          enum: ["start", "connect", "disconnect", "stopManaged"],
        }),
        repository: s("启动开发环境时指定已登记的本地仓库", {
          maxLength: 4096,
        }),
        address: s("本机工作台 HTTP 地址，连接时必填", { maxLength: 128 }),
      },
      ["action"]
    ),
    a(r("RuntimeSharedServiceSummary")),
    "管理本机仓库开发环境和外部工作台连接",
    { action: "disconnect" },
    "check"
  ),
  pluginImport: op(
    "plugins.add",
    ["source", "$signal"],
    o({
      source: s("本地绝对路径、npm:包名或Git来源", {
        minLength: 1,
        maxLength: 4096,
      }),
    }),
    r("PluginDescriptor"),
    "显式导入 Pi 插件来源",
    { source: "H:/extensions/example.mjs" },
    "check"
  ),
  pluginPackage: op(
    "plugins.packageAction",
    ["id", "action", "$signal"],
    o({
      id,
      action: s("显式包管理操作", { enum: ["install", "update", "remove"] }),
    }),
    r("PluginPackageTask"),
    "安装、更新或移除已导入Pi来源；安装与更新立即返回任务",
    { id: "plugin-id", action: "install" },
    "check"
  ),
  pluginPackageStatus: op(
    "plugins.packageStatus",
    ["id"],
    o({ id }),
    r("PluginPackageTask"),
    "读取插件包或开发构建任务的进度和结果",
    { id: "plugin-id" }
  ),
  pluginPackageCancel: op(
    "plugins.packageCancel",
    ["id", "$signal"],
    o({ id }),
    r("PluginPackageTask"),
    "取消运行中的开发构建，或请求包管理器结束后放弃结果",
    { id: "plugin-id" },
    "check"
  ),
  pluginRecover: op(
    "plugins.recover",
    ["$signal"],
    o({}),
    a(r("PluginDescriptor")),
    "插件配置损坏时备份原文件并重置",
    {},
    "check"
  ),
}
