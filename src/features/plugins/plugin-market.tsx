import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { AlertCircle, Check, ExternalLink, RefreshCw, X } from "lucide-react"
import { cn } from "cn"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { notifyToast } from "@/components/ui/notification-toast"
import { feedbackFromError } from "@/lib/operation-issue"
import { rpcCall } from "@/lib/rpc/client"
import type { RpcResults } from "@/contracts/rpc.generated"
import {
  HiddenPluginSelection,
  PluginIcon,
  PluginSearch,
  PluginStatusTag,
} from "./plugin-manager-ui"
import {
  changePluginView,
  dismissPublishedInstall,
  followPublishedInstall,
  refreshPluginMarket,
  usePluginStore,
} from "./plugin-store"
import {
  pluginIdentity,
  pluginState,
  repositoryUrl,
} from "./plugin-settings-state"

type MarketItem = RpcResults["pluginPublishedCatalog"]["items"][number]
const emptyCatalog: MarketItem[] = []
function installationPlan(roots: MarketItem[], items: Map<string, MarketItem>) {
  const requested = new Map<string, MarketItem>()
  const visit = (item: MarketItem) => {
    if (requested.has(item.id) || !item.update) return
    requested.set(item.id, item)
    for (const id of item.dependencies) {
      const dependency = items.get(id)
      if (dependency) visit(dependency)
    }
    // Updating a shared service requires all installed, out-of-date pages
    // to be updated together, as enforced by the published apply contract.
    for (const dependent of items.values()) {
      if (dependent.installed && dependent.dependencies.includes(item.id))
        visit(dependent)
    }
  }
  roots.forEach(visit)
  return [...requested.values()].sort(
    (a, b) =>
      Number(b.id === "moon-workbench") - Number(a.id === "moon-workbench")
  )
}

export type PublicationRequest = string[] | "updates"

export function PluginDistribution({
  market,
  requested,
  setReview,
}: {
  market: boolean
  requested: PublicationRequest
  setReview: (selection: PublicationRequest) => void
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [batch, setBatch] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [failure, setFailure] = useState("")
  const {
    marketCatalog: catalog,
    marketLoading: loading,
    marketError,
    marketInstall: install,
    marketInstallError: statusError,
    marketQuery: query,
    entries,
    pendingByPluginId,
    tasks,
    pluginsById,
  } = usePluginStore((state) => state)

  useEffect(() => {
    void refreshPluginMarket()
    void followPublishedInstall()
  }, [])
  const [starting, setStarting] = useState(false)
  const phase = install?.phase

  const items = catalog?.items ?? emptyCatalog
  const byId = new Map(items.map((item) => [item.id, item]))
  const queryText = query.trim().toLowerCase()
  const local = new Map(
    entries.map(({ descriptor }) => [
      pluginIdentity(descriptor),
      pluginState(descriptor),
    ])
  )
  const installed = (item: MarketItem) =>
    !!item.installed || !!local.get(item.id)?.installed
  const group = (item: MarketItem) =>
    item.id === "moon-workbench"
      ? "运行基座"
      : item.dependencies.includes("moon-workbench")
        ? "工作台应用"
        : "独立插件"
  const matches = items.filter((item) =>
    [item.name, item.description, item.id].some((text) =>
      text.toLowerCase().includes(queryText)
    )
  )
  const visible = matches.filter(
    (item) => !installed(item) || (showAll && item.id !== "moon-workbench")
  )
  const canInstall = (item: MarketItem) =>
    !installed(item) && item.compatible && item.update
  const ids = items
    .filter((item) => selected.includes(item.id) && canInstall(item))
    .map((item) => item.id)
  const review = items
    .filter((item) => {
      if (requested === "updates")
        return item.installed && item.update && item.compatible
      return requested.includes(item.id)
    })
    .map((item) => item.id)
  const plan = installationPlan(
    items.filter((item) => review.includes(item.id)),
    byId
  )
  const blocked = plan.find(
    (item) =>
      !item.compatible ||
      item.dependencies.some((id) => !byId.has(id)) ||
      pendingByPluginId[item.id] ||
      ["running", "applying", "cancelling"].includes(tasks[item.id]?.phase)
  )
  const affected = plan.some((i) => i.id === "moon-workbench")
    ? items.filter(
        (i) =>
          i.installed &&
          i.dependencies.includes("moon-workbench") &&
          !plan.some((p) => p.id === i.id)
      )
    : []
  const busyPlan = starting || loading || !!marketError || phase === "running"
  const hasPlan = plan.length > 0
  const labelFor = (id: string) =>
    byId.get(id)?.name ?? pluginsById[id]?.name ?? id

  const prevInstallRef = useRef<typeof install>(null)
  const notifyInstalled = useEffectEvent((ids: string[]) => {
    notifyToast(`已完成：${ids.map(labelFor).join("、")}`, {
      tone: "success",
    })
  })
  useEffect(() => {
    const prev = prevInstallRef.current
    prevInstallRef.current = install
    if (prev?.phase === "running" && install?.phase === "done") {
      notifyInstalled(install.ids)
    }
  }, [install])

  const apply = async () => {
    if (!catalog || blocked || busyPlan || !plan.length) return
    setFailure("")
    try {
      const selection = plan.map(({ id, state }) => ({ id, state }))
      setStarting(true)
      void followPublishedInstall(
        await rpcCall("pluginPublishedInstall", { tag: catalog.tag, selection })
      )
      setReview([])
      setSelected([])
      setBatch(false)
    } catch (error) {
      setFailure(feedbackFromError(error).message)
      await refreshPluginMarket()
      void followPublishedInstall()
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="grid gap-4 empty:hidden">
      {market && (
        <div className="flex flex-wrap items-center gap-2">
          <PluginSearch
            label="搜索官方插件"
            value={query}
            onChange={(marketQuery) => changePluginView({ marketQuery })}
          />
          <Button
            size="sm"
            variant="outline"
            aria-pressed={showAll}
            onClick={() => setShowAll(!showAll)}
          >
            {showAll ? "仅看未安装" : "显示全部"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setBatch(!batch)
              setSelected([])
            }}
          >
            {batch ? "取消多选" : "批量安装"}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新目录"
            disabled={loading}
            onClick={() => void refreshPluginMarket()}
          >
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
          {batch && (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setSelected(visible.filter(canInstall).map((item) => item.id))
                }
              >
                全选当前列表
              </Button>
              <Button
                size="sm"
                disabled={busyPlan || !ids.length}
                onClick={() => setReview(ids)}
              >
                安装所选 ({ids.length})
              </Button>
              <HiddenPluginSelection
                names={items
                  .filter(
                    (item) => ids.includes(item.id) && !visible.includes(item)
                  )
                  .map((item) => item.name)}
              />
            </>
          )}
        </div>
      )}
      {install?.phase === "failed" && (
        <Button
          className="w-fit"
          size="sm"
          variant="outline"
          disabled={busyPlan}
          onClick={() =>
            setReview(
              install.ids.filter(
                (id) => !install.results.some((r) => r.id === id && r.ok)
              )
            )
          }
        >
          重试失败项
        </Button>
      )}
      <Dialog
        open={requested === "updates" || !!requested.length}
        onOpenChange={(open) => {
          if (!open) {
            setReview([])
            setFailure("")
          }
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {hasPlan
                ? plan.some((item) => !item.installed)
                  ? "确认安装"
                  : "确认更新"
                : requested === "updates"
                  ? "插件更新"
                  : "插件安装"}
            </DialogTitle>
            {hasPlan && (
              <DialogDescription>
                {plan.some((i) => i.id === "moon-workbench")
                  ? "先处理工作台基座，再应用相关插件。期间工作台可能暂时不可用。"
                  : "请核对所选插件。原有配置和业务数据将保留。"}
              </DialogDescription>
            )}
          </DialogHeader>
          <ul className="grid max-h-[45vh] gap-2 overflow-y-auto text-sm empty:hidden">
            {plan.map((item) => (
              <li key={item.id} className="flex justify-between gap-2">
                <span className="break-all">
                  {item.name}
                  {!review.includes(item.id) && "（关联依赖）"}
                </span>
                <span className="shrink-0">
                  {item.installed ? "更新" : "安装"}
                </span>
              </li>
            ))}
          </ul>
          {!!affected.length && (
            <p className="text-sm text-muted-foreground">
              随基座重启并保留现有版本的应用：
              {affected.map((i) => i.name).join("、")}
            </p>
          )}
          {loading ? (
            <p role="status">正在刷新目录…</p>
          ) : marketError ? (
            <div role="alert">
              {marketError}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void refreshPluginMarket()}
              >
                重试
              </Button>
            </div>
          ) : (
            !hasPlan && (
              <p role="status" className="text-sm text-muted-foreground">
                {requested === "updates"
                  ? "当前目录中暂无可用更新。"
                  : "没有需要安装或更新的项目。"}
              </p>
            )
          )}
          {blocked && (
            <p role="alert">
              {blocked.name} 暂不可用，请检查兼容性、依赖和运行中的任务。
            </p>
          )}
          {failure && <p role="alert">{failure}</p>}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setReview([])
                setFailure("")
              }}
            >
              {hasPlan ? "取消" : "完成"}
            </Button>
            {!hasPlan && !marketError && (
              <Button
                variant="outline"
                disabled={loading}
                onClick={() => void refreshPluginMarket()}
              >
                <RefreshCw data-icon="inline-start" />
                刷新目录
              </Button>
            )}
            {hasPlan && (
              <Button
                disabled={!!blocked || busyPlan}
                onClick={() => void apply()}
              >
                确认 ({plan.length})
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {statusError && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>无法读取任务状态</AlertTitle>
          <AlertDescription className="break-words">
            {statusError}
          </AlertDescription>
        </Alert>
      )}
      {install &&
        (install.phase === "running" ? (
          <Card size="sm">
            <CardHeader>
              <CardTitle>
                {install.plugin ? labelFor(install.plugin) : "正在安装插件"}
              </CardTitle>
              <CardDescription
                role="status"
                className="flex items-center gap-1.5"
              >
                <Spinner />
                <span>{install.stage}</span>
              </CardDescription>
              {install.stage !== "应用构建" && (
                <CardAction className="self-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void rpcCall("pluginPublishedInstallCancel", {
                        taskId: install.taskId,
                      }).catch((error) =>
                        notifyToast(feedbackFromError(error).message, {
                          tone: "error",
                        })
                      )
                    }
                  >
                    取消任务
                  </Button>
                </CardAction>
              )}
            </CardHeader>
            {install.total > 0 && (
              <CardContent className="flex flex-col gap-2 pt-0">
                <Progress
                  className="h-1.5"
                  aria-label="下载进度"
                  value={Math.min(
                    100,
                    Math.round((install.received / install.total) * 100)
                  )}
                />
                <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                  <span>
                    {(install.received / 1048576).toFixed(1)} /{" "}
                    {(install.total / 1048576).toFixed(1)} MiB
                  </span>
                  <span>
                    {Math.min(
                      100,
                      Math.round((install.received / install.total) * 100)
                    )}
                    %
                  </span>
                </div>
              </CardContent>
            )}
          </Card>
        ) : (
          <Alert variant={install.phase === "done" ? "default" : "destructive"}>
            {install.phase === "done" ? <Check /> : <AlertCircle />}
            <AlertTitle>
              {install.phase === "done" ? "操作完成" : "操作未完成"}
            </AlertTitle>
            <AlertDescription role="status" className="break-words">
              {install.error ||
                install.results.map((item) => (
                  <div key={item.id} className="min-w-0 break-all">
                    {labelFor(item.id)} · {item.message}
                  </div>
                ))}
            </AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="关闭安装状态"
                title="关闭"
                onClick={dismissPublishedInstall}
              >
                <X />
              </Button>
            </AlertAction>
          </Alert>
        ))}
      {marketError && (market || requested.length > 0) && (
        <Alert>
          <AlertTitle>无法读取官方插件目录</AlertTitle>
          <AlertDescription className="grid gap-3 break-words">
            <span>{marketError}</span>
            <div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refreshPluginMarket()}
              >
                重试
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {market &&
        (loading && !catalog ? (
          <div className="grid gap-2" aria-label="正在读取市场">
            {[1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : visible.length ? (
          ["运行基座", "工作台应用", "独立插件"].map((title) => {
            const members = visible.filter((item) => group(item) === title)
            if (!members.length) return null
            return (
              <section key={title} className="grid gap-2">
                <h2 className="text-sm font-medium">{title}</h2>
                <div className="divide-y rounded-xl border bg-card">
                  {members.map((item) => {
                    const repo = repositoryUrl(item.repository)
                    const present = installed(item)
                    const dev = local.get(item.id)?.development
                    const pending = pendingByPluginId[item.id]
                    return (
                      <article
                        key={item.id}
                        className="flex flex-wrap items-center gap-3 px-4 py-3"
                      >
                        {batch && canInstall(item) && (
                          <Checkbox
                            aria-label={`选择 ${item.name}`}
                            checked={ids.includes(item.id)}
                            disabled={busyPlan}
                            onCheckedChange={(value) =>
                              setSelected(
                                value
                                  ? [...ids, item.id]
                                  : ids.filter((id) => id !== item.id)
                              )
                            }
                          />
                        )}
                        <PluginIcon
                          icon={item.icon ?? pluginsById[item.id]?.ui?.icon}
                          plugin={pluginsById[item.id]}
                        />
                        <div className="min-w-0 flex-1 basis-36">
                          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                            <span className="break-all">{item.name}</span>
                            {dev && (
                              <PluginStatusTag tone="dev" label="开发版" />
                            )}
                            {item.version && (
                              <span className="text-xs font-normal text-muted-foreground">
                                v{item.version}
                              </span>
                            )}
                            {repo && (
                              <a
                                href={repo}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`打开 ${item.name} 仓库`}
                              >
                                <ExternalLink className="size-3" />
                              </a>
                            )}
                          </div>
                          <p
                            className="mt-1 line-clamp-2 text-xs text-muted-foreground"
                            title={item.description}
                          >
                            {item.description}
                          </p>
                          {item.incompatibleReason && (
                            <p className="text-xs text-destructive">
                              {item.incompatibleReason}
                            </p>
                          )}
                        </div>
                        {present ? (
                          <span className="text-xs text-muted-foreground">
                            已安装
                          </span>
                        ) : !item.compatible ? (
                          <PluginStatusTag tone="warning" label="不兼容" />
                        ) : (
                          !batch && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busyPlan || !!pending || !item.update}
                              onClick={() => setReview([item.id])}
                            >
                              {pending
                                ? "处理中…"
                                : dev
                                  ? "安装正式版"
                                  : item.id === "moon-workbench"
                                    ? "安装基座"
                                    : "安装"}
                            </Button>
                          )
                        )}
                      </article>
                    )
                  })}
                </div>
              </section>
            )
          })
        ) : (
          !marketError && (
            <Empty className="rounded-xl border border-dashed py-12">
              <EmptyHeader>
                <EmptyTitle>
                  {matches.length
                    ? "匹配的插件均已安装"
                    : queryText
                      ? "没有匹配的插件"
                      : "没有可安装的插件"}
                </EmptyTitle>
                <EmptyDescription>
                  {matches.length
                    ? "可在「已安装」中查看和管理。"
                    : "换个关键词或刷新目录试试。"}
                </EmptyDescription>
              </EmptyHeader>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  changePluginView({ marketQuery: "" })
                  setShowAll(true)
                }}
              >
                显示全部
              </Button>
            </Empty>
          )
        ))}
    </div>
  )
}
