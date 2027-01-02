type PublicCapabilityProvider = Omit<
  import("../packages/plugin-sdk/capabilities.mjs").CapabilityProviderDescriptor,
  "executable"
>

/** Optional application activation result, independent of Pi chat tool factories. */
export type SharedToolResult = {
  /** Host accepts at most 16 MiB of encoded JSON; image data must be base64. */
  content: (
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  )[]
  /** A JSON object: finite numbers, no functions/cycles, at most 32 levels. */
  structuredContent?: Record<string, unknown>
  isError?: boolean
}
export type SharedTool = {
  /** Local stable name. Host exports <plugin-id>__<name>. */
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Eligible for user authorization by default. Set false for private tools. */
  shareable?: boolean
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  execute(
    input: Record<string, unknown>,
    context: { callId: string; source: "mcp" },
    signal: AbortSignal
  ): Promise<SharedToolResult>
  /** Explicitly safe text only; default records field names/types/lengths. */
  summarize?(values: {
    phase: "input" | "result"
    input?: unknown
    result?: SharedToolResult
  }): string
}
export type TaskActionMeta = {
  title: string
  major: number
  effect: "read" | "launch" | "execute" | "write"
  unattended: boolean
  resource?: "browser" | "desktop" | "process" | "agent"
  pinnedFile?: string
  preflight?: boolean | "environment"
}
export type PluginOperation = {
  action?: TaskActionMeta
  preflight?(
    input: Record<string, unknown>,
    context: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<{ fingerprint: string; summary?: string }>
  actionOnly?: boolean
  input: Record<string, unknown>
  output: Record<string, unknown>
  scope?: "session" | "global"
  remote?: boolean
  execute(
    input: Record<string, unknown>,
    context: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<unknown> | unknown
}
export type PluginApplication = {
  operations?: Record<string, PluginOperation>
  status?(): string
  sharedTools?: SharedTool[]
  observe?: import("../packages/plugin-sdk/observe.mjs").ObserveProviderHandler
  close(): Promise<void> | void
  quiesce?(): Promise<void> | void
  resume?(): Promise<void> | void
}

export interface ExecSpec {
  binary: string
  args?: string[]
  cwd?: string
  env?: Record<string, string | undefined>
  stdinText?: string
  /** 文本或原始二进制输出（支持 adb screencap PNG、file-workbench 严格 UTF-8 解码） */
  encoding?: "utf8" | "buffer" // 默认 "utf8"
  /** 是否尝试走受管进程树回收（Windows --moon-managed-child），默认 false */
  managed?: boolean
  /** 为 true 时，若当前环境无受管启动器则直接抛错拒绝启动（如 opencli） */
  requireManaged?: boolean
  filePin?: { path: string; sha256: string }
  /** 冻结时的行为：独立调用默认 "cancel"；由 onQuiesce="keep" 的任务派生时可设为 "keep" */
  onQuiesce?: "cancel" | "keep"
  timeoutMs?: number // 默认 30_000
  graceMs?: number // 取消/超时后宽限期，默认 2_000
  maxStdoutBytes?: number // 默认 16 MiB
  maxStderrBytes?: number // 默认 32 KiB
  outputMode?: "complete" | "tail" // complete 超限中止并报错；tail 保留尾部（仅 utf8）
  signal?: AbortSignal // 自动与 host.scope.signal 合并
  label?: string // 中文可读名称（用于报错与诊断）
}

/** exec 拒绝时可携带 processState。not_started 表示未启动，stopped 仅表示进程已结束。 */
export interface ExecResult<TOut extends string | Buffer = string> {
  code: number
  stdout: TOut
  stderr: string
  durationMs: number
}

export interface SuperviseSpec {
  name: string // 插件内唯一名称，如 "overlay"、"hotkey"、"daemon"
  binary: string
  args?: string[]
  cwd?: string
  env?: Record<string, string | undefined>
  stdinMode?: "null" | "pipe" // 默认 "null"
  managed?: boolean // 默认 true（Windows 可用时自动启用）
  /** 为 true 时强制使用受管启动器；若当前环境无受管启动器则直接抛错拒绝启动（绝不降级裸跑） */
  requireManaged?: boolean // 默认 false
  /** 插件自定义业务就绪判据（如等待 READY、将 HOTKEY_BUSY 解释为快捷键冲突） */
  ready?: (proc: SupervisedProcess, signal: AbortSignal) => Promise<void> | void
  startupTimeoutMs?: number // 默认 15_000
  /** 插件自定义优雅退出动作（如 () => proc.stdin?.end()） */
  gracefulStop?: (proc: SupervisedProcess) => Promise<void> | void
  graceMs?: number // 宽限期，默认 2_000
  onQuiesce: "keep" | "stop" // 必须显式声明
  /** 按需 worker 的子进程默认阻塞更新；可在插件关闭时安全停止的服务可声明 stop。 */
  onUpdate?: "wait" | "stop"
  onResume?: "none" | "restart" // 仅 onQuiesce="stop" 时生效，默认 "none"
  maxStderrBytes?: number // 默认 4 KiB 尾部缓冲
}

export interface SupervisedProcess {
  readonly id: string
  readonly name: string
  readonly pid: number | undefined
  readonly state: "starting" | "running" | "stopping" | "stopped" | "crashed"
  readonly stdin: import("node:stream").Writable | null
  readonly stdout: import("node:stream").Readable
  readonly stderr: import("node:stream").Readable
  readonly done: Promise<{ code: number | null; signal: string | null }>
  readonly stderrTail: string
  onLine(listener: (line: string) => void): () => void
  write(text: string): Promise<void>
  stop(): Promise<void>
  restart(): Promise<void>
}

export type ScopePhase =
  | "active"
  | "freezing"
  | "frozen"
  | "resuming"
  | "closing"
  | "closed"

export interface PluginScope {
  readonly phase: ScopePhase
  readonly signal: AbortSignal
  isFrozen(): boolean // phase === "freezing" || phase === "frozen" || phase === "resuming"
  isClosed(): boolean // phase === "closing" || phase === "closed"
  guard(actionLabel?: string): void // 仅 phase === "active" 时放行
  onQuiesce(fn: () => Promise<void> | void): () => void
  onResume(fn: () => Promise<void> | void): () => void
  onDispose(fn: () => Promise<void> | void): () => void
  setInterval(fn: () => void, ms: number): () => void
  setTimeout(fn: () => void, ms: number): () => void
}

export type TaskPhase =
  | "running"
  | "cancelling"
  | "done"
  | "failed"
  | "cancelled"

export interface TaskSnapshot<
  TMeta = Record<string, unknown>,
  TResult = unknown,
> {
  id: string
  pluginId: string
  key: string
  kind: string
  phase: TaskPhase
  terminal: boolean
  message: string
  /** 仅限明确无敏感数据的简短状态摘要（如 "克隆仓库"、"检查上游"），供全局诊断展示 */
  safeSummary: string
  progress?: number
  meta: TMeta
  result?: TResult
  error?: string
  startedAt: string
  finishedAt?: string
}

export interface TaskHandle<
  TMeta = Record<string, unknown>,
  TResult = unknown,
> {
  readonly id: string
  readonly key: string
  readonly snapshot: TaskSnapshot<TMeta, TResult>
  /** 无论成功、失败还是取消均在任务终结时 resolve 最终快照，绝不产生未捕获 rejection */
  readonly done: Promise<TaskSnapshot<TMeta, TResult>>
  cancel(): boolean
}

export interface PluginTasks {
  run<TResult = unknown, TMeta = Record<string, unknown>>(spec: {
    key: string
    kind: string
    initialMessage: string
    safeSummary: string
    meta?: TMeta
    onQuiesce?: "cancel" | "keep" // 默认 "cancel"
    execute: (ctx: {
      signal: AbortSignal
      /** 派生与本任务同 onQuiesce 策略的短命子进程执行器，防止 keep 任务与 exec 冲突 */
      exec: (execSpec: Omit<ExecSpec, "onQuiesce">) => Promise<ExecResult<any>>
      report: (patch: {
        message?: string
        safeSummary?: string
        progress?: number
        meta?: Partial<TMeta>
      }) => void
    }) => Promise<TResult>
  }): TaskHandle<TMeta, TResult>

  cancel(idOrKey: string): boolean
  get(idOrKey: string): TaskHandle | undefined
  list(filter?: { kind?: string; activeOnly?: boolean }): TaskSnapshot[]
}

export interface PluginStorage {
  readJson<T>(relativeFile: string, fallback: T, label?: string): Promise<T>
  writeJson(
    relativeFile: string,
    value: unknown,
    options?: { signal?: AbortSignal }
  ): Promise<void>
}

export interface PluginSecrets {
  /** 读取整个凭据组（缺失返回 null） */
  getGroup<T extends Record<string, string>>(groupId: string): Promise<T | null>
  /** 整组原子写入（加文件锁 + replaceJson 原子替换，绝不出现半写状态） */
  setGroup<T extends Record<string, string>>(
    groupId: string,
    value: T,
    options?: { signal?: AbortSignal }
  ): Promise<void>
  /** 整组原子清除 */
  deleteGroup(groupId: string, legacyFile?: string): Promise<void>
  /** 纯函数脱敏展示（如 "abcd…wxyz"），绝不返回明文 */
  mask(raw: string): string
  /**
   * 幂等、可重试的旧文件整组迁移：
   * 1. 若 groupId 已存在，直接返回 { migrated: false } 并补清理残留旧文件（若有）；
   * 2. 若旧文件不存在，返回 { migrated: false }；
   * 3. 读取旧 JSON -> 调用 transform(legacy) 产出完整绑定组（返回 null 表示跳过）-> 原子写入 .secrets.json 并校验；
   * 4. 仅在步骤 3 落盘确认成功后，才删除旧文件；任一步骤中断均可安全重试。
   */
  migrateGroupOnce<TLegacy, TGroup extends Record<string, string>>(spec: {
    groupId: string
    legacyFile: string
    label: string
    transform: (legacy: TLegacy) => TGroup | null | Promise<TGroup | null>
  }): Promise<{ migrated: boolean; group: TGroup | null }>
}

export type RuntimeErrorCategory =
  | "none"
  | "port_in_use"
  | "start_failed"
  | "startup_timeout"
  | "exited"
  | "disconnected"
  | "config_error"
  | "unknown"

export interface RuntimeProcessSummary {
  id: string
  pluginId: string
  name: string
  kind: "exec" | "supervised"
  pid?: number
  state: "starting" | "running" | "stopping" | "stopped" | "crashed"
  managed: boolean
  onQuiesce: "keep" | "stop" | "cancel"
  startedAt: string
  errorCategory: RuntimeErrorCategory // 固定枚举类别，绝不透传原始 stderr
}

export interface RuntimeTaskSummary {
  id: string
  pluginId: string
  kind: string
  phase: "running" | "cancelling" | "done" | "failed" | "cancelled"
  terminal: boolean
  safeSummary: string // 仅作者声明的无敏感信息摘要（<=120字）
  progress?: number
  startedAt: string
  finishedAt?: string
}

export interface RuntimeSharedServiceSummary {
  name: string
  running: boolean
  external: boolean
  port?: number
  pid?: number
  activeModules: string[]
  errorCategory: RuntimeErrorCategory // 固定枚举，原始 stderr 仅留内部日志，不进入全局诊断快照
  statusLabel: string // 由 errorCategory 映射的固定安全中文文案
}

export interface PluginRuntimeSnapshot {
  capturedAt: string
  processes: RuntimeProcessSummary[]
  tasks: RuntimeTaskSummary[]
  sharedServices: RuntimeSharedServiceSummary[]
}

export interface PluginProcesses {
  exec(spec: ExecSpec & { encoding: "buffer" }): Promise<ExecResult<Buffer>>
  exec(spec: ExecSpec & { encoding?: "utf8" }): Promise<ExecResult<string>>
  exec(spec: ExecSpec): Promise<ExecResult<string | Buffer>>
  supervise(spec: SuperviseSpec): Promise<SupervisedProcess>
}

export interface PluginWorkbench {
  isRunning(): Promise<boolean>
  baseUrl(): string
  requestHeaders(): Record<string, string>
  resolvedBaseUrl(): Promise<string>
  baseOperations: { status: PluginOperation }
  statusText(): string
  quiesce(): Promise<void>
  resume(): Promise<void>
  close(): Promise<void>
}

export interface PluginHostContext<TConfig = Record<string, unknown>> {
  features: readonly string[]
  directory: string
  configuration: TConfig
  generation: number
  emit(event: string, payload: unknown): void
  scope: PluginScope
  tasks: PluginTasks
  /** 独立后台上报当前活动任务数，空闲时上报 0。 */
  reportActivity?(count: number): void
  keepAlive(): () => void
  processes?: PluginProcesses
  storage?: PluginStorage
  secrets?: PluginSecrets
  dispatch?(
    operation: "pluginCall",
    input: {
      id: string
      operation: string
      payload: string
      sessionId?: string
    },
    signal?: AbortSignal
  ): Promise<{ payload: string; generation: number }>
  materials?: Pick<
    import("./materials.mjs").MaterialService,
    "selection" | "prepare"
  >
  projects?: Partial<
    Pick<
      ReturnType<typeof import("./project-registry.mjs").createProjectRegistry>,
      "list" | "register" | "unregister" | "relocate" | "updateMetadata"
    >
  >
  capabilities?: {
    providers(
      capability?: string,
      options?: { includeInactive?: boolean }
    ): PublicCapabilityProvider[]
    defaultProvider(
      capability: string,
      options?: { includeInactive?: boolean }
    ): PublicCapabilityProvider | null
  }
  intents?: {
    dispatch(
      intent: {
        capability?: string
        action?: string
        targetPluginId?: string
        payload?: Record<string, unknown>
        context?: Record<string, unknown>
        openPage?: { pageId?: string; context?: Record<string, unknown> }
      },
      signal?: AbortSignal
    ): Promise<{
      ok: boolean
      status: string
      capability: string
      provider: string | null
      operation?: string
      data?: unknown
      message?: string
    }>
  }
  resources?: {
    resolve(
      ref: import("../packages/plugin-sdk/resource-ref.mjs").ResourceRef,
      options: import("../packages/plugin-sdk/resource-ref.mjs").ResourceResolveOptions,
      signal?: AbortSignal
    ): Promise<
      import("../packages/plugin-sdk/resource-ref.mjs").ResourceResolveResult
    >
    resolveMany(
      refs: import("../packages/plugin-sdk/resource-ref.mjs").ResourceRef[],
      options: import("../packages/plugin-sdk/resource-ref.mjs").ResourceResolveOptions,
      signal?: AbortSignal
    ): Promise<
      import("../packages/plugin-sdk/resource-ref.mjs").ResourceResolveResult[]
    >
  }
  /** 受控点对点观察原语：只在存在活跃消费者时建连，消费者取消/关闭后立即释放。 */
  observe?(
    topic: string,
    params: Record<string, unknown>,
    options: import("../packages/plugin-sdk/observe.mjs").ObserveOptions
  ): Promise<import("../packages/plugin-sdk/observe.mjs").ObserveSubscription>
  dialog?: {
    pickDirectory(signal?: AbortSignal): Promise<string | null>
    pickFiles(signal?: AbortSignal): Promise<string[] | null>
  }
  mcp?: {
    personal(): Promise<{ path: string; names: string[] }>
    cleanupEvidence(cwd: string, name: string): Promise<unknown>
    removeVerified(
      cwd: string,
      name: string,
      proof: unknown,
      token: string,
      signal?: AbortSignal
    ): Promise<unknown>
    servers(): Promise<unknown>
    projectServer(name: string): Promise<unknown>
    definitions(): Promise<unknown>
    saveDefinition(input: unknown, signal?: AbortSignal): Promise<unknown>
    trust(path: string, decision: unknown): Promise<unknown>
    verify(path: string, name: string, signal?: AbortSignal): Promise<unknown>
  }
  workbench?(
    operations: Partial<Record<"status", Omit<PluginOperation, "execute">>>
  ): PluginWorkbench
  diagnostics?: { append(event: Record<string, unknown>): Promise<unknown> }
  onHotkey?(listener: (operation: string) => void): () => void
  onClipboardText?(listener: (text: string) => void): () => void
  onDesktopInput?(
    handler: (input: {
      id: number
      revision?: string
      text: string
      sourceKind?: "capturePlan" | "screenshot" | "cancel"
      imageBase64?: string
    }) => Promise<void | {
      captureMode?: "text" | "image" | "both"
      revision?: string
      translated?: string
      channel?: string
      langLabel?: string
      sourceText?: string
    }>
  ): () => void
  onOverlayAction?(listener: (event: unknown) => void): () => void
  agentActivitySummary?(): Promise<unknown>
  onAgentRunFinished?(listener: (event: unknown) => void): () => void
  onAgentActivityChange?(listener: (summary: unknown) => void): () => void
  overlayPanel?(action: string, params?: object): Promise<unknown>
}
export type ActivatePlugin<TConfig = Record<string, unknown>> = (
  host: PluginHostContext<TConfig>
) => PluginApplication | Promise<PluginApplication>
