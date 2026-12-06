import { useEffect, useId, useState } from "react"
import type {
  WorkbenchDependency,
  WorkbenchRecovery,
} from "@/contracts/rpc.generated"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { rpcCall } from "@/lib/rpc/client"
import { PublishedPluginDialog } from "./plugin-published-dialog"
import { pluginsChanged } from "./plugin-service"

export function useWorkbenchDependency(enabled: boolean) {
  const [status, setStatus] = useState<WorkbenchDependency>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let controller: AbortController | undefined
    const refresh = () => {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      setError("")
      void rpcCall("pluginWorkbenchDependency", {}, signal).then(
        (result) => {
          if (!signal.aborted) setStatus(result)
        },
        (failure: unknown) => {
          if (signal.aborted) return
          setStatus(undefined)
          setError(
            failure instanceof Error
              ? failure.message
              : "无法读取共享工作台状态。"
          )
        }
      )
    }
    refresh()
    window.addEventListener("moon:plugins-changed", refresh)
    return () => {
      controller?.abort()
      window.removeEventListener("moon:plugins-changed", refresh)
    }
  }, [enabled, revision])
  return { status, error, refresh: () => setRevision((value) => value + 1) }
}

export function hasWorkbenchDependencyIssue(
  dependency: ReturnType<typeof useWorkbenchDependency>,
  requireService = true
) {
  const { status, error } = dependency
  if (error) return true
  if (!status) return false
  if (status.developmentId && !status.developmentConnected) return true
  if (requireService && !status.installedBuildId && !status.developmentId) {
    return true
  }
  return false
}

export function PluginWorkbenchDependencyPanel({
  dependency: { status, error, refresh },
  disabled,
}: {
  dependency: ReturnType<typeof useWorkbenchDependency>
  disabled?: boolean
}) {
  const [marketOpen, setMarketOpen] = useState(false)
  const disconnected = status?.developmentId && !status.developmentConnected
  let summary = "正在检查当前数据集的共享工作台服务…"
  if (error) summary = error
  else if (disconnected)
    summary = status?.installedBuildId
      ? "本地开发服务无法连接。重新连接，或断开开发连接以切回正式服务。"
      : "本地开发服务无法连接。重新连接，或断开开发连接后安装正式服务。"
  else if (status?.developmentConnected)
    summary = "笔记、Skill 与会话工作台共用此开发连接。"
  else if (status?.installedBuildId)
    summary = "笔记、Skill 与会话工作台共用此服务，打开工作台时按需启动。"
  else if (status)
    summary =
      "笔记、Skill 与会话工作台共用此服务。安装正式服务或连接本地开发服务后即可使用。"
  return (
    <Alert>
      <AlertTitle>共享工作台服务</AlertTitle>
      <AlertDescription className="space-y-2">
        {status && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              {status.installedBuildId ? "正式服务已安装" : "正式服务未安装"}
            </Badge>
            {(status.installedBuildId || status.developmentId) && (
              <Badge variant="outline">
                {status.developmentId
                  ? status.developmentConnected
                    ? "本地开发服务已连接"
                    : "本地开发服务已断开"
                  : status.running
                    ? "运行中"
                    : status.statusLabel}
              </Badge>
            )}
            {status.installedBuildId && (
              <span className="font-mono text-xs break-all">
                {status.installedBuildId}
              </span>
            )}
          </div>
        )}
        <p className="break-words">{summary}</p>
        <div className="flex flex-wrap gap-2">
          {(error || status) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={refresh}
            >
              重新检查
            </Button>
          )}
          {status && !status.installedBuildId && !status.developmentId && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => setMarketOpen(true)}
            >
              安装正式工作台服务
            </Button>
          )}
          <PluginWorkbenchLink
            disabled={disabled}
            dataRoot={status?.dataRoot}
          />
        </div>
        {marketOpen && (
          <PublishedPluginDialog
            selectWorkbench
            onClose={() => setMarketOpen(false)}
            onApplied={pluginsChanged}
          />
        )}
      </AlertDescription>
    </Alert>
  )
}

export function PluginWorkbenchRecoveryBanner() {
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<WorkbenchRecovery | null>(null)
  const [recoveryError, setRecoveryError] = useState("")

  useEffect(() => {
    const controller = new AbortController()
    const refresh = () => {
      void rpcCall(
        "pluginWorkbenchRecovery",
        { action: "status" },
        controller.signal
      ).then(
        (result) => setPending(result.pending),
        () => {}
      )
    }
    refresh()
    window.addEventListener("moon:plugins-changed", refresh)
    return () => {
      controller.abort()
      window.removeEventListener("moon:plugins-changed", refresh)
    }
  }, [])

  if (!pending) return null

  const recover = async (action: "restore" | "resume") => {
    setBusy(true)
    setRecoveryError("")
    try {
      const result = await rpcCall("pluginWorkbenchRecovery", {
        action,
        transactionId: pending.transactionId,
      })
      setPending(result.pending)
      pluginsChanged()
    } catch (failure) {
      setRecoveryError(
        failure instanceof Error
          ? failure.message
          : "恢复结果未知，请重新读取状态。"
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Alert>
      <AlertTitle>共享工作台等待恢复</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>{pending.reason}</p>
        <p className="text-xs text-muted-foreground">
          候选构建 {pending.targetBuildId}
          {pending.actualVersion !== undefined
            ? ` · 数据版本 ${pending.actualVersion}`
            : ""}
        </p>
        {recoveryError && (
          <p role="alert" className="text-destructive">
            {recoveryError}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {pending.canRestore && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void recover("restore")}
            >
              恢复备份
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void recover("resume")}
          >
            重试候选
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  )
}

export function PluginWorkbenchLinkDialog({
  open,
  onOpenChange,
  dataRoot,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  dataRoot?: string
}) {
  const fieldId = useId()
  const [port, setPort] = useState("")
  const [identity, setIdentity] = useState("")
  const [token, setToken] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const setConnection = async (connect: boolean) => {
    setBusy(true)
    setError("")
    try {
      await rpcCall(
        "pluginWorkbenchDevelopment",
        connect
          ? {
              action: "connect",
              port: Number(port),
              identity: identity.trim(),
              token: token.trim(),
            }
          : { action: "disconnect" }
      )
      setToken("")
      onOpenChange(false)
      pluginsChanged()
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "无法确认工作台连接状态。"
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          onOpenChange(next)
          setError("")
          if (!next) setToken("")
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>本机 Next 开发服务</DialogTitle>
          <DialogDescription>
            在插件仓库运行 <code>pnpm --filter @moon/workbench dev</code>。
            启动前设置 <code>MOON_WORKBENCH_DEV_ID</code>、
            <code>MOON_WORKBENCH_LINK_TOKEN</code> 和 <code>MOON_DATA_DIR</code>
            。 可通过 <code>MOON_WORKBENCH_PORT</code> 指定空闲端口。
          </DialogDescription>
          {dataRoot && (
            <p className="text-xs break-all text-muted-foreground">
              当前 <code>MOON_DATA_DIR</code> 为 <code>{dataRoot}</code>
            </p>
          )}
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            void setConnection(true)
          }}
        >
          <Field>
            <FieldLabel htmlFor={`${fieldId}-port`}>端口</FieldLabel>
            <Input
              id={`${fieldId}-port`}
              type="number"
              min={1024}
              max={65535}
              placeholder="例如 3000"
              value={port}
              disabled={busy}
              onChange={(event) => setPort(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-identity`}>开发实例 ID</FieldLabel>
            <Input
              id={`${fieldId}-identity`}
              placeholder="输入启动时设置的实例 ID"
              value={identity}
              disabled={busy}
              onChange={(event) => setIdentity(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-token`}>连接凭据</FieldLabel>
            <Input
              id={`${fieldId}-token`}
              type="password"
              autoComplete="off"
              placeholder="至少 24 位连接凭据"
              value={token}
              disabled={busy}
              onChange={(event) => setToken(event.target.value)}
            />
            {token.length > 0 && token.trim().length < 24 && (
              <FieldDescription>连接凭据至少需要 24 个字符。</FieldDescription>
            )}
          </Field>
          {error && (
            <Alert>
              <AlertTitle>连接未完成</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void setConnection(false)}
            >
              断开连接
            </Button>
            <Button
              type="submit"
              disabled={
                busy || !port || !identity.trim() || token.trim().length < 24
              }
            >
              {busy ? "连接中…" : "连接"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function PluginWorkbenchLink({
  disabled,
  dataRoot,
}: {
  disabled?: boolean
  dataRoot?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        连接本地工作台服务
      </Button>
      <PluginWorkbenchLinkDialog
        open={open}
        onOpenChange={setOpen}
        dataRoot={dataRoot}
      />
    </>
  )
}
