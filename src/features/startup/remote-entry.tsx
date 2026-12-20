import { useCallback, useEffect, useState } from "react"
import { Monitor, ShieldAlert, Trash2, WifiOff } from "lucide-react"
import { ThemeProvider } from "@/components/theme-provider"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Field } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  connectRemoteHost,
  readRemoteConnection,
  remoteDeviceKey,
  type RemoteConnectionInfo,
  type RemoteConnectionPhase,
} from "@/lib/rpc/remote-ports"
import {
  registerRemoteSwitchHandler,
  setRemoteHostStatus,
} from "@/lib/rpc/remote-transport"
import BootApp, { type WorkbenchLoader } from "./boot-app"
import "./startup-surface.css"
import "./breathing/startup-breathing.css"

const savedKey = "moon.remote.connection"
const savedHostsKey = "moon.remote.connections"
const switchKey = "moon.remote.confirmed-switch"
const activeSessionKey = "moon.remote.active-connection"

type SavedHostEntry = {
  server: string
  gatewayHost: string
  link: string
}

function hostId(link: string) {
  try {
    return remoteDeviceKey(readRemoteConnection(link))
  } catch {
    return link
  }
}

function forgetDevice(link: string) {
  const info = readRemoteConnection(link)
  for (const storage of [localStorage, sessionStorage]) {
    storage.removeItem(remoteDeviceKey(info))
    storage.removeItem(`moon.remote.client.${info.server}`)
  }
}

function readSavedHosts(): SavedHostEntry[] {
  try {
    const raw = localStorage.getItem(savedHostsKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is SavedHostEntry =>
        item &&
        typeof item.server === "string" &&
        typeof item.gatewayHost === "string" &&
        typeof item.link === "string"
    )
  } catch {
    return []
  }
}

function upsertSavedHost(value: string): SavedHostEntry[] {
  try {
    const parsed = readRemoteConnection(value)
    const entry: SavedHostEntry = {
      server: parsed.server,
      gatewayHost: new URL(parsed.gateway).host,
      link: value,
    }
    const next = [
      entry,
      ...readSavedHosts().filter((item) => hostId(item.link) !== hostId(value)),
    ].slice(0, 8)
    localStorage.setItem(savedHostsKey, JSON.stringify(next))
    return next
  } catch {
    return readSavedHosts()
  }
}

function removeSavedHost(link: string): SavedHostEntry[] {
  const next = readSavedHosts().filter(
    (item) => hostId(item.link) !== hostId(link)
  )
  try {
    localStorage.setItem(savedHostsKey, JSON.stringify(next))
  } catch {
    /* ignore storage write errors */
  }
  return next
}

function hasConnectionParameters() {
  const fields = new URLSearchParams(window.location.hash.slice(1))
  return ["server", "key", "gateway"].some((field) => fields.has(field))
}

function consumeUrlConnectionLink() {
  if (!hasConnectionParameters()) return ""
  const href = window.location.href
  window.history.replaceState(
    null,
    "",
    window.location.pathname + window.location.search
  )
  return href
}

function initialEntryState() {
  if (hasConnectionParameters()) {
    return { link: window.location.href, submittedLink: "" }
  }
  const activeLink = sessionStorage.getItem(activeSessionKey) || ""
  if (activeLink) {
    // Only a reload triggered by an explicit host switch can resume a submission.
    const navigation = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined
    const resume =
      navigation?.type === "reload" &&
      sessionStorage.getItem(switchKey) === activeLink
    return { link: activeLink, submittedLink: resume ? activeLink : "" }
  }
  return { link: localStorage.getItem(savedKey) || "", submittedLink: "" }
}

function summarizeLink(value: string) {
  try {
    const parsed = readRemoteConnection(value)
    return {
      gatewayHost: new URL(parsed.gateway).host,
      serverShort: `${parsed.server.slice(0, 8)}…`,
    }
  } catch {
    return null
  }
}

export default function RemoteEntry({
  loadWorkbench,
}: {
  loadWorkbench: WorkbenchLoader
}) {
  const [initial] = useState(initialEntryState)
  const [link, setLink] = useState(initial.link)
  const [readyOnce, setReadyOnce] = useState(false)
  const [mountedHost, setMountedHost] = useState<RemoteConnectionInfo | null>(
    null
  )
  const [ready, setReady] = useState(false)
  const [phase, setPhase] = useState<RemoteConnectionPhase>("connecting")
  const [deviceId, setDeviceId] = useState("")
  const [issue, setIssue] = useState("")
  const [submittedLink, setSubmittedLink] = useState(initial.submittedLink)
  const [savedExists, setSavedExists] = useState(
    () => !!localStorage.getItem(savedKey)
  )
  const [savedHosts, setSavedHosts] = useState<SavedHostEntry[]>(readSavedHosts)

  useEffect(() => {
    sessionStorage.removeItem(switchKey)
    consumeUrlConnectionLink()
  }, [])

  useEffect(() => {
    const value = submittedLink
    let active = true,
      close: (() => void) | undefined
    let connection: RemoteConnectionInfo | undefined
    const connectionChanged = () => {
      const nextUrl = consumeUrlConnectionLink()
      if (!nextUrl) return
      let next: RemoteConnectionInfo
      try {
        next = readRemoteConnection(nextUrl)
      } catch {
        return
      }
      if (
        next.server === connection?.server &&
        next.key === connection?.key &&
        next.gateway === connection?.gateway
      )
        return
      // 收到新的连接参数时，回到确认页等待用户手动确认连接。
      active = false
      close?.()
      sessionStorage.removeItem(activeSessionKey)
      setLink(nextUrl)
      setSubmittedLink("")
      setReady(false)
      setReadyOnce(false)
      setIssue("检测到新的连接链接，请确认后点击连接。")
    }
    window.addEventListener("hashchange", connectionChanged)
    if (value)
      void Promise.resolve()
        .then(() => {
          if (!active) return () => {}
          const info = readRemoteConnection(value)
          connection = info
          localStorage.setItem(savedKey, value)
          sessionStorage.setItem(activeSessionKey, value)
          setSavedExists(true)
          return connectRemoteHost(info, (connected, message, meta) => {
            if (active) {
              setReady(connected)
              setIssue(message)
              if (meta?.phase) setPhase(meta.phase)
              if (meta?.deviceId) setDeviceId(meta.deviceId)
              setRemoteHostStatus({
                gatewayHost: new URL(info.gateway).host,
                serverShort: `${info.server.slice(0, 8)}…`,
                connected,
                deviceId: meta?.deviceId,
              })
              // Pending peers already own the profile storage prefix.
              if (connected || meta?.phase === "pending-trust")
                setMountedHost((prev) => prev ?? info)
              if (meta?.phase === "pending-trust") {
                setReadyOnce(false)
              } else if (connected) {
                setReadyOnce(true)
              }
            }
          })
        })
        .then((stop) => {
          if (active) close = stop
          else stop()
        })
        .catch((error) => {
          if (active) {
            sessionStorage.removeItem(activeSessionKey)
            setSubmittedLink("")
            setIssue(
              error instanceof Error
                ? error.message
                : "连接未能建立，请检查链接和本机Moon。"
            )
          }
        })
    return () => {
      active = false
      window.removeEventListener("hashchange", connectionChanged)
      close?.()
      setRemoteHostStatus(null)
    }
    // A typed link is submitted explicitly; typing must not change the live connection.
  }, [submittedLink])

  const switchHost = useCallback(() => {
    sessionStorage.removeItem(activeSessionKey)
    setSubmittedLink("")
    setReady(false)
    setReadyOnce(false)
    setPhase("disconnected")
    setDeviceId("")
    setRemoteHostStatus(null)
    setIssue("")
  }, [])

  useEffect(() => {
    registerRemoteSwitchHandler(switchHost)
    return () => registerRemoteSwitchHandler(null)
  }, [switchHost])

  const connect = () => {
    const trimmed = link.trim()
    try {
      const next = readRemoteConnection(trimmed)
      localStorage.setItem(savedKey, trimmed)
      sessionStorage.setItem(activeSessionKey, trimmed)
      setSavedHosts(upsertSavedHost(trimmed))
      setSavedExists(true)
      setIssue("")
      if (mountedHost) {
        const sameHost =
          mountedHost.server === next.server &&
          mountedHost.key === next.key &&
          mountedHost.gateway === next.gateway
        if (!sameHost) {
          // Reset all module owners and pending work before accepting another host.
          window.history.replaceState(
            null,
            "",
            window.location.pathname + window.location.search
          )
          sessionStorage.setItem(switchKey, trimmed)
          window.location.reload()
          return
        }
      }
      setPhase("connecting")
      setDeviceId("")
      setSubmittedLink(trimmed)
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "连接链接无法保存。")
    }
  }

  const cancelConnect = () => {
    sessionStorage.removeItem(activeSessionKey)
    setSubmittedLink("")
    setReady(false)
    setPhase("disconnected")
    setIssue("已取消连接。")
  }

  const clearSaved = () => {
    const parsed = summarizeLink(link)
    if (parsed) {
      try {
        forgetDevice(link)
        setSavedHosts(removeSavedHost(link))
      } catch {
        /* ignore invalid link */
      }
    }
    localStorage.removeItem(savedKey)
    sessionStorage.removeItem(activeSessionKey)
    setSavedExists(false)
    setSubmittedLink("")
    setLink("")
    setReady(false)
    setDeviceId("")
    setIssue("")
  }

  const removeHost = (host: SavedHostEntry) => {
    try {
      forgetDevice(host.link)
    } catch {
      /* ignore */
    }
    const next = removeSavedHost(host.link)
    setSavedHosts(next)
    if (link.trim() === host.link) {
      const fallback = next[0]?.link || ""
      setLink(fallback)
      if (fallback) localStorage.setItem(savedKey, fallback)
      else {
        localStorage.removeItem(savedKey)
        setSavedExists(false)
      }
    }
  }

  if (readyOnce)
    return (
      <div className="flex h-dvh flex-col">
        {!ready && (
          <Alert
            variant="warning"
            className="flex flex-wrap items-center justify-between gap-2 rounded-none border-x-0 border-t-0 px-4 py-2 text-xs"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <WifiOff className="mt-0.5 size-3.5 shrink-0 text-status-warning" />
              <span className="wrap-anywhere">
                {issue || "连接已中断，正在重连…"}
              </span>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReadyOnce(false)}
            >
              切换连接
            </Button>
          </Alert>
        )}
        <BootApp loadWorkbench={loadWorkbench} />
      </div>
    )
  const connecting = Boolean(submittedLink)
  const target = summarizeLink(submittedLink || link)
  if (connecting && phase === "pending-trust") {
    return (
      <ThemeProvider defaultTheme="system" storageKey="theme">
        <main className="startup-surface remote-entry">
          <div className="startup-moon-light" aria-hidden="true" />
          <div className="startup-moon" aria-hidden="true" />
          <h1>等待本机 Moon 确认信任</h1>
          <Card className="w-full py-5 text-left">
            <CardContent className="px-5">
              <div className="flex items-center gap-2.5 text-sm font-medium">
                <ShieldAlert className="size-4 shrink-0 text-status-warning" />
                <span>加密通道已建立，等待电脑端授权</span>
              </div>
              <div className="mt-3 flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-xs">
                {target && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-muted-foreground">
                      目标主机
                    </span>
                    <span className="text-right font-mono wrap-anywhere">
                      {target.gatewayHost} ({target.serverShort})
                    </span>
                  </div>
                )}
                {deviceId && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">本设备标识</span>
                    <Badge
                      variant="secondary"
                      className="font-mono font-normal"
                    >
                      {deviceId.slice(0, 12)}…
                    </Badge>
                  </div>
                )}
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                请在电脑端 Moon 的「设置 → 远程访问 →
                设备信任」中核对设备标识并点击
                <strong className="font-medium text-foreground">信任</strong>
                ，确认后本页面将自动进入工作台。
              </p>
              <div className="mt-4 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Spinner className="size-3.5" />
                  正在等待本机确认…
                </span>
                <Button variant="outline" size="sm" onClick={cancelConnect}>
                  取消连接
                </Button>
              </div>
            </CardContent>
          </Card>
        </main>
      </ThemeProvider>
    )
  }
  return (
    <ThemeProvider defaultTheme="system" storageKey="theme">
      <main className="startup-surface remote-entry">
        <div className="startup-moon-light" aria-hidden="true" />
        <div className="startup-moon" aria-hidden="true" />
        <h1>连接本机 Moon</h1>
        <Card className="w-full py-5 text-left">
          <CardContent className="flex flex-col gap-3 px-5">
            <p className="text-xs leading-relaxed text-muted-foreground">
              请确保电脑端 Moon
              已运行并启用远程访问，选择或粘贴连接链接后手动确认连接。
            </p>
            {connecting && target ? (
              <div className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3.5">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Spinner className="shrink-0 text-primary" />
                  <span className="wrap-anywhere">
                    正在连接 {target.gatewayHost}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    ({target.serverShort})
                  </span>
                </div>
                {issue && (
                  <Alert className="py-1.5">
                    <AlertDescription className="text-xs">
                      {issue}
                    </AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button variant="outline" size="sm" onClick={cancelConnect}>
                    取消连接
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <Field>
                  <Input
                    aria-label="Moon连接链接"
                    placeholder="https://.../#server=...&key=..."
                    value={link}
                    onChange={(event) => setLink(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !connecting) connect()
                    }}
                  />
                </Field>
                {target && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
                    <span className="shrink-0 text-muted-foreground">
                      待连接主机
                    </span>
                    <span className="text-right font-mono wrap-anywhere">
                      {target.gatewayHost} ({target.serverShort})
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button onClick={connect} disabled={!link.trim()}>
                    连接
                  </Button>
                  {(savedExists || link) && (
                    <Button variant="ghost" onClick={clearSaved}>
                      清除链接
                    </Button>
                  )}
                </div>
                {issue && (
                  <Alert variant="destructive" className="py-1.5">
                    <AlertDescription className="text-xs">
                      {issue}
                    </AlertDescription>
                  </Alert>
                )}
                {savedHosts.length > 0 && (
                  <>
                    <Separator />
                    <div className="flex flex-col gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        已保存的主机
                      </span>
                      <div className="flex flex-col gap-1.5">
                        {savedHosts.map((host) => {
                          const selected = link.trim() === host.link
                          return (
                            <div
                              key={hostId(host.link)}
                              className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
                            >
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-pressed={selected}
                                title={host.gatewayHost}
                                onClick={() => {
                                  setLink(host.link)
                                  setIssue("")
                                }}
                                className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-0.5 font-normal hover:bg-transparent hover:text-primary"
                              >
                                <Monitor className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="grid min-w-0 text-left font-mono">
                                  <span>{host.server.slice(0, 8)}…</span>
                                  <span className="truncate text-xs text-muted-foreground">
                                    {host.gatewayHost}
                                  </span>
                                </span>
                                {selected && (
                                  <Badge
                                    variant="secondary"
                                    className="shrink-0"
                                  >
                                    已选中
                                  </Badge>
                                )}
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                className="shrink-0 text-muted-foreground hover:text-destructive"
                                aria-label={`移除 ${host.server.slice(0, 8)}`}
                                onClick={() => removeHost(host)}
                              >
                                <Trash2 />
                              </Button>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </main>
    </ThemeProvider>
  )
}
