import { useEffect, useState } from "react"
import QRCode from "qrcode"
import {
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  RefreshCw,
  RotateCcw,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Skeleton } from "@/components/ui/skeleton"
import { notifyToast } from "@/components/ui/notification-toast"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Switch } from "@/components/ui/switch"
import { rpcCall } from "@/lib/rpc/client"

export type RemoteStatus = {
  online: boolean
  clients: number
  issue: string
  url: string
}

type RemoteConfigState = {
  revision: number
  enabled: boolean
  origin: string
}

const errorMessage = (reason: unknown, fallback: string) =>
  reason instanceof Error
    ? reason.message
    : typeof reason === "string" && reason.trim()
      ? reason
      : fallback

export function Page() {
  const [status, setStatus] = useState<RemoteStatus>()
  const [qr, setQr] = useState({ url: "", data: "", error: "" })
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [configState, setConfigState] = useState<RemoteConfigState>()
  const [originDraft, setOriginDraft] = useState("")
  const [savingOrigin, setSavingOrigin] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let reading = false
    const read = () => {
      if (reading || document.hidden || controller.signal.aborted) return
      reading = true
      void rpcCall("remoteAccessStatus", {}, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) {
            setStatus(result)
            setConfigState((prev) => {
              if (prev?.revision !== result.revision)
                setOriginDraft(result.origin)
              return {
                revision: result.revision,
                enabled: result.enabled,
                origin: result.origin,
              }
            })
            setError("")
          }
        })
        .catch((reason) => {
          if (!controller.signal.aborted) {
            setError(errorMessage(reason, "远程连接状态读取失败。"))
          }
        })
        .finally(() => {
          reading = false
        })
    }
    read()
    const onVisible = () => {
      if (!document.hidden) read()
    }
    document.addEventListener("visibilitychange", onVisible)
    const timer = setInterval(read, 2000)
    return () => {
      controller.abort()
      document.removeEventListener("visibilitychange", onVisible)
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    let active = true
    if (status?.url)
      void QRCode.toDataURL(status.url, { width: 240, margin: 2 })
        .then((value) => {
          if (active) setQr({ url: status.url, data: value, error: "" })
        })
        .catch(() => {
          if (active)
            setQr({
              url: status.url,
              data: "",
              error: "二维码未能生成，请使用连接链接。",
            })
        })
    return () => {
      active = false
    }
  }, [status?.url])

  const toggleEnabled = async (enabled: boolean) => {
    if (!configState || savingOrigin) return
    setSavingOrigin(true)
    setError("")
    try {
      const updated = await rpcCall("remoteAccessConfigure", {
        revision: configState.revision,
        enabled,
      })
      setConfigState({
        revision: updated.revision,
        enabled: updated.enabled,
        origin: updated.origin,
      })
      setStatus(updated)
      notifyToast(enabled ? "远程访问已启用" : "远程访问已停用", {
        tone: "success",
      })
    } catch (reason) {
      setError(errorMessage(reason, "远程访问状态更新失败。"))
    } finally {
      setSavingOrigin(false)
    }
  }

  const saveOrigin = async () => {
    const trimmed = originDraft.trim()
    if (!configState || !trimmed || savingOrigin) return
    setSavingOrigin(true)
    setError("")
    try {
      const updated = await rpcCall("remoteAccessConfigure", {
        revision: configState.revision,
        origin: trimmed,
      })
      setConfigState({
        revision: updated.revision,
        enabled: updated.enabled,
        origin: updated.origin,
      })
      setOriginDraft(updated.origin)
      setStatus(updated)
      notifyToast("网页入口地址已更新", { tone: "success" })
    } catch (reason) {
      setError(errorMessage(reason, "配置保存失败。"))
    } finally {
      setSavingOrigin(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
        <h3>远程访问服务</h3>
        <div className="flex shrink-0 items-center gap-2">
          <Switch
            checked={configState?.enabled ?? false}
            disabled={!configState || savingOrigin || busy}
            aria-label="启用远程访问"
            onCheckedChange={(checked) => void toggleEnabled(checked)}
          />
          {configState && (
            <span className="text-xs text-muted-foreground">
              {configState.enabled ? "已启用" : "已停用"}
            </span>
          )}
        </div>
      </div>
      <RemoteConnectionView
        status={status}
        qr={qr.url === status?.url ? qr.data : ""}
        error={error || (qr.url === status?.url ? qr.error : "")}
        busy={busy || savingOrigin}
        copied={copied}
        origin={originDraft}
        originDirty={originDraft.trim() !== configState?.origin}
        savingOrigin={savingOrigin}
        onOriginChange={setOriginDraft}
        onSaveOrigin={() => void saveOrigin()}
        onCopy={() => {
          if (!status?.url) return
          void navigator.clipboard
            .writeText(status.url)
            .then(() => {
              setCopied(true)
              notifyToast("连接链接已复制", { tone: "success" })
              window.setTimeout(() => setCopied(false), 1600)
            })
            .catch(() => setError("链接复制失败，请重新复制。"))
        }}
        onReset={async () => {
          setBusy(true)
          setError("")
          try {
            const result = await rpcCall("remoteAccessReset", {})
            setStatus(result)
            notifyToast("远程连接已重置", { tone: "success" })
          } catch (reason) {
            setError(errorMessage(reason, "重置未确认。"))
          } finally {
            setBusy(false)
          }
        }}
      />
      {configState?.enabled && (
        <>
          <Devices />
          <UploadReservations />
        </>
      )}
    </div>
  )
}

type DeviceRecord = {
  id: string
  state: "trusted" | "pending"
  online: boolean
}

/** 设备信任区：新设备完成配对后须在此确认；未确认设备无任何远程操作。 */
function Devices() {
  const [items, setItems] = useState<DeviceRecord[]>()
  const [readError, setReadError] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const read = () => {
      if (document.hidden || controller.signal.aborted) return
      void rpcCall("remoteAccessClients", {}, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) {
            setItems(result.items)
            setReadError("")
          }
        })
        .catch((reason) => {
          if (!controller.signal.aborted) {
            setReadError(errorMessage(reason, "设备列表读取失败。"))
          }
        })
    }
    read()
    const onVisible = () => {
      if (!document.hidden) read()
    }
    document.addEventListener("visibilitychange", onVisible)
    const timer = setInterval(read, 2000)
    return () => {
      controller.abort()
      document.removeEventListener("visibilitychange", onVisible)
      clearInterval(timer)
    }
  }, [])

  const act = async (operation: "trust" | "forget", deviceId: string) => {
    setBusy(true)
    setError("")
    try {
      const result = await rpcCall(
        operation === "trust" ? "remoteAccessTrust" : "remoteAccessForget",
        { id: deviceId }
      )
      setItems(result.items)
      notifyToast(operation === "trust" ? "已信任该设备" : "已移除该设备", {
        tone: "success",
      })
    } catch (reason) {
      setError(errorMessage(reason, "操作未完成。"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-panel" aria-label="设备信任">
      <h3>设备信任</h3>
      {(error || readError) && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="wrap-anywhere">
            {error || readError}
          </AlertDescription>
        </Alert>
      )}
      {!items ? (
        !readError && (
          <div role="status" aria-label="正在读取设备列表">
            <Skeleton className="h-12 w-full" />
          </div>
        )
      ) : !items.length ? (
        <Empty className="border py-6">
          <EmptyHeader>
            <EmptyTitle>暂无已配对或待确认设备</EmptyTitle>
            <EmptyDescription>
              远程客户端扫码握手后将在此显示，确认信任后方可执行远程操作。
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="divide-y rounded-lg border">
          {items.map((item) => (
            <li
              key={`${item.state}:${item.id}`}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  aria-hidden="true"
                  className={
                    item.online
                      ? "size-2 shrink-0 rounded-full bg-emerald-500"
                      : "size-2 shrink-0 rounded-full bg-muted-foreground/40"
                  }
                />
                <Badge
                  variant={item.state === "pending" ? "secondary" : "outline"}
                  className="font-normal"
                >
                  {item.state === "pending" ? "待确认" : "已信任"}
                </Badge>
                <code className="font-mono text-muted-foreground">
                  {item.id.slice(0, 12)}…
                </code>
              </div>
              {item.state === "pending" ? (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void act("trust", item.id)}
                >
                  信任
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void act("forget", item.id)}
                >
                  移除
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

type UploadReservation = {
  token: string
  version: string
  name: string
  bytes: number | null
  offset: number | null
  uncertain: boolean
}

function UploadReservations() {
  const [items, setItems] = useState<UploadReservation[]>()
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState("")
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void rpcCall("remoteAccessUploadReservations", {}, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return
        setItems(value.items)
        setMore(value.more)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setIssue(errorMessage(reason, "上传记录读取失败。"))
        }
      })
    return () => controller.abort()
  }, [revision])

  return (
    <UploadReservationsView
      items={items}
      more={more}
      busy={busy}
      issue={issue}
      onRefresh={() => {
        setIssue("")
        setRevision((value) => value + 1)
      }}
      onCancel={(item) => {
        setBusy(true)
        setIssue("")
        void rpcCall("remoteAccessUploadIsolate", {
          token: item.token,
          version: item.version,
        })
          .then(() => {
            notifyToast("已取消接收占位并保留副本", { tone: "success" })
          })
          .catch((reason) => setIssue(errorMessage(reason, "取消失败。")))
          .finally(() => {
            setBusy(false)
            setRevision((value) => value + 1)
          })
      }}
    />
  )
}

export function UploadReservationsView({
  items,
  more,
  busy,
  issue,
  onRefresh,
  onCancel,
}: {
  items?: UploadReservation[]
  more: boolean
  busy: boolean
  issue: string
  onRefresh: () => void
  onCancel: (item: UploadReservation) => void
}) {
  return (
    <section className="settings-panel" aria-label="未完成的远程上传">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3>未完成的远程上传</h3>
        <Button variant="outline" size="sm" disabled={busy} onClick={onRefresh}>
          <RefreshCw className="size-3.5" />
          刷新
        </Button>
      </div>
      {issue && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="wrap-anywhere">{issue}</AlertDescription>
        </Alert>
      )}
      {!items ? (
        !issue && (
          <div role="status" aria-label="正在读取远程上传记录">
            <Skeleton className="h-12 w-full" />
          </div>
        )
      ) : !items.length ? (
        <p role="status" className="text-xs text-muted-foreground">
          没有未完成的接收占位。
        </p>
      ) : (
        <div className="divide-y rounded-lg border">
          {items.map((item) => (
            <div
              key={item.token}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
            >
              <div className="min-w-0 flex-1 break-all">
                <div className="text-sm font-medium">{item.name}</div>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {item.offset ?? "未知"} / {item.bytes ?? "未知"} 字节
                  {item.uncertain ? " · 待核对，原副本保留" : " · 接收未结束"}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => onCancel(item)}
              >
                取消并保留副本
              </Button>
            </div>
          ))}
        </div>
      )}
      {more && (
        <p className="text-xs text-muted-foreground">
          还有其他记录，处理后刷新查看。
        </p>
      )}
    </section>
  )
}

export function RemoteConnectionView({
  status,
  qr,
  error,
  busy,
  copied = false,
  origin = "",
  originDirty = false,
  savingOrigin = false,
  onOriginChange,
  onSaveOrigin,
  onCopy,
  onReset,
}: {
  status?: RemoteStatus
  qr: string
  error: string
  busy: boolean
  copied?: boolean
  origin?: string
  originDirty?: boolean
  savingOrigin?: boolean
  originNotice?: string
  onOriginChange?: (next: string) => void
  onSaveOrigin?: () => void
  onCopy: () => void
  onReset: () => void
}) {
  return (
    <section
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      aria-label="远程访问连接"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3>远程连接</h3>
          {status && (
            <Badge variant={status.online ? "secondary" : "outline"}>
              {status.online ? "在线" : "未连接"}
            </Badge>
          )}
          {status && status.clients > 0 && (
            <span className="text-xs text-muted-foreground tabular-nums">
              已连接 {status.clients} 端
            </span>
          )}
        </div>
        <Dialog>
          <DialogTrigger
            render={
              <Button
                variant="destructive"
                size="sm"
                disabled={busy || !status}
              >
                <RotateCcw className="size-3.5" />
                重置连接
              </Button>
            }
          />
          <DialogContent showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>重置全部远程连接？</DialogTitle>
              <DialogDescription>
                现有连接链接和所有已信任设备都会立即失效，需要重新扫码配对。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button variant="outline">取消</Button>} />
              <DialogClose
                render={
                  <Button variant="destructive" onClick={onReset}>
                    确认重置
                  </Button>
                }
              />
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {error && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="wrap-anywhere">{error}</AlertDescription>
        </Alert>
      )}

      {!status && !error && (
        <div role="status" aria-label="正在读取远程连接">
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      )}
      {status && (
        <>
          {status.issue && (
            <p role="status" className="wrap-anywhere">
              {status.issue}
            </p>
          )}
          {status.url && (
            <div className="settings-remote-pairing">
              {qr && (
                <div className="w-fit shrink-0 rounded-xl border bg-white p-2">
                  <img
                    src={qr}
                    width={160}
                    height={160}
                    alt="连接本机 Moon 的二维码"
                    className="block"
                  />
                </div>
              )}
              <div className="flex w-full min-w-0 flex-1 flex-col gap-2">
                <div className="settings-actions items-center">
                  <Input
                    readOnly
                    aria-label="远程连接地址"
                    className="max-w-full flex-[1_0_10rem] font-mono"
                    value={status.url}
                  />
                  <Button variant="outline" size="sm" onClick={onCopy}>
                    {copied ? (
                      <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {copied ? "已复制" : "复制"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    render={
                      <a href={status.url} target="_blank" rel="noreferrer">
                        <ExternalLink className="size-3.5" />
                        打开
                      </a>
                    }
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  仅向信任对象提供此链接或二维码。
                </p>
              </div>
            </div>
          )}
        </>
      )}

      {onOriginChange && onSaveOrigin && (
        <details className="group border-t pt-3">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground select-none [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
            <span>网页入口地址（evework origin）</span>
          </summary>
          <div className="settings-actions mt-3 items-center">
            <Input
              aria-label="evework 网页地址"
              className="max-w-full flex-[1_0_12rem] font-mono"
              disabled={!status || busy}
              value={origin}
              placeholder="https://..."
              onChange={(event) => onOriginChange(event.target.value)}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!status || busy || !originDirty || !origin.trim()}
              onClick={onSaveOrigin}
            >
              {savingOrigin ? "保存中…" : "保存"}
            </Button>
          </div>
        </details>
      )}
    </section>
  )
}

export function RemoteAccessSettings() {
  return <Page />
}
