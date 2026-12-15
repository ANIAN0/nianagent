import { useEffect, useId, useRef, useState } from "react"
import { Check, Copy, RefreshCw } from "lucide-react"
import { cn } from "cn"
import type { WorkbenchDependency } from "@/contracts/rpc.generated"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { rpcCall } from "@/lib/rpc/client"
import { refreshBrowserPlugins, usePluginStore } from "./plugin-store"

export function useWorkbenchDependency(enabled: boolean) {
  const [status, setStatus] = useState<WorkbenchDependency>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const catalogRevision = usePluginStore((state) => state.catalogRevision)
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
    return () => controller?.abort()
  }, [enabled, revision, catalogRevision])
  return { status, error, refresh: () => setRevision((value) => value + 1) }
}

const DEFAULT_DEV_PORT = "19831"

function randomUrlSafe(byteLength: number) {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")
}

function generateDevId() {
  return `workbench-dev-${randomUrlSafe(6).toLowerCase()}`
}

function generateLinkToken() {
  return randomUrlSafe(24)
}

function quotePowerShell(value: string) {
  return `'${value.replaceAll("'", "''")}'`
}

function buildStartupCommand({
  port,
  identity,
  token,
  dataRoot,
}: {
  port: string
  identity: string
  token: string
  dataRoot?: string
}) {
  const lines: string[] = []
  if (dataRoot) lines.push(`$env:MOON_DATA_DIR=${quotePowerShell(dataRoot)}`)
  if (identity.trim()) {
    lines.push(`$env:MOON_WORKBENCH_DEV_ID=${quotePowerShell(identity.trim())}`)
  }
  if (token.trim()) {
    lines.push(
      `$env:MOON_WORKBENCH_LINK_TOKEN=${quotePowerShell(token.trim())}`
    )
  }
  if (port.trim()) lines.push(`$env:PORT=${quotePowerShell(port.trim())}`)
  lines.push("pnpm --filter @moon/workbench dev")
  return lines.join("\n")
}

export function PluginWorkbenchLink() {
  const { status, error: readError, refresh } = useWorkbenchDependency(true)
  const dataRoot = status?.dataRoot
  const fieldId = useId()
  const [port, setPort] = useState(DEFAULT_DEV_PORT)
  const [identity, setIdentity] = useState(generateDevId)
  const [token, setToken] = useState(generateLinkToken)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState("")
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const startupCommand = buildStartupCommand({
    port,
    identity,
    token,
    dataRoot,
  })

  const regenerateCredentials = () => {
    setIdentity(generateDevId())
    setToken(generateLinkToken())
    setCopied(false)
  }

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(startupCommand)
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopied(false)
      }, 1500)
    } catch {
      setError("无法写入剪贴板，请手动复制上方启动命令。")
    }
  }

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
      refresh()
      refreshBrowserPlugins()
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "无法确认工作台连接状态。"
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="grid gap-4 rounded-xl border bg-card p-5">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm leading-5 font-semibold text-foreground">
            连接本地工作台服务
          </h2>
          {status?.developmentId && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 rounded-full",
                  status.developmentConnected
                    ? "bg-status-success"
                    : "bg-muted-foreground/40"
                )}
              />
              {status.developmentConnected ? "已连接" : "已断开"}
            </span>
          )}
        </div>
        {readError && (
          <p className="text-xs text-destructive" role="alert">
            {readError}
          </p>
        )}
        <div className="grid gap-2 rounded-lg bg-muted/45 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground/85">
              启动命令（PowerShell）
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={regenerateCredentials}
              >
                <RefreshCw data-icon="inline-start" aria-hidden="true" />
                重新生成
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void copyCommand()}
              >
                {copied ? (
                  <>
                    <Check data-icon="inline-start" aria-hidden="true" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy data-icon="inline-start" aria-hidden="true" />
                    复制命令
                  </>
                )}
              </Button>
            </div>
          </div>
          <pre className="overflow-x-auto font-mono text-xs leading-5 text-foreground/85 select-all">
            {startupCommand}
          </pre>
        </div>
      </div>

      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          void setConnection(true)
        }}
      >
        <FieldGroup>
          <div className="grid gap-3 sm:grid-cols-[140px_minmax(0,1fr)]">
            <Field>
              <FieldLabel htmlFor={`${fieldId}-port`}>端口</FieldLabel>
              <Input
                id={`${fieldId}-port`}
                variant="compact"
                type="number"
                min={1024}
                max={65535}
                placeholder="19831"
                value={port}
                disabled={busy}
                onChange={(event) => setPort(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-identity`}>
                开发实例 ID
              </FieldLabel>
              <Input
                id={`${fieldId}-identity`}
                variant="compact"
                placeholder="MOON_WORKBENCH_DEV_ID"
                value={identity}
                disabled={busy}
                onChange={(event) => setIdentity(event.target.value)}
              />
            </Field>
          </div>

          <Field
            data-invalid={
              (token.length > 0 && token.trim().length < 24) || undefined
            }
          >
            <FieldLabel htmlFor={`${fieldId}-token`}>连接凭据</FieldLabel>
            <Input
              id={`${fieldId}-token`}
              variant="compact"
              type="password"
              autoComplete="off"
              aria-invalid={
                (token.length > 0 && token.trim().length < 24) || undefined
              }
              placeholder="MOON_WORKBENCH_LINK_TOKEN（至少 24 位）"
              value={token}
              disabled={busy}
              onChange={(event) => setToken(event.target.value)}
            />
            {token.length > 0 && token.trim().length < 24 && (
              <FieldDescription>连接凭据至少需要 24 个字符。</FieldDescription>
            )}
          </Field>
        </FieldGroup>

        {error && (
          <Alert variant="destructive">
            <AlertTitle>连接未完成</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <Separator />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !status?.developmentId}
            onClick={() => void setConnection(false)}
          >
            断开连接
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={
              busy || !port || !identity.trim() || token.trim().length < 24
            }
          >
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? "连接中…" : "连接"}
          </Button>
        </div>
      </form>
    </section>
  )
}
