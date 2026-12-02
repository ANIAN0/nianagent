export type ConversationToolTarget = {
  /** 工具目标类型 */
  kind: "file" | "command"
  /** 按Pi参数和会话cwd解析的请求路径；预览另经realpath及目录边界核验 */
  path?: string
  /** 工作区内相对路径或完整外部路径 */
  displayPath?: string
  /** Pi工具原始路径参数 */
  requestedPath?: string
  /** read请求的起始行，从1开始 */
  line?: number
  /** read请求的行数 */
  lineCount?: number
  /** Pi实际接收的命令参数 */
  command?: string
  /** 命令所属会话工作目录 */
  cwd?: string
}

export type ConversationToolDetails = {
  /** Pi edit实际成功结果的差异，不由模型正文或预计参数构造 */
  diff?: string
  /** Pi edit实际成功结果的unified patch */
  patch?: string
  /** Pi实际结果的首个改动行，从1开始 */
  firstChangedLine?: number
}

export type MaterialReference = {
  /** 服务准备后返回的稳定材料标识 */
  id: string
  /** 材料原始名称 */
  name: string
  /** 材料类别 */
  kind: "附件" | "Skill"
  /** 实际交付方式 */
  type: "file" | "directory" | "image" | "skill" | "selection"
  /** 准备状态；非 ready 不可交付 */
  status: "preparing" | "ready" | "failed"
  /** 实际绝对路径或图片来源说明 */
  source: string
  /** 用途或来源摘要 */
  description?: string
  /** 图片实际 MIME 类型 */
  mimeType?: string
  /** 准备的图片字节数 */
  bytes?: number
  /** 材料失败的具体安全原因 */
  error?: string
  /** 失败条目的权威恢复标记；false需重新选择或移除，true允许人工重试准备/核对。旧草稿可缺省，恢复时由服务重新判定。 */
  retryable?: boolean
  /** 固定图片缩略图；仅界面本地使用，不是请求必需字段 */
  thumbnail?: string
  /** 实际选区来源 */
  selectionKind?: "source" | "markdown" | "pdf"
  /**  */
  lineStart?: number
  /**  */
  lineEnd?: number
  /**  */
  columnStart?: number
  /**  */
  columnEnd?: number
  /**  */
  pageStart?: number
  /**  */
  pageEnd?: number
}

export type ConversationFileArtifact = {
  /** 成功的Pi文件操作目标路径，打开时仍须核对当前磁盘及权限边界 */
  path: string
  /** 可读的文件目标 */
  displayPath: string
  /** 成功文件工具的实际操作；Pi无前像时只称write，不猜创建/覆盖 */
  operation: "write" | "edit"
}

export type ExtensionPresentation = {
  /** 所属真实工具调用位置，跟随会话分支恢复 */
  originId?: string
  /** 交付所属插件；卸载后仍保留身份 */
  pluginId?: string
  /** 交付插件名称 */
  source?: string
  /** 保存的可读交付摘要 */
  summary?: string
  /** 声明中的稳定结果种类；按kind/version选择展示，不按工具或插件名称分支 */
  kind: string
  /** 结果协议版本；不支持的版本仍呈现原始文本 */
  version: number
  /** 插件显式提交的JSON展示数据，最多64KiB；不含宿主对象或函数 */
  payload: string
}

export type ConversationChatTool = {
  /** Pi toolCallId */
  id: string
  /** 工具名称 */
  name: string
  /** 工具来源 */
  source: string
  /** 工具发生的实际状态；returned仅有结束证据而缺结果，不代表成功；unknown缺少可确认结论；not-run须有明确未执行证据，缺记录不作此证据 */
  status:
    | "running"
    | "success"
    | "failed"
    | "stopped"
    | "not-run"
    | "returned"
    | "unknown"
  /** 序列化工具输入 */
  input: string
  /** 实际工具结果 */
  result: string
  /** 当前投影的结果可用事实：available有真实最终结果（可为空、图片或截断，不保证已落盘）；partial仅有工具更新的部分结果；missing无可用结果。正式投影总提供，省略仅兼容未提供此事实的旧调用方，不能由空文本推断 */
  resultAvailability?: "available" | "partial" | "missing"
  /** Pi shell 实际退出码，0仅说明命令正常退出，不证明任务达成或结果正文已保存；未返回时省略，不从文本推断 */
  exitCode?: number
  /** Pi shell 实际 wall_time_seconds 换算为毫秒；未返回时省略 */
  durationMs?: number
  /** Pi assistant entryId与内容位置组成的调用身份；旧格式未持久迁移时使用稳定展示id，不冒充正式entryId；不以可重复的提供者toolCallId作为唯一键 */
  occurrenceId?: string
  /**  */
  target?: ConversationToolTarget
  /** Pi工具文本结果在Moon展示截断前的字符数；不是源文件总长度 */
  resultLength?: number
  /** Pi结果本身或Moon展示结果发生截断；不能将展示文本当完整文件 */
  resultTruncated?: boolean
  /**  */
  details?: ConversationToolDetails
  /**  */
  images?: MaterialReference[]
  /**  */
  artifact?: ConversationFileArtifact
  /**  */
  presentation?: ExtensionPresentation
}

export type InstalledEditor = { name: string; path: string }

export type RuntimeErrorCategory =
  | "none"
  | "port_in_use"
  | "start_failed"
  | "startup_timeout"
  | "exited"
  | "disconnected"
  | "config_error"
  | "unknown"

export type RuntimeProcessSummary = {
  /** 受信清单声明的稳定标识 */
  id: string
  /** 受信清单声明的稳定标识 */
  pluginId: string
  /** 进程名称 */
  name: string
  /** 类别 */
  kind: "exec" | "supervised"
  /**  */
  pid?: number
  /** 进程状态 */
  state: "starting" | "running" | "stopping" | "stopped" | "crashed"
  /**  */
  managed: boolean
  /** 冻结策略 */
  onQuiesce: "keep" | "cancel" | "stop"
  /** 启动时间 */
  startedAt: string
  /**  */
  errorCategory: RuntimeErrorCategory
}

export type RuntimeTaskSummary = {
  /** 受信清单声明的稳定标识 */
  id: string
  /** 受信清单声明的稳定标识 */
  pluginId: string
  /** 任务类型 */
  kind: string
  /** 状态 */
  phase: "running" | "cancelling" | "done" | "failed" | "cancelled"
  /**  */
  terminal: boolean
  /** 安全摘要 */
  safeSummary: string
  /**  */
  progress?: number
  /** 开始时间 */
  startedAt: string
  /** 完成时间 */
  finishedAt?: string
}

export type WorkbenchRecovery = {
  /** 受信清单声明的稳定标识 */
  transactionId: string
  /** 受信清单声明的稳定标识 */
  targetBuildId: string
  /** 恢复进度 */
  phase: "backing-up" | "ready" | "migrating" | "validating" | "restoring"
  /**  */
  actualVersion?: number
  /**  */
  canRestore: boolean
  /**  */
  readable: boolean
  /** 受控恢复说明 */
  reason: string
}

export type RuntimeSharedServiceSummary = {
  /** 服务名 */
  name: string
  /**  */
  running: boolean
  /**  */
  external: boolean
  /**  */
  port?: number
  /**  */
  pid?: number
  /**  */
  activeModules: string[]
  /**  */
  errorCategory: RuntimeErrorCategory
  /** 状态 */
  statusLabel: string
  /** 受信清单声明的稳定标识 */
  buildId?: string
  /**  */
  protocol?: number
  /** 受信清单声明的稳定标识 */
  developmentId?: string
  /**  */
  recovery?: WorkbenchRecovery
}

export type PluginRuntimeSnapshot = {
  /** 采集时间 */
  capturedAt: string
  /**  */
  processes: RuntimeProcessSummary[]
  /**  */
  tasks: RuntimeTaskSummary[]
  /**  */
  sharedServices: RuntimeSharedServiceSummary[]
}
