import { useEffect, useRef, useState } from "react"
import { invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core"
import { ExternalLink, RefreshCw, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { notifyToast } from "@/components/ui/notification-toast"
import { callPlugin } from "@/features/plugins/plugin-service"
import type { PluginWebModule } from "@/features/plugins/plugin-api"
import { isRemoteWeb } from "@/lib/rpc/remote-transport"

type WorkbenchStatus = {
  running: boolean
  url: string
  port: number
  revision: number
  issue: string
  logIssue: string
}

type SessionConfigPayload = {
  moduleEnabled: boolean
  policyVersion: number
  config: {
    sources: { moon: boolean; codex: boolean; antigravity: boolean }
    excludePaths: string[]
    l3Visibility: {
      allowToolDetail: boolean
      allowArtifacts: boolean
      allowThinking: boolean
    }
    overlayCopyMode: "id" | "prompt"
  }
  syncMeta: Array<{
    source: string
    lastScanAt: string
    lastError: string
    sessionCount: number
  }>
}

const invoke = async <T,>(name: string, input: object, signal?: AbortSignal) =>
  (
    await callPlugin<{ value: T }>(
      "session-workbench",
      name,
      input,
      undefined,
      signal
    )
  ).value

const message = (error: unknown) => {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === "string" && error.trim()) return error
  return "操作未确认，请重新读取。"
}

export function Page() {
  const [status, setStatus] = useState<WorkbenchStatus>()
  const [cfg, setCfg] = useState<SessionConfigPayload>()
  const [excludeInput, setExcludeInput] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const lifetime = useRef<AbortController | null>(null)

  const [readRevision, setReadRevision] = useState(0)
  const [readIssue, setReadIssue] = useState("")
  const refresh = () => setReadRevision((value) => value + 1)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    lifetime.current = controller
    let timer: ReturnType<typeof setTimeout>
    let retryDelay = 1000
    const read = async () => {
      try {
        const next = await invoke<WorkbenchStatus>("status", {}, signal)
        if (signal.aborted) return
        setStatus(next)
        setReadIssue("")
        if (next.running) {
          const config = await invoke<SessionConfigPayload>(
            "getConfig",
            {},
            signal
          )
          if (signal.aborted) return
          setCfg(config)
          return
        }
        setCfg(undefined)
        if (next.issue) {
          setReadIssue(next.issue)
        }
      } catch (err) {
        if (signal.aborted) return
        setReadIssue(message(err))
      }
      timer = setTimeout(() => void read(), retryDelay)
      retryDelay = Math.min(retryDelay * 2, 15000)
    }
    void read()
    return () => {
      clearTimeout(timer)
      controller.abort()
      lifetime.current = null
    }
  }, [readRevision])

  const run = async (fn: (signal: AbortSignal) => Promise<void>) => {
    const controller = lifetime.current
    if (!controller || controller.signal.aborted || pending) return
    setPending(true)
    setError("")
    try {
      await fn(controller.signal)
    } catch (err) {
      if (!controller.signal.aborted) setError(message(err))
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  const updatePolicy = (patch: Record<string, unknown>) =>
    run(async (signal) => {
      await invoke("saveConfig", patch, signal)
      refresh()
      notifyToast("会话策略已更新", { tone: "success" })
    })

  const openSessionsPage = () => {
    if (!status?.url) return
    const target = status.url
    if (isTauri() && !isRemoteWeb()) {
      void tauriInvoke("open_local_url", { url: target }).catch(() => {
        window.open(target, "_blank", "noopener,noreferrer")
      })
    } else {
      window.open(target, "_blank", "noopener,noreferrer")
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4" aria-label="Moon 会话工作台">
      {(error || readIssue) && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription>{error || readIssue}</AlertDescription>
        </Alert>
      )}
      <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-medium">
            工作台服务：
            {status?.running
              ? `运行中 (${status.url})`
              : status?.issue
                ? "连接失败，稍后自动重试"
                : "正在确认连接…"}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={openSessionsPage}
              disabled={!status?.running}
            >
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              打开会话工作台
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending || !status?.running}
              onClick={() =>
                run(async (signal) => {
                  await invoke("reindex", {}, signal)
                  refresh()
                  notifyToast("已触发全量索引重建", { tone: "success" })
                })
              }
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              重建索引
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() =>
                run(async (signal) => {
                  await invoke("reload", {}, signal)
                  refresh()
                })
              }
            >
              <RotateCw className="mr-1.5 h-3.5 w-3.5" />
              重连工作台
            </Button>
          </div>
        </div>
      </section>

      {cfg && status?.running && (
        <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
          <div className="text-sm font-medium">来源与可见性策略</div>
          <div className="flex flex-wrap gap-3">
            {(["moon", "codex", "antigravity"] as const).map((src) => (
              <label key={src} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={cfg.config.sources[src]}
                  disabled={pending}
                  onChange={(e) =>
                    void updatePolicy({
                      sources: {
                        ...cfg.config.sources,
                        [src]: e.target.checked,
                      },
                    })
                  }
                />
                <span>{src}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={cfg.config.l3Visibility.allowToolDetail}
                disabled={pending}
                onChange={(e) =>
                  void updatePolicy({
                    l3Visibility: {
                      ...cfg.config.l3Visibility,
                      allowToolDetail: e.target.checked,
                    },
                  })
                }
              />
              <span>L3 工具完整详情</span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={cfg.config.l3Visibility.allowArtifacts}
                disabled={pending}
                onChange={(e) =>
                  void updatePolicy({
                    l3Visibility: {
                      ...cfg.config.l3Visibility,
                      allowArtifacts: e.target.checked,
                    },
                  })
                }
              />
              <span>L3 产物正文</span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={cfg.config.l3Visibility.allowThinking}
                disabled={pending}
                onChange={(e) =>
                  void updatePolicy({
                    l3Visibility: {
                      ...cfg.config.l3Visibility,
                      allowThinking: e.target.checked,
                    },
                  })
                }
              />
              <span>L3 推理过程 (thinking)</span>
            </label>
          </div>
          <div className="flex flex-col gap-2">
            <div className="text-xs text-muted-foreground">排除目录</div>
            <div className="flex gap-2">
              <Input
                value={excludeInput}
                onChange={(e) => setExcludeInput(e.target.value)}
                placeholder="输入要排除的绝对目录路径"
                className="max-w-md"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={pending || !excludeInput.trim()}
                onClick={() => {
                  const next = [...cfg.config.excludePaths, excludeInput.trim()]
                  setExcludeInput("")
                  void updatePolicy({ excludePaths: next })
                }}
              >
                添加排除
              </Button>
            </div>
            {cfg.config.excludePaths.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {cfg.config.excludePaths.map((p) => (
                  <Button
                    key={p}
                    size="sm"
                    variant="secondary"
                    disabled={pending}
                    onClick={() =>
                      void updatePolicy({
                        excludePaths: cfg.config.excludePaths.filter(
                          (x) => x !== p
                        ),
                      })
                    }
                  >
                    {p} ×
                  </Button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

const module: PluginWebModule = {
  id: "session-workbench",
  apiVersion: 1,
  pages: [{ id: "workbench", component: Page }],
}

export default module
