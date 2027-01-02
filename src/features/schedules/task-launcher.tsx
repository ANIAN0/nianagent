import { useEffect, useRef, useState } from "react"
import { useScheduleWrite, readFavorites } from "./schedule-client"
import { listen } from "@tauri-apps/api/event"
import { isTauri } from "@tauri-apps/api/core"
import {
  pluginLaunchTarget,
  openNativeApplication,
  openWorkbenchPage,
  preparePluginPage,
  usePluginStore,
} from "@/features/plugins/plugin-store"
import type { PluginDescriptor } from "@/contracts/rpc.generated"
import { Puzzle, Play, AppWindow } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { notifyToast } from "@/components/ui/notification-toast"
import { Input } from "@/components/ui/input"
import { feedbackFromError } from "@/lib/operation-issue"
import { rpcCall } from "@/lib/rpc/client"
import type { ScheduleSummary } from "@/contracts/rpc.generated"

type Row =
  | { name: string; target: string }
  | ScheduleSummary
  | { name: string; plugin: PluginDescriptor }
function rowKey(row: Row) {
  return "plugin" in row
    ? "plugin-" + row.plugin.id
    : "target" in row
      ? "app-" + row.target
      : row.id
}
export function TaskLauncher({
  onPage,
  onHistory,
}: {
  onHistory: (id: string) => void
  onPage: (pluginId: string, pageId: string) => void
}) {
  const plugins = usePluginStore((s) => s.pluginsById)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [matches, setRows] = useState<Row[]>([])
  const rows: Row[] = open
    ? [
        ...matches,
        ...Object.values(plugins)
          .filter(
            (plugin) =>
              pluginLaunchTarget(plugin) &&
              plugin.name.toLowerCase().includes(query.toLowerCase())
          )
          .sort(
            (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
          )
          .map((plugin) => ({ plugin, name: plugin.name })),
      ]
    : []

  const [revision, setRevision] = useState(0)
  const [selection, select] = useState<string>()
  const selected = selection
    ? rows.findIndex((row) => rowKey(row) === selection)
    : 0
  const write = useScheduleWrite(
    (request) => {
      if (request.operation !== "scheduleRunNow") return
      const id = request.input.id
      setOpen(false)
      notifyToast("任务已受理", {
        actions: (
          <Button size="sm" variant="outline" onClick={() => onHistory(id)}>
            查看运行记录
          </Button>
        ),
      })
    },
    () => setRevision((value) => value + 1)
  )
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const sending = useRef(false)
  useEffect(() => {
    const show = () => {
      select(undefined)
      setLoading(true)
      setQuery("")
      setRows([])
      setRevision((v) => v + 1)
      setOpen(true)
      input.current?.focus()
    }
    window.addEventListener("moon-task-launcher", show)
    const unlisten = isTauri()
      ? listen("moon://task-launcher", show)
      : undefined
    return () => {
      window.removeEventListener("moon-task-launcher", show)
      void unlisten?.then((fn) => fn())
    }
  }, [])
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      const { signal } = controller
      if (signal.aborted) return
      setRows([])
      select(undefined)
      setError("")
      setLoading(true)
      void Promise.allSettled([
        rpcCall(
          "scheduleList",
          { query, limit: 30, favorites: readFavorites() },
          signal
        ),
        rpcCall("scheduleApps", { query }, signal),
      ]).then(([tasks, apps]) => {
        if (signal.aborted) return
        const nextRows = [
          ...(tasks.status === "fulfilled" ? tasks.value.items : []),
          ...(apps.status === "fulfilled" ? apps.value.items : []),
        ]
        setRows(nextRows)
        if (nextRows[0]) select(rowKey(nextRows[0]))
        const failed = [tasks, apps].find((r) => r.status === "rejected")
        if (failed?.status === "rejected")
          setError(feedbackFromError(failed.reason).message)
        setLoading(false)
      })
    }, 120)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [open, query, revision])
  useEffect(() => {
    results.current?.children[selected]?.scrollIntoView({ block: "nearest" })
  }, [selected])
  const activeKey = rows[selected] && rowKey(rows[selected])
  if (!loading && activeKey && !selection) select(activeKey)
  async function run(row: Row) {
    if (sending.current || write.pending) return
    sending.current = true
    setBusy(true)
    setError("")
    try {
      if ("plugin" in row) {
        const target = pluginLaunchTarget(row.plugin)
        if (!target) throw new Error("插件不可用。")
        if (target.host === "native") await openNativeApplication(row.plugin)
        else if (target.host === "workbench")
          await openWorkbenchPage(row.plugin.id, target.id)
        else {
          await preparePluginPage(row.plugin.id)
          onPage(row.plugin.id, target.id)
        }
      } else if ("target" in row)
        await rpcCall("scheduleLaunch", { target: row.target })
      else {
        if (!write.attempt)
          write.submit({
            operation: "scheduleRunNow",
            input: {
              id: row.id,
              expectedRevision: row.revision,
              requestId: crypto.randomUUID(),
            },
          })
        return
      }
      setOpen(false)
    } catch (e) {
      setError(feedbackFromError(e).message)
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  const pendingInput = write.attempt?.write.input
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next)
      }}
    >
      <DialogContent
        initialFocus={() => input.current}
        className="flex max-h-[min(640px,85dvh)] flex-col gap-3 overflow-hidden sm:max-w-xl"
      >
        <DialogTitle>快捷启动</DialogTitle>
        <DialogDescription className="sr-only">
          用方向键选择，按回车运行任务、打开应用或插件。
        </DialogDescription>
        <Input
          ref={input}
          placeholder="搜索应用、任务或插件"
          aria-label="搜索应用、任务或插件"
          maxLength={120}
          disabled={busy}
          value={query}
          onChange={(e) => {
            setRows([])
            select(undefined)
            setLoading(true)
            setQuery(e.target.value)
          }}
          onKeyDown={(e) => {
            if (
              e.nativeEvent.isComposing ||
              (e.repeat && e.key === "Enter") ||
              !rows.length
            )
              return
            if (e.key === "Enter" && !loading && rows[selected]) {
              e.preventDefault()
              void run(rows[selected])
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault()
              const next =
                (Math.max(0, selected) +
                  rows.length +
                  (e.key === "ArrowDown" ? 1 : -1)) %
                rows.length
              select(rowKey(rows[next]))
            }
          }}
        />
        {!write.pending && (write.issue || write.attempt) && (
          <div role="alert" className="text-sm wrap-anywhere">
            {write.issue?.message ?? "上一次任务请求待核对，请先确认实际结果。"}
            {write.attempt?.write.operation === "scheduleRunNow" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void write.check()}
              >
                核对原请求
              </Button>
            )}
            {write.attempt && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setOpen(false)
                  onHistory(
                    pendingInput && "id" in pendingInput ? pendingInput.id : ""
                  )
                }}
              >
                任务中心
              </Button>
            )}
          </div>
        )}
        {error && (
          <div role="alert" className="text-sm text-destructive">
            {error}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setRevision((v) => v + 1)}
            >
              刷新列表
            </Button>
          </div>
        )}
        <div ref={results} className="min-h-0 overflow-y-auto">
          {rows.map((row, index) => (
            <Button
              key={rowKey(row)}
              variant={selected === index ? "secondary" : "ghost"}
              title={row.name}
              className="w-full justify-start"
              disabled={
                busy || write.pending || (!!write.attempt && "id" in row)
              }
              onClick={() => void run(row)}
            >
              {"plugin" in row ? (
                <Puzzle />
              ) : "target" in row ? (
                <AppWindow />
              ) : (
                <Play />
              )}
              <span className="min-w-0 flex-1 truncate text-left">
                {row.name}
              </span>
              <span className="text-xs text-muted-foreground">
                {"plugin" in row ? "插件" : "target" in row ? "应用" : "任务"}
              </span>
            </Button>
          ))}
        </div>
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            正在搜索…
          </p>
        ) : (
          !rows.length &&
          !error && (
            <p role="status" className="py-6 text-center text-muted-foreground">
              未找到匹配的应用、任务或插件
            </p>
          )
        )}
      </DialogContent>
    </Dialog>
  )
}
