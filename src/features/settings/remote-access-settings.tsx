import { useCallback, useEffect, useRef, useState } from "react"
import QRCode from "qrcode"
import {
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  MonitorSmartphone,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Trash2,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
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
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Input } from "@/components/ui/input"
import { notifyToast } from "@/components/ui/notification-toast"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type {
  RemoteAccessConnection,
  RemoteAccessStatus,
} from "@/contracts/rpc.generated"
import { rpcCall } from "@/lib/rpc/client"

export type RemoteStatus = RemoteAccessConnection

type RemoteConfigState = {
  revision: number
  enabled: boolean
  origin: string
}

type DeviceRecord = {
  id: string
  state: "trusted" | "pending"
  online: boolean
}

type UploadReservation = {
  token: string
  version: string
  name: string
  bytes: number | null
  offset: number | null
  uncertain: boolean
}

type TunnelMountItem = {
  blocked: boolean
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
    blocked: boolean
    gatewayRunning: boolean
  }
  mounts: TunnelMountItem[]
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

function generateShareKey(length = 16): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")
}

export function Page() {
  const [status, setStatus] = useState<RemoteStatus>()
  const [qr, setQr] = useState({ url: "", data: "", error: "" })
  const [statusError, setStatusError] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [configState, setConfigState] = useState<RemoteConfigState>()
  const [originDraft, setOriginDraft] = useState("")
  const [savingOrigin, setSavingOrigin] = useState(false)
  const [tunnel, setTunnel] = useState<TunnelStatusState>()
  const [tunnelError, setTunnelError] = useState("")
  const [activeTab, setActiveTab] = useState("chat")
  const [startupFailed, setStartupFailed] = useState(false)
  const [identityRevision, setIdentityRevision] = useState(0)
  const statusEpoch = useRef(0)
  const tunnelEpoch = useRef(0)
  const configRevision = useRef(-1)

  const applyStatus = useCallback((result: RemoteAccessStatus) => {
    if (result.revision < configRevision.current) return
    if (result.revision !== configRevision.current) {
      configRevision.current = result.revision
      setOriginDraft(result.origin)
      setConfigState({
        revision: result.revision,
        enabled: result.enabled,
        origin: result.origin,
      })
      tunnelEpoch.current++
      setTunnel(undefined)
      setTunnelError("")
    }
    setStartupFailed(result.startupFailed)
    setStatus(result)
    setStatusError("")
  }, [])

  useEffect(() => {
    if (busy || savingOrigin) return
    const controller = new AbortController()
    let reading = false
    const read = () => {
      if (reading || document.hidden || controller.signal.aborted) return
      reading = true
      const epoch = statusEpoch.current
      void rpcCall("remoteAccessStatus", {}, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted && epoch === statusEpoch.current)
            applyStatus(result)
        })
        .catch((reason) => {
          if (!controller.signal.aborted && epoch === statusEpoch.current) {
            setStatusError(errorMessage(reason, "远程连接状态读取失败。"))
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
  }, [busy, savingOrigin, applyStatus])

  const updateTunnel = (next: TunnelStatusState) => {
    tunnelEpoch.current++
    setTunnel((prev) => (prev && prev.revision > next.revision ? prev : next))
    setTunnelError("")
  }

  useEffect(() => {
    if (!configState?.enabled || busy || savingOrigin || startupFailed) return
    const controller = new AbortController()
    let reading = false
    const load = () => {
      if (reading || document.hidden || controller.signal.aborted) return
      reading = true
      const epoch = ++tunnelEpoch.current
      void rpcCall("remoteAccessTunnelStatus", {}, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted && epoch === tunnelEpoch.current) {
            setTunnel((prev) =>
              prev && prev.revision > res.revision ? prev : res
            )
            setTunnelError("")
          }
        })
        .catch((reason) => {
          if (!controller.signal.aborted && epoch === tunnelEpoch.current) {
            setTunnelError(errorMessage(reason, "服务隧道状态读取失败。"))
          }
        })
        .finally(() => {
          reading = false
        })
    }
    load()
    const timer = window.setInterval(load, 5000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [
    configState?.enabled,
    configState?.revision,
    busy,
    savingOrigin,
    startupFailed,
  ])

  useEffect(() => {
    let active = true
    if (status?.url) {
      void QRCode.toDataURL(status.url, { width: 240, margin: 2 })
        .then((value) => {
          if (active) setQr({ url: status.url, data: value, error: "" })
        })
        .catch(() => {
          if (active) {
            setQr({
              url: status.url,
              data: "",
              error: "二维码未能生成，请使用连接链接。",
            })
          }
        })
    }
    return () => {
      active = false
    }
  }, [status?.url])

  const toggleEnabled = async (enabled: boolean) => {
    if (!configState || savingOrigin) return
    const trimmedDraft = originDraft.trim()
    const effectiveOrigin = trimmedDraft || configState.origin.trim()
    if (enabled && !effectiveOrigin) {
      setError("请先填写 EveWork 中继地址，再启用远程访问。")
      return
    }
    statusEpoch.current++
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
      applyStatus(updated)
      if (updated.startupFailed) return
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
    statusEpoch.current++
    setSavingOrigin(true)
    setError("")
    try {
      const updated = await rpcCall("remoteAccessConfigure", {
        revision: configState.revision,
        origin: trimmed,
      })
      applyStatus(updated)
      if (updated.startupFailed) return
      notifyToast("中继地址已更新", { tone: "success" })
    } catch (reason) {
      setError(errorMessage(reason, "配置保存失败。"))
    } finally {
      setSavingOrigin(false)
    }
  }

  const originConfigured = Boolean(configState?.origin.trim())
  const originDirty = originDraft.trim() !== (configState?.origin ?? "")
  const originValidationError = originDirty
    ? validateOriginDraft(originDraft)
    : ""

  const serviceStatusBadge = statusError ? (
    <Badge variant="outline">状态未知</Badge>
  ) : !configState ? null : !configState.enabled ? (
    <Badge variant="outline">已停用</Badge>
  ) : startupFailed ? (
    <Badge variant="destructive">启动失败</Badge>
  ) : status?.online ? (
    <Badge
      variant="secondary"
      className="h-auto max-w-full whitespace-normal tabular-nums"
    >
      工作台在线
      {status.clients > 0 && ` · 已信任 ${status.clients} 台`}
      {status.pending > 0 && ` · 待确认 ${status.pending} 台`}
    </Badge>
  ) : (
    <Badge variant="outline">
      {busy || savingOrigin ? (
        <span className="inline-flex items-center gap-1">
          <Spinner className="size-3" />
          连接中
        </span>
      ) : (
        "工作台未连接"
      )}
    </Badge>
  )

  return (
    <TooltipProvider>
      <div className="flex min-w-0 flex-col gap-4">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>远程访问</CardTitle>
              {serviceStatusBadge}
            </div>
            <CardDescription>
              通过 EveWork 中继在手机或外部浏览器访问工作台，或共享本机 MCP
              与网页服务。
            </CardDescription>
            <CardAction>
              <Switch
                checked={configState?.enabled ?? false}
                disabled={!configState || savingOrigin || busy}
                aria-label="启用远程访问"
                onCheckedChange={(checked) => void toggleEnabled(checked)}
              />
            </CardAction>
          </CardHeader>

          <CardContent className="flex flex-col gap-3">
            {(statusError || error) && (
              <Alert variant="destructive">
                <AlertTitle>
                  {statusError ? "状态读取失败，正在自动重试" : "操作未完成"}
                </AlertTitle>
                <AlertDescription className="wrap-anywhere">
                  {statusError || error}
                </AlertDescription>
              </Alert>
            )}

            {startupFailed && (
              <Alert variant="destructive">
                <AlertTitle>启动失败</AlertTitle>
                <AlertDescription>{status?.issue}</AlertDescription>
              </Alert>
            )}

            {!configState ? (
              <Skeleton className="h-8 w-full" />
            ) : (
              <Collapsible defaultOpen={!originConfigured}>
                <CollapsibleTrigger className="flex max-w-full cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground select-none hover:text-foreground [&[data-open]>svg]:rotate-90">
                  <ChevronRight className="size-3.5 transition-transform" />
                  <span className="shrink-0">中继地址</span>
                  {!originConfigured ? (
                    <Badge variant="secondary" className="font-normal">
                      启用前必填
                    </Badge>
                  ) : (
                    <code
                      className="min-w-0 truncate font-mono text-xs font-normal text-foreground/80"
                      title={configState.origin}
                    >
                      {configState.origin}
                    </code>
                  )}
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-3">
                  <FieldGroup>
                    <Field
                      data-invalid={Boolean(originValidationError) || undefined}
                    >
                      <FieldLabel htmlFor="remote-relay-origin">
                        EveWork 服务地址
                      </FieldLabel>
                      <InputGroup>
                        <InputGroupInput
                          id="remote-relay-origin"
                          aria-describedby="remote-relay-origin-hint"
                          aria-invalid={
                            Boolean(originValidationError) || undefined
                          }
                          className="font-mono"
                          disabled={!status || busy}
                          value={originDraft}
                          placeholder="https://your-evework-host"
                          onChange={(event) => {
                            setOriginDraft(event.target.value)
                            setError("")
                          }}
                        />
                        <InputGroupAddon align="inline-end">
                          <InputGroupButton
                            disabled={
                              !status ||
                              busy ||
                              !originDirty ||
                              !originDraft.trim() ||
                              Boolean(originValidationError)
                            }
                            onClick={() => void saveOrigin()}
                          >
                            {savingOrigin ? "保存中…" : "保存"}
                          </InputGroupButton>
                        </InputGroupAddon>
                      </InputGroup>
                      {originValidationError ? (
                        <FieldError id="remote-relay-origin-hint">
                          {originValidationError}
                        </FieldError>
                      ) : (
                        <FieldDescription id="remote-relay-origin-hint">
                          填写 HTTPS 地址，无需附加 /moon。本机调试可用回环 HTTP
                          地址。
                        </FieldDescription>
                      )}
                    </Field>
                  </FieldGroup>
                </CollapsibleContent>
              </Collapsible>
            )}
          </CardContent>
        </Card>

        {configState?.enabled && !startupFailed && (
          <Tabs
            value={activeTab}
            onValueChange={setActiveTab}
            className="flex flex-col gap-4"
          >
            <TabsList className="w-full sm:w-fit max-sm:[&_svg]:hidden">
              <TabsTrigger value="chat">
                <MonitorSmartphone data-icon="inline-start" />
                Chat 工作台
              </TabsTrigger>
              <TabsTrigger value="mcp">
                <Server data-icon="inline-start" />
                MCP 共享
              </TabsTrigger>
              <TabsTrigger value="web">
                <Globe data-icon="inline-start" />
                网页服务共享
              </TabsTrigger>
            </TabsList>

            <TabsContent value="chat" className="flex flex-col gap-4">
              <RemoteConnectionView
                status={status}
                qr={qr.url === status?.url ? qr.data : ""}
                error={qr.url === status?.url ? qr.error : ""}
                busy={busy || savingOrigin}
                copied={copied}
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
                  statusEpoch.current++
                  setBusy(true)
                  setError("")
                  try {
                    const result = await rpcCall("remoteAccessReset", {})
                    setStatus(result)
                    setStatusError("")
                    setTunnel(undefined)
                    setIdentityRevision((value) => value + 1)
                    notifyToast("远程连接已重置", { tone: "success" })
                  } catch (reason) {
                    setError(errorMessage(reason, "重置未确认。"))
                  } finally {
                    setBusy(false)
                  }
                }}
              />
              <Devices key={`${configState.revision}:${identityRevision}`} />
              <UploadReservations />
            </TabsContent>

            <TabsContent value="mcp" className="flex flex-col gap-4">
              <McpShareCard
                tunnel={tunnel}
                readError={tunnelError}
                onUpdate={updateTunnel}
              />
            </TabsContent>

            <TabsContent value="web" className="flex flex-col gap-4">
              <WebMountsCard
                tunnel={tunnel}
                readError={tunnelError}
                onUpdate={updateTunnel}
              />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </TooltipProvider>
  )
}

export function RemoteConnectionView({
  status,
  qr,
  error,
  busy,
  copied = false,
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
  return (
    <Card aria-label="远程访问连接">
      <CardHeader>
        <CardTitle>连接方式</CardTitle>
        <CardDescription>
          扫码或在浏览器打开链接，配对后即可远程使用桌面端会话与工作区。
        </CardDescription>
        <CardAction>
          <AlertDialog>
            <AlertDialogTrigger
              render={
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy || !status}
                >
                  <RotateCcw data-icon="inline-start" />
                  重置连接
                </Button>
              }
            />
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>重置全部远程连接？</AlertDialogTitle>
                <AlertDialogDescription>
                  现有连接链接和所有已信任设备都会立即失效，需要重新扫码配对。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={onReset}>
                  确认重置
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {error && (
          <Alert variant="destructive">
            <AlertTitle>二维码异常</AlertTitle>
            <AlertDescription className="wrap-anywhere">
              {error}
            </AlertDescription>
          </Alert>
        )}

        {!status && !error && (
          <div role="status" aria-label="正在读取远程连接">
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
        )}

        {status && (
          <>
            {status.issue && (
              <Alert>
                <AlertTitle>连接状态提示</AlertTitle>
                <AlertDescription className="wrap-anywhere">
                  {status.issue}
                </AlertDescription>
              </Alert>
            )}

            {status.url && (
              <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
                {qr && (
                  <div className="w-fit shrink-0 rounded-xl border bg-background p-2">
                    <img
                      src={qr}
                      width={144}
                      height={144}
                      alt="连接本机 Moon 的二维码"
                      className="block"
                    />
                  </div>
                )}
                <div className="flex w-full min-w-0 flex-1 flex-col gap-3">
                  <Field>
                    <FieldLabel htmlFor="remote-pair-url">连接链接</FieldLabel>
                    <InputGroup>
                      <InputGroupInput
                        id="remote-pair-url"
                        readOnly
                        className="font-mono text-xs"
                        value={status.url}
                      />
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton onClick={onCopy}>
                          {copied ? (
                            <Check data-icon="inline-start" />
                          ) : (
                            <Copy data-icon="inline-start" />
                          )}
                          {copied ? "已复制" : "复制"}
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                    <FieldDescription>
                      链接可重复使用，仅向可信设备提供。重置连接后旧链接失效。
                    </FieldDescription>
                  </Field>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      render={
                        <a href={status.url} target="_blank" rel="noreferrer">
                          <ExternalLink data-icon="inline-start" />
                          在浏览器打开工作台
                        </a>
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** 设备信任区：新设备完成配对后须在此确认；未确认设备无任何远程操作。 */
function Devices() {
  const epoch = useRef(0)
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
      const issued = epoch.current
      void rpcCall("remoteAccessClients", {}, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted && issued === epoch.current) {
            setItems(result.items)
            setReadError("")
          }
        })
        .catch((reason) => {
          if (!controller.signal.aborted && issued === epoch.current) {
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
    epoch.current++
    setBusy(true)
    setError("")
    try {
      const result = await rpcCall(
        operation === "trust" ? "remoteAccessTrust" : "remoteAccessForget",
        { id: deviceId }
      )
      epoch.current++
      setReadError("")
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

  const sortedItems = items
    ? [...items].sort((a, b) => {
        if (a.state !== b.state) return a.state === "pending" ? -1 : 1
        return Number(b.online) - Number(a.online)
      })
    : undefined

  return (
    <Card aria-label="设备信任">
      <CardHeader>
        <CardTitle>设备信任</CardTitle>
        <CardDescription>
          请核对新设备等待页面上的标识，确认一致后再点击信任。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {(error || readError) && (
          <Alert variant="destructive">
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription className="wrap-anywhere">
              {error || readError}
            </AlertDescription>
          </Alert>
        )}

        {!sortedItems ? (
          !readError && (
            <div role="status" aria-label="正在读取设备列表">
              <Skeleton className="h-14 w-full rounded-lg" />
            </div>
          )
        ) : !sortedItems.length ? (
          <Empty className="border py-6">
            <EmptyHeader>
              <EmptyTitle>暂无设备</EmptyTitle>
              <EmptyDescription>
                客户端扫码连接后会出现在这里等待确认。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="@container divide-y rounded-lg border">
            {sortedItems.map((item) => (
              <li
                key={`${item.state}:${item.id}`}
                className="flex min-h-11 items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span
                    aria-hidden="true"
                    className={
                      item.online
                        ? "size-2 shrink-0 rounded-full bg-primary"
                        : "size-2 shrink-0 rounded-full bg-muted-foreground/40"
                    }
                  />
                  <Badge
                    variant={item.state === "pending" ? "secondary" : "outline"}
                    className="font-normal"
                  >
                    {item.state === "pending" ? "待确认" : "已信任"}
                  </Badge>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <code className="order-last basis-full cursor-default font-mono text-foreground @min-[320px]:order-none @min-[320px]:basis-auto">
                          {item.id.slice(0, 12)}…
                        </code>
                      }
                    />
                    <TooltipContent>{item.id}</TooltipContent>
                  </Tooltip>
                  <span className="text-muted-foreground">
                    {item.online ? "在线" : "离线"}
                  </span>
                </div>
                {item.state === "pending" ? (
                  <Button
                    size="sm"
                    aria-label={`信任设备 ${item.id.slice(0, 12)}`}
                    disabled={busy || !item.online || !!readError}
                    onClick={() => void act("trust", item.id)}
                  >
                    信任
                  </Button>
                ) : (
                  <AlertDialog>
                    <AlertDialogTrigger
                      render={
                        <Button
                          size="sm"
                          variant="destructive"
                          aria-label={`移除设备 ${item.id.slice(0, 12)}`}
                          disabled={busy}
                        >
                          移除
                        </Button>
                      }
                    />
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>
                          移除此设备的远程信任？
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          设备{" "}
                          <code className="font-mono">
                            {item.id.slice(0, 12)}…
                          </code>{" "}
                          将立即断开连接，后续访问需要重新确认信任。
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                          variant="destructive"
                          onClick={() => void act("forget", item.id)}
                        >
                          确认移除
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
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

  if (!issue && (!items || items.length === 0)) {
    return null
  }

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
    <Card aria-label="未完成的远程上传">
      <CardHeader>
        <CardTitle>未完成的远程上传</CardTitle>
        <CardAction>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onRefresh}
          >
            <RefreshCw data-icon="inline-start" />
            刷新
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {issue && (
          <Alert variant="destructive">
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription className="wrap-anywhere">
              {issue}
            </AlertDescription>
          </Alert>
        )}
        {!items ? (
          !issue && (
            <div role="status" aria-label="正在读取远程上传记录">
              <Skeleton className="h-12 w-full rounded-lg" />
            </div>
          )
        ) : !items.length ? (
          <Empty className="border py-6">
            <EmptyHeader>
              <EmptyDescription role="status" className="text-xs">
                没有未完成的接收占位。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="divide-y rounded-lg border">
            {items.map((item) => (
              <div
                key={item.token}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
              >
                <div className="min-w-0 grow basis-56">
                  <div className="text-sm font-medium wrap-anywhere">
                    {item.name}
                  </div>
                  <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground tabular-nums">
                    <span>
                      {item.offset ?? "未知"} / {item.bytes ?? "未知"} 字节
                    </span>
                    <span>
                      {item.uncertain ? "待核对，原副本保留" : "接收未结束"}
                    </span>
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={`取消并保留临时副本：${item.name}`}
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
      </CardContent>
    </Card>
  )
}

type TunnelCardProps = {
  tunnel?: TunnelStatusState
  readError: string
  onUpdate: (next: TunnelStatusState) => void
}

function TunnelError({
  message,
  reading = false,
}: {
  message: string
  reading?: boolean
}) {
  if (!message) return null
  return (
    <Alert variant="destructive">
      <AlertTitle>{reading ? "隧道状态读取失败" : "隧道操作失败"}</AlertTitle>
      <AlertDescription className="wrap-anywhere">{message}</AlertDescription>
    </Alert>
  )
}

function McpShareCard({ tunnel, readError, onUpdate }: TunnelCardProps) {
  const [actionError, setActionError] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  async function toggleMcp(enabled: boolean) {
    if (!tunnel) return
    setBusy(true)
    setActionError("")
    try {
      const next = await rpcCall("remoteAccessTunnelConfigureMcp", {
        revision: tunnel.revision,
        enabled,
      })
      onUpdate(next)
      notifyToast(enabled ? "已开启 MCP 云端共享" : "已关闭 MCP 云端共享", {
        tone: "success",
      })
    } catch (reason) {
      setActionError(errorMessage(reason, "更新 MCP 共享状态失败。"))
    } finally {
      setBusy(false)
    }
  }

  function copyPublicUrl(url: string) {
    setActionError("")
    void navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopied(true)
        notifyToast("云端 MCP 地址已复制", { tone: "success" })
        window.setTimeout(() => setCopied(false), 1600)
      })
      .catch(() => setActionError("复制失败，请手动复制。"))
  }

  return (
    <Card aria-label="MCP 云端共享">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>MCP 云端共享</CardTitle>
          {tunnel?.mcp.enabled && tunnel.online && !readError && (
            <Badge variant="secondary">隧道在线</Badge>
          )}
        </div>
        <CardDescription>
          远端 Agent 通过 EveWork 使用 Streamable HTTP 连接本机网关，沿用「对外
          MCP 共享」中的工具授权和凭据。
        </CardDescription>
        <CardAction>
          <Switch
            aria-label="开启本机 MCP 云端共享"
            checked={tunnel?.mcp.enabled ?? false}
            disabled={!tunnel || busy}
            onCheckedChange={(checked) => void toggleMcp(checked)}
          />
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        <TunnelError message={readError} reading />
        <TunnelError message={actionError} />

        {!tunnel && !readError && (
          <Skeleton className="h-16 w-full rounded-lg" />
        )}

        {tunnel && (
          <>
            {tunnel.mcp.enabled &&
              !tunnel.online &&
              !readError &&
              !tunnel.mcp.blocked && (
                <p role="status" className="text-sm text-muted-foreground">
                  {tunnel.mcp.gatewayRunning && "本机网关仍在运行。"}
                  隧道未连接，重连后将自动显示云端地址。
                </p>
              )}
            {tunnel.mcp.blocked && (
              <Alert variant="destructive">
                <AlertTitle>管理员已停用此 MCP 分享</AlertTitle>
                <AlertDescription>
                  本地服务不受影响，管理员恢复后将自动重新分享。
                </AlertDescription>
              </Alert>
            )}
            {tunnel.mcp.enabled && !tunnel.mcp.gatewayRunning && (
              <Alert variant="destructive">
                <AlertTitle>本机 MCP 网关未运行</AlertTitle>
                <AlertDescription>
                  请先前往「设置 → 对外 MCP 共享」启动本地网关后再使用云端地址。
                </AlertDescription>
              </Alert>
            )}

            {tunnel.mcp.enabled && tunnel.mcp.publicUrl ? (
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="remote-mcp-url">
                    云端 MCP 地址
                  </FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      id="remote-mcp-url"
                      readOnly
                      className="font-mono text-xs"
                      value={tunnel.mcp.publicUrl}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        onClick={() => copyPublicUrl(tunnel.mcp.publicUrl)}
                      >
                        {copied ? (
                          <Check data-icon="inline-start" />
                        ) : (
                          <Copy data-icon="inline-start" />
                        )}
                        {copied ? "已复制" : "复制"}
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                  <FieldDescription>
                    转发至 {tunnel.mcp.targetUrl}。优先使用 Bearer Token。也支持
                    ?key=，请勿分享含凭据的地址。
                  </FieldDescription>
                </Field>
              </FieldGroup>
            ) : (
              !tunnel.mcp.enabled && (
                <Empty className="border py-6">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Server />
                    </EmptyMedia>
                    <EmptyTitle>尚未开启 MCP 云端共享</EmptyTitle>
                    <EmptyDescription>
                      开启后生成中继地址，远端 Agent 需要能访问该中继。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )
            )}

            {tunnel.issue && (
              <p className="text-xs text-muted-foreground">
                隧道状态：{tunnel.issue}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

function WebMountsCard({ tunnel, readError, onUpdate }: TunnelCardProps) {
  const [actionError, setActionError] = useState("")
  const [busy, setBusy] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogRevision, setDialogRevision] = useState(0)
  const [saveError, setSaveError] = useState("")
  const [editingName, setEditingName] = useState<string | null>(null)
  const [name, setName] = useState("")
  const [targetUrl, setTargetUrl] = useState("http://127.0.0.1:3000")
  const [accessToken, setAccessToken] = useState("")
  const [description, setDescription] = useState("")

  function copyText(text: string, label: string) {
    setActionError("")
    if (!text) return
    void navigator.clipboard
      .writeText(text)
      .then(() => notifyToast(`${label}已复制`, { tone: "success" }))
      .catch(() => setActionError("复制失败，请手动复制。"))
  }

  function openCreateDialog() {
    setEditingName(null)
    setName("")
    setTargetUrl("http://127.0.0.1:3000")
    setAccessToken(generateShareKey())
    setDescription("")
    setDialogRevision(tunnel?.revision ?? 0)
    setSaveError("")
    setDialogOpen(true)
  }

  function openEditDialog(mount: TunnelMountItem) {
    setEditingName(mount.name)
    setName(mount.name)
    setTargetUrl(mount.targetUrl)
    setAccessToken(mount.accessToken)
    setDescription(mount.description)
    setDialogRevision(tunnel?.revision ?? 0)
    setSaveError("")
    setDialogOpen(true)
  }

  async function toggleMount(mount: TunnelMountItem, enabled: boolean) {
    if (!tunnel) return
    setBusy(true)
    setActionError("")
    try {
      const next = await rpcCall("remoteAccessTunnelSaveMount", {
        revision: tunnel.revision,
        name: mount.name,
        targetUrl: mount.targetUrl,
        enabled,
        accessToken: mount.accessToken,
        description: mount.description,
      })
      onUpdate(next)
      notifyToast(enabled ? `已启用 ${mount.name}` : `已停用 ${mount.name}`, {
        tone: "success",
      })
    } catch (reason) {
      setActionError(errorMessage(reason, "切换挂载状态失败。"))
    } finally {
      setBusy(false)
    }
  }

  async function saveMount() {
    if (!tunnel) return
    setBusy(true)
    setActionError("")
    try {
      if (dialogRevision !== tunnel.revision) {
        setSaveError("挂载配置已变化，请关闭后重新打开。")
        return
      }
      const normalizedName = name.trim().toLowerCase()
      if (
        !editingName &&
        tunnel.mounts.some((mount) => mount.name === normalizedName)
      ) {
        setSaveError("服务标识已存在，请更换标识或编辑已有挂载。")
        return
      }
      const existing = editingName
        ? tunnel.mounts.find((m) => m.name === editingName)
        : undefined
      const next = await rpcCall("remoteAccessTunnelSaveMount", {
        revision: dialogRevision,
        name: normalizedName,
        targetUrl: targetUrl.trim(),
        enabled: existing ? existing.enabled : true,
        accessToken: accessToken.trim(),
        description: description.trim(),
      })
      onUpdate(next)
      setDialogOpen(false)
      setEditingName(null)
      notifyToast(editingName ? "挂载配置已更新" : "本地服务挂载已保存", {
        tone: "success",
      })
    } catch (reason) {
      setSaveError(errorMessage(reason, "保存本地挂载失败。"))
    } finally {
      setBusy(false)
    }
  }

  async function removeMount(mountName: string) {
    if (!tunnel) return
    setBusy(true)
    setActionError("")
    try {
      const next = await rpcCall("remoteAccessTunnelRemoveMount", {
        revision: tunnel.revision,
        name: mountName,
      })
      onUpdate(next)
      notifyToast("已移除挂载", { tone: "success" })
    } catch (reason) {
      setActionError(errorMessage(reason, "移除挂载失败。"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card aria-label="网页服务共享">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2 max-sm:col-span-full">
          <CardTitle>网页服务共享</CardTitle>
          {tunnel && (
            <Badge variant={tunnel.online ? "secondary" : "outline"}>
              {tunnel.online ? "隧道在线" : "未连接"}
            </Badge>
          )}
        </div>
        <CardDescription className="max-sm:col-span-full">
          通过 EveWork 分享本机回环 HTTP
          服务。隧道在线仅表示中继已连接，分享前请打开网页确认。
        </CardDescription>
        <CardAction className="max-sm:col-span-full max-sm:row-start-3 max-sm:mt-2 max-sm:justify-self-start">
          <Button
            size="sm"
            variant="outline"
            disabled={!tunnel || busy}
            onClick={openCreateDialog}
          >
            <Plus data-icon="inline-start" />
            挂载本地服务
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="wrap-anywhere">
                {editingName ? `编辑挂载 · ${editingName}` : "挂载本地网络服务"}
              </DialogTitle>
              <DialogDescription>
                中继可以看到经 HTTP 隧道转发的内容。
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="mount-name">服务标识</FieldLabel>
                <Input
                  id="mount-name"
                  aria-describedby="mount-name-hint"
                  value={name}
                  disabled={Boolean(editingName)}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="如 web、ollama"
                  className="font-mono"
                />
                <FieldDescription
                  id="mount-name-hint"
                  className="wrap-anywhere"
                >
                  用于路径 /moon/t/主机/{name || "服务标识"}/。限 1–32
                  位小写字母、数字和短横线，不能以短横线开头或使用 mcp。
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="mount-target">本地回环地址</FieldLabel>
                <Input
                  id="mount-target"
                  aria-describedby="mount-target-hint"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="http://127.0.0.1:3000"
                  className="font-mono"
                />
                <FieldDescription id="mount-target-hint">
                  仅支持本机回环 HTTP 地址，不含账号、密码、查询参数或片段。
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="mount-token">访问密钥（可选）</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="mount-token"
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    placeholder="留空表示公开访问"
                    className="font-mono"
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      onClick={() => setAccessToken(generateShareKey())}
                    >
                      <RefreshCw data-icon="inline-start" />
                      随机
                    </InputGroupButton>
                    {accessToken && (
                      <InputGroupButton onClick={() => setAccessToken("")}>
                        清空
                      </InputGroupButton>
                    )}
                  </InputGroupAddon>
                </InputGroup>
              </Field>
              <Field>
                <FieldLabel htmlFor="mount-desc">说明（可选）</FieldLabel>
                <Input
                  id="mount-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="展示在密钥验证页"
                />
              </Field>
            </FieldGroup>
            {saveError && <FieldError role="alert">{saveError}</FieldError>}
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

        <TunnelError message={readError} reading />
        <TunnelError message={actionError} />

        {!tunnel && !readError && (
          <Skeleton className="h-20 w-full rounded-lg" />
        )}

        {tunnel && !tunnel.mounts.length ? (
          <Empty className="border py-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Globe />
              </EmptyMedia>
              <EmptyTitle>暂未挂载本地网页服务</EmptyTitle>
              <EmptyDescription>
                可将本地开发服务器或内网 Web 工具安全映射到云端链接。
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" variant="outline" onClick={openCreateDialog}>
                <Plus data-icon="inline-start" />
                挂载本地服务
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          tunnel && (
            <div className="flex flex-col gap-3">
              {tunnel.mounts.map((mount) => (
                <div
                  key={mount.name}
                  className="flex flex-col gap-3 rounded-lg border p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 grow basis-56 flex-col gap-1 wrap-anywhere">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                        <span className="min-w-0 font-mono">{mount.name}</span>
                        <Badge variant="secondary" className="font-normal">
                          {mount.hasAccessToken ? "密钥保护" : "公开访问"}
                        </Badge>
                      </div>
                      <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
                        {mount.targetUrl}
                      </p>
                      {mount.blocked && (
                        <p className="text-xs text-destructive">
                          管理员已停用此分享，恢复后将自动重新分享。
                        </p>
                      )}
                      {mount.description && (
                        <p className="text-xs text-muted-foreground">
                          {mount.description}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Switch
                        aria-label={`启停 ${mount.name}`}
                        checked={mount.enabled}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          void toggleMount(mount, checked)
                        }
                      />
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              disabled={busy}
                              aria-label={`编辑 ${mount.name}`}
                              onClick={() => openEditDialog(mount)}
                            >
                              <Pencil />
                            </Button>
                          }
                        />
                        <TooltipContent>编辑挂载</TooltipContent>
                      </Tooltip>
                      <AlertDialog>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <AlertDialogTrigger
                                render={
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={`移除 ${mount.name}`}
                                  >
                                    <Trash2 className="text-destructive" />
                                  </Button>
                                }
                              />
                            }
                          />
                          <TooltipContent>移除挂载</TooltipContent>
                        </Tooltip>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle className="wrap-anywhere">
                              移除挂载「{mount.name}」？
                            </AlertDialogTitle>
                            <AlertDialogDescription>
                              移除后公网分享地址将立即失效，不影响本地服务本身运行。
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>取消</AlertDialogCancel>
                            <AlertDialogAction
                              variant="destructive"
                              onClick={() => void removeMount(mount.name)}
                            >
                              确认移除
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </div>

                  {mount.enabled && mount.publicUrl && (
                    <>
                      <Separator />
                      <div className="@container flex flex-col gap-2">
                        <InputGroup>
                          <InputGroupInput
                            readOnly
                            aria-label={`${mount.name} 分享地址`}
                            className="font-mono text-xs"
                            value={mount.publicUrl}
                          />
                          <InputGroupAddon align="inline-end">
                            <InputGroupButton
                              aria-label={`复制 ${mount.name} 分享链接`}
                              onClick={() =>
                                copyText(mount.publicUrl, "分享链接")
                              }
                            >
                              <Copy data-icon="inline-start" />
                              复制
                            </InputGroupButton>
                          </InputGroupAddon>
                        </InputGroup>

                        <div className="flex flex-wrap items-center gap-2">
                          {mount.hasAccessToken && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                aria-label={`复制免密链接 · ${mount.name}`}
                                onClick={() =>
                                  copyText(mount.shareUrl, "免密链接")
                                }
                              >
                                <Copy data-icon="inline-start" />
                                复制免密链接
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                aria-label={`复制密钥 · ${mount.name}`}
                                onClick={() =>
                                  copyText(mount.accessToken, "访问密钥")
                                }
                              >
                                <KeyRound data-icon="inline-start" />
                                复制密钥
                              </Button>
                            </>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            className="ml-auto @max-2xs:w-full"
                            render={
                              <a
                                aria-label={`打开 ${mount.name}`}
                                href={mount.shareUrl || mount.publicUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <ExternalLink data-icon="inline-start" />
                                打开
                              </a>
                            }
                          />
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          )
        )}

        {tunnel?.issue && (
          <p className="text-xs text-muted-foreground">
            隧道状态：{tunnel.issue}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

export function RemoteAccessSettings() {
  return <Page />
}
