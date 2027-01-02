// @ts-check
import { ModelService } from "./models.mjs"
import { BootService } from "./boot.mjs"
import { TelemetryService } from "./telemetry.mjs"
import * as switchControl from "./desktop-switches.mjs"
import { PluginHost } from "./plugin-host.mjs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { McpService } from "./mcp.mjs"
import { SessionService } from "./sessions.mjs"
import { MaterialService } from "./materials.mjs"
import { WorkspaceService } from "./workspaces.mjs"
import { pickNativeDirectory, pickNativeFiles } from "./native-directory.mjs"
import { ConversationStore } from "./conversation-store.mjs"
import { ConversationCatalogService } from "./conversation-catalog.mjs"
import { ConversationService } from "./conversations.mjs"
import { operations, validateRequest, dispatchOperation } from "./contract.mjs"
import { readWriteReceipt } from "./write-receipts.mjs"
import {
  assertRegistryCovers,
  operationDependencies,
  receiptRootFor,
} from "./service-registry.mjs"
import { settleResources } from "./close-resources.mjs"
import { requestContext, withRequestContext } from "./request-context.mjs"
import { ScheduleService } from "./schedules.mjs"
import { createCoreLogsService } from "./core-logs.mjs"
import { createMcpGatewayService } from "./mcp-gateway.mjs"
import { createRemoteAccessService } from "./remote-access/host.mjs"
import { createProjectRegistry } from "./project-registry.mjs"
import { createProjectOrchestrator } from "./project-orchestrator.mjs"

/** 服务装配根：业务服务不再创建其他领域；就绪失败只阻断真实依赖它的操作。 */
export class MoonServices {
  /** @param {string} directory @param {{dispatchRequest?: (operation: string, input: any, signal?: AbortSignal) => Promise<any>, diagnostics?: {append: (record: any) => any}, operationLog?: {query: (input: any) => Promise<any>, status: () => {queued: number, dropped: number, issue: string}}, notify?: (value: any) => void, onStartupStep?: (name: string, elapsed: number) => void}} [options] */
  constructor(directory, options = {}) {
    let stepStarted = performance.now()
    /** @param {string} name */
    const recordStep = (name) => {
      const now = performance.now()
      options.onStartupStep?.(name, now - stepStarted)
      stepStarted = now
    }
    // G05：启动检查——每个契约操作必须归属已注册服务根；未知根不再默认 models
    assertRegistryCovers(operations)
    const self = this
    this.closed = false
    this.directory = directory
    this.ready = new Map()
    recordStep("registry")
    this.models = new ModelService(directory)
    recordStep("models")
    this.mcp = new McpService(directory)
    recordStep("mcp")
    this.plugins = new PluginHost(directory, {
      switchControl,
      authorizeSession: this.authorizeSession.bind(this),
      // G01：装配只消费领域活动快照端口，不遍历会话/对话内部状态
      assertIdle: (tools) => {
        if (
          this.sessions.hasBusyWork(tools) ||
          this.conversations.hasPendingWork(tools)
        )
          throw new Error("当前执行或审批结束后才能更改插件。")
      },
      petProjectDirectory: (recent) =>
        this.conversations.petProjectDirectory(recent),
      agentActivitySummary: () => this.conversations.petActivitySummary(),
      onAgentRunFinished: (listener) =>
        this.conversations.onAgentRunFinished(listener),
      onAgentActivityChange: (listener) =>
        this.conversations.onAgentActivityChange(listener),
      dispatch: options.dispatchRequest ?? this.dispatch.bind(this),
      // T20-3：传输终态日志只读诊断端口（logs 插件消费），未装配时为 undefined
      operationLog: options.operationLog,
      diagnostics: options.diagnostics,
      // 后端主动通知链：包任务终态等经传输层转达桌面端（未装配时安全省略）
      notify: options.notify,
      onPluginChange: () => this.remoteAccess?.notifyPluginChange(),
      // G02：插件只获得显式窄端口，不获取服务根；directory 用 getter 惰性解析
      // （materials 在本构造器后段才创建）。
      dataRoot: () => this.directory,
      materials: {
        get directory() {
          return self.materials.directory
        },
        selection: (context, input, signal) =>
          self.materials.selection(context, input, signal),
        upload: (
          sessionId,
          cwd,
          name,
          mimeType,
          data,
          signal,
          uploadIdentity
        ) =>
          self.materials.upload(
            sessionId,
            cwd,
            name,
            mimeType,
            data,
            signal,
            uploadIdentity
          ),
        prepare: (sessionId, cwd, paths, signal, uploadIdentity) =>
          self.materials.prepare(sessionId, cwd, paths, signal, uploadIdentity),
        uploadAdoption: (identity, materialId) =>
          Reflect.apply(self.materials.uploadAdoption, self.materials, [
            identity,
            materialId,
          ]),
      },
      sessions: {
        identity: (value) => self.sessions.identity(value),
        cwd: (value) => self.sessions.cwd(value),
      },
      projectMcp: {
        personal: async () => ({
          path: this.mcp.file,
          names: Object.keys((await this.mcp.document()).mcpServers),
        }),
        servers: async () =>
          (await this.mcp.list()).map(({ configuration: c, revision }) => ({
            revision,
            configuration: {
              name: c.name,
              transport: c.transport,
              description: c.description,
              enabled: c.enabled,
              command: c.command,
              url: c.url?.split(/[?#]/)[0],
            },
          })),
        projectServer: async (name) => {
          const selected = (await this.mcp.list()).find(
            ({ configuration }) => configuration.name === name
          )
          if (!selected) return null
          const { configuration, revision } = selected
          return { configuration, revision }
        },
        cleanupEvidence: (cwd, name) => this.mcp.cleanupEvidence(cwd, name),
        removeVerified: (cwd, name, proof, token, signal) =>
          this.mcp.removeVerified(cwd, name, proof, token, signal),
        definitions: () => this.mcp.listDefinitions(),
        saveDefinition: (input, signal) =>
          this.mcp.saveDefinition(input, signal),
        trust: (path, decision) => this.mcp.projectTrust(path, decision),
        verify: (path, name, signal) =>
          this.mcp.verifyProject(path, name, signal),
      },
      workspaces: {
        list: (signal) => self.workspaces.list(signal),
      },
      dialog: {
        pickDirectory: pickNativeDirectory,
        pickFiles: pickNativeFiles,
      },
    })
    recordStep("plugins")
    this.coreLogs = createCoreLogsService({
      logs: this.plugins.logs,
      operationLog: options.operationLog,
    })
    this.mcpGateway = createMcpGatewayService(directory, {
      sharedTools: {
        list: () => this.plugins.sharedToolGateway.catalog(),
        pruneSessions: (...args) =>
          this.plugins.sharedToolGateway.pruneSessions(...args),
        call: (...args) => this.plugins.sharedToolGateway.call(...args),
        subscribe: (listener) =>
          this.plugins.sharedToolGateway.subscribe(listener),
      },
      logs: this.plugins.logs,
    })
    this.sessions = new SessionService(
      directory,
      {
        runtime: this.models.runtime.bind(this.models),
        mcp: this.mcp,
        plugins: this.plugins,
      },
      options.diagnostics
    )
    recordStep("sessions")
    this.materials = new MaterialService(
      directory,
      this.sessions,
      (sessionId) => this.conversations.commands.catalog(sessionId),
      (pending, materialId) =>
        this.conversations.uploadAdoption(pending, materialId)
    )
    recordStep("materials")
    this.workspaces = new WorkspaceService(directory)
    recordStep("workspaces")
    this.remoteAccess = createRemoteAccessService(directory, {
      cancelPluginCallOnDisconnect: (input) =>
        this.plugins.cancelRemoteCallOnDisconnect(input),
      dispatch: (operation, input, signal) =>
        (options.dispatchRequest ?? this.dispatch.bind(this))(
          operation,
          input,
          signal
        ),
      materials: {
        directory: this.materials.directory,
        prepare: this.materials.prepare.bind(this.materials),
        upload: this.materials.upload.bind(this.materials),
        uploadAdoption: this.materials.uploadAdoption.bind(this.materials),
      },
      sessions: {
        identity: (value) => self.sessions.identity(value),
        cwd: (value) => self.sessions.cwd(value),
      },
      workspaces: {
        list: (signal) => self.workspaces.list(signal),
        pickDirectory: (signal) => pickNativeDirectory(signal),
      },
      diagnostics: options.diagnostics,
      logs: this.plugins.logs,
      notify: options.notify,
      mcpGatewayStatus: async () => {
        const st = await this.mcpGateway.status()
        return { url: st.url, running: st.running, enabled: st.enabled }
      },
    })
    this.conversationStore = new ConversationStore(directory)
    recordStep("conversationStore")
    this.conversations = new ConversationService(
      directory,
      {
        store: this.models.store,
        present: this.models.present.bind(this.models),
        runtime: this.models.runtime.bind(this.models),
        mcp: this.mcp,
        plugins: this.plugins,
        materials: this.materials,
      },
      this.sessions,
      this.conversationStore,
      this.workspaces,
      () =>
        this.initializeOnce("conversations", () =>
          this.conversationStore.initialize({ recoverInterrupted: true })
        )
    )
    this.conversationCatalog = new ConversationCatalogService(
      this.conversationStore,
      () => this.conversations.permissions.pendingBySession()
    )
    recordStep("conversations")
    this.schedules = new ScheduleService(directory, {
      plugins: this.plugins,
      stopAgent: (sessionId, runId) =>
        this.conversations.stop(sessionId, runId),
      answer: async (id, runId) => {
        const record = await this.conversationStore.get(id)
        const entries = (
          await this.conversations.fileManager(record)
        ).getEntries()
        const end = entries.findLastIndex(
          (e) =>
            e.type === "custom" &&
            e.customType === "moon-run-result" &&
            e.data?.runId === runId
        )
        if (end < 0) throw new Error("未找到会话结果")
        const start = entries
          .slice(0, end)
          .findLastIndex(
            (e) =>
              e.type === "custom" &&
              e.customType === "moon-request" &&
              e.data?.runId === runId
          )
        if (start < 0) throw new Error("未找到本轮会话输入。")
        const turn = entries.slice(start + 1, end)
        if (
          turn.some(
            (e) =>
              e.type === "custom" &&
              ["moon-request", "moon-run-result"].includes(e.customType)
          )
        )
          throw new Error("本轮会话边界不明确。")
        const answer = turn.findLast(
          (e) => e.type === "message" && e.message.role === "assistant"
        )
        return (
          answer?.message.content
            .filter((item) => item.type === "text")
            .map((item) => item.text)
            .join("\n") ?? ""
        )
      },
      validate: (definition, signal, seals) =>
        this.projectOrchestrator.validateScheduledAgent(
          definition,
          signal,
          seals
        ),
      pending: (sessionId) =>
        this.conversations.permissions.pendingFor(sessionId).length > 0,
      recover: async (run) => {
        await this.initializeOnce("conversations", () =>
          this.conversationStore.initialize({ recoverInterrupted: true })
        )
        return this.conversations.scheduledOutcome(run)
      },
      execute: (run, signal, progress) =>
        this.projectOrchestrator.executeScheduledAgent(run, signal, progress),
    })
    recordStep("schedules")
    this.projects = createProjectRegistry(directory, {
      list: (signal) => this.workspaces.list(signal),
    })
    this.projectOrchestrator = createProjectOrchestrator({
      directory,
      projects: this.projects,
      workspaces: this.workspaces,
      conversations: this.conversations,
      conversationStore: this.conversationStore,
      models: this.models,
      materials: this.materials,
      schedules: this.schedules,
      mcp: this.mcp,
      ensureConversationsReady: () =>
        this.initializeOnce("conversations", () =>
          this.conversationStore.initialize({ recoverInterrupted: true })
        ),
    })
    this.plugins.setProjectOrchestrator(this.projectOrchestrator)
    recordStep("projectOrchestrator")
    this.jobs = this.models.jobs
    this.boot = new BootService(directory, this.storageReaders())
    this.telemetry = new TelemetryService({ diagnostics: options.diagnostics })
    recordStep("bootAndTelemetry")
  }
  storageReaders() {
    return {
      models: () => this.models.store.read(),
      conversations: () => this.conversationStore.document(),
      sessions: () => this.sessions.document(),
      mcp: () => this.mcp.document(),
      workspaces: () => this.workspaces.read(),
      schedules: () => this.schedules.store.read(),
      queueDocument: (id) => this.conversations.queue.document(id),
    }
  }
  async authorizeSession(sessionId, context) {
    if (this.closed || this.conversations.maintenanceFrozen)
      throw new Error("Moon 正在维护或关闭。")
    this.sessions.identity(sessionId)
    const configuration = (await this.sessions.document()).sessions[sessionId]
    const record = await this.conversationStore.get(sessionId)
    const cwd = record?.cwd || configuration?.cwd
    if (!cwd) throw new Error("会话配置不存在，不能访问工作文件。")
    const data = JSON.parse(
      await readFile(join(this.directory, "moon-data.json"), "utf8")
    )
    if (context.source === "remote") {
      if (context.profileId !== data.dataSetId)
        throw new Error("forbidden：远程连接不属于当前Moon数据。")
      // The authenticated Noise transport admits all normal sessions in this
      // data set, including old sessions. Registration is not an allowlist.
    }
    return {
      profileId: data.dataSetId,
      sessionId,
      cwd,
      workspaceId: record?.workspaceId || "",
    }
  }
  async initializeOnce(key, initialize) {
    let pending = this.ready.get(key)
    if (!pending) {
      pending = initialize().catch((error) => {
        this.ready.delete(key)
        throw error
      })
      this.ready.set(key, pending)
    }
    await pending
    if (this.closed) throw new Error("Moon 正在退出。")
  }
  sharedToolsPending = false

  // 桌面 Ready 和浏览器 bootStatus 共用启动路径。工具目录可在监听后更新，
  // 插件加载和 MCP 监听互不等待，也不阻塞主界面或调度器。
  startSharedTools() {
    if (this.closed) return
    this.sharedToolsPending = this.maintenanceParticipants.size > 0
    if (this.sharedToolsPending) return
    void this.plugins.initialize().catch(() => {})
    void this.mcpGateway.initialize().catch(() => {
      if (this.closed || this.maintenanceParticipants.size) return
      return this.plugins.logs.append({
        source: "mcp",
        plugin: "mcp-service",
        status: "error",
        error: "MCP 共享服务初始化失败，请在对外 MCP 共享设置中查看详情。",
      })
    })
  }
  async dispatch(operation, input, signal) {
    if (this.closed) throw new Error("Moon 正在退出。")
    const definition = validateRequest(operation, input)
    // Optional applications start independently of a model or session. Their
    // errors remain in plugin descriptors and cannot block boot/ordinary Chat.
    if (operation === "bootStatus") {
      this.startSharedTools()
      void this.remoteAccess.initialize().catch(() => {})
    }
    // 工作区和材料/回执的独立读取不应因模型配置损坏而失去恢复入口。
    const initializers = {
      models: () => this.models.initialize(),
      conversations: () =>
        this.conversationStore.initialize({ recoverInterrupted: true }),
    }
    for (const dependency of operationDependencies(definition.method))
      await this.initializeOnce(dependency, initializers[dependency])
    signal?.throwIfAborted()
    // AC12：owner 与方法解析契约统一——dispatchOperation 以装配根为起点按
    // method 路径逐级解析（models.list → this.models.list）。此前对 models 根
    // 先窄化 this.models 再按全路径解析，this.models.models 为 undefined 必崩；
    // 其余根行为不变；未知根仍由 serviceRoot 显式拒绝（G05，不默认转 models）。
    if (
      ![
        "conversationSend",
        "conversationQueueEdit",
        "conversationQueueDeliver",
      ].includes(operation)
    )
      return dispatchOperation(this, operation, input, signal)
    const context = await this.plugins.captureRequestContext(
      requestContext(),
      input.sessionId
    )
    signal?.throwIfAborted()
    return withRequestContext(context, () =>
      dispatchOperation(this, operation, input, signal)
    )
  }
  /** G05：writeReceiptRead 的显式归属端口（旧隐式根回退路径无法到达本方法）。 */
  writeReceipts = {
    read: (operation, requestId, signal) =>
      this.writeReceipt(operation, requestId, signal),
  }
  writeReceipt(operation, requestId, signal) {
    const root = receiptRootFor(operation, operations)
    const store = root === "mcp" ? this.mcp.receiptStore() : this.models.store
    return readWriteReceipt(store, operation, requestId, signal)
  }
  maintenanceParticipants = new Map()
  ingressTransition = Promise.resolve()

  changeIngress(action) {
    const change = this.ingressTransition.then(action)
    this.ingressTransition = change.catch(() => {})
    return change
  }

  freezeIngress() {
    return this.changeIngress(() => this.freezeParticipants())
  }

  async freezeParticipants() {
    for (const service of [this.remoteAccess, this.mcpGateway, this.plugins]) {
      if (this.maintenanceParticipants.get(service) === "frozen") continue
      this.maintenanceParticipants.set(service, "freezing")
      if ("freeze" in service) await service.freeze()
      else await service.quiesce()
      this.maintenanceParticipants.set(service, "frozen")
    }
  }

  resumeIngress() {
    return this.changeIngress(async () => {
      for (const service of [
        ...this.maintenanceParticipants.keys(),
      ].reverse()) {
        this.maintenanceParticipants.set(service, "resuming")
        await service.resume()
        this.maintenanceParticipants.delete(service)
      }
      if (this.sharedToolsPending) this.startSharedTools()
    })
  }

  async close({ strict = false } = {}) {
    this.closed = true
    this.schedules.setFrozen(true)
    this.schedules.stopPreparations()
    this.projectOrchestrator.beginClose()
    this.workspaces.close()
    // 先结束执行/会话持有者，再释放共享资源；关闭期间不再创建新依赖。
    const failures = []
    for (const resource of [
      this.conversations,
      this.projectOrchestrator,
      this.schedules,
      this.sessions,
      this.models,
      this.mcp,
      this.mcpGateway,
      this.remoteAccess,
      this.plugins,
    ]) {
      try {
        await resource.close({ strict })
      } catch (error) {
        failures.push(error)
      }
    }
    try {
      await settleResources([...this.ready.values()], strict)
    } catch (error) {
      failures.push(error)
    }
    if (strict && failures.length)
      throw new AggregateError(
        failures,
        "维护资源关闭未确认，请重启 Moon 恢复。"
      )
  }
}
