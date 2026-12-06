import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { RefreshCw, Search, X } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { notifyToast } from "@/components/ui/notification-toast"
import { Skeleton } from "@/components/ui/skeleton"
import { feedbackFromError } from "@/lib/operation-issue"
import { rpcCall } from "@/lib/rpc/client"
import type { RpcResults } from "@/contracts/rpc.generated"

export function PublishedPluginDialog({
  selectWorkbench = false,
  onClose,
  onApplied,
}: {
  selectWorkbench?: boolean
  onClose(): void
  onApplied(): void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const [catalog, setCatalog] = useState<RpcResults["pluginPublishedCatalog"]>()
  const [selection, setSelection] = useState<string[]>(
    selectWorkbench ? ["moon-workbench"] : []
  )
  const [query, setQuery] = useState("")
  const [loading, setLoading] = useState(true)
  const [applying, setApplying] = useState(false)
  const [catalogError, setCatalogError] = useState("")

  const fetchCatalog = useCallback(
    (signal?: AbortSignal) =>
      rpcCall("pluginPublishedCatalog", {}, signal).then(
        (next) => {
          if (signal?.aborted) return
          setCatalog(next)
          setCatalogError("")
          setLoading(false)
        },
        (failure: unknown) => {
          if (signal?.aborted) return
          setCatalogError(
            feedbackFromError(failure, "请检查网络连接后重试。").message
          )
          setLoading(false)
        }
      ),
    []
  )

  const loadCatalog = useCallback(async () => {
    setLoading(true)
    setCatalogError("")
    await fetchCatalog()
  }, [fetchCatalog])

  useEffect(() => {
    const controller = new AbortController()
    void fetchCatalog(controller.signal)
    return () => controller.abort()
  }, [fetchCatalog])

  const items = useMemo(() => catalog?.items ?? [], [catalog])
  const selected = useMemo(() => {
    const next = new Set(
      items
        .filter(
          (item) =>
            item.update && item.compatible && selection.includes(item.id)
        )
        .map((item) => item.id)
    )
    for (const item of items) {
      if (!next.has(item.id)) continue
      for (const dep of item.dependencies) {
        if (
          items.some(
            (candidate) =>
              candidate.id === dep && candidate.update && candidate.compatible
          )
        )
          next.add(dep)
      }
    }
    if (next.has("moon-workbench")) {
      for (const item of items) {
        if (
          item.dependencies.includes("moon-workbench") &&
          item.installed.trim() &&
          item.update &&
          item.compatible
        )
          next.add(item.id)
      }
    }
    return next
  }, [items, selection])

  const actionable = useMemo(
    () =>
      items.filter(
        (item) =>
          item.update &&
          item.compatible &&
          (selectWorkbench || item.id !== "moon-workbench")
      ),
    [items, selectWorkbench]
  )

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase()
    const visible = items.filter((item) => {
      if (!text) return true
      return (
        item.name.toLowerCase().includes(text) ||
        item.description.toLowerCase().includes(text) ||
        item.id.toLowerCase().includes(text)
      )
    })
    return visible.sort((a, b) => {
      if (selectWorkbench && a.id === "moon-workbench") return -1
      if (selectWorkbench && b.id === "moon-workbench") return 1
      if (a.id === "moon-workbench") return 1
      if (b.id === "moon-workbench") return -1
      return Number(b.update) - Number(a.update)
    })
  }, [items, query, selectWorkbench])

  const toggleAll = () => {
    const allSelected =
      actionable.length > 0 &&
      actionable.every((item) => selection.includes(item.id))
    setSelection(allSelected ? [] : actionable.map((item) => item.id))
  }

  const applySelected = async () => {
    if (!catalog || !selected.size) return
    setApplying(true)
    try {
      const applied = await rpcCall("pluginPublishedApply", {
        tag: catalog.tag,
        selection: items
          .filter((item) => selected.has(item.id))
          .map(({ id, state }) => ({ id, state })),
      })
      const failures = applied.filter((item) => !item.ok)
      const failedIds = new Set(failures.map((item) => item.id))
      const succeeded = applied.length - failures.length
      setSelection((current) => current.filter((id) => failedIds.has(id)))
      if (failures.length) {
        const names = new Map(items.map((item) => [item.id, item.name]))
        notifyToast(succeeded ? "部分插件未能安装或更新" : "安装或更新失败", {
          tone: succeeded ? "warning" : "error",
          anchor: dialog.current,
          actions: (
            <ul className="mt-1 max-h-32 overflow-y-auto text-xs">
              {failures.map((item) => (
                <li key={item.id}>
                  {names.get(item.id) ?? item.id}：{item.message}
                </li>
              ))}
            </ul>
          ),
        })
      } else if (succeeded) {
        notifyToast(`已安装或更新 ${succeeded} 个插件`, {
          tone: "success",
          anchor: dialog.current,
        })
      }
      onApplied()
      await loadCatalog()
    } catch (failure) {
      const feedback = feedbackFromError(failure, "请稍后重试。")
      notifyToast("安装或更新未能完成", {
        tone: "error",
        anchor: dialog.current,
        actions: feedback.message,
      })
    } finally {
      setApplying(false)
    }
  }

  const busy = loading || applying

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !applying) onClose()
      }}
    >
      <DialogContent
        ref={dialog}
        className="flex max-h-[85vh] flex-col gap-4 sm:max-w-xl"
      >
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle>官方插件市场</DialogTitle>
            {catalog?.tag && (
              <Badge variant="secondary" className="font-normal">
                {catalog.tag.replace(/^catalog-/, "")}
              </Badge>
            )}
          </div>
          <DialogDescription>
            {selectWorkbench
              ? "安装共享工作台服务后，关闭此窗口即可继续原操作。"
              : "按需安装或升级官方插件，安装后即刻生效。"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="搜索官方插件"
              className="h-8 pr-8 pl-8 text-xs"
              placeholder="搜索插件名称或用途"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                aria-label="清除搜索"
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                onClick={() => setQuery("")}
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          {actionable.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={toggleAll}
            >
              {actionable.every((item) => selection.includes(item.id))
                ? "取消全选"
                : `全选可装（${actionable.length}）`}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="刷新目录"
            disabled={busy}
            onClick={() => void loadCatalog()}
          >
            <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />
          </Button>
        </div>

        {catalogError && (
          <Alert>
            <AlertTitle>无法读取官方插件目录</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <span className="break-words">{catalogError}</span>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void loadCatalog()}
                >
                  重试
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border">
          {loading && !catalog ? (
            <div
              className="flex flex-col gap-2 p-3"
              aria-label="正在加载官方插件"
            >
              <Skeleton className="h-14 w-full rounded-md" />
              <Skeleton className="h-14 w-full rounded-md" />
              <Skeleton className="h-14 w-full rounded-md" />
              <Skeleton className="h-14 w-full rounded-md" />
            </div>
          ) : filtered.length > 0 ? (
            <div className="divide-y divide-border">
              {filtered.map((item) => {
                const isSelected = selected.has(item.id)
                const isAutoDependency =
                  isSelected && !selection.includes(item.id)
                const isInstalled = Boolean(item.installed.trim())
                const statusBadge = !item.compatible ? (
                  <Badge
                    variant="destructive"
                    className="h-5 px-1.5 text-xs font-normal"
                  >
                    需升级 Moon
                  </Badge>
                ) : !item.update ? (
                  <Badge
                    variant="secondary"
                    className="h-5 px-1.5 text-xs font-normal"
                  >
                    已是最新
                  </Badge>
                ) : isInstalled ? (
                  <Badge
                    variant="outline"
                    className="h-5 px-1.5 text-xs font-normal text-amber-600"
                  >
                    可升级
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="h-5 px-1.5 text-xs font-normal"
                  >
                    未安装
                  </Badge>
                )
                return (
                  <label
                    key={item.id}
                    className="flex cursor-pointer items-start gap-3 px-3.5 py-3 transition-colors hover:bg-accent/35 has-[:disabled]:cursor-default has-[:disabled]:opacity-75"
                  >
                    <Checkbox
                      className="mt-0.5"
                      checked={isSelected}
                      disabled={
                        busy ||
                        !item.update ||
                        !item.compatible ||
                        isAutoDependency
                      }
                      onCheckedChange={(checked) =>
                        setSelection(
                          checked === true
                            ? [...selection, item.id]
                            : selection.filter((id) => id !== item.id)
                        )
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">
                          {item.name}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {item.version
                            ? item.version.replace(/^(?:v)?(?=\d)/, "v")
                            : catalog?.tag}
                        </span>
                        {statusBadge}
                        {isAutoDependency && (
                          <span className="text-xs text-muted-foreground">
                            {item.id === "moon-workbench"
                              ? "随工作台自动安装"
                              : "随共享服务同步更新"}
                          </span>
                        )}
                      </div>
                      {item.description && (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {item.description}
                        </p>
                      )}
                      {!item.compatible && item.incompatibleReason && (
                        <p className="mt-0.5 text-xs text-destructive">
                          {item.incompatibleReason}
                        </p>
                      )}
                    </div>
                  </label>
                )
              })}
            </div>
          ) : (
            <p className="p-6 text-center text-xs text-muted-foreground">
              {query.trim() ? "没有匹配的官方插件。" : "暂无可显示的官方插件。"}
            </p>
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={applying}
            onClick={onClose}
          >
            关闭
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || !selected.size}
            onClick={() => void applySelected()}
          >
            {applying
              ? "正在安装…"
              : selected.size
                ? `安装所选（${selected.size}）`
                : "选择要安装的插件"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
