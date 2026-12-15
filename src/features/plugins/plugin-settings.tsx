import { useEffect, useState } from "react"
import {
  ArrowLeft,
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
import { notifyToast } from "@/components/ui/notification-toast"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { pluginWebGeneration } from "./plugin-web"
import { pluginConfigurationErrors } from "./plugin-config-form"
import {
  applyPlugin,
  changePluginView,
  closePluginDraftGuard,
  configurePlugin,
  consumePluginTarget,
  defaultPluginPage,
  getPluginDescriptor,
  getPluginModule,
  guardPluginDraft,
  navigatePlugin,
  openWorkbenchPage,
  packagePlugin,
  refreshPlugins,
  reportPluginRenderFailure,
  setPluginDraft,
  usePluginStore,
  type ActionKind,
  type PluginTab,
  type StatusFilter,
} from "./plugin-store"
import { PluginDeveloper, uninstallPluginBuild } from "./plugin-developer"
import { PluginDetail } from "./plugin-detail"
import { PluginMarket } from "./plugin-market"
import {
  PluginEnableSwitch,
  PluginIcon,
  PluginOpenButton,
  PluginSearch,
  PluginStatusTag,
  type PluginStatusTone,
} from "./plugin-manager-ui"
import {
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
          <Separator orientation="vertical" className="h-4 shrink-0" />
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
  developerMode: boolean
): { tone: PluginStatusTone; label: string; title?: string } | undefined {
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
  if (developerMode && plugin.development && !plugin.safeMode)
    return { tone: "dev", label: "开发覆盖" }
  return undefined
}

function PluginInstalledRow({
  plugin,
  pending,
  task,
  updateAvailable,
  developerMode,
  onOpen,
  onConfig,
  onToggle,
}: {
  plugin: PluginDescriptor
  pending?: ActionKind
  task?: PluginPackageTask
  updateAvailable: boolean
  developerMode: boolean
  onOpen: () => void
  onConfig: () => void
  onToggle: (enabled: boolean) => void
}) {
  const page =
    plugin.enabled && plugin.state === "active"
      ? defaultPluginPage(plugin)
      : undefined
  const busy = !!pending || !!taskLabel(task)
  const badge = resolveRowStatus(plugin, task, updateAvailable, developerMode)
  const summary = plugin.ui?.summary || plugin.description
  const handleRowClick = () => {
    if (page) {
      if (!busy) onOpen()
      return
    }
    onConfig()
  }

  return (
    <article
      className="group flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-muted/40"
      aria-label={plugin.name}
      onClick={handleRowClick}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <PluginIcon icon={plugin.ui?.icon} plugin={plugin} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm leading-5 font-medium text-foreground">
              {plugin.name}
            </h2>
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
        className="flex shrink-0 items-center gap-2"
        onClick={(event) => event.stopPropagation()}
      >
        {page && (
          <PluginOpenButton
            variant="outline"
            external={page.host === "workbench"}
            pending={pending === "openWorkbench"}
            disabled={!!pending || !!taskLabel(task)}
            onClick={onOpen}
          />
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-foreground"
          aria-label={`设置 ${plugin.name}`}
          title="插件设置"
          onClick={onConfig}
        >
          <Settings />
        </Button>
        <Separator orientation="vertical" className="mx-0.5 h-4" />
        <PluginEnableSwitch
          plugin={plugin}
          pending={pending}
          task={task}
          onToggle={onToggle}
        />
      </div>
    </article>
  )
}

function RemovePluginDialog({
  plugin,
  developerMode,
  onClose,
}: {
  plugin: PluginDescriptor
  developerMode: boolean
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FeedbackDescription>()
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
      <AlertDialogContent aria-busy={busy}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {label} {plugin.name}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {plugin.removableBuild
              ? "将停用插件并移除安装版本，保留插件配置和业务数据。"
              : plugin.sourceKind === "local"
                ? "将从列表移除此来源，原文件会保留。"
                : "将移除此来源及已安装的插件包。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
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
  const plugins = entries.map(({ descriptor }) => descriptor)
  const selected =
    route === "overview" ? undefined : pluginsById[route.pluginId]
  const [removeTarget, setRemoveTarget] = useState<PluginDescriptor>()
  const [importOpen, setImportOpen] = useState(false)
  const [recovering, setRecovering] = useState(false)
  const guard = active && draftGuard && (
    <PluginDraftGuard developerMode={development} />
  )

  const apply = async (operation: () => Promise<unknown>) => {
    try {
      await operation()
    } catch (failure) {
      const feedback = feedbackFromError(failure)
      const message = visiblePluginMessage(feedback.message, development)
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
    else void apply(change)
  }
  const showOverview = (next: PluginTab = "installed") =>
    guardPluginDraft(() => {
      navigatePlugin("overview")
      if (next !== "installed") changePluginView({ tab: next })
    })
  const showConfig = (id: string) =>
    guardPluginDraft(() => {
      navigatePlugin({ kind: "config", pluginId: id })
    })
  const openPlugin = (plugin: PluginDescriptor) => {
    const page = defaultPluginPage(plugin)
    if (!page || !plugin.enabled || plugin.state !== "active") return
    const open = () => {
      if (page.host === "workbench")
        return apply(() => openWorkbenchPage(plugin.id, page.id))
      navigatePlugin({
        kind: "workspace",
        pluginId: plugin.id,
        pageId: page.id,
      })
    }
    if (page.host === "workbench") void open()
    else guardPluginDraft(open)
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
            if (plugin && defaultPluginPage(plugin)) openPlugin(plugin)
            else if (plugin) showConfig(id)
          }}
        />
        {guard}
      </>
    )
  }

  if (selected) {
    const web = webModules[selected.id]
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
            onBack={() => showOverview()}
            onOpen={() => openPlugin(selected)}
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
            />
          )}
          {guard}
        </div>
      </div>
    )
  }

  const available = new Set(
    marketCatalog?.items
      .filter(({ update, compatible }) => update && compatible)
      .map(({ id }) => id)
  )
  const hasUpdate = (plugin: PluginDescriptor) =>
    !!plugin.candidateBuildId || available.has(plugin.stableId ?? plugin.id)
  const text = query.trim().toLowerCase()
  const filtered = Boolean(text || statusFilter !== "all")
  const visible = plugins.filter(
    (plugin) =>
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
          onValueChange={(value) =>
            changePluginView({ tab: value as PluginTab })
          }
        >
          <header className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="text-xl leading-7 font-semibold text-foreground">
              插件
            </h1>
            {local && (
              <div className="flex items-center gap-3">
                <label className="flex h-8 cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none hover:text-foreground">
                  <Switch
                    checked={development}
                    onCheckedChange={(enabled) =>
                      changePluginView({
                        developerMode: enabled,
                        tab:
                          !enabled && tab === "developer" ? "installed" : tab,
                      })
                    }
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
          <TabsContent value="installed" className="grid gap-4">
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
            </div>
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
              <section
                aria-label="插件列表"
                className="divide-y rounded-xl border bg-card"
              >
                {visible.map((plugin) => (
                  <PluginInstalledRow
                    key={plugin.id}
                    plugin={plugin}
                    pending={pendingByPluginId[plugin.id]}
                    task={tasks[plugin.id]}
                    updateAvailable={hasUpdate(plugin)}
                    developerMode={development}
                    onOpen={() => openPlugin(plugin)}
                    onConfig={() => showConfig(plugin.id)}
                    onToggle={(enabled) => toggle(plugin, enabled)}
                  />
                ))}
              </section>
            ) : (
              !readError && (
                <Empty className="rounded-xl border border-dashed py-12">
                  <EmptyHeader>
                    <EmptyTitle>
                      {plugins.length ? "没有匹配的插件" : "还没有插件"}
                    </EmptyTitle>
                    {plugins.length > 0 && (
                      <EmptyDescription>
                        可调整搜索词或状态筛选。
                      </EmptyDescription>
                    )}
                  </EmptyHeader>
                  {plugins.length > 0 && filtered && (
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
                  {local && !plugins.length && (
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
              {currentTab === "market" && <PluginMarket />}
            </TabsContent>
          )}
          {development && (
            <TabsContent value="developer">
              <PluginDeveloper plugins={plugins} />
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
