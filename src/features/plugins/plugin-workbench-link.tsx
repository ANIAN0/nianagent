import { useEffect, useState } from "react"
import type { WorkbenchRecovery } from "@/contracts/rpc.generated"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { rpcCall } from "@/lib/rpc/client"
import { pluginsChanged } from "./plugin-service"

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

export function PluginWorkbenchLink() {
  const [port, setPort] = useState("")
  const [identity, setIdentity] = useState("")
  const [token, setToken] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [open, setOpen] = useState(false)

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
      setOpen(false)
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
          setOpen(next)
          setError("")
          if (!next) setToken("")
        }
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            连接本地工作台服务
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>本机 Next 开发服务</DialogTitle>
          <DialogDescription>
            笔记、Skill 与会话工作台共用此开发连接。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void setConnection(true)
          }}
        >
          <Field>
            <FieldLabel htmlFor="workbench-dev-port">端口</FieldLabel>
            <Input
              id="workbench-dev-port"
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
            <FieldLabel htmlFor="workbench-dev-identity">
              开发实例 ID
            </FieldLabel>
            <Input
              id="workbench-dev-identity"
              placeholder="输入启动脚本输出的实例 ID"
              value={identity}
              disabled={busy}
              onChange={(event) => setIdentity(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="workbench-dev-token">连接凭据</FieldLabel>
            <Input
              id="workbench-dev-token"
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
