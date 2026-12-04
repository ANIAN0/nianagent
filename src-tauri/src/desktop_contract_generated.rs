// Generated from backend/desktop-contract.mjs. Do not edit.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum BootStage {
    #[serde(rename = "profile")]
    Profile,
    #[serde(rename = "backend")]
    Backend,
    #[serde(rename = "storage")]
    Storage,
    #[serde(rename = "frontendProfile")]
    FrontendProfile,
    #[serde(rename = "workbench")]
    Workbench,
    #[serde(rename = "ready")]
    Ready,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum BootPhase {
    #[serde(rename = "starting")]
    Starting,
    #[serde(rename = "waitingFrontend")]
    WaitingFrontend,
    #[serde(rename = "failed")]
    Failed,
    #[serde(rename = "ready")]
    Ready,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum BootHostMode {
    #[serde(rename = "desktop")]
    Desktop,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootIssue {
    pub code: IssueCode,
    pub stage: BootStage,
    pub message: String,
    pub diagnostics: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootCapabilities {
    pub retry: bool,
    pub exit: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootSnapshot {
    pub attempt_id: String,
    pub revision: u64,
    pub host_mode: BootHostMode,
    pub phase: BootPhase,
    pub stage: BootStage,
    pub storage: Option<StorageInfo>,
    pub issue: Option<BootIssue>,
    pub capabilities: BootCapabilities,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootAttemptInput {
    pub attempt_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum BootFrontendStage {
    #[serde(rename = "profile")]
    Profile,
    #[serde(rename = "workbench")]
    Workbench,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootFrontendInput {
    pub attempt_id: String,
    pub data_set_id: String,
    pub generation: u64,
    pub stage: BootFrontendStage,
    pub ready: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum StartupFailureStage {
    #[serde(rename = "runtime")]
    Runtime,
    #[serde(rename = "target")]
    Target,
    #[serde(rename = "source")]
    Source,
    #[serde(rename = "inspecting")]
    Inspecting,
    #[serde(rename = "copying")]
    Copying,
    #[serde(rename = "validating")]
    Validating,
    #[serde(rename = "committing")]
    Committing,
    #[serde(rename = "opening")]
    Opening,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum StartupIssueCode {
    #[serde(rename = "runtimeMissing")]
    RuntimeMissing,
    #[serde(rename = "dependencyMissing")]
    DependencyMissing,
    #[serde(rename = "runtimeIncompatible")]
    RuntimeIncompatible,
    #[serde(rename = "sourceBusy")]
    SourceBusy,
    #[serde(rename = "sourceInvalid")]
    SourceInvalid,
    #[serde(rename = "targetInvalid")]
    TargetInvalid,
    #[serde(rename = "permission")]
    Permission,
    #[serde(rename = "insufficientSpace")]
    InsufficientSpace,
    #[serde(rename = "dataInvalid")]
    DataInvalid,
    #[serde(rename = "storageIo")]
    StorageIo,
    #[serde(rename = "planExpired")]
    PlanExpired,
    #[serde(rename = "interrupted")]
    Interrupted,
    #[serde(rename = "internal")]
    Internal,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartupIssue {
    pub code: StartupIssueCode,
    pub stage: StartupFailureStage,
    pub message: String,
    pub path: Option<String>,
    pub retryable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum IssueCode {
    #[serde(rename = "validation")]
    Validation,
    #[serde(rename = "permission")]
    Permission,
    #[serde(rename = "busy")]
    Busy,
    #[serde(rename = "offline")]
    Offline,
    #[serde(rename = "signature")]
    Signature,
    #[serde(rename = "compatibility")]
    Compatibility,
    #[serde(rename = "unavailable")]
    Unavailable,
    #[serde(rename = "cancelled")]
    Cancelled,
    #[serde(rename = "unknown")]
    Unknown,
    #[serde(rename = "internal")]
    Internal,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum RecoveryAction {
    #[serde(rename = "retry")]
    Retry,
    #[serde(rename = "chooseDirectory")]
    ChooseDirectory,
    #[serde(rename = "wait")]
    Wait,
    #[serde(rename = "restart")]
    Restart,
    #[serde(rename = "none")]
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum ActivityKind {
    #[serde(rename = "conversation")]
    Conversation,
    #[serde(rename = "request")]
    Request,
    #[serde(rename = "authorization")]
    Authorization,
    #[serde(rename = "frontend")]
    Frontend,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Activity {
    pub id: String,
    pub kind: ActivityKind,
    pub label: String,
    pub session_id: Option<String>,
    pub stoppable: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopIssue {
    pub code: IssueCode,
    pub message: String,
    pub recovery: RecoveryAction,
    pub activities: Vec<Activity>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum StorageSource {
    #[serde(rename = "installation")]
    Installation,
    #[serde(rename = "custom")]
    Custom,
    #[serde(rename = "developmentDefault")]
    DevelopmentDefault,
    #[serde(rename = "developmentEnvironment")]
    DevelopmentEnvironment,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageDirectoryMapping {
    pub source_root: String,
    pub target_root: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageInfo {
    pub data_directory: String,
    pub install_directory: String,
    pub source: StorageSource,
    pub data_set_id: String,
    pub generation: u64,
    pub schema_version: u64,
    pub legacy_copy_retained: bool,
    pub retained_copy_directories: Vec<String>,
    pub directory_mappings: Vec<StorageDirectoryMapping>,
    pub used_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageCapacityInput {
    pub data_set_id: String,
    pub generation: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageCapacity {
    pub used_bytes: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopCapabilities {
    pub migrate_data: bool,
    pub open_data_directory: bool,
    pub check_updates: bool,
    pub install_updates: bool,
    pub unavailable_reason: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageLegacySource {
    pub source_directory: String,
    pub legacy_profile_directory: Option<String>,
}

pub type OptionalLegacySource = Option<StorageLegacySource>;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportPrepareInput {
    pub source_directory: String,
    pub target_directory: String,
    pub legacy: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrationPlan {
    pub plan_id: String,
    pub source_directory: String,
    pub target_directory: String,
    pub data_set_id: String,
    pub generation: u64,
    pub file_count: u64,
    pub total_bytes: u64,
    pub expires_at: String,
    pub activities: Vec<Activity>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum MaintenanceKind {
    #[serde(rename = "none")]
    None,
    #[serde(rename = "migration")]
    Migration,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum MaintenancePhase {
    #[serde(rename = "idle")]
    Idle,
    #[serde(rename = "preparing")]
    Preparing,
    #[serde(rename = "flushing")]
    Flushing,
    #[serde(rename = "closing")]
    Closing,
    #[serde(rename = "waitingForExit")]
    WaitingForExit,
    #[serde(rename = "copying")]
    Copying,
    #[serde(rename = "validating")]
    Validating,
    #[serde(rename = "committing")]
    Committing,
    #[serde(rename = "handedOff")]
    HandedOff,
    #[serde(rename = "succeeded")]
    Succeeded,
    #[serde(rename = "failed")]
    Failed,
    #[serde(rename = "unknown")]
    Unknown,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MaintenanceState {
    pub operation_id: Option<String>,
    pub revision: u64,
    pub kind: MaintenanceKind,
    pub phase: MaintenancePhase,
    pub shutdown_started: bool,
    pub writes_frozen: bool,
    pub source_directory: Option<String>,
    pub target_directory: Option<String>,
    pub completed_files: u64,
    pub total_files: u64,
    pub issue: Option<DesktopIssue>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdatePreferences {
    pub auto_check: bool,
    pub auto_download: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateRelease {
    pub release_id: String,
    pub version: String,
    pub notes: String,
    pub published_at: Option<String>,
    pub release_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum UpdatePhase {
    #[serde(rename = "unavailable")]
    Unavailable,
    #[serde(rename = "idle")]
    Idle,
    #[serde(rename = "checking")]
    Checking,
    #[serde(rename = "upToDate")]
    UpToDate,
    #[serde(rename = "available")]
    Available,
    #[serde(rename = "downloading")]
    Downloading,
    #[serde(rename = "ready")]
    Ready,
    #[serde(rename = "installing")]
    Installing,
    #[serde(rename = "error")]
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum UpdateErrorCode {
    #[serde(rename = "offline")]
    Offline,
    #[serde(rename = "signature")]
    Signature,
    #[serde(rename = "compatibility")]
    Compatibility,
    #[serde(rename = "activeSessions")]
    ActiveSessions,
    #[serde(rename = "installFailed")]
    InstallFailed,
    #[serde(rename = "cancelled")]
    Cancelled,
    #[serde(rename = "unavailable")]
    Unavailable,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateActiveSession {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateError {
    pub code: UpdateErrorCode,
    pub message: String,
    pub detail: Option<String>,
    pub active_sessions: Vec<UpdateActiveSession>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateState {
    pub operation_id: Option<String>,
    pub revision: u64,
    pub phase: UpdatePhase,
    pub release: Option<UpdateRelease>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub checked_at: Option<String>,
    pub error: Option<UpdateError>,
    pub just_updated_from: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSnapshot {
    pub revision: u64,
    pub version: String,
    pub platform: String,
    pub architecture: String,
    pub development: bool,
    pub storage: StorageInfo,
    pub capabilities: DesktopCapabilities,
    pub maintenance: MaintenanceState,
    pub update: UpdateState,
    pub update_preferences: UpdatePreferences,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum FlushReason {
    #[serde(rename = "migration")]
    Migration,
    #[serde(rename = "update")]
    Update,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlushRequest {
    pub operation_id: String,
    pub nonce: String,
    pub reason: FlushReason,
    pub timeout_milliseconds: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartupAcknowledgeInput {
    pub data_set_id: String,
    pub generation: u64,
    pub profile_ready: bool,
    pub message: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrationPrepareInput {
    pub target_directory: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrationStartInput {
    pub plan_id: String,
    pub stop_active: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FlushAcknowledgeInput {
    pub operation_id: String,
    pub nonce: String,
    pub saved: bool,
    pub blockers: Vec<Activity>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseInput {
    pub release_id: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateInstallInput {
    pub release_id: String,
    pub force_stop: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetainedCopyInput {
    pub index: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileOpenInput {
    pub path: String,
    pub program: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileExportInput {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstalledEditor {
    pub name: String,
    pub path: String,
}

pub type InstalledEditors = Vec<InstalledEditor>;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetOverlayProcessMetric {
    pub pid: u64,
    pub name: String,
    pub cpu_tenths: u64,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetOverlayPerfSnapshot {
    pub total_cpu_tenths: u64,
    pub total_memory_bytes: u64,
    pub process_count: u64,
    pub processes: Vec<PetOverlayProcessMetric>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum PetOverlayActionKind {
    #[serde(rename = "refreshSessions")]
    RefreshSessions,
    #[serde(rename = "setCopyMode")]
    SetCopyMode,
    #[serde(rename = "requestPerfSample")]
    RequestPerfSample,
    #[serde(rename = "openSession")]
    OpenSession,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetOverlayActionInput {
    pub action: PetOverlayActionKind,
    pub source: Option<String>,
    pub copy_mode: Option<String>,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetRegionRect {
    pub left: u64,
    pub top: u64,
    pub right: u64,
    pub bottom: u64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetOverlayRegionInput {
    pub rectangles: Vec<PetRegionRect>,
    pub full: Option<bool>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetOverlayAvoidFullscreenInput {
    pub enabled: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetOverlayPowerState {
    pub on_ac: bool,
    pub known: bool,
}
