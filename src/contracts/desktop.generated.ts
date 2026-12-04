// Generated from backend/desktop-contract.mjs. Do not edit.
export type BootStage =
  | "profile"
  | "backend"
  | "storage"
  | "frontendProfile"
  | "workbench"
  | "ready"
export type BootPhase = "starting" | "waitingFrontend" | "failed" | "ready"
export type BootHostMode = "desktop"
export type BootIssue = {
  code: IssueCode
  stage: BootStage
  message: string
  diagnostics: string
}
export type BootCapabilities = { retry: boolean; exit: boolean }
export type BootSnapshot = {
  attemptId: string
  revision: number
  hostMode: BootHostMode
  phase: BootPhase
  stage: BootStage
  storage: StorageInfo | null
  issue: BootIssue | null
  capabilities: BootCapabilities
}
export type BootAttemptInput = { attemptId: string }
export type BootFrontendStage = "profile" | "workbench"
export type BootFrontendInput = {
  attemptId: string
  dataSetId: string
  generation: number
  stage: BootFrontendStage
  ready: boolean
}
export type StartupFailureStage =
  | "runtime"
  | "target"
  | "source"
  | "inspecting"
  | "copying"
  | "validating"
  | "committing"
  | "opening"
export type StartupIssueCode =
  | "runtimeMissing"
  | "dependencyMissing"
  | "runtimeIncompatible"
  | "sourceBusy"
  | "sourceInvalid"
  | "targetInvalid"
  | "permission"
  | "insufficientSpace"
  | "dataInvalid"
  | "storageIo"
  | "planExpired"
  | "interrupted"
  | "internal"
export type StartupIssue = {
  code: StartupIssueCode
  stage: StartupFailureStage
  message: string
  path: string | null
  retryable: boolean
}
export type IssueCode =
  | "validation"
  | "permission"
  | "busy"
  | "offline"
  | "signature"
  | "compatibility"
  | "unavailable"
  | "cancelled"
  | "unknown"
  | "internal"
export type RecoveryAction =
  | "retry"
  | "chooseDirectory"
  | "wait"
  | "restart"
  | "none"
export type ActivityKind =
  | "conversation"
  | "request"
  | "authorization"
  | "frontend"
export type Activity = {
  id: string
  kind: ActivityKind
  label: string
  sessionId: string | null
  stoppable: boolean
}
export type DesktopIssue = {
  code: IssueCode
  message: string
  recovery: RecoveryAction
  activities: Activity[]
}
export type StorageSource =
  | "installation"
  | "custom"
  | "developmentDefault"
  | "developmentEnvironment"
export type StorageDirectoryMapping = { sourceRoot: string; targetRoot: string }
export type StorageInfo = {
  dataDirectory: string
  installDirectory: string
  source: StorageSource
  dataSetId: string
  generation: number
  schemaVersion: number
  legacyCopyRetained: boolean
  retainedCopyDirectories: string[]
  directoryMappings: StorageDirectoryMapping[]
  usedBytes: number | null
  availableBytes: number | null
}
export type StorageCapacityInput = { dataSetId: string; generation: number }
export type StorageCapacity = { usedBytes: number }
export type DesktopCapabilities = {
  migrateData: boolean
  openDataDirectory: boolean
  checkUpdates: boolean
  installUpdates: boolean
  unavailableReason: string | null
}
export type StorageLegacySource = {
  sourceDirectory: string
  legacyProfileDirectory: string | null
}
export type OptionalLegacySource = StorageLegacySource | null
export type ImportPrepareInput = {
  sourceDirectory: string
  targetDirectory: string
  legacy: boolean
}
export type MigrationPlan = {
  planId: string
  sourceDirectory: string
  targetDirectory: string
  dataSetId: string
  generation: number
  fileCount: number
  totalBytes: number
  expiresAt: string
  activities: Activity[]
}
export type MaintenanceKind = "none" | "migration"
export type MaintenancePhase =
  | "idle"
  | "preparing"
  | "flushing"
  | "closing"
  | "waitingForExit"
  | "copying"
  | "validating"
  | "committing"
  | "handedOff"
  | "succeeded"
  | "failed"
  | "unknown"
export type MaintenanceState = {
  operationId: string | null
  revision: number
  kind: MaintenanceKind
  phase: MaintenancePhase
  shutdownStarted: boolean
  writesFrozen: boolean
  sourceDirectory: string | null
  targetDirectory: string | null
  completedFiles: number
  totalFiles: number
  issue: DesktopIssue | null
}
export type UpdatePreferences = { autoCheck: boolean; autoDownload: boolean }
export type UpdateRelease = {
  releaseId: string
  version: string
  notes: string
  publishedAt: string | null
  releaseUrl: string
}
export type UpdatePhase =
  | "unavailable"
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error"
export type UpdateErrorCode =
  | "offline"
  | "signature"
  | "compatibility"
  | "activeSessions"
  | "installFailed"
  | "cancelled"
  | "unavailable"
export type UpdateActiveSession = { id: string; title: string }
export type UpdateError = {
  code: UpdateErrorCode
  message: string
  detail: string | null
  activeSessions: UpdateActiveSession[]
}
export type UpdateState = {
  operationId: string | null
  revision: number
  phase: UpdatePhase
  release: UpdateRelease | null
  downloadedBytes: number
  totalBytes: number | null
  checkedAt: string | null
  error: UpdateError | null
  justUpdatedFrom: string | null
}
export type DesktopSnapshot = {
  revision: number
  version: string
  platform: string
  architecture: string
  development: boolean
  storage: StorageInfo
  capabilities: DesktopCapabilities
  maintenance: MaintenanceState
  update: UpdateState
  updatePreferences: UpdatePreferences
}
export type FlushReason = "migration" | "update"
export type FlushRequest = {
  operationId: string
  nonce: string
  reason: FlushReason
  timeoutMilliseconds: number
}
export type StartupAcknowledgeInput = {
  dataSetId: string
  generation: number
  profileReady: boolean
  message: string | null
}
export type MigrationPrepareInput = { targetDirectory: string }
export type MigrationStartInput = { planId: string; stopActive: boolean }
export type FlushAcknowledgeInput = {
  operationId: string
  nonce: string
  saved: boolean
  blockers: Activity[]
}
export type ReleaseInput = { releaseId: string }
export type UpdateInstallInput = { releaseId: string; forceStop: boolean }
export type RetainedCopyInput = { index: number }
export type FileOpenInput = { path: string; program: string | null }
export type FileExportInput = { path: string; name: string }
export type InstalledEditor = { name: string; path: string }
export type InstalledEditors = InstalledEditor[]
export type PetOverlayProcessMetric = {
  pid: number
  name: string
  cpuTenths: number
  memoryBytes: number
}
export type PetOverlayPerfSnapshot = {
  totalCpuTenths: number
  totalMemoryBytes: number
  processCount: number
  processes: PetOverlayProcessMetric[]
}
export type PetOverlayActionKind =
  | "refreshSessions"
  | "setCopyMode"
  | "requestPerfSample"
  | "openSession"
export type PetOverlayActionInput = {
  action: PetOverlayActionKind
  source: string | null
  copyMode: string | null
  sessionId: string | null
}
export type PetRegionRect = {
  left: number
  top: number
  right: number
  bottom: number
}
export type PetOverlayRegionInput = {
  rectangles: PetRegionRect[]
  full: boolean | null
}
export type PetOverlayAvoidFullscreenInput = { enabled: boolean }
export type PetOverlayPowerState = { onAc: boolean; known: boolean }
export type DesktopRequests = {
  file_editors: undefined
  file_choose_editor: undefined
  file_open: FileOpenInput
  file_export: FileExportInput
  boot_get_state: undefined
  boot_retry: BootAttemptInput
  boot_acknowledge_frontend: BootFrontendInput
  boot_exit: BootAttemptInput
  desktop_get_state: undefined
  storage_measure_capacity: StorageCapacityInput
  desktop_open_data_directory: undefined
  desktop_open_log_directory: undefined
  desktop_export_diagnostics: undefined
  desktop_open_retained_copy: RetainedCopyInput
  desktop_choose_data_directory: undefined
  storage_prepare_migration: MigrationPrepareInput
  storage_start_migration: MigrationStartInput
  storage_detect_legacy_sources: undefined
  storage_prepare_import: ImportPrepareInput
  desktop_acknowledge_startup: StartupAcknowledgeInput
  desktop_acknowledge_flush: FlushAcknowledgeInput
  desktop_restart: undefined
  update_check: undefined
  update_download: ReleaseInput
  update_cancel: undefined
  update_set_preferences: UpdatePreferences
  update_install: UpdateInstallInput
  update_dismiss_error: undefined
  update_acknowledge_updated: undefined
  pet_overlay_get_perf: undefined
  pet_overlay_action: PetOverlayActionInput
  pet_overlay_show_main: undefined
  pet_overlay_close: undefined
  pet_overlay_set_region: PetOverlayRegionInput
  pet_overlay_set_avoid_fullscreen: PetOverlayAvoidFullscreenInput
  pet_overlay_ready: undefined
  pet_overlay_get_power_state: undefined
}
export type DesktopResults = {
  file_editors: InstalledEditors
  file_choose_editor: string | null
  file_open: null
  file_export: string | null
  boot_get_state: BootSnapshot
  boot_retry: BootSnapshot
  boot_acknowledge_frontend: BootSnapshot
  boot_exit: null
  desktop_get_state: DesktopSnapshot
  storage_measure_capacity: StorageCapacity
  desktop_open_data_directory: null
  desktop_open_log_directory: null
  desktop_export_diagnostics: string | null
  desktop_open_retained_copy: null
  desktop_choose_data_directory: string | null
  storage_prepare_migration: MigrationPlan
  storage_start_migration: MaintenanceState
  storage_detect_legacy_sources: OptionalLegacySource
  storage_prepare_import: MigrationPlan
  desktop_acknowledge_startup: null
  desktop_acknowledge_flush: null
  desktop_restart: null
  update_check: UpdateState
  update_download: UpdateState
  update_cancel: UpdateState
  update_set_preferences: UpdatePreferences
  update_install: UpdateState
  update_dismiss_error: UpdateState
  update_acknowledge_updated: null
  pet_overlay_get_perf: PetOverlayPerfSnapshot
  pet_overlay_action: null
  pet_overlay_show_main: null
  pet_overlay_close: null
  pet_overlay_set_region: null
  pet_overlay_set_avoid_fullscreen: null
  pet_overlay_ready: null
  pet_overlay_get_power_state: PetOverlayPowerState
}
export type DesktopCommand = keyof DesktopRequests
export const desktopCommandMetadata = {
  file_editors: {
    module: "本机文件",
    title: "检测已安装编辑器",
    input: null,
    result: "InstalledEditors",
    effect: "仅本机检测支持的已安装编辑器，不安装程序。",
    source: "src-tauri/src/native_files.rs",
  },
  file_choose_editor: {
    module: "本机文件",
    title: "选择已安装编辑器",
    input: null,
    result: "OptionalString",
    effect: "系统程序文件选择；取消不改变配置。",
    source: "src-tauri/src/native_files.rs",
  },
  file_open: {
    module: "本机文件",
    title: "在外部程序打开当前文件",
    input: "FileOpenInput",
    result: null,
    effect: "本机用户明确操作，重新解析原路径，启动已安装程序或系统关联程序。",
    source: "src-tauri/src/native_files.rs",
  },
  file_export: {
    module: "本机文件",
    title: "另存当前原文件",
    input: "FileExportInput",
    result: "OptionalString",
    effect:
      "系统保存选择，取消返回null；完整复制并复查当前源元数据后发布，失败保留原目标。",
    source: "src-tauri/src/native_files.rs",
  },
  boot_get_state: {
    module: "启动",
    title: "读取真实启动阶段",
    input: null,
    result: "BootSnapshot",
    effect: "仅正常主窗口读取；后台启动期间也可读取当前权威阶段。",
    source: "src-tauri/src/boot.rs",
  },
  boot_retry: {
    module: "启动",
    title: "重试启动",
    input: "BootAttemptInput",
    result: "BootSnapshot",
    effect:
      "仅当前failed尝试；host失败确认旧Node退出后真实启动，前端失败只重做前端恢复和模块加载。",
    source: "src-tauri/src/boot.rs",
  },
  boot_acknowledge_frontend: {
    module: "启动",
    title: "确认前端启动阶段",
    input: "BootFrontendInput",
    result: "BootSnapshot",
    effect:
      "按当前尝试及数据身份依次确认profile和真实工作台模块；都成功后才进入ready。",
    source: "src-tauri/src/boot.rs",
  },
  boot_exit: {
    module: "启动",
    title: "退出启动中的Moon",
    input: "BootAttemptInput",
    result: null,
    effect: "仅当前未ready尝试，实际停止宿主与启动子进程。",
    source: "src-tauri/src/boot.rs",
  },
  desktop_get_state: {
    module: "桌面",
    title: "读取桌面状态",
    input: null,
    result: "DesktopSnapshot",
    effect: "只读当前宿主状态。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  storage_measure_capacity: {
    module: "数据与存储",
    title: "统计当前数据目录容量",
    input: "StorageCapacityInput",
    result: "StorageCapacity",
    effect:
      "按数据集和代次只读计算当前目录容量；维护中暂停，拒绝链接与过期身份。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_open_data_directory: {
    module: "数据与存储",
    title: "打开数据目录",
    input: null,
    result: null,
    effect: "只打开当前数据目录。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_open_log_directory: {
    module: "数据与存储",
    title: "打开日志目录",
    input: null,
    result: null,
    effect:
      "只打开当前数据目录下的日志目录；不可用和权限错误通过 DesktopIssue 返回。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_export_diagnostics: {
    module: "数据与存储",
    title: "导出脱敏诊断",
    input: null,
    result: "OptionalString",
    effect:
      "原生保存对话框仅导出宿主白名单字段；取消返回 null，成功返回目标文件路径，失败返回 DesktopIssue。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_open_retained_copy: {
    module: "数据与存储",
    title: "打开保留的旧副本",
    input: "RetainedCopyInput",
    result: null,
    effect: "只打开有效维护记录中指定序号的旧副本，不删除。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_choose_data_directory: {
    module: "数据与存储",
    title: "选择新数据目录",
    input: null,
    result: "OptionalString",
    effect: "原生选择器；取消返回null。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  storage_prepare_migration: {
    module: "数据与存储",
    title: "预检迁移",
    input: "MigrationPrepareInput",
    result: "MigrationPlan",
    effect: "校验新空目录、空间、权限和身份，不关闭服务。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  storage_start_migration: {
    module: "数据与存储",
    title: "迁移并重启",
    input: "MigrationStartInput",
    result: "MaintenanceState",
    effect: "冻结新写、保存前端恢复状态、排空并离线复制；保留旧副本。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  storage_detect_legacy_sources: {
    module: "数据与存储",
    title: "检测旧版数据目录",
    input: null,
    result: "OptionalLegacySource",
    effect:
      "只读检测本机AppData旧版Moon数据或profile是否存在；无法读取时返回 DesktopIssue。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  storage_prepare_import: {
    module: "数据与存储",
    title: "预检导入已有数据",
    input: "ImportPrepareInput",
    result: "MigrationPlan",
    effect: "校验已有数据源与新空目标目录、空间及权限，不关闭服务。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_acknowledge_startup: {
    module: "桌面维护",
    title: "确认前端恢复",
    input: "StartupAcknowledgeInput",
    result: null,
    effect:
      "只确认当前数据集/代次的profile及可编辑草稿恢复结果；与后端真实数据验证共同确认交接。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_acknowledge_flush: {
    module: "桌面维护",
    title: "确认前端保存",
    input: "FlushAcknowledgeInput",
    result: null,
    effect: "只接受当前维护身份与nonce的保存结果。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  desktop_restart: {
    module: "桌面维护",
    title: "维护失败后重启恢复",
    input: null,
    result: null,
    effect: "仅不可逆维护失败/unknown允许，同一有效数据根恢复。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  update_check: {
    module: "关于与更新",
    title: "检查更新",
    input: null,
    result: "UpdateState",
    effect: "从 GitHub Releases 稳定通道检查更新，不自动安装。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  update_download: {
    module: "关于与更新",
    title: "下载并验证更新",
    input: "ReleaseInput",
    result: "UpdateState",
    effect: "后台下载并校验 Ed25519 签名，验证通过后暂存至本地磁盘。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  update_cancel: {
    module: "关于与更新",
    title: "取消检查或下载",
    input: null,
    result: "UpdateState",
    effect: "取消当前检查或下载任务。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  update_set_preferences: {
    module: "关于与更新",
    title: "保存更新偏好",
    input: "UpdatePreferences",
    result: "UpdatePreferences",
    effect: "保存到当前数据根，默认自动检查开、自动下载开。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  update_install: {
    module: "关于与更新",
    title: "安装并重启",
    input: "UpdateInstallInput",
    result: "UpdateState",
    effect:
      "检查活跃会话、保存草稿并优雅关闭后端后交由安装程序完成更新并重启。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  update_dismiss_error: {
    module: "关于与更新",
    title: "清除更新错误",
    input: null,
    result: "UpdateState",
    effect: "清除当前更新错误提示并恢复可用状态。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  update_acknowledge_updated: {
    module: "关于与更新",
    title: "确认更新成功提示",
    input: null,
    result: null,
    effect: "清除新版本首次启动的更新成功标记。",
    source: "src-tauri/src/desktop_commands.rs",
  },
  pet_overlay_get_perf: {
    module: "桌面浮窗",
    title: "采集当前 Moon 实例进程树性能",
    input: null,
    result: "PetOverlayPerfSnapshot",
    effect:
      "仅桌面浮窗调用，只读返回当前 Moon 宿主及子进程的 CPU 与工作集内存。",
    source: "src-tauri/src/pet_overlay.rs",
  },
  pet_overlay_action: {
    module: "桌面浮窗",
    title: "向桌面浮窗插件发送交互指令",
    input: "PetOverlayActionInput",
    result: null,
    effect:
      "仅桌面浮窗调用，通过后端代理刷新最近会话、切换复制模式、触发前端性能采样或打开会话。",
    source: "src-tauri/src/pet_overlay.rs",
  },
  pet_overlay_show_main: {
    module: "桌面浮窗",
    title: "显示并聚焦 Moon 主窗口",
    input: null,
    result: null,
    effect: "仅桌面浮窗调用，从桌面或托盘恢复主窗口。",
    source: "src-tauri/src/pet_overlay.rs",
  },
  pet_overlay_close: {
    module: "桌面浮窗",
    title: "关闭桌面浮窗",
    input: null,
    result: null,
    effect: "仅桌面浮窗调用，停用桌面浮窗插件并释放窗口和后台监听。",
    source: "src-tauri/src/pet_overlay.rs",
  },
  pet_overlay_set_region: {
    module: "桌面浮窗",
    title: "更新可见窗口区域",
    input: "PetOverlayRegionInput",
    result: null,
    effect: "按窗口物理像素矩形更新 Windows 浮窗区域。失败保留原区域。",
    source: "src-tauri/src/pet_overlay.rs",
  },
  pet_overlay_set_avoid_fullscreen: {
    module: "桌面浮窗",
    title: "设置桌面浮窗全屏避让",
    input: "PetOverlayAvoidFullscreenInput",
    result: null,
    effect: "仅桌面浮窗调用，启用后检测到其他应用全屏时自动暂时隐藏浮窗。",
    source: "src-tauri/src/pet_overlay.rs",
  },
  pet_overlay_ready: {
    module: "桌面浮窗",
    title: "通知宿主浮窗首帧已就绪",
    input: null,
    result: null,
    effect:
      "仅桌面浮窗调用，前端完成首次定位与绘制后通知宿主无焦点显示窗口，避免黑底闪屏。",
    source: "src-tauri/src/pet_overlay.rs",
  },
  pet_overlay_get_power_state: {
    module: "桌面浮窗",
    title: "获取系统电源供电状态",
    input: null,
    result: "PetOverlayPowerState",
    effect:
      "仅桌面浮窗调用，返回当前是否接通交流电源及状态是否可信，用于省电模式调度。",
    source: "src-tauri/src/pet_overlay.rs",
  },
} as const
export const desktopSchemaMetadata = {
  BootStage: {
    type: "string",
    enum: [
      "profile",
      "backend",
      "storage",
      "frontendProfile",
      "workbench",
      "ready",
    ],
  },
  BootPhase: {
    type: "string",
    enum: ["starting", "waitingFrontend", "failed", "ready"],
  },
  BootHostMode: { type: "string", enum: ["desktop"] },
  BootIssue: {
    type: "object",
    properties: {
      code: { $ref: "IssueCode" },
      stage: { $ref: "BootStage" },
      message: { type: "string" },
      diagnostics: { type: "string" },
    },
  },
  BootCapabilities: {
    type: "object",
    properties: { retry: { type: "boolean" }, exit: { type: "boolean" } },
  },
  BootSnapshot: {
    type: "object",
    properties: {
      attemptId: { type: "string" },
      revision: { type: "integer" },
      hostMode: { $ref: "BootHostMode" },
      phase: { $ref: "BootPhase" },
      stage: { $ref: "BootStage" },
      storage: { nullable: { $ref: "StorageInfo" } },
      issue: { nullable: { $ref: "BootIssue" } },
      capabilities: { $ref: "BootCapabilities" },
    },
  },
  BootAttemptInput: {
    type: "object",
    properties: { attemptId: { type: "string" } },
  },
  BootFrontendStage: { type: "string", enum: ["profile", "workbench"] },
  BootFrontendInput: {
    type: "object",
    properties: {
      attemptId: { type: "string" },
      dataSetId: { type: "string" },
      generation: { type: "integer" },
      stage: { $ref: "BootFrontendStage" },
      ready: { type: "boolean" },
    },
  },
  StartupFailureStage: {
    type: "string",
    enum: [
      "runtime",
      "target",
      "source",
      "inspecting",
      "copying",
      "validating",
      "committing",
      "opening",
    ],
  },
  StartupIssueCode: {
    type: "string",
    enum: [
      "runtimeMissing",
      "dependencyMissing",
      "runtimeIncompatible",
      "sourceBusy",
      "sourceInvalid",
      "targetInvalid",
      "permission",
      "insufficientSpace",
      "dataInvalid",
      "storageIo",
      "planExpired",
      "interrupted",
      "internal",
    ],
  },
  StartupIssue: {
    type: "object",
    properties: {
      code: { $ref: "StartupIssueCode" },
      stage: { $ref: "StartupFailureStage" },
      message: { type: "string" },
      path: { nullable: { type: "string" } },
      retryable: { type: "boolean" },
    },
  },
  IssueCode: {
    type: "string",
    enum: [
      "validation",
      "permission",
      "busy",
      "offline",
      "signature",
      "compatibility",
      "unavailable",
      "cancelled",
      "unknown",
      "internal",
    ],
  },
  RecoveryAction: {
    type: "string",
    enum: ["retry", "chooseDirectory", "wait", "restart", "none"],
  },
  ActivityKind: {
    type: "string",
    enum: ["conversation", "request", "authorization", "frontend"],
  },
  Activity: {
    type: "object",
    properties: {
      id: { type: "string" },
      kind: { $ref: "ActivityKind" },
      label: { type: "string" },
      sessionId: { nullable: { type: "string" } },
      stoppable: { type: "boolean" },
    },
  },
  DesktopIssue: {
    type: "object",
    properties: {
      code: { $ref: "IssueCode" },
      message: { type: "string" },
      recovery: { $ref: "RecoveryAction" },
      activities: { type: "array", items: { $ref: "Activity" } },
    },
  },
  StorageSource: {
    type: "string",
    enum: [
      "installation",
      "custom",
      "developmentDefault",
      "developmentEnvironment",
    ],
  },
  StorageDirectoryMapping: {
    type: "object",
    properties: {
      sourceRoot: { type: "string" },
      targetRoot: { type: "string" },
    },
  },
  StorageInfo: {
    type: "object",
    properties: {
      dataDirectory: { type: "string" },
      installDirectory: { type: "string" },
      source: { $ref: "StorageSource" },
      dataSetId: { type: "string" },
      generation: { type: "integer" },
      schemaVersion: { type: "integer" },
      legacyCopyRetained: { type: "boolean" },
      retainedCopyDirectories: { type: "array", items: { type: "string" } },
      directoryMappings: {
        type: "array",
        items: { $ref: "StorageDirectoryMapping" },
      },
      usedBytes: { nullable: { type: "integer" } },
      availableBytes: { nullable: { type: "integer" } },
    },
  },
  StorageCapacityInput: {
    type: "object",
    properties: {
      dataSetId: { type: "string" },
      generation: { type: "integer" },
    },
  },
  StorageCapacity: {
    type: "object",
    properties: { usedBytes: { type: "integer" } },
  },
  DesktopCapabilities: {
    type: "object",
    properties: {
      migrateData: { type: "boolean" },
      openDataDirectory: { type: "boolean" },
      checkUpdates: { type: "boolean" },
      installUpdates: { type: "boolean" },
      unavailableReason: { nullable: { type: "string" } },
    },
  },
  StorageLegacySource: {
    type: "object",
    properties: {
      sourceDirectory: { type: "string" },
      legacyProfileDirectory: { nullable: { type: "string" } },
    },
  },
  OptionalLegacySource: { nullable: { $ref: "StorageLegacySource" } },
  ImportPrepareInput: {
    type: "object",
    properties: {
      sourceDirectory: { type: "string" },
      targetDirectory: { type: "string" },
      legacy: { type: "boolean" },
    },
  },
  MigrationPlan: {
    type: "object",
    properties: {
      planId: { type: "string" },
      sourceDirectory: { type: "string" },
      targetDirectory: { type: "string" },
      dataSetId: { type: "string" },
      generation: { type: "integer" },
      fileCount: { type: "integer" },
      totalBytes: { type: "integer" },
      expiresAt: { type: "string" },
      activities: { type: "array", items: { $ref: "Activity" } },
    },
  },
  MaintenanceKind: { type: "string", enum: ["none", "migration"] },
  MaintenancePhase: {
    type: "string",
    enum: [
      "idle",
      "preparing",
      "flushing",
      "closing",
      "waitingForExit",
      "copying",
      "validating",
      "committing",
      "handedOff",
      "succeeded",
      "failed",
      "unknown",
    ],
  },
  MaintenanceState: {
    type: "object",
    properties: {
      operationId: { nullable: { type: "string" } },
      revision: { type: "integer" },
      kind: { $ref: "MaintenanceKind" },
      phase: { $ref: "MaintenancePhase" },
      shutdownStarted: { type: "boolean" },
      writesFrozen: { type: "boolean" },
      sourceDirectory: { nullable: { type: "string" } },
      targetDirectory: { nullable: { type: "string" } },
      completedFiles: { type: "integer" },
      totalFiles: { type: "integer" },
      issue: { nullable: { $ref: "DesktopIssue" } },
    },
  },
  UpdatePreferences: {
    type: "object",
    properties: {
      autoCheck: { type: "boolean" },
      autoDownload: { type: "boolean" },
    },
  },
  UpdateRelease: {
    type: "object",
    properties: {
      releaseId: { type: "string" },
      version: { type: "string" },
      notes: { type: "string" },
      publishedAt: { nullable: { type: "string" } },
      releaseUrl: { type: "string" },
    },
  },
  UpdatePhase: {
    type: "string",
    enum: [
      "unavailable",
      "idle",
      "checking",
      "upToDate",
      "available",
      "downloading",
      "ready",
      "installing",
      "error",
    ],
  },
  UpdateErrorCode: {
    type: "string",
    enum: [
      "offline",
      "signature",
      "compatibility",
      "activeSessions",
      "installFailed",
      "cancelled",
      "unavailable",
    ],
  },
  UpdateActiveSession: {
    type: "object",
    properties: { id: { type: "string" }, title: { type: "string" } },
  },
  UpdateError: {
    type: "object",
    properties: {
      code: { $ref: "UpdateErrorCode" },
      message: { type: "string" },
      detail: { nullable: { type: "string" } },
      activeSessions: { type: "array", items: { $ref: "UpdateActiveSession" } },
    },
  },
  UpdateState: {
    type: "object",
    properties: {
      operationId: { nullable: { type: "string" } },
      revision: { type: "integer" },
      phase: { $ref: "UpdatePhase" },
      release: { nullable: { $ref: "UpdateRelease" } },
      downloadedBytes: { type: "integer" },
      totalBytes: { nullable: { type: "integer" } },
      checkedAt: { nullable: { type: "string" } },
      error: { nullable: { $ref: "UpdateError" } },
      justUpdatedFrom: { nullable: { type: "string" } },
    },
  },
  DesktopSnapshot: {
    type: "object",
    properties: {
      revision: { type: "integer" },
      version: { type: "string" },
      platform: { type: "string" },
      architecture: { type: "string" },
      development: { type: "boolean" },
      storage: { $ref: "StorageInfo" },
      capabilities: { $ref: "DesktopCapabilities" },
      maintenance: { $ref: "MaintenanceState" },
      update: { $ref: "UpdateState" },
      updatePreferences: { $ref: "UpdatePreferences" },
    },
  },
  FlushReason: { type: "string", enum: ["migration", "update"] },
  FlushRequest: {
    type: "object",
    properties: {
      operationId: { type: "string" },
      nonce: { type: "string" },
      reason: { $ref: "FlushReason" },
      timeoutMilliseconds: { type: "integer" },
    },
  },
  StartupAcknowledgeInput: {
    type: "object",
    properties: {
      dataSetId: { type: "string" },
      generation: { type: "integer" },
      profileReady: { type: "boolean" },
      message: { nullable: { type: "string" } },
    },
  },
  MigrationPrepareInput: {
    type: "object",
    properties: { targetDirectory: { type: "string" } },
  },
  MigrationStartInput: {
    type: "object",
    properties: { planId: { type: "string" }, stopActive: { type: "boolean" } },
  },
  FlushAcknowledgeInput: {
    type: "object",
    properties: {
      operationId: { type: "string" },
      nonce: { type: "string" },
      saved: { type: "boolean" },
      blockers: { type: "array", items: { $ref: "Activity" } },
    },
  },
  ReleaseInput: {
    type: "object",
    properties: { releaseId: { type: "string" } },
  },
  UpdateInstallInput: {
    type: "object",
    properties: {
      releaseId: { type: "string" },
      forceStop: { type: "boolean" },
    },
  },
  RetainedCopyInput: {
    type: "object",
    properties: { index: { type: "integer" } },
  },
  FileOpenInput: {
    type: "object",
    properties: {
      path: { type: "string" },
      program: { nullable: { type: "string" } },
    },
  },
  FileExportInput: {
    type: "object",
    properties: { path: { type: "string" }, name: { type: "string" } },
  },
  InstalledEditor: {
    type: "object",
    properties: { name: { type: "string" }, path: { type: "string" } },
  },
  InstalledEditors: { type: "array", items: { $ref: "InstalledEditor" } },
  PetOverlayProcessMetric: {
    type: "object",
    properties: {
      pid: { type: "integer" },
      name: { type: "string" },
      cpuTenths: { type: "integer" },
      memoryBytes: { type: "integer" },
    },
  },
  PetOverlayPerfSnapshot: {
    type: "object",
    properties: {
      totalCpuTenths: { type: "integer" },
      totalMemoryBytes: { type: "integer" },
      processCount: { type: "integer" },
      processes: { type: "array", items: { $ref: "PetOverlayProcessMetric" } },
    },
  },
  PetOverlayActionKind: {
    type: "string",
    enum: [
      "refreshSessions",
      "setCopyMode",
      "requestPerfSample",
      "openSession",
    ],
  },
  PetOverlayActionInput: {
    type: "object",
    properties: {
      action: { $ref: "PetOverlayActionKind" },
      source: { nullable: { type: "string" } },
      copyMode: { nullable: { type: "string" } },
      sessionId: { nullable: { type: "string" } },
    },
  },
  PetRegionRect: {
    type: "object",
    properties: {
      left: { type: "integer" },
      top: { type: "integer" },
      right: { type: "integer" },
      bottom: { type: "integer" },
    },
  },
  PetOverlayRegionInput: {
    type: "object",
    properties: {
      rectangles: { type: "array", items: { $ref: "PetRegionRect" } },
      full: { nullable: { type: "boolean" } },
    },
  },
  PetOverlayAvoidFullscreenInput: {
    type: "object",
    properties: { enabled: { type: "boolean" } },
  },
  PetOverlayPowerState: {
    type: "object",
    properties: { onAc: { type: "boolean" }, known: { type: "boolean" } },
  },
} as const
export type DesktopEvents = {
  "moon://boot-state": BootSnapshot
  "moon://desktop-state": DesktopSnapshot
  "moon://maintenance-flush": FlushRequest
}
