import { useEffect, useState } from "react"
import { isTauri } from "@tauri-apps/api/core"
import { Activity } from "lucide-react"
import type {
  PluginDescriptor,
  PluginRunPolicy,
  PluginRuntimeSnapshot,
} from "@/contracts/rpc.generated"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
} from "@/components/ui/sheet"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog"
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectValue,
} from "@/components/ui/select"
import { notifyToast } from "@/components/ui/notification-toast"
import { feedbackFromError } from "@/lib/operation-issue"
import { rpcCall } from "@/lib/rpc/client"
import { fetchOverlayPerf } from "../pet-overlay/pet-overlay-bridge"
import { refreshBrowserPlugins } from "./plugin-store"
import { useOpeningWorkbench } from "./plugin-workbench-link"

const labels = {
  demand: "按需运行",
  background: "后台运行",
  startup: "随 Moon 启动",
}
const policyHints: Record<PluginRunPolicy, string> = {
  demand: "首次调用时启动，空闲超时后停止",
  background: "首次调用时启动，空闲时保持运行",
  startup: "启用插件或启动 Moon 时运行",
}
function failure(error: unknown) {
  notifyToast(feedbackFromError(error).message, { tone: "error" })
}

export function RunPolicyField({
  plugin,
  disabled,
}: {
  plugin: PluginDescriptor
  disabled: boolean
}) {
  const [saving, setSaving] = useState(false)
  async function change(policy: PluginRunPolicy) {
    setSaving(true)
    try {
      await rpcCall("pluginRunPolicy", {
        id: plugin.id,
        generation: plugin.generation,
        policy,
      })
      refreshBrowserPlugins()
    } catch (error) {
      failure(error)
    } finally {
      setSaving(false)
    }
  }
  if (!plugin.runPolicy) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="grid gap-1">
        <span className="text-sm font-medium">运行策略</span>
        <span className="text-xs text-muted-foreground">
          {policyHints[plugin.runPolicy]}
        </span>
      </div>
      <Select
        value={plugin.runPolicy}
        disabled={saving || disabled}
        onValueChange={(value) => {
          if (value) void change(value as PluginRunPolicy)
        }}
      >
        <SelectTrigger aria-label="运行策略">
          <SelectValue>{labels[plugin.runPolicy]}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end" className="max-w-[calc(100vw-2rem)]">
          <SelectGroup>
            {Object.entries(labels).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  )
}

type Row = {
  id: string
  instance: string
  name: string
  detail: string
  confirmation?: string
  disconnect?: boolean
  idle?: boolean
  readonly?: boolean
}

function details(at: string, start?: string, bytes?: number) {
  const seconds = start
    ? Math.max(0, Math.floor((Date.parse(at) - Date.parse(start)) / 1000))
    : null
  return [
    seconds === null
      ? ""
      : seconds < 60
        ? `${seconds} 秒`
        : `${Math.floor(seconds / 60)} 分钟`,
    bytes ? `${(bytes / 1048576).toFixed(1)} MiB` : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

function runtimeRows(
  snapshot: PluginRuntimeSnapshot,
  plugins: PluginDescriptor[],
  memory: Map<number, number>
) {
  const rows: Row[] = []
  const workers = snapshot.workers ?? []
  const active = snapshot.processes.filter(
    (p) =>
      p.state === "running" || p.state === "starting" || p.state === "stopping"
  )
  for (const service of snapshot.sharedServices) {
    if (!service.running && !service.developmentId) continue
    const modules = [
      ...new Set([
        ...service.activeModules,
        ...plugins
          .filter((p) => p.enabled && p.workbenchModule)
          .map((p) => p.workbenchModule!),
      ]),
    ].map((id) => plugins.find((p) => p.workbenchModule === id)?.name ?? id)
    const affected = modules.length ? `影响 ${modules.join("、")}。` : ""
    rows.push({
      id: "moon-workbench",
      instance:
        service.developmentId ??
        `${service.external ? "external" : service.pid}:${service.startedAt}`,
      name: service.name,
      detail: [
        service.external ? "外部连接" : "共享服务",
        details(
          snapshot.capturedAt,
          service.startedAt,
          memory.get(service.pid ?? 0)
        ),
        modules.join("、"),
      ]
        .filter(Boolean)
        .join(" · "),
      disconnect: service.external,
      readonly: service.external
        ? !(service.developmentId || service.startedAt)
        : !service.pid,
      confirmation:
        affected +
        (service.external
          ? "只断开 Moon 连接，外部进程继续运行。"
          : "工作台页面将暂时无法访问，下次从 Moon 打开时重新启动。"),
    })
  }
  for (const id of new Set([
    ...workers.map((w) => w.pluginId),
    ...active.map((p) => p.pluginId),
  ])) {
    const worker = workers.find((w) => w.pluginId === id)
    const processes = active.filter((p) => p.pluginId === id)
    const started = processes.map((p) => p.startedAt).sort()[0]
    const bytes = processes.reduce(
      (sum, p) => sum + (memory.get(p.pid ?? 0) ?? 0),
      0
    )
    const tasks =
      worker?.tasks ??
      snapshot.tasks.filter((t) => !t.terminal && t.pluginId === id).length
    rows.push({
      id,
      instance: worker?.instance ?? "",
      name: plugins.find((p) => p.id === id)?.name ?? id,
      detail: [
        worker ? labels[worker.policy] : "宿主管理",
        tasks
          ? `${tasks} 个任务`
          : worker?.busy
            ? "使用中"
            : worker
              ? "空闲"
              : "运行中",
        details(snapshot.capturedAt, started, bytes),
      ]
        .filter(Boolean)
        .join(" · "),
      idle: !!worker && !worker.busy,
      readonly: !worker,
      confirmation: worker?.busy
        ? "停止会中断当前工作，已执行的操作不会自动撤销。请先核对结果，再决定是否重试。"
        : undefined,
    })
  }
  return rows
}

export function PluginRuntimePanel({
  plugins,
}: {
  plugins: PluginDescriptor[]
}) {
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<PluginRuntimeSnapshot>()
  const [memory, setMemory] = useState(new Map<number, number>())
  const [confirm, setConfirm] = useState<Row>()
  const [busy, setBusy] = useState(false)
  const [readError, setReadError] = useState("")
  const [revision, setRevision] = useState(0)
  const opening = useOpeningWorkbench()
  const baseEnabled = plugins.some((p) => p.workbenchService && p.enabled)
  useEffect(() => {
    if (busy || opening) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number
    async function read() {
      try {
        const data = await rpcCall("pluginRuntimeSnapshot", {}, signal)
        if (signal.aborted) return
        setSnapshot(data)
        setReadError("")
        if (open && isTauri()) {
          const perf = await fetchOverlayPerf().catch(() => null)
          if (!signal.aborted)
            setMemory(
              new Map(
                perf?.processes.map((p) => [p.pid, p.memoryBytes] as const)
              )
            )
        }
      } catch (error) {
        if (signal.aborted) return
        setReadError(feedbackFromError(error).message)
        return
      }
      if (!signal.aborted) timer = window.setTimeout(read, open ? 3000 : 15000)
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [open, busy, opening, baseEnabled, revision])
  const rows = snapshot ? runtimeRows(snapshot, plugins, memory) : []
  const idle = rows.filter((r) => r.idle)
  async function stop(targets: Row[], confirmed = false) {
    if (busy) return
    setConfirm(undefined)
    setBusy(true)
    const errors: string[] = []
    try {
      for (const row of targets) {
        try {
          const next = await rpcCall("pluginStopRuntime", {
            id: row.id,
            instance: row.instance,
            confirmed,
          })
          setSnapshot(next)
          if (row.id === "moon-workbench") refreshBrowserPlugins()
        } catch (error) {
          errors.push(row.name + " · " + feedbackFromError(error).message)
        }
      }
      if (errors.length)
        notifyToast(targets.length === 1 ? "操作未完成" : "部分服务未停止", {
          tone: "error",
          actions: errors.join("；"),
        })
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <Activity aria-hidden="true" />
        {readError || !snapshot ? "运行管理" : `运行中 ${rows.length}`}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="gap-0">
          <SheetHeader>
            <SheetTitle>运行管理</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 divide-y overflow-y-auto px-4">
            {readError ? (
              <Alert variant="destructive">
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 wrap-anywhere">{readError}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setRevision((v) => v + 1)}
                  >
                    重新读取
                  </Button>
                </AlertDescription>
              </Alert>
            ) : !rows.length ? (
              <p
                role="status"
                className="py-6 text-center text-muted-foreground"
              >
                {snapshot ? "暂无运行中的服务" : "读取中…"}
              </p>
            ) : (
              rows.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center gap-3 py-3"
                >
                  <div className="min-w-0 flex-1 basis-36 wrap-anywhere">
                    <div className="font-medium">{row.name}</div>
                    <div className="mt-1 text-xs leading-5 text-muted-foreground tabular-nums">
                      {row.detail}
                    </div>
                  </div>
                  {!row.readonly && (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`${row.disconnect ? "断开" : "停止"}${row.name}`}
                      disabled={busy}
                      onClick={() =>
                        row.confirmation ? setConfirm(row) : void stop([row])
                      }
                    >
                      {row.disconnect ? "断开" : "停止"}
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
          <SheetFooter>
            <Button
              variant="outline"
              disabled={!!readError || busy || !idle.length}
              onClick={() => void stop(idle)}
            >
              停止全部空闲服务
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      {confirm && (
        <AlertDialog
          open
          onOpenChange={(value) => {
            if (!value) setConfirm(undefined)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirm.disconnect ? "断开" : "停止"}
                {confirm.name}？
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirm.confirmation}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="outline" onClick={() => setConfirm(undefined)}>
                取消
              </Button>
              <Button
                variant="destructive"
                onClick={() => void stop([confirm], true)}
              >
                确认{confirm.disconnect ? "断开" : "停止"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )
}
