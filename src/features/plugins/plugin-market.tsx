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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { notifyToast } from "@/components/ui/notification-toast"
import { feedbackFromError } from "@/lib/operation-issue"
import { rpcCall } from "@/lib/rpc/client"
import type { RpcResults } from "@/contracts/rpc.generated"
import { PluginIcon, PluginSearch, PluginStatusTag } from "./plugin-manager-ui"
import {
  changePluginView,
  dismissPublishedInstall,
  followPublishedInstall,
  refreshPluginMarket,
  usePluginStore,
} from "./plugin-store"
import { repositoryUrl } from "./plugin-settings-state"

type MarketItem = RpcResults["pluginPublishedCatalog"]["items"][number]
const emptyCatalog: MarketItem[] = []
const categories = new Map([
  ["all", "全部分类"],
  ["workspace", "工作区"],
  ["automation", "自动化"],
  ["integration", "集成"],
  ["desktop", "桌面"],
  ["utility", "实用工具"],
  ["uncategorized", "未分类"],
])

function installationPlan(root: MarketItem, items: Map<string, MarketItem>) {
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
  visit(root)
  return [...requested.values()]
}

export function PluginMarket() {
  const {
    marketCatalog: catalog,
    marketLoading: loading,
    marketError,
    marketInstall: install,
    marketInstallError: statusError,
    marketQuery: query,
    marketCategory: category,
    pendingByPluginId,
    tasks,
    pluginsById,
  } = usePluginStore((state) => state)
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    void refreshPluginMarket()
    void followPublishedInstall()
  }, [])
  const [starting, setStarting] = useState(false)
  const phase = install?.phase

  const items = catalog?.items ?? emptyCatalog
  const byId = new Map(items.map((item) => [item.id, item]))
  const queryText = query.trim().toLowerCase()
  const filtered = Boolean(queryText || category !== "all")
  const categoryFor = (item: MarketItem) =>
    item.category && categories.has(item.category)
      ? item.category
      : "uncategorized"
  const visible = items.filter(
    (item) =>
      (category === "all" || categoryFor(item) === category) &&
      [item.name, item.description, item.id].some((text) =>
        text.toLowerCase().includes(queryText)
      )
  )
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

  const apply = async (target: MarketItem, plan: MarketItem[]) => {
    if (!catalog) return
    setErrors((current) => ({ ...current, [target.id]: "" }))
    try {
      const selection = plan.map(({ id, state }) => ({ id, state }))
      setStarting(true)
      void followPublishedInstall(
        await rpcCall("pluginPublishedInstall", { tag: catalog.tag, selection })
      )
    } catch (error) {
      setErrors((current) => ({
        ...current,
        [target.id]: feedbackFromError(error).message,
      }))
      await refreshPluginMarket()
      void followPublishedInstall()
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <PluginSearch
          label="搜索官方插件"
          value={query}
          onChange={(marketQuery) => changePluginView({ marketQuery })}
        />
        <Select
          value={category}
          onValueChange={(marketCategory) =>
            marketCategory && changePluginView({ marketCategory })
          }
        >
          <SelectTrigger aria-label="按插件分类筛选" className="w-32">
            <SelectValue>{categories.get(category)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {[...categories].map(([id, label]) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="刷新目录"
          title="刷新目录"
          disabled={loading}
          onClick={() => void refreshPluginMarket()}
        >
          <RefreshCw className={cn(loading && "animate-spin")} />
        </Button>
      </div>
      {statusError && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>无法读取插件安装状态</AlertTitle>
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
                    取消安装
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
              {install.phase === "done" ? "插件安装完成" : "插件安装未完成"}
            </AlertTitle>
            <AlertDescription role="status" className="break-words">
              {install.phase === "done"
                ? `已完成：${install.ids.map(labelFor).join("、")}`
                : install.error ||
                  install.results
                    .filter((item) => !item.ok)
                    .map((item) => labelFor(item.id) + "：" + item.message)
                    .join("；")}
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
      {marketError && (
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
      {loading && !catalog ? (
        <div
          className="grid gap-3 @min-[565px]/plugin-settings:grid-cols-2"
          aria-label="正在读取插件市场"
        >
          {[0, 1, 2, 3].map((id) => (
            <div
              key={id}
              className="flex flex-col gap-3 rounded-xl border bg-card p-4"
            >
              <div className="flex items-start gap-3">
                <Skeleton className="size-9 shrink-0 rounded-lg" />
                <div className="grid flex-1 gap-1.5">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-3.5 w-full" />
                </div>
              </div>
              <Separator className="mt-2" />
              <div className="flex items-center justify-between">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-7 w-14 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      ) : visible.length ? (
        <div className="grid gap-3 @min-[565px]/plugin-settings:grid-cols-2">
          {visible.map((item) => {
            const plan = installationPlan(item, byId)
            const dependencies = item.dependencies.map(labelFor)
            const linked = plan
              .filter(({ id }) => id !== item.id)
              .map(({ name }) => name)
            const missing = item.dependencies.find((id) => !byId.has(id))
            const incompatible = plan.find((target) => !target.compatible)
            const pending = pendingByPluginId[item.id]
            const relatedPending = plan.some(
              ({ id }) =>
                pendingByPluginId[id] ||
                ["running", "applying", "cancelling"].includes(tasks[id]?.phase)
            )
            const repository = repositoryUrl(item.repository)
            const dependencyNote = linked.length
              ? `将同步${item.installed ? "更新或安装" : "安装"}：${linked.join("、")}`
              : dependencies.length
                ? `依赖：${dependencies.join("、")}`
                : ""
            const errorText =
              errors[item.id] ||
              item.incompatibleReason ||
              (missing
                ? `目录中缺少依赖 ${labelFor(missing)}。`
                : incompatible
                  ? `${incompatible.name}：${incompatible.incompatibleReason}`
                  : "")
            const busy = pending === "install" || pending === "update"

            return (
              <article
                key={item.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-foreground/15"
                aria-label={item.name}
              >
                <div className="flex items-start gap-3">
                  <PluginIcon
                    icon={item.icon ?? pluginsById[item.id]?.ui?.icon}
                    plugin={pluginsById[item.id]}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm leading-5 font-medium text-foreground">
                        {item.name}
                      </h2>
                      {!item.compatible && (
                        <PluginStatusTag tone="destructive" label="不兼容" />
                      )}
                    </div>
                    <p
                      className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground"
                      title={item.description}
                    >
                      {item.description}
                    </p>
                  </div>
                </div>

                {dependencyNote && (
                  <p className="text-xs leading-5 text-muted-foreground">
                    {dependencyNote}
                  </p>
                )}

                {errorText && (
                  <p
                    role="alert"
                    className="text-xs leading-5 text-destructive"
                  >
                    {errorText}
                  </p>
                )}

                <Separator className="mt-auto" />
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    {item.version && (
                      <span className="truncate tabular-nums">
                        v{item.version}
                      </span>
                    )}
                    {item.version && <span aria-hidden="true">·</span>}
                    <span className="truncate">
                      {categories.get(categoryFor(item))}
                    </span>
                    {repository && (
                      <a
                        href={repository}
                        target="_blank"
                        rel="noreferrer"
                        title="打开插件仓库"
                        aria-label={`打开 ${item.name} 仓库`}
                        className="ml-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <ExternalLink className="size-3" />
                      </a>
                    )}
                  </div>

                  {item.update && item.compatible ? (
                    <Button
                      type="button"
                      variant={item.installed ? "default" : "outline"}
                      size="sm"
                      disabled={
                        starting ||
                        phase === "running" ||
                        !!missing ||
                        !!incompatible ||
                        relatedPending
                      }
                      aria-busy={busy || undefined}
                      onClick={() => void apply(item, plan)}
                    >
                      {busy && <Spinner data-icon="inline-start" />}
                      {pending === "install"
                        ? "正在安装…"
                        : pending === "update"
                          ? "正在更新…"
                          : item.installed
                            ? "更新"
                            : "安装"}
                    </Button>
                  ) : (
                    item.compatible && (
                      <span className="inline-flex h-7 shrink-0 items-center gap-1 text-xs text-muted-foreground select-none">
                        <Check className="size-3.5" aria-hidden="true" />
                        已安装
                      </span>
                    )
                  )}
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        !marketError && (
          <Empty className="rounded-xl border border-dashed py-12">
            <EmptyHeader>
              <EmptyTitle>
                {filtered ? "没有匹配的官方插件" : "暂无可用的官方插件"}
              </EmptyTitle>
              {filtered && (
                <EmptyDescription>可调整搜索词或分类。</EmptyDescription>
              )}
            </EmptyHeader>
            {filtered && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  changePluginView({ marketQuery: "", marketCategory: "all" })
                }
              >
                清空筛选
              </Button>
            )}
          </Empty>
        )
      )}
    </div>
  )
}
