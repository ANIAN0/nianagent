import { useEffect, useId, useRef, useState } from "react"
import { Check, Copy } from "lucide-react"
import type { WorkbenchDependency } from "@/contracts/rpc.generated"
import {
  NotificationToast,
  notifyToast,
} from "@/components/ui/notification-toast"
import { feedbackFromError } from "@/lib/operation-issue"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { rpcCall } from "@/lib/rpc/client"
import { refreshBrowserPlugins, usePluginStore } from "./plugin-store"

// 打开应用可能重新启动共享服务，但不会更改插件目录。
export function useOpeningWorkbench() {
  return usePluginStore((state) =>
    Object.values(state.pendingByPluginId).includes("openWorkbench")
  )
}

export function useWorkbenchDependency(enabled: boolean) {
  const [status, setStatus] = useState<WorkbenchDependency>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const catalogRevision = usePluginStore((state) => state.catalogRevision)
  const opening = useOpeningWorkbench()
  useEffect(() => {
    if (!enabled || opening) return
    const controller = new AbortController()
    const { signal } = controller
    void rpcCall("pluginWorkbenchDependency", {}, signal).then(
      (result) => {
        if (!signal.aborted) {
          setError("")
          setStatus(result)
        }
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
    return () => controller.abort()
  }, [enabled, opening, revision, catalogRevision])
  return { status, error, refresh: () => setRevision((value) => value + 1) }
}

const startupCommand = "pnpm --filter @moon/workbench dev"

export function PluginWorkbenchLink({
  dependency,
  repositories,
}: {
  repositories?: string[]
  dependency: ReturnType<typeof useWorkbenchDependency>
}) {
  const { status, error: readError, refresh } = dependency
  const fieldId = useId()
  const [draft, setDraft] = useState<string>()
  const address =
    draft ?? `http://127.0.0.1:${status?.developmentPort ?? 19831}`
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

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
      notifyToast("无法写入剪贴板，请手动复制启动命令。", { tone: "error" })
    }
  }

  const setConnection = async (connect: boolean, repository?: string) => {
    setBusy(true)
    try {
      await rpcCall(
        "pluginWorkbenchDevelopment",
        repository
          ? { action: "start", repository }
          : connect
            ? { action: "connect", address: address.trim() }
            : { action: "disconnect" }
      )
      setDraft(connect ? undefined : address)
      refresh()
      refreshBrowserPlugins()
    } catch (failure) {
      notifyToast(connect ? "工作台连接失败" : "断开工作台失败", {
        tone: "error",
        actions: feedbackFromError(failure).message,
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-sm font-medium">工作台开发服务</h2>
        <span className="text-xs text-muted-foreground">
          {status?.developmentPort && `127.0.0.1:${status.developmentPort} · `}
          {!status
            ? readError
              ? "状态未知"
              : "读取中…"
            : status.developmentConnected
              ? "已连接"
              : status.developmentPort
                ? "连接失效"
                : "未连接"}
        </span>
        {status?.developmentPort && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void setConnection(false)}
          >
            {status.managedRepository ? "停止托管" : "断开"}
          </Button>
        )}
      </div>
      {readError && <NotificationToast message={readError} tone="error" />}
      {status?.managedRepository && (
        <p className="text-xs break-all text-muted-foreground">
          {status.managedRepository}
        </p>
      )}
      {status && !status.developmentPort && (
        <div className="grid gap-2">
          {repositories?.length ? (
            <>
              <p className="text-xs break-all text-muted-foreground">
                托管会执行仓库代码，读写当前数据目录 {status.dataRoot}
              </p>
              {repositories.map((repository) => (
                <div
                  key={repository}
                  className="flex flex-wrap items-center gap-2"
                >
                  <span className="min-w-0 flex-1 text-sm break-all">
                    {repository}
                  </span>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void setConnection(true, repository)}
                  >
                    启动托管
                  </Button>
                </div>
              ))}
            </>
          ) : (
            repositories && (
              <p className="text-xs text-muted-foreground">
                添加包含共享工作台的可信仓库后可启动托管。
              </p>
            )
          )}
        </div>
      )}
      {!status?.developmentConnected && !status?.managedRepository && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/45 px-3 py-2">
            <code className="text-xs break-all select-all">
              {startupCommand}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void copyCommand()}
            >
              {copied ? (
                <Check aria-hidden="true" />
              ) : (
                <Copy aria-hidden="true" />
              )}
              {copied ? "已复制" : "复制命令"}
            </Button>
          </div>
          <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (!busy && address.trim()) void setConnection(true)
            }}
          >
            <label htmlFor={fieldId} className="sr-only">
              工作台地址
            </label>
            <Input
              id={fieldId}
              variant="compact"
              type="url"
              required
              className="min-w-0 flex-1 basis-48"
              value={address}
              disabled={busy}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy || !address.trim()}>
              {busy && <Spinner data-icon="inline-start" />}
              {status?.developmentPort ? "重新连接" : "连接"}
            </Button>
          </form>
        </>
      )}
    </section>
  )
}
