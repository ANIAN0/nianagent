import { RunPolicyField } from "./plugin-runtime-panel"
import { pluginState } from "./plugin-settings-state"
import { useEffect, useState, type ComponentType } from "react"
import { PageErrorBoundary } from "@/components/feedback/page-error-boundary"
import type { PluginPageProps } from "./plugin-api"
import { invoke, isTauri } from "@tauri-apps/api/core"
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  Info,
  ShieldCheck,
} from "lucide-react"
import { cn } from "cn"
import type {
  PluginDescriptor,
  PluginPackageTask,
  RpcRequests,
  RpcResults,
  WorkbenchRecovery,
} from "@/contracts/rpc.generated"
import { rpcCall } from "@/lib/rpc/client"
import { notifyToast } from "@/components/ui/notification-toast"
import { openLocalPluginUrl } from "./plugin-web"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { Field, FieldLabel } from "@/components/ui/field"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { feedbackFromError } from "@/lib/operation-issue"
import {
  PluginConfigForm,
  pluginConfigurationErrors,
} from "./plugin-config-form"
import {
  PluginEnableSwitch,
  PluginIcon,
  PluginOpenButton,
} from "./plugin-manager-ui"
import {
  pluginLaunchTarget,
  refreshBrowserPlugins,
  runPluginAction,
  usePluginStore,
  type ActionKind,
} from "./plugin-store"
import {
  configurationReadable,
  draftChanged,
  readConfigurationDraft,
  repositoryUrl,
  taskLabel,
  visiblePluginMessage,
  type ConfigurationDraft,
} from "./plugin-settings-state"
import { useWorkbenchDependency } from "./plugin-workbench-link"

const capabilityLabels = new Map([
  ["storage", "读写插件专用存储"],
  ["secrets", "管理插件专用密钥"],
  ["processes", "启动和管理本地进程"],
  ["processes.closeExec", "在关闭时执行清理命令"],
  ["projects.read", "读取项目列表"],
  ["projects.write", "注册和注销项目"],
  ["materials", "读取和准备会话素材"],
  ["mcp.manage", "管理和验证 MCP 配置"],
  ["workbench.host", "托管共享工作台服务"],
  ["diagnostics.write", "写入诊断日志"],
  ["desktop.selection", "读取当前选区"],
  ["desktop.capture", "截取屏幕区域"],
  ["desktop.hotkey", "注册全局快捷键"],
  ["desktop.overlay", "管理桌面浮窗和活动订阅"],
  ["desktop.clipboard", "订阅剪贴板文本"],
  ["desktop.notification", "发送桌面提醒"],
  ["desktop.dialog", "打开文件和目录选择器"],
  ["web.files", "查看、打开和导出会话产物"],
  ["web.runtimeSnapshot", "读取插件运行状态快照"],
])

function useWorkbenchService(id: string, enabled: boolean) {
  const [status, setStatus] = useState<RpcResults["pluginWorkbenchService"]>()
  const [recovery, setRecovery] = useState<WorkbenchRecovery | null>(null)
  const [portEdit, setPortEdit] = useState<string>()
  const [error, setError] = useState("")
  const catalogRevision = usePluginStore((state) => state.catalogRevision)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    void rpcCall("pluginWorkbenchService", { action: "status" }, signal).then(
      (next) => {
        if (!signal.aborted) {
          setStatus(next)
          setError("")
        }
      },
      (failure) => {
        if (!signal.aborted)
          setError(feedbackFromError(failure, "无法读取工作台状态。").message)
      }
    )
    void rpcCall("pluginWorkbenchRecovery", { action: "status" }, signal).then(
      ({ pending }) => {
        if (!signal.aborted) setRecovery(pending)
      },
      () => {}
    )
    return () => controller.abort()
  }, [enabled, catalogRevision, refresh])
  const operate = async (input: RpcRequests["pluginWorkbenchService"]) => {
    setError("")
    try {
      await runPluginAction(id, "workbenchService", async () => {
        const next = await rpcCall("pluginWorkbenchService", input)
        setStatus(
          input.action === "reload"
            ? await rpcCall("pluginWorkbenchService", { action: "status" })
            : next
        )
        if (input.action === "save") setPortEdit(undefined)
      })
    } catch (failure) {
      setError(feedbackFromError(failure, "工作台操作未完成。").message)
    }
  }
  const recover = async (action: "restore" | "resume") => {
    if (!recovery) return
    setError("")
    try {
      await runPluginAction(id, "workbenchService", async () => {
        const next = await rpcCall("pluginWorkbenchRecovery", {
          action,
          transactionId: recovery.transactionId,
        })
        setRecovery(next.pending)
        setRefresh((value) => value + 1)
        refreshBrowserPlugins()
      })
    } catch (failure) {
      setError(feedbackFromError(failure, "恢复工作台未完成。").message)
    }
  }
  return {
    status,
    recovery,
    portEdit,
    setPortEdit,
    error,
    operate,
    recover,
    reloadStatus: () => setRefresh((value) => value + 1),
  }
}

function ConfigurationEditor({
  plugin,
  pending,
  draft,
  onDraft,
  onSave,
}: {
  plugin: PluginDescriptor
  pending: boolean
  draft: ConfigurationDraft
  onDraft: (draft: ConfigurationDraft) => void
  onSave: (draft: ConfigurationDraft) => void
}) {
  const saved = readConfigurationDraft(plugin)
  const schemaChanged = draft.savedSchema !== saved.savedSchema
  const dirty = draftChanged(draft)
  const errors = pluginConfigurationErrors(
    draft.schema,
    draft.configuration,
    draft.jsonText
  )
  if (!Object.keys(draft.schema.properties ?? {}).length && !draft.conflict)
    return null
  return (
    <section
      className="grid gap-4 rounded-xl border bg-card p-5"
      aria-labelledby="plugin-configuration-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          className="text-sm leading-5 font-semibold text-foreground"
          id="plugin-configuration-heading"
        >
          基础配置
        </h2>
        {dirty && !draft.conflict && (
          <span className="text-xs text-muted-foreground" role="status">
            有未保存的修改
          </span>
        )}
      </div>
      {!schemaChanged && (
        <PluginConfigForm
          id={plugin.id}
          schema={draft.schema}
          values={draft.configuration}
          jsonText={draft.jsonText}
          disabled={pending}
          onChange={(configuration, jsonText) =>
            onDraft({ ...draft, configuration, jsonText })
          }
        />
      )}
      {!!errors.length && (
        <ul
          className="flex list-disc flex-col gap-1 pl-4 text-xs leading-5 text-destructive"
          role="status"
        >
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
      <Separator />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={pending || !dirty || !!errors.length || draft.conflict}
          onClick={() => onSave(draft)}
        >
          保存配置
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending || !dirty}
          onClick={() => onDraft(saved)}
        >
          {draft.conflict ? "采用已保存配置" : "重置草稿"}
        </Button>
        {draft.conflict && !schemaChanged && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() =>
              onDraft({
                ...draft,
                source: saved.source,
                savedValue: saved.savedValue,
                conflict: false,
              })
            }
          >
            保留草稿并确认覆盖
          </Button>
        )}
      </div>
    </section>
  )
}

export function PluginDetail({
  plugin,
  pending,
  draft,
  task,
  webError,
  readError,
  developerMode,
  local,
  ownsConfiguration,
  hasSettingsPage,
  settingsPage: SettingsPage,
  onBack,
  onDraft,
  onSave,
  onToggle,
  onPackage,
  onRemove,
  onOpen,
  onOpenPlugin,
  onSettingsError,
  onMarket,
  onRefresh,
}: {
  plugin: PluginDescriptor
  pending?: ActionKind
  draft?: ConfigurationDraft
  task?: PluginPackageTask
  webError?: string
  readError?: string
  developerMode: boolean
  local: boolean
  ownsConfiguration?: boolean
  hasSettingsPage?: boolean
  settingsPage?: ComponentType<PluginPageProps>
  onBack: () => void
  onDraft: (draft: ConfigurationDraft) => void
  onSave: (draft: ConfigurationDraft) => void
  onToggle: (enabled: boolean) => void
  onPackage: (action: "install" | "update" | "cancel") => void
  onRemove: () => void
  onOpen: () => void
  onOpenPlugin?: (pluginId: string) => void
  onSettingsError?: (error: Error) => void
  onMarket: () => void
  onRefresh: () => void
}) {
  const busy = !!pending || !!taskLabel(task)
  const page = pluginLaunchTarget(plugin)
  const service =
    local && !!plugin.workbenchService && plugin.state === "active"
  const workbench = useWorkbenchService(plugin.id, service)
  const port = workbench.portEdit ?? String(workbench.status?.port ?? "")
  const portNumber = Number(port)
  const readable = configurationReadable(plugin)
  const configuration = readable
    ? (draft ?? readConfigurationDraft(plugin))
    : undefined
  const repository = repositoryUrl(plugin.ui?.repository)
  const capabilities = [
    ...new Set([
      ...(plugin.capabilities?.backend ?? []),
      ...(plugin.capabilities?.web ?? []),
    ]),
  ]
  const callers = plugin.capabilities?.interPluginCall ?? []
  const pluginsById = usePluginStore((state) => state.pluginsById)
  const dependencies = plugin.dependencies ?? []
  const needsWorkbench = dependencies.includes("moon-workbench")
  const workbenchDependency = useWorkbenchDependency(
    needsWorkbench && !pluginsById["moon-workbench"]?.installed
  )
  const workbenchDevReady = Boolean(
    workbenchDependency.status?.developmentConnected
  )
  const missingDependencies = dependencies.filter(
    (id) =>
      !pluginsById[id]?.installed &&
      !(id === "moon-workbench" && workbenchDevReady)
  )
  const missingDependency = missingDependencies.length > 0
  const source = pluginState(plugin).development
    ? "开发版"
    : plugin.installedBuildId || plugin.workbenchService
      ? "已安装正式版"
      : { local: "本地来源", npm: "npm", git: "Git" }[plugin.sourceKind]

  const messages: { tone: "destructive" | "warning" | "info"; text: string }[] =
    []
  const add = (tone: (typeof messages)[number]["tone"], text?: string) => {
    if (!text) return
    const visible = visiblePluginMessage(text, developerMode)
    if (!messages.some((item) => item.text === visible))
      messages.push({ tone, text: visible })
  }
  if (plugin.state === "incompatible")
    add("warning", "版本不兼容，请更新或重新安装")
  else add(plugin.state === "failed" ? "destructive" : "warning", plugin.error)
  if (plugin.state === "failed" && !plugin.error)
    add("destructive", "插件启动失败。")
  add("warning", readError && `插件状态尚未确认。 ${readError}`)
  add("destructive", webError && "插件界面未能加载，可重新读取插件状态。")
  if (plugin.capabilityDenied?.length)
    add(
      "destructive",
      `未获授以下能力：${plugin.capabilityDenied.map((id) => capabilityLabels.get(id) ?? id).join("、")}。`
    )
  if (!readable && plugin.state !== "incompatible")
    add("warning", "插件配置无法解析，已保留原配置。")
  if (draft?.conflict)
    add(
      "warning",
      draft.savedSchema !== configuration?.savedSchema ||
        (readable &&
          draft.savedSchema !== readConfigurationDraft(plugin).savedSchema)
        ? "配置结构已更新，草稿已保留。采用已保存配置后可继续编辑。"
        : "已保存配置发生变化，草稿仍保留。"
    )
  if (plugin.integrityChanged) add("warning", "插件来源自导入后已发生变化。")
  if (plugin.restartRequired) add("warning", "重新启动 Moon 后应用插件变更。")
  if (plugin.buildIssue && (developerMode || !plugin.development))
    add(
      "warning",
      `${plugin.buildIssue.summary} ${plugin.buildIssue.recovery}`.trim()
    )
  if (developerMode) {
    add("warning", plugin.buildError)
    add("warning", plugin.waitingBuild)
  } else if (plugin.candidateBuildId) add("info", "已有待应用的插件更新。")
  if (missingDependency)
    add(
      "warning",
      `此插件所需的依赖尚未全部安装（缺少：${missingDependencies.map((id) => pluginsById[id]?.name || id).join("、")}）。`
    )
  if (
    !page &&
    plugin.state === "active" &&
    !service &&
    plugin.businessState &&
    plugin.businessState !== "按需启动" &&
    plugin.businessState !== "进程已就绪"
  )
    add("info", plugin.businessState)
  if (service) {
    add("destructive", workbench.error)
    add("destructive", workbench.status?.issue)
    add("warning", workbench.status?.logIssue)
    add("warning", workbench.recovery?.reason)
  }
  const tone = messages.some((item) => item.tone === "destructive")
    ? "destructive"
    : messages.some((item) => item.tone === "warning")
      ? "warning"
      : "info"

  const canPackageUpdate =
    !plugin.buildId &&
    (plugin.sourceKind === "npm" || plugin.sourceKind === "git")
  const canRemove =
    !plugin.repositoryMode && (plugin.removableBuild || !plugin.buildId)
  const showFooter =
    local && (Boolean(taskLabel(task)) || canPackageUpdate || canRemove)
  const summary = plugin.ui?.summary || plugin.description

  return (
    <article className="grid min-w-0 gap-5" aria-label={plugin.name}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-1.5 justify-self-start text-muted-foreground hover:text-foreground"
        onClick={onBack}
      >
        <ArrowLeft data-icon="inline-start" />
        返回插件
      </Button>

      <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
        <div className="flex min-w-0 flex-1 items-center gap-3.5">
          <PluginIcon icon={plugin.ui?.icon} plugin={plugin} size="lg" />
          <div className="min-w-0 flex-1">
            <h1 className="text-xl leading-7 font-semibold [overflow-wrap:anywhere] text-foreground">
              {plugin.name}
            </h1>
            {summary && (
              <p className="mt-0.5 text-sm leading-5 text-muted-foreground">
                {summary}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {page && (
            <>
              <PluginOpenButton
                variant="default"
                external={
                  page.host === "workbench" ||
                  page.host === "native" ||
                  page.host === "local"
                }
                pending={
                  pending === "openWorkbench" ||
                  pending === "openApplication" ||
                  pending === "openLocal"
                }
                disabled={busy}
                onClick={onOpen}
              />
              <Separator
                orientation="vertical"
                className="h-4 data-vertical:self-center"
              />
            </>
          )}
          <PluginEnableSwitch
            plugin={plugin}
            pending={pending}
            task={task}
            onToggle={onToggle}
          />
        </div>
      </header>

      {local && <RunPolicyField plugin={plugin} disabled={busy} />}
      {!!messages.length && (
        <Alert
          variant={
            tone === "destructive"
              ? "destructive"
              : tone === "warning"
                ? "warning"
                : "default"
          }
          role={tone === "info" ? "status" : "alert"}
        >
          {tone === "destructive" ? (
            <AlertCircle />
          ) : tone === "warning" ? (
            <AlertTriangle />
          ) : (
            <Info />
          )}
          <AlertTitle>
            {tone === "destructive"
              ? "操作或运行异常"
              : tone === "warning"
                ? "需要处理"
                : "运行信息"}
          </AlertTitle>
          <AlertDescription className="grid gap-3 break-words">
            {messages.length === 1 ? (
              <p>{messages[0].text}</p>
            ) : (
              <ul className="grid list-disc gap-1 pl-4">
                {messages.map(({ text }) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            )}
            {(readError ||
              webError ||
              (local &&
                (missingDependency || plugin.state === "incompatible")) ||
              (service && (workbench.recovery || workbench.error))) && (
              <div className="flex flex-wrap gap-2">
                {(readError || webError) && (
                  <Button variant="outline" size="sm" onClick={onRefresh}>
                    重新读取插件
                  </Button>
                )}
                {local &&
                  (missingDependency || plugin.state === "incompatible") && (
                    <Button variant="outline" size="sm" onClick={onMarket}>
                      查看插件市场
                    </Button>
                  )}
                {service && workbench.recovery && (
                  <>
                    {workbench.recovery.canRestore && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void workbench.recover("restore")}
                      >
                        恢复备份
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void workbench.recover("resume")}
                    >
                      重试更新
                    </Button>
                  </>
                )}
                {service && workbench.error && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={workbench.reloadStatus}
                  >
                    重新读取工作台状态
                  </Button>
                )}
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}

      {service && (
        <section
          className="grid gap-4 rounded-xl border bg-card p-5"
          aria-label="工作台服务"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm leading-5 font-semibold text-foreground">
              工作台服务
            </h2>
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              role="status"
            >
              {pending === "workbenchService" ? (
                <>
                  <Spinner aria-hidden="true" />
                  处理中…
                </>
              ) : workbench.status ? (
                <>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 rounded-full",
                      workbench.status.running
                        ? "bg-status-success"
                        : "bg-muted-foreground/40"
                    )}
                  />
                  {workbench.status.running ? "运行中" : "已停止"} · 端口{" "}
                  {workbench.status.port}
                </>
              ) : workbench.error ? (
                "状态未知"
              ) : (
                "正在读取…"
              )}
            </span>
          </div>
          <form
            className="@container flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void workbench.operate({
                action: "save",
                port: portNumber,
                revision: workbench.status?.revision,
              })
            }}
          >
            <Field className="w-32 @max-[19rem]:w-full">
              <FieldLabel htmlFor="shared-workbench-port">
                工作台端口
              </FieldLabel>
              <Input
                id="shared-workbench-port"
                variant="compact"
                type="number"
                min={1024}
                max={65535}
                required
                disabled={busy || !workbench.status}
                value={port}
                onChange={(event) => workbench.setPortEdit(event.target.value)}
              />
            </Field>
            <Button
              type="submit"
              variant="outline"
              disabled={
                busy ||
                workbench.status?.revision === undefined ||
                !Number.isInteger(portNumber) ||
                portNumber < 1024 ||
                portNumber > 65535 ||
                workbench.status.port === portNumber
              }
            >
              保存端口
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !workbench.status}
              onClick={() => void workbench.operate({ action: "reload" })}
            >
              重启服务
            </Button>
          </form>
        </section>
      )}

      {SettingsPage && (
        <div
          className="min-w-0"
          data-moon-plugin-root={plugin.webPluginId || plugin.id}
        >
          <PageErrorBoundary
            key={`${plugin.id}:${plugin.webGeneration ?? plugin.generation}`}
            title={`${plugin.name} 设置未能显示`}
            onError={(error) => onSettingsError?.(error)}
          >
            <SettingsPage pluginId={plugin.id} openPlugin={onOpenPlugin} />
          </PageErrorBoundary>
        </div>
      )}

      {configuration &&
        !(
          ownsConfiguration &&
          (hasSettingsPage ? Boolean(SettingsPage) && !webError : Boolean(page))
        ) && (
          <ConfigurationEditor
            plugin={plugin}
            pending={busy}
            draft={configuration}
            onDraft={onDraft}
            onSave={onSave}
          />
        )}

      <section
        className="grid gap-4 rounded-xl border bg-card p-5"
        aria-label="权限与信息"
      >
        <h2 className="text-sm leading-5 font-semibold text-foreground">
          信息与权限
        </h2>
        <dl className="grid grid-cols-[80px_minmax(0,1fr)] items-start gap-x-5 gap-y-3 text-sm leading-6 [&_dt]:text-muted-foreground">
          <dt>版本</dt>
          <dd className="tabular-nums">
            {plugin.version ? `v${plugin.version}` : "—"}
          </dd>
          <dt>来源</dt>
          <dd>{source}</dd>
          {repository && (
            <>
              <dt>仓库</dt>
              <dd>
                <a
                  href={repository}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(event) => {
                    if (!isTauri()) return
                    event.preventDefault()
                    const open = repository.startsWith("https://")
                      ? invoke("open_authorization_url", { url: repository })
                      : openLocalPluginUrl(repository)
                    void open.catch(() => {
                      notifyToast("无法打开插件仓库链接", {
                        tone: "error",
                        actions: repository,
                      })
                    })
                  }}
                  className="inline-flex items-center gap-1 text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
                >
                  打开插件仓库
                  <ExternalLink className="size-3 text-muted-foreground" />
                </a>
              </dd>
            </>
          )}
          {!!dependencies.length && (
            <>
              <dt>依赖</dt>
              <dd>
                {dependencies
                  .map((id) => pluginsById[id]?.name ?? id)
                  .join("、")}
              </dd>
            </>
          )}
          <dt>声明权限</dt>
          <dd>
            {capabilities.length || callers.length ? (
              <ul className="flex flex-wrap items-center gap-1.5">
                {capabilities.map((id) => (
                  <li key={id}>
                    <Badge variant="secondary" title={id}>
                      <ShieldCheck
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      {capabilityLabels.get(id) ?? id}
                    </Badge>
                  </li>
                ))}
                {callers.map((id) => (
                  <li key={`call:${id}`}>
                    <Badge variant="secondary">
                      <ShieldCheck
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      调用 {pluginsById[id]?.name ?? id}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-muted-foreground">无特殊权限</span>
            )}
          </dd>
        </dl>
      </section>

      {showFooter && (
        <footer className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm leading-5 font-medium text-foreground">
              管理插件
            </h2>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
              {plugin.removableBuild
                ? "卸载将停用插件并移除安装版本，保留配置和业务数据。"
                : plugin.sourceKind === "local"
                  ? "移除仅从列表取消登记，本地原文件会保留。"
                  : "可在此更新或移除当前插件来源。"}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {taskLabel(task) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!!pending || task?.phase !== "running"}
                onClick={() => onPackage("cancel")}
              >
                {task?.phase === "running" ? "取消任务" : taskLabel(task)}
              </Button>
            ) : (
              <>
                {canPackageUpdate && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      onPackage(plugin.installed ? "update" : "install")
                    }
                  >
                    {plugin.installed ? "更新插件" : "安装插件"}
                  </Button>
                )}
                {canRemove && (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={busy}
                    onClick={onRemove}
                  >
                    {plugin.installed ? "卸载插件" : "移除来源"}
                  </Button>
                )}
              </>
            )}
          </div>
        </footer>
      )}
    </article>
  )
}
