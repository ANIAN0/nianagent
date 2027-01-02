import { PluginRuntimePanel } from "./plugin-runtime-panel"
import { useEffect, useState } from "react"
import {
  ArrowLeft,
  GripVertical,
  Star,
  MoreHorizontal,
  RefreshCw,
  Settings,
  Upload,
} from "lucide-react"
import type {
  PluginDescriptor,
  PluginPackageTask,
} from "@/contracts/rpc.generated"
import { isRemoteWeb } from "@/lib/rpc/remote-transport"
import { rpcCall } from "@/lib/rpc/client"
import {
  feedbackFromError,
  type FeedbackDescription,
} from "@/lib/operation-issue"
import { profileLocalStorage } from "@/lib/rpc/profile-storage"
import { Checkbox } from "@/components/ui/checkbox"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { Field, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty"
import { PageErrorBoundary } from "@/components/feedback/page-error-boundary"
import { dismissToast, notifyToast } from "@/components/ui/notification-toast"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { pluginWebGeneration } from "./plugin-web"
import { pluginConfigurationErrors } from "./plugin-config-form"
import {
  applyPlugin,
  changePluginView,
  closePluginDraftGuard,
  configurePlugin,
  consumePluginTarget,
  pluginLaunchTarget,
  getPluginDescriptor,
  getPluginModule,
  guardPluginDraft,
  navigatePlugin,
  openPluginEntry,
  openPluginSettings,
  openNavigationTarget,
  packagePlugin,
  refreshPlugins,
  reportPluginRenderFailure,
  setPluginDraft,
  settingsPluginPage,
  usePluginStore,
  type ActionKind,
  type PluginTab,
  type StatusFilter,
} from "./plugin-store"
import { PluginDeveloper, uninstallPluginBuild } from "./plugin-developer"
import { PluginDetail } from "./plugin-detail"
import { useWorkbenchDependency } from "./plugin-workbench-link"
import { PluginDistribution, type PublicationRequest } from "./plugin-market"
import {
  HiddenPluginSelection,
  PluginEnableSwitch,
  PluginIcon,
  PluginOpenButton,
  PluginSearch,
  PluginStatusTag,
  type PluginStatusTone,
} from "./plugin-manager-ui"
import {
  pluginIdentity as stable,
  pluginState,
  needsBase,
  isBase,
  configurationReadable,
  draftChanged,
  pluginNormalizedStatus,
  readConfigurationDraft,
  taskLabel,
  visiblePluginMessage,
  type ConfigurationDraft,
} from "./plugin-settings-state"

function PluginWorkspacePage({
  plugin,
  pageId,
  onBack,
  onConfig,
  onOpen,
}: {
  plugin: PluginDescriptor
  pageId: string
  onBack: () => void
  onConfig: () => void
  onOpen: (id: string) => void
}) {
  const pages = plugin.contributions.filter(
    (page) =>
      page.kind === "page" &&
      page.host === "app" &&
      (page.role !== "settings" || page.id === pageId) &&
      (!isRemoteWeb() || page.remote)
  )
  const page =
    pages.find(({ id }) => id === pageId) ??
    pages.find((page) => page.default) ??
    pages[0]
  const Page = getPluginModule(plugin)?.pages?.find(
    ({ id }) => id === page?.id
  )?.component
  const target = usePluginStore((state) => state.navigationTarget)
  const navigation =
    target?.pluginId === plugin.id && target.pageId === page?.id
      ? target
      : undefined
  useEffect(() => {
    if (navigation && Page) consumePluginTarget(navigation)
  }, [navigation, Page])

  return (
    <section
      className="flex min-h-0 w-full min-w-0 flex-1 flex-col"
      aria-label="插件工作区"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b bg-background px-4 max-md:pl-14">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" className="-ml-2 shrink-0" onClick={onBack}>
            <ArrowLeft data-icon="inline-start" />
            返回插件
          </Button>
          <Separator
            orientation="vertical"
            className="h-4 shrink-0 data-vertical:self-center"
          />
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {plugin.name}
          </span>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          aria-label="插件配置"
          title="插件设置"
          onClick={onConfig}
        >
          <Settings />
        </Button>
      </header>
      <div
        className="min-h-0 w-full min-w-0 flex-1 overflow-y-auto"
        data-moon-plugin-root={plugin.webPluginId || plugin.id}
      >
        <div className="plugin-settings">
          {pages.length > 1 && page && (
            <Tabs
              value={page.id}
              onValueChange={(id) =>
                navigatePlugin({
                  kind: "workspace",
                  pluginId: plugin.id,
                  pageId: id,
                })
              }
            >
              <TabsList aria-label={`${plugin.name}页面`}>
                {pages.map(({ id, title }) => (
                  <TabsTrigger key={id} value={id}>
                    {title}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          {Page && plugin.state === "active" ? (
            <PageErrorBoundary
              key={`${plugin.id}:${pluginWebGeneration(plugin)}:${page?.id}`}
              title={`${plugin.name} 页面渲染异常`}
              description="插件界面遇到未捕获错误，已保存的数据不受影响。"
              onError={(error) => reportPluginRenderFailure(plugin, error)}
            >
              <Page
                pluginId={plugin.id}
                openPlugin={onOpen}
                navigationTarget={navigation}
              />
            </PageErrorBoundary>
          ) : (
            <div className="flex flex-1 items-center justify-center p-6">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {plugin.state === "active"
                      ? "插件页面暂时无法显示"
                      : "插件当前未启用"}
                  </EmptyTitle>
                </EmptyHeader>
                {plugin.state === "active" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void refreshPlugins().catch(() => {})}
                  >
                    重新读取
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={onConfig}>
                    前往插件设置
                  </Button>
                )}
              </Empty>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

async function savePluginConfiguration(
  plugin: PluginDescriptor,
  draft: ConfigurationDraft,
  enabled = plugin.enabled
) {
  const saved = await configurePlugin({
    id: plugin.id,
    revision: plugin.revision,
    enabled,
    configuration: JSON.stringify(draft.configuration),
  })
  if (getPluginDescriptor(plugin.id)?.revision === saved.revision)
    setPluginDraft(plugin.id, readConfigurationDraft(saved))
}

function PluginDraftGuard({ developerMode }: { developerMode: boolean }) {
  const {
    draftGuard: guard,
    pluginsById,
    draftsByPluginId,
    pendingByPluginId,
  } = usePluginStore((state) => state)
  const [error, setError] = useState("")
  if (!guard) return null
  const plugin = pluginsById[guard.pluginId]
  const draft = draftsByPluginId[guard.pluginId]
  const pending = !!pendingByPluginId[guard.pluginId]
  const saveAllowed =
    plugin &&
    draft &&
    !draft.conflict &&
    !pluginConfigurationErrors(
      draft.schema,
      draft.configuration,
      draft.jsonText
    ).length
  const close = () => {
    setError("")
    closePluginDraftGuard()
  }
  const proceed = async (decision: "save" | "keep" | "discard") => {
    setError("")
    try {
      if (decision === "discard" && plugin && configurationReadable(plugin))
        setPluginDraft(plugin.id, readConfigurationDraft(plugin))
      if (decision === "save") {
        if (!saveAllowed) return
        if (guard.toggling) await guard.proceed(draft)
        else {
          await savePluginConfiguration(plugin, draft)
          await guard.proceed()
        }
      } else await guard.proceed()
      close()
    } catch (failure) {
      setError(
        visiblePluginMessage(
          feedbackFromError(failure, "未能保存插件配置。").message,
          developerMode
        )
      )
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close()
      }}
    >
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>插件配置有未保存的修改</DialogTitle>
          <DialogDescription>
            {guard.toggling
              ? "保存或放弃当前草稿后再切换插件状态。"
              : "离开前可保存配置，也可以保留草稿以便稍后继续编辑。"}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter className="flex-wrap gap-2">
          <Button variant="ghost" disabled={pending} onClick={close}>
            取消
          </Button>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => void proceed("discard")}
          >
            放弃草稿
          </Button>
          {!guard.toggling && (
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => void proceed("keep")}
            >
              保留草稿并离开
            </Button>
          )}
          <Button
            disabled={pending || !saveAllowed}
            onClick={() => void proceed("save")}
          >
            保存并继续
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const filters = new Map<StatusFilter, string>([
  ["all", "全部"],
  ["enabled", "已启用"],
  ["issue", "异常"],
  ["pending", "不兼容或待更新"],
])

function resolveRowStatus(
  plugin: PluginDescriptor,
  task: PluginPackageTask | undefined,
  updateAvailable: boolean,
  pending?: ActionKind
): { tone: PluginStatusTone; label: string; title?: string } | undefined {
  if (pending === "configure")
    return { tone: "pending", label: "正在应用配置…" }
  const status = pluginNormalizedStatus(plugin, task)
  if (status.tone === "destructive")
    return { tone: "destructive", label: status.label }
  if (status.tone === "warning")
    return {
      tone: "warning",
      label: status.label,
      title:
        plugin.state === "incompatible"
          ? "版本不兼容，请更新或重新安装"
          : undefined,
    }
  if (status.tone === "pending") return { tone: "pending", label: status.label }
  if (plugin.integrityChanged) return { tone: "warning", label: "来源变更" }
  if (updateAvailable) return { tone: "update", label: "可更新" }
  if (!plugin.enabled) return { tone: "muted", label: "已停用" }
  return undefined
}

function PluginInstalledRow({
  plugin,
  pending,
  task,
  updateAvailable,
  managing,
  onUpdate,
  onRemove,
  onOpen,
  onConfig,
  onToggle,
}: {
  plugin: PluginDescriptor
  pending?: ActionKind
  task?: PluginPackageTask
  updateAvailable: boolean
  managing: boolean
  onUpdate?: () => void
  onRemove?: () => void
  onOpen: () => void
  onConfig: () => void
  onToggle: (enabled: boolean) => void
}) {
  const page = pluginLaunchTarget(plugin)
  const busy = !!pending || !!taskLabel(task)
  const badge = resolveRowStatus(plugin, task, updateAvailable, pending)
  const summary = plugin.ui?.summary || plugin.description
  const handleRowClick = () => {
    if (managing) return
    if (page) {
      if (!busy) onOpen()
      return
    }
    onConfig()
  }

  return (
    <article
      data-managing={managing || undefined}
      className="group flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-3 transition-colors hover:bg-muted/40 data-[managing]:cursor-default data-[managing]:pl-1"
      aria-label={plugin.name}
      onClick={handleRowClick}
    >
      <div className="flex min-w-0 flex-1 basis-32 items-center gap-3">
        <div className="contents @max-md:group-data-[managing]:hidden">
          <PluginIcon icon={plugin.ui?.icon} plugin={plugin} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              title={plugin.name}
              className="truncate text-sm leading-5 font-medium text-foreground"
            >
              {plugin.name}
            </h2>
            {pluginState(plugin).development && (
              <PluginStatusTag tone="dev" label="开发版" />
            )}
            {badge && (
              <PluginStatusTag
                tone={badge.tone}
                label={badge.label}
                title={badge.title}
              />
            )}
          </div>
          {summary && (
            <p
              className="mt-0.5 line-clamp-1 text-xs leading-5 text-muted-foreground"
              title={summary}
            >
              {summary}
            </p>
          )}
        </div>
      </div>

      <div
        className="flex shrink-0 items-center gap-2 @max-md:group-data-[managing]:flex-col"
        onClick={(event) => event.stopPropagation()}
      >
        {!managing && page && (
          <PluginOpenButton
            variant="outline"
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
            disabled={!!pending || !!taskLabel(task)}
            onClick={onOpen}
          />
        )}
        {!page && !managing && (
          <Button size="sm" variant="outline" onClick={onConfig}>
            设置
          </Button>
        )}
        <PluginEnableSwitch
          plugin={plugin}
          pending={pending}
          task={task}
          onToggle={onToggle}
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`管理 ${plugin.name}`}
              >
                <MoreHorizontal />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={onConfig}>
                插件详情与设置
              </DropdownMenuItem>
              {onUpdate && (
                <DropdownMenuItem disabled={busy} onClick={onUpdate}>
                  更新正式版
                </DropdownMenuItem>
              )}
              {onRemove && (
                <DropdownMenuItem disabled={busy} onClick={onRemove}>
                  卸载…
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  )
}

function RemovePluginDialog({
  plugin,
  developerMode,
  onClose,
  onRemoved,
}: {
  plugin: PluginDescriptor
  developerMode: boolean
  onClose: () => void
  onRemoved?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FeedbackDescription>()
  const plugins = usePluginStore((state) => state.pluginsById)
  const dependents = plugin.workbenchService
    ? Object.values(plugins).filter(
        (item) =>
          item.id !== plugin.id &&
          (item.workbenchModule ||
            item.dependencies?.includes(plugin.stableId ?? plugin.id))
      )
    : []
  const uninstall = async () => {
    setBusy(true)
    setError(undefined)
    try {
      if (plugin.removableBuild) await uninstallPluginBuild(plugin)
      else {
        const task = await packagePlugin(plugin.id, "remove")
        if (task.phase !== "done")
          throw new Error(task.error || "卸载未完成，请重试。")
      }
      onClose()
      onRemoved?.()
    } catch (failure) {
      setError(feedbackFromError(failure, "卸载未完成，请重试。"))
    } finally {
      setBusy(false)
    }
  }
  const label = plugin.installed ? "卸载" : "移除"
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <AlertDialogContent
        aria-busy={busy}
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto"
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {label} {plugin.name}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {plugin.removableBuild
              ? pluginState(plugin).linked
                ? "将停用插件、移除正式版并解除开发关联。源码、配置和业务数据保留。"
                : "将停用插件并移除安装版本，保留插件配置和业务数据。"
              : plugin.sourceKind === "local"
                ? "将从列表移除此来源，原文件会保留。"
                : "将移除此来源及已安装的插件包。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {dependents.length > 0 && (
          <Alert>
            <AlertTitle>请先移除以下应用</AlertTitle>
            <AlertDescription className="wrap-anywhere">
              {dependents.map((item) => item.name).join("、")}
              。已停用的应用仍依赖此服务。
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive" data-code={error.code}>
            <AlertTitle>{label}失败</AlertTitle>
            <AlertDescription className="break-words">
              {visiblePluginMessage(error.message, developerMode)}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void uninstall()}
          >
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? `正在${label}…` : label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ImportPluginDialog({
  developerMode,
  onClose,
}: {
  developerMode: boolean
  onClose: () => void
}) {
  const [source, setSource] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const submit = async () => {
    const value = source.trim()
    if (!developerMode && !/^(?:npm:|git[:+@]|https?:\/\/)/i.test(value)) {
      setError("请输入 npm 包或 Git 仓库地址。")
      return
    }
    setBusy(true)
    setError("")
    try {
      const plugin = await rpcCall("pluginImport", { source: value })
      await applyPlugin(plugin)
      if (plugin.sourceKind !== "local")
        await packagePlugin(plugin.id, "install")
      onClose()
    } catch (failure) {
      setError(
        visiblePluginMessage(feedbackFromError(failure).message, developerMode)
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>导入外部插件</DialogTitle>
          <DialogDescription>
            添加 npm 包或 Git 仓库
            {developerMode ? "，也可输入本地绝对路径" : ""}。
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Field>
            <FieldLabel htmlFor="plugin-import-source">插件来源</FieldLabel>
            <Input
              id="plugin-import-source"
              variant="compact"
              placeholder={
                developerMode
                  ? "npm:... / https://... 或本地绝对路径"
                  : "npm:... 或 https://..."
              }
              value={source}
              onChange={(event) => setSource(event.target.value)}
              disabled={busy}
            />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" disabled={busy || !source.trim()}>
              {busy ? "正在导入…" : "添加来源"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type Layout = { pinned: string[]; order: string[] }
const layoutKey = "moon.plugin-manager.layout.v1"
function readLayout(): Layout {
  try {
    const value = JSON.parse(profileLocalStorage.getItem(layoutKey) || "null")
    if (
      Array.isArray(value?.pinned) &&
      Array.isArray(value?.order) &&
      [...value.pinned, ...value.order].every((id) => typeof id === "string")
    )
      return value
  } catch {
    /* A blocked storage area should not hide plugins. */
  }
  return { pinned: [], order: [] }
}

function PluginStatusCheck({
  pluginId,
  toastId,
  message,
}: {
  pluginId: string
  toastId: string
  message: string
}) {
  const [checking, setChecking] = useState(false)
  const [status, setStatus] = useState("")
  const check = async () => {
    setChecking(true)
    try {
      await refreshPlugins()
      const plugin = getPluginDescriptor(pluginId)
      setStatus(
        plugin
          ? `当前状态：${pluginNormalizedStatus(plugin).label}`
          : "当前列表中找不到该插件。"
      )
    } catch {
      setStatus("读取失败，请稍后再查。")
    } finally {
      setChecking(false)
    }
  }
  return (
    <>
      <span className="mt-1 block font-normal">{message}</span>
      <span className="block" role="status">
        {status}
      </span>
      <span className="mt-1 flex flex-wrap gap-x-4">
        <Button size="sm" variant="link" disabled={checking} onClick={check}>
          {checking ? "正在查询…" : "核对状态"}
        </Button>
        <Button size="sm" variant="link" onClick={() => dismissToast(toastId)}>
          关闭
        </Button>
      </span>
    </>
  )
}

export function PluginWorkbench({ active }: { active: boolean }) {
  const {
    entries,
    pluginsById,
    webModules,
    pendingByPluginId,
    tasks,
    ready,
    route,
    tab,
    query,
    statusFilter,
    developerMode,
    readError,
    configCorrupted,
    lifecycleError,
    marketCatalog,
    draftsByPluginId,
    draftGuard,
  } = usePluginStore((state) => state)
  const local = !isRemoteWeb()
  const development = local && developerMode
  const currentTab =
    (!local && tab !== "installed") || (tab === "developer" && !development)
      ? "installed"
      : tab
  const registered = entries.map(({ descriptor }) => descriptor)
  const plugins = registered.filter((p) => pluginState(p).usable)
  const applications = plugins.filter((p) => !isBase(p))
  const selected =
    route === "overview" ? undefined : pluginsById[route.pluginId]
  const [removeTarget, setRemoveTarget] = useState<PluginDescriptor>()
  const [importOpen, setImportOpen] = useState(false)
  const [recovering, setRecovering] = useState(false)
  const dependency = useWorkbenchDependency(
    active && local && route === "overview"
  )
  const [layout, setLayout] = useState(readLayout)
  // Retain the arrival order even when a later catalog refresh re-sorts entries.
  if (
    ready &&
    layout.order.length &&
    plugins.some((p) => !layout.order.includes(stable(p)))
  ) {
    setLayout({
      ...layout,
      order: [...new Set([...layout.order, ...plugins.map(stable)])],
    })
  }
  useEffect(() => {
    try {
      profileLocalStorage.setItem(layoutKey, JSON.stringify(layout))
    } catch {
      notifyToast("无法保存插件排序", { tone: "error" })
    }
  }, [layout])
  const [request, setRequest] = useState<PublicationRequest>([])
  const [managing, setManaging] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [changing, setChanging] = useState(false)
  const [failed, setFailed] = useState("")
  const [dropTarget, setDropTarget] = useState("")
  const rowAt = (x: number, y: number) =>
    document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-plugin-sort]")
      ?.dataset.pluginSort
  const guard = active && draftGuard && (
    <PluginDraftGuard developerMode={development} />
  )

  const apply = async (
    operation: () => Promise<unknown>,
    plugin?: PluginDescriptor
  ) => {
    try {
      await operation()
    } catch (failure) {
      const feedback = feedbackFromError(failure)
      const message = visiblePluginMessage(feedback.message, development)
      if (plugin && feedback.code === "result_unknown") {
        const id = `plugin-check:${plugin.id}`
        notifyToast(plugin.name, {
          id,
          tone: "warning",
          persistent: true,
          actions: (
            <PluginStatusCheck
              pluginId={plugin.id}
              toastId={id}
              message={message}
            />
          ),
        })
        return
      }
      notifyToast("插件操作未完成", { tone: "error", actions: message })
      if (feedback.recovery === "reload") void refreshPlugins()
    }
  }
  const toggle = (plugin: PluginDescriptor, enabled: boolean) => {
    const change = async (draft?: ConfigurationDraft) => {
      const current = getPluginDescriptor(plugin.id) ?? plugin
      if (draft) await savePluginConfiguration(current, draft, enabled)
      else
        await configurePlugin({
          id: current.id,
          revision: current.revision,
          enabled,
          configuration: current.configuration,
        })
    }
    if (draftChanged(draftsByPluginId[plugin.id]))
      guardPluginDraft(change, plugin.id, true)
    else void apply(change, plugin)
  }
  const showOverview = (next: PluginTab = "installed") =>
    guardPluginDraft(() => {
      navigatePlugin("overview")
      setRequest([])
      if (next !== "installed") changePluginView({ tab: next })
    })
  const showConfig = (id: string) =>
    guardPluginDraft(() => apply(() => openPluginSettings(id)))
  const openPlugin = (plugin: PluginDescriptor) => {
    const page = pluginLaunchTarget(plugin)
    if (!page) return
    const run = () =>
      apply(() =>
        openPluginEntry(plugin, {
          onSettings: (id) => navigatePlugin({ kind: "config", pluginId: id }),
        })
      )
    if (
      page.host === "workbench" ||
      page.host === "native" ||
      page.host === "local"
    )
      void run()
    else guardPluginDraft(run)
  }
  const refresh = () => void apply(refreshPlugins)

  if (selected && route !== "overview" && route.kind === "workspace") {
    return (
      <>
        <PluginWorkspacePage
          plugin={selected}
          pageId={route.pageId}
          onBack={() => showOverview()}
          onConfig={() => showConfig(selected.id)}
          onOpen={(id) => {
            const plugin = getPluginDescriptor(id)
            if (plugin && pluginLaunchTarget(plugin)) openPlugin(plugin)
            else if (plugin) showConfig(id)
          }}
        />
        {guard}
      </>
    )
  }

  if (selected) {
    const web = webModules[selected.id]
    const settingsContrib = settingsPluginPage(selected)
    const SettingsPage =
      selected.state === "active" && settingsContrib
        ? web?.module?.pages?.find(({ id }) => id === settingsContrib.id)
            ?.component
        : undefined
    return (
      <div
        key={`config:${selected.id}`}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="plugin-settings">
          <PluginDetail
            plugin={selected}
            pending={pendingByPluginId[selected.id]}
            draft={draftsByPluginId[selected.id]}
            task={tasks[selected.id]}
            readError={readError || lifecycleError}
            webError={web?.error || web?.runtimeError}
            developerMode={development}
            local={local}
            ownsConfiguration={Boolean(web?.module?.ownsConfiguration)}
            hasSettingsPage={Boolean(settingsContrib)}
            settingsPage={SettingsPage}
            onBack={() => showOverview()}
            onOpen={() => openPlugin(selected)}
            onOpenPlugin={(id) => {
              const plugin = getPluginDescriptor(id)
              if (plugin && pluginLaunchTarget(plugin)) openPlugin(plugin)
              else if (plugin) showConfig(id)
            }}
            onSettingsError={(error) =>
              reportPluginRenderFailure(selected, error)
            }
            onDraft={(draft) => setPluginDraft(selected.id, draft)}
            onSave={(draft) =>
              void apply(() => savePluginConfiguration(selected, draft))
            }
            onToggle={(enabled) => toggle(selected, enabled)}
            onPackage={(action) =>
              void apply(() => packagePlugin(selected.id, action))
            }
            onRemove={() => setRemoveTarget(selected)}
            onMarket={() => showOverview("market")}
            onRefresh={refresh}
          />
          {active && removeTarget && (
            <RemovePluginDialog
              key={removeTarget.id}
              plugin={removeTarget}
              developerMode={development}
              onClose={() => setRemoveTarget(undefined)}
              onRemoved={() => showOverview()}
            />
          )}
          {guard}
        </div>
      </div>
    )
  }

  const base = plugins.find(isBase)
  const group = (p: PluginDescriptor) =>
    layout.pinned.includes(stable(p))
      ? "常用"
      : needsBase(p)
        ? "工作台应用"
        : "独立插件"
  const order = [...new Set([...layout.order, ...plugins.map(stable)])]
  const move = (from: string, to: string) => {
    const source = plugins.find((p) => stable(p) === from)
    const target = plugins.find((p) => stable(p) === to)
    if (
      !source ||
      !target ||
      source === target ||
      group(source) !== group(target)
    )
      return
    const next = order.filter((id) => id !== from)
    next.splice(order.indexOf(to), 0, from)
    setLayout({ ...layout, order: next })
  }
  const batchToggle = async (enabled: boolean) => {
    const targets = plugins.filter(
      (p) => checked.includes(stable(p)) && p !== base
    )
    const errors: string[] = []
    const retry: string[] = []
    setChanging(true)
    try {
      for (const target of targets) {
        const current = getPluginDescriptor(target.id)
        if (
          !current ||
          (current.enabled === enabled &&
            !(enabled && current.state === "failed"))
        )
          continue
        try {
          if (draftChanged(draftsByPluginId[current.id]))
            throw new Error("请先处理未保存的配置")
          const result = await configurePlugin({
            id: current.id,
            revision: current.revision,
            enabled,
            configuration: current.configuration,
          })
          if (result.state === "failed")
            throw new Error("启动失败，请查看插件详情")
        } catch (error) {
          errors.push(target.name + "：" + feedbackFromError(error).message)
          retry.push(stable(target))
        }
      }
      setFailed(errors.join("；"))
      setChecked(retry)
    } finally {
      setChanging(false)
    }
  }
  const available = new Set(
    marketCatalog?.items
      .filter(
        ({ installed, update, compatible }) => installed && update && compatible
      )
      .map(({ id }) => id)
  )
  const hasUpdate = (plugin: PluginDescriptor) => available.has(stable(plugin))
  const text = query.trim().toLowerCase()
  const filtered = Boolean(text || statusFilter !== "all")
  const externalBase = dependency.status?.developmentConnected
  const baseReady =
    externalBase ||
    (base ? base.enabled : !!dependency.status?.installedBuildId)
  const hasBase =
    !!base || externalBase || !!dependency.status?.installedBuildId
  const basePanel =
    hasBase &&
    (!filtered ||
      (statusFilter === "all" &&
        "next.js 工作台 moon-workbench".includes(text))) ? (
      <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
        <div className="min-w-0 flex-1 basis-36">
          <h2 className="text-sm font-medium">Next.js 工作台</h2>
          <p className="text-xs text-muted-foreground">
            {externalBase
              ? "已连接开发服务"
              : !baseReady
                ? "已停用"
                : (dependency.status?.statusLabel ?? "已安装")}
            {base?.version && ` · v${base.version}`}
          </p>
        </div>
        {local && baseReady && (
          <Button
            variant="outline"
            size="sm"
            disabled={!!pendingByPluginId[base?.id ?? "moon-workbench"]}
            onClick={() =>
              void apply(() =>
                openNavigationTarget({
                  pluginId: base?.id ?? "moon-workbench",
                  pageId: "home",
                })
              )
            }
          >
            打开
          </Button>
        )}
        {local && available.has("moon-workbench") && (
          <Button size="sm" onClick={() => setRequest(["moon-workbench"])}>
            更新
          </Button>
        )}
        {base && !externalBase && (
          <PluginEnableSwitch
            plugin={base}
            pending={pendingByPluginId[base.id]}
            task={tasks[base.id]}
            onToggle={(enabled) => toggle(base, enabled)}
          />
        )}
        {base && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="工作台设置"
            onClick={() => showConfig(base.id)}
          >
            <Settings />
          </Button>
        )}
      </section>
    ) : null
  const visible = plugins.filter(
    (plugin) =>
      plugin !== base &&
      (statusFilter === "all" ||
        (statusFilter === "enabled" && plugin.enabled) ||
        (statusFilter === "issue" &&
          (plugin.state === "failed" ||
            plugin.integrityChanged ||
            plugin.capabilityDenied?.length)) ||
        (statusFilter === "pending" &&
          (plugin.state === "incompatible" || hasUpdate(plugin)))) &&
      [
        plugin.name,
        plugin.ui?.summary || plugin.description,
        plugin.id,
        ...plugin.tools.map(({ name }) => name),
      ].some((value) => value.toLowerCase().includes(text))
  )

  return (
    <div key="overview" className="min-h-0 flex-1 overflow-y-auto">
      <div className="plugin-settings">
        <Tabs
          value={currentTab}
          className="gap-5"
          onValueChange={(value) => {
            setRequest([])
            setManaging(false)
            setChecked([])
            setFailed("")
            changePluginView({ tab: value as PluginTab })
          }}
        >
          <header className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="text-xl leading-7 font-semibold text-foreground">
              插件
            </h1>
            {local && (
              <div className="flex items-center gap-3">
                {active && <PluginRuntimePanel plugins={registered} />}
                <label className="flex h-8 cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none hover:text-foreground">
                  <Switch
                    checked={development}
                    onCheckedChange={async (enabled) => {
                      if (!enabled) {
                        try {
                          await rpcCall("pluginWorkbenchDevelopment", {
                            action: "stopManaged",
                          })
                          await refreshPlugins()
                        } catch (error) {
                          notifyToast(feedbackFromError(error).message, {
                            tone: "error",
                          })
                          return
                        }
                      }
                      changePluginView({
                        developerMode: enabled,
                        tab: enabled
                          ? "developer"
                          : tab === "developer"
                            ? "installed"
                            : tab,
                      })
                    }}
                  />
                  开发者模式
                </label>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground hover:text-foreground"
                        aria-label="更多插件操作"
                      >
                        <MoreHorizontal />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      <DropdownMenuItem onClick={() => setImportOpen(true)}>
                        <Upload />
                        导入外部插件…
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={refresh}>
                        <RefreshCw />
                        刷新插件列表
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </header>
          <TabsList aria-label="插件管理">
            <TabsTrigger value="installed">已安装</TabsTrigger>
            {local && <TabsTrigger value="market">插件市场</TabsTrigger>}
            {development && <TabsTrigger value="developer">开发者</TabsTrigger>}
          </TabsList>
          {local && configCorrupted && (
            <Alert variant="destructive">
              <AlertTitle>插件配置无法读取</AlertTitle>
              <AlertDescription className="grid gap-3">
                <span>
                  可备份损坏文件并重置插件配置，已导入来源需要重新添加。
                </span>
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={recovering}
                    onClick={() =>
                      void apply(async () => {
                        setRecovering(true)
                        try {
                          await rpcCall("pluginRecover", {})
                          await refreshPlugins()
                        } finally {
                          setRecovering(false)
                        }
                      })
                    }
                  >
                    {recovering && <Spinner data-icon="inline-start" />}
                    {recovering ? "正在恢复…" : "备份并重置"}
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}
          <TabsContent value="installed" className="@container grid gap-4">
            {ready && basePanel}
            {local && active && currentTab === "installed" && (
              <PluginDistribution
                market={false}
                requested={request}
                setReview={setRequest}
              />
            )}
            <div className="flex flex-wrap items-center gap-2">
              <PluginSearch
                label="搜索已安装插件"
                value={query}
                onChange={(query) => changePluginView({ query })}
              />
              <Select
                value={statusFilter}
                onValueChange={(value) =>
                  value &&
                  changePluginView({ statusFilter: value as StatusFilter })
                }
              >
                <SelectTrigger aria-label="按插件状态筛选" className="w-36">
                  <SelectValue>{filters.get(statusFilter)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {[...filters].map(([id, label]) => (
                      <SelectItem key={id} value={id}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {local && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setRequest("updates")}
                >
                  全部更新{available.size ? ` (${available.size})` : ""}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={changing}
                onClick={() => {
                  setManaging(!managing)
                  setChecked([])
                  setFailed("")
                }}
              >
                {managing ? "完成" : "管理"}
              </Button>
            </div>
            {managing && (
              <div className="flex flex-wrap items-center gap-2 @max-md:grid @max-md:grid-cols-3 @max-md:gap-1 @max-md:[&>button]:px-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={changing}
                  onClick={() => setChecked(visible.map(stable))}
                >
                  全选当前列表
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={changing}
                  onClick={() => setChecked([])}
                >
                  取消选择 ({checked.length})
                </Button>
                {local && (
                  <Button
                    size="sm"
                    disabled={
                      !checked.some((id) => available.has(id)) || changing
                    }
                    onClick={() =>
                      setRequest(checked.filter((id) => available.has(id)))
                    }
                  >
                    更新所选
                  </Button>
                )}
                {[true, false].map((enabled) => (
                  <Button
                    key={String(enabled)}
                    variant="outline"
                    size="sm"
                    disabled={!checked.length || changing}
                    onClick={() => void batchToggle(enabled)}
                  >
                    {enabled ? "启用" : "停用"}
                  </Button>
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLayout({ order: [], pinned: [] })}
                >
                  恢复默认排序
                </Button>
                <HiddenPluginSelection
                  names={applications
                    .filter(
                      (plugin) =>
                        checked.includes(stable(plugin)) &&
                        !visible.includes(plugin)
                    )
                    .map((plugin) => plugin.name)}
                />
              </div>
            )}
            {failed && (
              <p role="alert" className="text-sm break-words text-destructive">
                {failed}
              </p>
            )}
            {(readError || lifecycleError) && (
              <Alert>
                <AlertTitle>插件状态尚未确认</AlertTitle>
                <AlertDescription className="grid gap-3">
                  <span>
                    {visiblePluginMessage(
                      readError || lifecycleError,
                      development
                    )}
                  </span>
                  <div>
                    <Button variant="outline" size="sm" onClick={refresh}>
                      重新读取
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            )}
            {!ready && !readError && !plugins.length ? (
              <div
                className="divide-y rounded-xl border bg-card"
                aria-label="正在读取插件"
              >
                {[0, 1, 2].map((id) => (
                  <div key={id} className="flex items-center gap-3 px-4 py-3">
                    <Skeleton className="size-9 shrink-0 rounded-lg" />
                    <div className="grid flex-1 gap-1.5">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-3.5 w-60 max-w-full" />
                    </div>
                    <Skeleton className="h-7 w-16 shrink-0 rounded-md" />
                  </div>
                ))}
              </div>
            ) : visible.length ? (
              ["常用", "工作台应用", "独立插件"].map((title) => {
                const members = visible
                  .filter((p) => group(p) === title)
                  .sort(
                    (a, b) =>
                      order.indexOf(stable(a)) - order.indexOf(stable(b))
                  )
                if (!members.length) return null
                return (
                  <section key={title} className="grid gap-2">
                    <h2 className="text-sm font-medium">
                      {title} · {members.length}
                    </h2>
                    {title === "工作台应用" && local && !baseReady && (
                      <p className="text-sm text-muted-foreground">
                        请先安装并启用工作台基座。
                        {!hasBase && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              changePluginView({
                                tab: "market",
                                marketQuery: "",
                              })
                            }
                          >
                            前往市场
                          </Button>
                        )}
                      </p>
                    )}
                    <div className="divide-y rounded-xl border bg-card">
                      {members.map((plugin, index) => {
                        const id = stable(plugin)
                        const pinned = layout.pinned.includes(id)
                        return (
                          <div
                            key={id}
                            data-plugin-sort={id}
                            data-drop={dropTarget === id || undefined}
                            className="flex items-center gap-1 data-[drop=true]:bg-accent"
                          >
                            {managing && (
                              <>
                                <Checkbox
                                  aria-label={`选择 ${plugin.name}`}
                                  className="ml-3"
                                  disabled={changing}
                                  checked={checked.includes(id)}
                                  onCheckedChange={(value) =>
                                    setChecked(
                                      value
                                        ? [...checked, id]
                                        : checked.filter((item) => item !== id)
                                    )
                                  }
                                />
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
                                  aria-label={`调整 ${plugin.name} 顺序`}
                                  title="拖动排序，或按上下方向键"
                                  onPointerDown={(event) => {
                                    if (event.isPrimary && event.button === 0)
                                      event.currentTarget.setPointerCapture(
                                        event.pointerId
                                      )
                                  }}
                                  onPointerMove={(event) => {
                                    if (
                                      !event.currentTarget.hasPointerCapture(
                                        event.pointerId
                                      )
                                    )
                                      return
                                    const target = rowAt(
                                      event.clientX,
                                      event.clientY
                                    )
                                    setDropTarget(
                                      target &&
                                        members.some(
                                          (p) => stable(p) === target
                                        )
                                        ? target
                                        : ""
                                    )
                                  }}
                                  onPointerUp={(event) => {
                                    if (
                                      !event.currentTarget.hasPointerCapture(
                                        event.pointerId
                                      )
                                    )
                                      return
                                    const target = rowAt(
                                      event.clientX,
                                      event.clientY
                                    )
                                    if (target) move(id, target)
                                    setDropTarget("")
                                  }}
                                  onLostPointerCapture={() => setDropTarget("")}
                                  onKeyDown={(event) => {
                                    if (
                                      !["ArrowUp", "ArrowDown"].includes(
                                        event.key
                                      )
                                    )
                                      return
                                    event.preventDefault()
                                    const next =
                                      members[
                                        index +
                                          (event.key === "ArrowUp" ? -1 : 1)
                                      ]
                                    if (next) move(id, stable(next))
                                  }}
                                >
                                  <GripVertical />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-pressed={pinned}
                                  aria-label={`${pinned ? "取消常用" : "设为常用"} ${plugin.name}`}
                                  onClick={() =>
                                    setLayout({
                                      order,
                                      pinned: pinned
                                        ? layout.pinned.filter(
                                            (item) => item !== id
                                          )
                                        : [...layout.pinned, id],
                                    })
                                  }
                                >
                                  <Star
                                    className={
                                      pinned
                                        ? "fill-current text-amber-500"
                                        : "text-muted-foreground"
                                    }
                                  />
                                </Button>
                              </>
                            )}
                            <div className="min-w-0 flex-1">
                              <PluginInstalledRow
                                plugin={plugin}
                                pending={pendingByPluginId[plugin.id]}
                                task={tasks[plugin.id]}
                                updateAvailable={hasUpdate(plugin)}
                                managing={managing}
                                onUpdate={
                                  local && available.has(id)
                                    ? () => setRequest([id])
                                    : undefined
                                }
                                onRemove={
                                  local &&
                                  !plugin.repositoryMode &&
                                  (plugin.removableBuild || !plugin.buildId)
                                    ? () => setRemoveTarget(plugin)
                                    : undefined
                                }
                                onOpen={() => openPlugin(plugin)}
                                onConfig={() => showConfig(plugin.id)}
                                onToggle={(enabled) => toggle(plugin, enabled)}
                              />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )
              })
            ) : (
              !readError &&
              !(basePanel && filtered) && (
                <Empty className="rounded-xl border border-dashed py-12">
                  <EmptyHeader>
                    <EmptyTitle>
                      {applications.length ? "没有匹配的插件" : "还没有插件"}
                    </EmptyTitle>
                    {applications.length > 0 && (
                      <EmptyDescription>
                        可调整搜索词或状态筛选。
                      </EmptyDescription>
                    )}
                  </EmptyHeader>
                  {applications.length > 0 && filtered && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        changePluginView({ query: "", statusFilter: "all" })
                      }
                    >
                      清空筛选
                    </Button>
                  )}
                  {local && !applications.length && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => changePluginView({ tab: "market" })}
                    >
                      浏览插件市场
                    </Button>
                  )}
                </Empty>
              )
            )}
          </TabsContent>
          {local && (
            <TabsContent value="market">
              {active && currentTab === "market" && (
                <PluginDistribution
                  market
                  requested={request}
                  setReview={setRequest}
                />
              )}
              {registered
                .filter(
                  (p) =>
                    !p.installed &&
                    !p.development &&
                    !p.savedDevelopment &&
                    (p.sourceKind === "npm" || p.sourceKind === "git")
                )
                .map((p) => (
                  <Button
                    key={p.id}
                    variant="outline"
                    onClick={() => showConfig(p.id)}
                  >
                    管理外部来源 · {p.name}
                  </Button>
                ))}
            </TabsContent>
          )}
          {development && (
            <TabsContent value="developer">
              {active && currentTab === "developer" && (
                <PluginDeveloper plugins={registered} />
              )}
            </TabsContent>
          )}
        </Tabs>
        {active && local && importOpen && (
          <ImportPluginDialog
            developerMode={development}
            onClose={() => setImportOpen(false)}
          />
        )}
        {active && removeTarget && (
          <RemovePluginDialog
            key={removeTarget.id}
            plugin={removeTarget}
            developerMode={development}
            onClose={() => setRemoveTarget(undefined)}
          />
        )}
        {guard}
      </div>
    </div>
  )
}
