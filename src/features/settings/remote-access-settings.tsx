import { useEffect, useState } from "react"
import QRCode from "qrcode"
import {
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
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

function validateOriginDraft(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ""
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return "地址格式无效，请填写完整的 HTTPS 地址（或本地回环 HTTP 地址）。"
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.protocol !== "https:" &&
      !(
        parsed.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
      ))
  ) {
    return "公网地址须为 HTTPS（仅包含协议与域名/端口）；本地 HTTP 仅支持回环地址。"
  }
  return ""
}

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
    const trimmedDraft = originDraft.trim()
    const effectiveOrigin = trimmedDraft || configState.origin.trim()
    if (enabled && !effectiveOrigin) {
      setError("请先在下方填写网页入口地址（evework origin），再启用远程访问。")
      return
    }
    setSavingOrigin(true)
    setError("")
    try {
      const updated = await rpcCall("remoteAccessConfigure", {
        revision: configState.revision,
        enabled,
        ...(enabled && trimmedDraft && trimmedDraft !== configState.origin
          ? { origin: trimmedDraft }
          : {}),
      })
      setConfigState({
        revision: updated.revision,
        enabled: updated.enabled,
        origin: updated.origin,
      })
      setOriginDraft(updated.origin)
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
        originConfigured={!configState || Boolean(configState.origin.trim())}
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
          <TunnelMounts />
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
    let reading = false
    const read = () => {
      if (reading || document.hidden || controller.signal.aborted) return
      reading = true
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
                <code
                  title={item.id}
                  className="font-mono text-muted-foreground"
                >
                  {item.id.slice(0, 12)}…
                </code>
                <span className="text-muted-foreground">
                  {item.online ? "在线" : "离线"}
                </span>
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
                <Dialog>
                  <DialogTrigger
                    render={
                      <Button size="sm" variant="destructive" disabled={busy}>
                        移除
                      </Button>
                    }
                  />
                  <DialogContent showCloseButton={false}>
                    <DialogHeader>
                      <DialogTitle>移除此设备的远程信任？</DialogTitle>
                      <DialogDescription>
                        设备{" "}
                        <code className="font-mono">
                          {item.id.slice(0, 12)}…
                        </code>{" "}
                        将立即断开连接，后续访问需要重新确认信任。
                      </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                      <DialogClose
                        render={<Button variant="outline">取消</Button>}
                      />
                      <DialogClose
                        render={
                          <Button
                            variant="destructive"
                            onClick={() => void act("forget", item.id)}
                          >
                            确认移除
                          </Button>
                        }
                      />
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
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
    let reading = false
    const read = () => {
      if (reading || document.hidden || controller.signal.aborted) return
      reading = true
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
        .finally(() => {
          reading = false
        })
    }
    read()
    const timer = setInterval(read, 5000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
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
                取消并保留临时副本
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
  originConfigured = true,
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
  originConfigured?: boolean
  originDirty?: boolean
  savingOrigin?: boolean
  originNotice?: string
  onOriginChange?: (next: string) => void
  onSaveOrigin?: () => void
  onCopy: () => void
  onReset: () => void
}) {
  const originValidationError = originDirty ? validateOriginDraft(origin) : ""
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
              {busy && !status.online ? (
                <span className="inline-flex items-center gap-1">
                  <Loader2 className="size-3 animate-spin" />
                  连接中
                </span>
              ) : status.online ? (
                "在线"
              ) : (
                "未连接"
              )}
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
                    title="在新标签页打开远程工作台（含当前连接凭据）"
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
        <details
          className="group border-t pt-3"
          open={!originConfigured ? true : undefined}
        >
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-muted-foreground select-none [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
            <span>远程中继服务地址（evework）</span>
            {!originConfigured && (
              <Badge variant="secondary" className="font-normal">
                启用前必填
              </Badge>
            )}
          </summary>
          {!originConfigured && (
            <p className="mt-2 text-xs text-muted-foreground">
              启用远程访问前，请先填写部署了 Moon 中继的 evework 地址（例如
              https://hunian003-evework.hf.space）。
            </p>
          )}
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
              disabled={
                !status ||
                busy ||
                !originDirty ||
                !origin.trim() ||
                Boolean(originValidationError)
              }
              onClick={onSaveOrigin}
            >
              {savingOrigin ? "保存中…" : "保存"}
            </Button>
          </div>
          {originValidationError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {originValidationError}
            </p>
          )}
        </details>
      )}
    </section>
  )
}

export function RemoteAccessSettings() {
  return <Page />
}

type TunnelMountItem = {
  name: string
  targetUrl: string
  enabled: boolean
  accessToken: string
  hasAccessToken: boolean
  description: string
  publicUrl: string
  shareUrl: string
}

type TunnelStatusState = {
  revision: number
  online: boolean
  issue: string
  mcp: {
    name: string
    enabled: boolean
    targetUrl: string
    publicUrl: string
    gatewayRunning: boolean
  }
  mounts: TunnelMountItem[]
}

function generateShareKey(length = 16): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")
}

function TunnelMounts() {
  const [tunnel, setTunnel] = useState<TunnelStatusState>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingName, setEditingName] = useState<string | null>(null)
  const [name, setName] = useState("")
  const [targetUrl, setTargetUrl] = useState("http://127.0.0.1:3000")
  const [accessToken, setAccessToken] = useState("")
  const [description, setDescription] = useState("")

  useEffect(() => {
    const controller = new AbortController()
    const load = () => {
      if (document.hidden || controller.signal.aborted) return
      void rpcCall("remoteAccessTunnelStatus", {}, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) {
            setTunnel(res)
            setError("")
          }
        })
        .catch((reason) => {
          if (!controller.signal.aborted) {
            setError(errorMessage(reason, "服务隧道状态读取失败。"))
          }
        })
    }
    load()
    const timer = window.setInterval(load, 5000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [])

  function copyText(text: string, label: string) {
    if (!text) return
    void navigator.clipboard
      .writeText(text)
      .then(() => notifyToast(`${label}已复制`, { tone: "success" }))
      .catch(() => setError("复制失败，请手动复制。"))
  }

  function openCreateDialog() {
    setEditingName(null)
    setName("")
    setTargetUrl("http://127.0.0.1:3000")
    setAccessToken(generateShareKey())
    setDescription("")
    setDialogOpen(true)
  }

  function openEditDialog(mount: TunnelMountItem) {
    setEditingName(mount.name)
    setName(mount.name)
    setTargetUrl(mount.targetUrl)
    setAccessToken(mount.accessToken)
    setDescription(mount.description)
    setDialogOpen(true)
  }

  async function toggleMcp(enabled: boolean) {
    if (!tunnel) return
    setBusy(true)
    setError("")
    try {
      const next = await rpcCall("remoteAccessTunnelConfigureMcp", {
        revision: tunnel.revision,
        enabled,
      })
      setTunnel(next)
      notifyToast(
        enabled ? "已开启场端 MCP 云端共享" : "已关闭场端 MCP 云端共享",
        {
          tone: "success",
        }
      )
    } catch (reason) {
      setError(errorMessage(reason, "更新场端 MCP 共享状态失败。"))
    } finally {
      setBusy(false)
    }
  }

  async function toggleMount(mount: TunnelMountItem, enabled: boolean) {
    if (!tunnel) return
    setBusy(true)
    setError("")
    try {
      const next = await rpcCall("remoteAccessTunnelSaveMount", {
        revision: tunnel.revision,
        name: mount.name,
        targetUrl: mount.targetUrl,
        enabled,
        accessToken: mount.accessToken,
        description: mount.description,
      })
      setTunnel(next)
      notifyToast(enabled ? `已启用 ${mount.name}` : `已停用 ${mount.name}`, {
        tone: "success",
      })
    } catch (reason) {
      setError(errorMessage(reason, "切换挂载状态失败。"))
    } finally {
      setBusy(false)
    }
  }

  async function saveMount() {
    if (!tunnel) return
    setBusy(true)
    setError("")
    try {
      const existing = editingName
        ? tunnel.mounts.find((m) => m.name === editingName)
        : undefined
      const next = await rpcCall("remoteAccessTunnelSaveMount", {
        revision: tunnel.revision,
        name: name.trim().toLowerCase(),
        targetUrl: targetUrl.trim(),
        enabled: existing ? existing.enabled : true,
        accessToken: accessToken.trim(),
        description: description.trim(),
      })
      setTunnel(next)
      setDialogOpen(false)
      setEditingName(null)
      notifyToast(editingName ? "挂载配置已更新" : "本地服务挂载已保存", {
        tone: "success",
      })
    } catch (reason) {
      setError(errorMessage(reason, "保存本地挂载失败。"))
    } finally {
      setBusy(false)
    }
  }

  async function removeMount(mountName: string) {
    if (!tunnel) return
    setBusy(true)
    setError("")
    try {
      const next = await rpcCall("remoteAccessTunnelRemoveMount", {
        revision: tunnel.revision,
        name: mountName,
      })
      setTunnel(next)
      notifyToast("已移除挂载", { tone: "success" })
    } catch (reason) {
      setError(errorMessage(reason, "移除挂载失败。"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">
              云端服务挂载（MCP 与本地网页 / API）
            </h2>
            {tunnel && (
              <Badge variant={tunnel.online ? "default" : "secondary"}>
                {tunnel.online ? "隧道在线" : "未连接"}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            通过 evework 反向隧道将本机 MCP
            网关或网页服务共享到当前中继。网页可选访问密钥，MCP
            使用网关凭据。中继可读取转发内容。
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!tunnel || busy}
          onClick={openCreateDialog}
        >
          <Plus className="size-3.5" />
          挂载本地服务
        </Button>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingName ? `编辑挂载 · ${editingName}` : "挂载本地网络服务"}
            </DialogTitle>
            <DialogDescription>
              仅支持本机回环 HTTP 地址（如
              http://127.0.0.1:3000）。留空密钥将公开服务。免密链接包含密钥，请仅分享给可信用户。HTTP
              隧道内容对中继可见。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <label className="text-xs font-medium">
                服务标识（URL 路径名）
              </label>
              <Input
                value={name}
                disabled={Boolean(editingName)}
                onChange={(e) => setName(e.target.value)}
                placeholder="如 web、ollama"
                className="font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">本地回环地址</label>
              <Input
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="http://127.0.0.1:3000"
                className="font-mono"
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium">访问密钥（可选）</label>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setAccessToken(generateShareKey())}
                  >
                    <RefreshCw className="size-3" />
                    随机生成
                  </Button>
                  {accessToken && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setAccessToken("")}
                    >
                      清空
                    </Button>
                  )}
                </div>
              </div>
              <Input
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="留空表示公开访问"
                className="font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">
                说明（可选，会展示在密钥验证页）
              </label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="本地预览站点"
              />
            </div>
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline">取消</Button>} />
            <Button
              disabled={busy || !name.trim() || !targetUrl.trim()}
              onClick={() => void saveMount()}
            >
              {editingName ? "保存修改" : "保存并挂载"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {error && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertTitle>隧道操作失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {tunnel && (
        <div className="space-y-3">
          <div className="rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                  <span>场端 MCP 云端共享（mcp）</span>
                  <Badge variant="secondary" className="font-normal">
                    Streamable HTTP
                  </Badge>
                  {tunnel.mcp.enabled && !tunnel.mcp.gatewayRunning && (
                    <Badge variant="destructive" className="font-normal">
                      本地入站 MCP 服务未运行
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  转发到本地 {tunnel.mcp.targetUrl}，沿用「入站 MCP
                  服务」的共享工具勾选与 Bearer 凭据鉴权，也支持 ?key= 参数。
                </p>
              </div>
              <Switch
                aria-label="开启场端 MCP 云端共享"
                checked={tunnel.mcp.enabled}
                disabled={busy}
                onCheckedChange={(checked) => void toggleMcp(checked)}
              />
            </div>
            {tunnel.mcp.enabled && tunnel.mcp.publicUrl && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <Input
                  readOnly
                  aria-label="云端 MCP 访问地址"
                  className="max-w-full flex-[1_0_12rem] font-mono text-xs"
                  value={tunnel.mcp.publicUrl}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    copyText(tunnel.mcp.publicUrl, "云端 MCP 地址")
                  }
                >
                  <Copy className="size-3.5" />
                  复制地址
                </Button>
              </div>
            )}
          </div>

          {tunnel.mounts.length > 0 && (
            <div className="space-y-2">
              {tunnel.mounts.map((mount) => (
                <div
                  key={mount.name}
                  className="space-y-2.5 rounded-lg border p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                        <span className="font-mono">{mount.name}</span>
                        <span className="text-muted-foreground">→</span>
                        <span className="font-mono text-muted-foreground">
                          {mount.targetUrl}
                        </span>
                        <Badge variant="secondary" className="font-normal">
                          {mount.hasAccessToken ? "密钥保护" : "公开访问"}
                        </Badge>
                      </div>
                      {mount.description && (
                        <p className="text-xs text-muted-foreground">
                          {mount.description}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Switch
                        aria-label={`启停 ${mount.name}`}
                        checked={mount.enabled}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          void toggleMount(mount, checked)
                        }
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={`编辑 ${mount.name}`}
                        onClick={() => openEditDialog(mount)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={`移除 ${mount.name}`}
                        onClick={() => void removeMount(mount.name)}
                      >
                        <Trash2 className="size-3.5 text-destructive" />
                      </Button>
                    </div>
                  </div>
                  {mount.enabled && mount.publicUrl && (
                    <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
                      <Input
                        readOnly
                        aria-label={`${mount.name} 分享地址`}
                        className="max-w-full flex-[1_0_12rem] font-mono text-xs"
                        value={mount.publicUrl}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => copyText(mount.publicUrl, "分享链接")}
                      >
                        <Link2 className="size-3.5" />
                        复制链接
                      </Button>
                      {mount.hasAccessToken && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => copyText(mount.shareUrl, "免密链接")}
                          >
                            <Copy className="size-3.5" />
                            免密链接
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              copyText(mount.accessToken, "访问密钥")
                            }
                          >
                            <KeyRound className="size-3.5" />
                            复制密钥
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        render={
                          <a
                            href={mount.shareUrl || mount.publicUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <ExternalLink className="size-3.5" />
                            打开
                          </a>
                        }
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {tunnel.issue && (
            <p className="text-xs text-muted-foreground">
              状态：{tunnel.issue}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
