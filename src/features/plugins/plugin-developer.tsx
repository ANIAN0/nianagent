import { useState, useEffect, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  pluginIdentity,
  pluginState,
  isBase,
  needsBase,
  taskLabel,
} from "./plugin-settings-state"
import { pluginWebGeneration } from "./plugin-web"
import { Separator } from "@/components/ui/separator"
import { feedbackFromError } from "@/lib/operation-issue"
import { notifyToast } from "@/components/ui/notification-toast"
import { rpcCall } from "@/lib/rpc/client"
import type {
  PluginDescriptor,
  PluginDevelopmentPackage,
} from "@/contracts/rpc.generated"
import {
  DirectoryField,
  PluginBuildForm,
  pluginBuildInput,
  type PluginBuildManagement,
} from "./plugin-build-controls"
import { PluginBuildEntrypoints } from "./plugin-build-entrypoints"
import {
  PluginWorkbenchLink,
  useWorkbenchDependency,
} from "./plugin-workbench-link"
import { PluginStatusTag } from "./plugin-manager-ui"
import {
  applyPlugin,
  getPluginDescriptor,
  refreshPlugins,
  resolveBuild,
  runPluginAction,
  usePluginStore,
} from "./plugin-store"

const builds: PluginBuildManagement = {
  repositories: (action, directory) =>
    rpcCall("pluginDevelopmentRepositories", { action, directory }),
  catalog: (directory) => rpcCall("pluginDevelopmentCatalog", { directory }),
  pick: () => rpcCall("pluginPickBuildDirectory", {}),
  change: (input) =>
    runPluginAction(input.id, "build", async () => {
      const plugin = await resolveBuild(
        input.id,
        await rpcCall("pluginChangeBuild", input)
      )
      await applyPlugin(plugin)
      return plugin
    }),
  install: async (directory) => {
    const plugin = await rpcCall("pluginInstallBuild", { directory })
    await applyPlugin(plugin)
    return plugin
  },
}

function BuildIdentifiers({ plugin }: { plugin: PluginDescriptor }) {
  const { buildId, backendBuildId, installedBuildId, previousBuildId } = plugin
  const split = backendBuildId && backendBuildId !== buildId
  const field = (label: string, value?: string) =>
    value && (
      <>
        <dt>{label}</dt>
        <dd className="font-mono text-xs break-all text-muted-foreground">
          {value}
        </dd>
      </>
    )
  return (
    <>
      {field(split ? "生效前端" : "生效构建", buildId)}
      {split && field("生效后端", backendBuildId)}
      {installedBuildId !== buildId && field("正式构建", installedBuildId)}
      {!plugin.development && field("上一构建", previousBuildId)}
      {!plugin.development && field("无法回退", plugin.rollbackReason)}
    </>
  )
}

export function uninstallPluginBuild(plugin: PluginDescriptor) {
  return builds.change(
    pluginBuildInput(getPluginDescriptor(plugin.id) ?? plugin, "uninstall")
  )
}

function CollapsibleCard({
  title,
  defaultOpen = false,
  children,
}: {
  title: string
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card className="gap-0 py-0">
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              className="h-auto w-full justify-between rounded-none px-5 py-3.5 text-left text-sm leading-5 font-semibold text-foreground hover:bg-muted/35"
            />
          }
        >
          <span>{title}</span>
          <ChevronDown
            data-icon="inline-end"
            className={cn(
              "text-muted-foreground transition-transform duration-150",
              open && "rotate-180"
            )}
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Separator />
          <CardContent className="px-5 py-4">{children}</CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  )
}

type Repository = {
  directory: string
  packages: PluginDevelopmentPackage[]
  issues?: string[]
  error?: string
}
type Row = {
  key: string
  name: string
  repository?: string
  item?: PluginDevelopmentPackage
  plugin?: PluginDescriptor
}
const actions = {
  attach: "关联",
  reload: "重载",
  rebuild: "重新构建",
  develop: "切到开发版",
  market: "切到正式版",
  detach: "解绑",
  rollback: "回退版本",
  cancel: "取消候选更新",
}
type Action = keyof typeof actions
const pathKey = (path: string) => path.replaceAll("\\", "/").replace(/\/$/, "")

function available(row: Row, action: Action) {
  const p = row.plugin
  if (p?.repositoryMode)
    return (
      p.enabled &&
      p.state === "active" &&
      (action === "rebuild" || action === "reload")
    )
  if (action === "attach")
    return !!row.item && !p?.development && !p?.savedDevelopment && !p?.safeMode
  if (!p) return false
  switch (action) {
    case "detach":
      return pluginState(p).linked
    case "market":
      return !!p.development && pluginState(p).installed
    case "develop":
      return !!p.savedDevelopment && !p.safeMode
    case "rebuild":
    case "reload":
      return !!p.development && !p.safeMode
    case "rollback":
      return p.canRollback === true
    case "cancel":
      return !!p.candidateBuildId
  }
}

export function PluginDeveloper({ plugins }: { plugins: PluginDescriptor[] }) {
  const [repositories, setRepositories] = useState<Repository[]>()
  const [revision, setRevision] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [dataPaths, setDataPaths] = useState<Record<string, string>>({})
  const [confirm, setConfirm] = useState<Row[]>([])
  const tasks = usePluginStore((state) => state.tasks)
  const [log, setLog] = useState("")
  const pending = usePluginStore((state) => state.pendingByPluginId)
  const dependency = useWorkbenchDependency(true)
  const baseReady = dependency.status?.developmentId
    ? dependency.status.developmentConnected
    : !!dependency.status?.installedBuildId &&
      plugins.find(isBase)?.enabled !== false

  useEffect(() => {
    let disposed = false
    async function read() {
      const directories = await builds.repositories("list")
      const result = await Promise.all(
        directories.map(async (directory) => {
          try {
            const packages: PluginDevelopmentPackage[] = []
            const issues: string[] = []
            for (const item of await builds.catalog(directory)) {
              if ("error" in item)
                issues.push(item.directory + " · " + item.error)
              else packages.push(item)
            }
            return { directory, packages, issues }
          } catch (error) {
            return {
              directory,
              packages: [],
              error: feedbackFromError(error).message,
            }
          }
        })
      )
      if (!disposed) {
        setRepositories(result)
        setLoadFailed(false)
      }
    }
    void read().catch((error) => {
      if (disposed) return
      setLoadFailed(true)
      notifyToast(feedbackFromError(error).message, { tone: "error" })
    })
    return () => {
      disposed = true
    }
  }, [revision])

  const registered = new Map(plugins.map((p) => [pluginIdentity(p), p]))
  const listed = new Set<string>()
  const groups: (Repository & { rows: Row[] })[] = (repositories ?? []).map(
    (repo) => {
      const rows: Row[] = repo.packages.map((item) => {
        const plugin = registered.get(item.id)
        const path = plugin?.development ?? plugin?.savedDevelopment
        const same =
          !path ||
          [item.directory, item.webDirectory].some(
            (dir) => dir && pathKey(dir) === pathKey(path)
          )
        if (same && plugin) listed.add(plugin.id)
        return {
          key: JSON.stringify([repo.directory, item.id]),
          name: item.name,
          repository: repo.directory,
          item: same ? item : undefined,
          plugin: same ? plugin : undefined,
        }
      })
      return { ...repo, rows }
    }
  )
  const others = plugins.filter(
    (p) =>
      !listed.has(p.id) &&
      (p.development ||
        p.savedDevelopment ||
        p.buildError ||
        p.candidateBuildId ||
        p.previousBuildId ||
        p.rollbackReason ||
        p.cliCommands?.length ||
        p.staticService)
  )
  if (others.length)
    groups.push({
      directory: "",
      packages: [],
      rows: others.map((plugin) => ({
        key: plugin.id,
        plugin,
        name: plugin.name,
      })),
    })
  const rows = groups.flatMap((group) => group.rows)
  const managed = dependency.status?.managedRepository
  const managedRows = rows.filter(
    (row) =>
      row.repository === managed &&
      row.plugin?.enabled &&
      row.plugin.repositoryMode
  )
  const activeCount = managedRows.filter(
    (row) => row.plugin?.repositoryMode === "active"
  ).length
  const chosen = rows.filter((row) => selected.includes(row.key))
  const refresh = () => {
    setRevision((value) => value + 1)
    dependency.refresh()
  }
  const applied = (plugin: PluginDescriptor) => {
    refresh()
    notifyToast(plugin.name + " 已应用", { tone: "success" })
  }

  async function forget(directory: string) {
    setBusy(true)
    try {
      await builds.repositories("remove", directory)
      setSelected((ids) =>
        ids.filter(
          (id) =>
            !rows.some((row) => row.repository === directory && row.key === id)
        )
      )
      refresh()
    } catch (error) {
      notifyToast(feedbackFromError(error).message, { tone: "error" })
    } finally {
      setBusy(false)
    }
  }
  async function change(action: Action, targets: Row[]) {
    if (busy) return
    setBusy(true)
    const errors: string[] = []
    const done = new Set<string>()
    try {
      for (const row of targets) {
        try {
          const p = row.plugin
          if (!available(row, action)) continue
          if (
            ["attach", "develop", "reload", "rebuild"].includes(action) &&
            (row.item?.workbenchModule || (p && needsBase(p))) &&
            !baseReady
          )
            throw new Error("请先启用工作台基座或连接开发服务。")
          if (action === "attach" && row.item && row.repository) {
            await builds.change({
              id: p?.id ?? row.item.id,
              action,
              directory: row.repository,
              ...(dataPaths[row.key]?.trim()
                ? { dataDirectory: dataPaths[row.key].trim() }
                : {}),
              generation: p?.generation ?? 0,
              webGeneration: p ? pluginWebGeneration(p) : 0,
            })
          } else if (action !== "attach" && p) {
            const result = await builds.change(pluginBuildInput(p, action))
            if (
              (action === "reload" || action === "rebuild") &&
              result.buildError
            )
              throw new Error(result.buildError)
          }
          done.add(row.key)
        } catch (error) {
          errors.push(row.name + "：" + feedbackFromError(error).message)
        }
      }
      if (action === "attach")
        setDataPaths((paths) =>
          Object.fromEntries(
            Object.entries(paths).filter(([key]) => !done.has(key))
          )
        )
      setSelected((ids) => ids.filter((id) => !done.has(id)))
      if (errors.length)
        notifyToast("插件操作未完成", {
          tone: "error",
          actions: errors.join("；"),
        })
      if (done.size)
        notifyToast(`已完成 ${done.size} 项操作`, { tone: "success" })
      await refreshPlugins()
    } catch (error) {
      notifyToast(feedbackFromError(error).message, { tone: "error" })
    } finally {
      setBusy(false)
    }
  }
  const controls = (targets: Row[], batch = false) =>
    (Object.keys(actions) as Action[]).map((action) => {
      if (batch && (action === "rollback" || action === "cancel")) return null
      const eligible = targets.filter((row) => available(row, action))
      if (!eligible.length) return null
      return (
        <Button
          key={action}
          variant="outline"
          size="sm"
          disabled={
            busy ||
            eligible.some((row) => {
              const id = row.plugin?.id ?? row.item?.id
              return id && (pending[id] || taskLabel(tasks[id]))
            })
          }
          onClick={() =>
            action === "detach"
              ? setConfirm(eligible)
              : void change(action, eligible)
          }
        >
          {actions[action]}
          {batch && ` (${eligible.length})`}
        </Button>
      )
    })
  return (
    <div className="grid min-w-0 gap-4">
      <PluginWorkbenchLink
        dependency={dependency}
        repositories={repositories
          ?.filter((repo) => !repo.error)
          .map((repo) => repo.directory)}
      >
        {repositories && (
          <p className="text-xs text-muted-foreground">
            {managedRows.length
              ? `已匹配 ${managedRows.length} 个已启用插件，${activeCount} 个已加载开发版。重新打开应用时自动检查改动。`
              : "未匹配到已启用且支持热切换的插件。"}
          </p>
        )}
        {managedRows.map((row) => {
          const plugin = row.plugin!
          const task = tasks[plugin.id]
          const building = task?.action === "build" && !!taskLabel(task)
          const problem =
            plugin.buildError || (task?.action === "build" && task.error)
          if (!problem && !building) return null
          return (
            <div
              key={row.key}
              className="flex flex-wrap items-center gap-2 text-xs"
              aria-live="polite"
            >
              <span className="font-medium break-all">{row.name}</span>
              {building ? (
                "正在构建…"
              ) : (
                <>
                  <span className="min-w-0 flex-1 basis-48 wrap-anywhere text-destructive select-text">
                    {problem}
                  </span>
                  {task?.details && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setLog(task.details!)}
                    >
                      构建日志
                    </Button>
                  )}
                  {available(row, "reload") && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || !!pending[plugin.id]}
                      onClick={() => void change("reload", [row])}
                    >
                      重试
                    </Button>
                  )}
                </>
              )}
            </div>
          )
        })}
      </PluginWorkbenchLink>
      {repositories?.map((repo) =>
        repo.issues?.length ? (
          <details
            key={repo.directory}
            className="min-w-0 rounded-xl border bg-card p-4 text-sm wrap-anywhere"
          >
            <summary className="cursor-pointer">
              已跳过 {repo.issues.length} 个不可用子包
            </summary>
            <div className="mt-2 grid gap-2 text-xs text-muted-foreground select-text">
              <p>{repo.directory}</p>
              {repo.issues.map((issue) => (
                <p key={issue}>{issue}</p>
              ))}
              <Button
                size="sm"
                className="justify-self-start"
                variant="outline"
                onClick={refresh}
              >
                重新读取
              </Button>
            </div>
          </details>
        ) : null
      )}
      {(loadFailed || repositories?.some((repo) => repo.error)) && (
        <div
          role="alert"
          className="grid gap-2 text-sm wrap-anywhere text-destructive"
        >
          {loadFailed && "无法读取仓库列表。"}
          {repositories?.map(
            (repo) =>
              repo.error && (
                <p key={repo.directory}>
                  {repo.directory} · {repo.error}
                </p>
              )
          )}
          <Button
            className="justify-self-start"
            variant="outline"
            size="sm"
            onClick={refresh}
          >
            重新读取
          </Button>
        </div>
      )}
      {!repositories && !loadFailed && (
        <p className="text-sm text-muted-foreground">正在读取仓库…</p>
      )}
      {repositories && (
        <CollapsibleCard
          key={repositories.length ? "another" : "first"}
          title="添加本地仓库"
          defaultOpen={!repositories.length}
        >
          <p className="text-xs text-muted-foreground">
            启动开发环境会执行仓库的构建脚本，请只添加可信仓库。
          </p>
          <PluginBuildForm
            mode="develop"
            service={builds}
            onRepositoriesChanged={refresh}
          />
        </CollapsibleCard>
      )}
      <CollapsibleCard title="高级管理">
        <div className="grid min-w-0 gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">本地开发仓库</h2>
            <Button size="sm" variant="ghost" onClick={refresh} disabled={busy}>
              刷新
            </Button>
          </div>
          {repositories && !groups.length && (
            <p className="text-sm text-muted-foreground">尚未关联开发仓库。</p>
          )}
          {!!chosen.length && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
                取消选择 ({chosen.length})
              </Button>
              {controls(chosen, true)}
            </div>
          )}
          {groups.map((group) => {
            const keys = group.rows
              .filter((r) => r.item || r.plugin)
              .map((r) => r.key)
            return (
              <section
                key={group.directory}
                className="min-w-0 divide-y rounded-xl border bg-card"
              >
                <header className="flex items-center gap-3 p-4">
                  {!!keys.length && (
                    <Checkbox
                      aria-label="全选该仓库"
                      disabled={busy}
                      checked={keys.every((k) => selected.includes(k))}
                      onCheckedChange={(v) =>
                        setSelected(
                          v
                            ? [...new Set([...selected, ...keys])]
                            : selected.filter((k) => !keys.includes(k))
                        )
                      }
                    />
                  )}
                  <h3 className="min-w-0 text-sm font-medium break-all">
                    {group.directory || "其他关联与构建"}
                  </h3>
                  {group.error && (
                    <PluginStatusTag tone="warning" label="读取失败" />
                  )}
                  {group.directory && (
                    <Button
                      className="ml-auto"
                      variant="ghost"
                      size="sm"
                      disabled={busy || group.directory === managed}
                      onClick={() => void forget(group.directory)}
                    >
                      移除仓库
                    </Button>
                  )}
                </header>
                {group.error && (
                  <p
                    role="alert"
                    className="px-4 py-3 text-xs wrap-anywhere text-destructive"
                  >
                    {group.error}
                  </p>
                )}
                {group.rows.map((row) => {
                  const p = row.plugin
                  const state = p && pluginState(p)
                  const identity = row.item?.id ?? p?.stableId ?? p?.id ?? ""
                  const actionId = p?.id ?? identity
                  const task = tasks[actionId]
                  const script = task?.script
                  const processing =
                    pending[actionId] === "build" ||
                    (task?.action === "build" && !!taskLabel(task))
                  const output = processing ? undefined : task?.details
                  const issue =
                    p?.buildError ||
                    p?.waitingBuild ||
                    p?.error ||
                    (task?.action === "build" ? task.error : undefined)
                  return (
                    <div
                      key={row.key}
                      className="flex min-w-0 items-start gap-3 px-4 py-3"
                    >
                      <Checkbox
                        className="mt-1"
                        disabled={busy || (!row.item && !p)}
                        aria-label={`选择 ${row.name}`}
                        checked={selected.includes(row.key)}
                        onCheckedChange={(v) =>
                          setSelected(
                            v
                              ? [...selected, row.key]
                              : selected.filter((k) => k !== row.key)
                          )
                        }
                      />
                      <details className="min-w-0 flex-1">
                        <summary className="cursor-pointer text-sm">
                          <span className="inline-flex w-[calc(100%-1.5rem)] flex-wrap items-center justify-between gap-2 align-middle">
                            <span className="min-w-0 font-medium break-all">
                              {row.name}
                            </span>
                            <span
                              aria-live="polite"
                              className="inline-flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                            >
                              {(script || processing) && (
                                <PluginStatusTag
                                  tone="pending"
                                  label={
                                    script === "build:web"
                                      ? "构建前端中…"
                                      : script === "build:app"
                                        ? "构建后端中…"
                                        : "正在处理…"
                                  }
                                />
                              )}
                              {output && (
                                <PluginStatusTag
                                  tone="warning"
                                  label="查看构建日志"
                                />
                              )}
                              {p?.repositoryMode === "pending" && p.enabled
                                ? "按需加载"
                                : (state?.source ??
                                  (row.item ? "未关联" : "已关联其他仓库"))}
                              {p?.savedDevelopment && <span>已关联</span>}
                              {state?.invalid ? (
                                <PluginStatusTag
                                  tone="destructive"
                                  label="关联失效"
                                />
                              ) : issue ? (
                                <PluginStatusTag
                                  tone="warning"
                                  label="查看诊断"
                                />
                              ) : p?.safeMode && p.development ? (
                                "安全模式"
                              ) : state?.usable ? (
                                state.runtime.label
                              ) : null}
                            </span>
                          </span>
                        </summary>
                        <div className="grid gap-3 pt-3 text-xs text-muted-foreground">
                          <div className="break-all">
                            {p?.development ||
                              p?.savedDevelopment ||
                              row.item?.directory}
                          </div>
                          {available(row, "attach") && (
                            <DirectoryField
                              service={builds}
                              label="独立开发数据目录（可选，留空沿用原目录）"
                              value={dataPaths[row.key] ?? ""}
                              disabled={busy}
                              onChange={(value) =>
                                setDataPaths((paths) => ({
                                  ...paths,
                                  [row.key]: value,
                                }))
                              }
                            />
                          )}
                          {p && (
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1.5 tracking-tight empty:hidden">
                              <BuildIdentifiers plugin={p} />
                            </dl>
                          )}
                          {issue && (
                            <p className="break-all text-destructive">
                              {issue}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2">
                            {controls([row])}
                            {output && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setLog(output)}
                              >
                                构建日志
                              </Button>
                            )}
                          </div>
                          {p && <PluginBuildEntrypoints plugin={p} />}
                        </div>
                      </details>
                    </div>
                  )
                })}
              </section>
            )
          })}
          <CollapsibleCard title="安装本机产物">
            <PluginBuildForm
              mode="install"
              service={builds}
              onApplied={applied}
            />
          </CollapsibleCard>
        </div>
      </CollapsibleCard>
      <Dialog
        open={!!log}
        onOpenChange={(open) => {
          if (!open) setLog("")
        }}
      >
        <DialogContent>
          <DialogTitle>构建日志</DialogTitle>
          <pre className="max-h-[60vh] overflow-auto text-xs break-all whitespace-pre-wrap select-text">
            {log}
          </pre>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!confirm.length}
        onOpenChange={(open) => {
          if (!open) setConfirm([])
        }}
      >
        <DialogContent>
          <DialogTitle>解除开发关联</DialogTitle>
          <DialogDescription className="break-words">
            将切回可用正式版。没有正式版的插件将停用，源码与数据保留。涉及{" "}
            {confirm.map((r) => r.name).join("、")}。
          </DialogDescription>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm([])}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                void change("detach", confirm)
                setConfirm([])
              }}
            >
              确认解绑
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
