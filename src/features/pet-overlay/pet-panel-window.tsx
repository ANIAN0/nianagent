import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import type { PetOverlayPerfSnapshot } from "@/contracts/desktop.generated"
import {
  type AgentStatePayload,
  type FrontendPerfPayload,
  type OverlaySessionsPayload,
  dispatchOverlayAction,
  fetchOverlayPerf,
  openPendingApprovals,
  showMainWindow,
  subscribeOverlayEvents,
} from "./pet-overlay-bridge"
import { ClipboardTab, SnippetsTab, copyEfficiencyText } from "./pet-efficiency"
import { PetPanel, type OverlayTab } from "./pet-panel"
import type { CopyMode, SessionSource } from "./pet-state"

export function PetPanelWindow() {
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    let disposed = false
    let changeReceived = false
    const syncDocumentVisibility = () => {
      if (!changeReceived) setVisible(!document.hidden)
    }
    document.addEventListener("visibilitychange", syncDocumentVisibility)
    window.addEventListener("focus", syncDocumentVisibility)
    const subscription = listen<boolean>(
      "moon://pet-panel-visible",
      ({ payload }) => {
        if (!disposed) {
          changeReceived = true
          setVisible(payload)
        }
      }
    )
    void subscription
      .then(async () => {
        const active = await getCurrentWindow().isVisible()
        if (!disposed && !changeReceived) setVisible(active)
      })
      .catch(() => {})
    return () => {
      disposed = true
      document.removeEventListener("visibilitychange", syncDocumentVisibility)
      window.removeEventListener("focus", syncDocumentVisibility)
      void subscription.then((stop) => stop()).catch(() => {})
    }
  }, [])
  return visible ? <ActivePanel /> : null
}

function ActivePanel() {
  const [tab, setTab] = useState<OverlayTab>("sessions")
  const [source, setSource] = useState<SessionSource>("all")
  const [copyMode, setCopyMode] = useState<CopyMode>("id")
  const [sessions, setSessions] = useState<OverlaySessionsPayload | null>(null)
  const [activity, setActivity] = useState<AgentStatePayload | null>(null)
  const [perf, setPerf] = useState<PetOverlayPerfSnapshot | null>(null)
  const [frontend, setFrontend] = useState<FrontendPerfPayload | null>(null)
  const [issue, setIssue] = useState("")

  const refresh = useCallback((next: SessionSource) => {
    setIssue("")
    setSessions(null)
    void dispatchOverlayAction({
      action: "refreshSessions",
      source: next,
      copyMode: null,
      sessionId: null,
    }).catch(() =>
      setSessions({ available: false, reason: "无法同步会话，请重试。" })
    )
  }, [])
  const receiveSessions = useEffectEvent((value: OverlaySessionsPayload) => {
    if (source === value.source) {
      setSessions(value)
      if (value.copyMode) setCopyMode(value.copyMode)
    }
  })
  const readySessions = useEffectEvent(() => refresh(source))
  const monitoring = useRef<AbortController | null>(null)
  const sampling = useRef(false)
  useEffect(() => {
    if (tab !== "sessions" && tab !== "perf") return
    const stop = subscribeOverlayEvents({
      onReady: tab === "sessions" ? readySessions : undefined,
      onSessions: tab === "sessions" ? receiveSessions : undefined,
      onAgentState: tab === "sessions" ? setActivity : undefined,
      onFrontendPerf: tab === "perf" ? setFrontend : undefined,
      onActionError: setIssue,
      onError: setIssue,
      onCopyMode:
        tab === "sessions"
          ? (value) => {
              if (value.copyMode) setCopyMode(value.copyMode)
              if (value.error) setIssue(value.error)
            }
          : undefined,
    })
    return () => {
      stop()
      if (tab === "sessions") {
        void dispatchOverlayAction({
          action: "stopSessions",
          source: null,
          copyMode: null,
          sessionId: null,
        }).catch(() => {})
      }
    }
  }, [tab])

  const sample = useCallback(async (signal: AbortSignal) => {
    if (signal.aborted || sampling.current) return
    sampling.current = true
    try {
      const value = await fetchOverlayPerf()
      if (signal.aborted) return
      setPerf(value)
      await dispatchOverlayAction({
        action: "requestPerfSample",
        source: null,
        copyMode: null,
        sessionId: null,
      })
    } catch {
      if (!signal.aborted) setIssue("无法读取性能指标，请重试。")
    } finally {
      sampling.current = false
    }
  }, [])
  useEffect(() => {
    if (tab !== "perf") return
    const controller = new AbortController()
    monitoring.current = controller
    let timer: number | undefined
    async function tick() {
      await sample(controller.signal)
      if (!controller.signal.aborted)
        timer = window.setTimeout(() => void tick(), 2500)
    }
    void tick()
    return () => {
      controller.abort()
      monitoring.current = null
      window.clearTimeout(timer)
      void dispatchOverlayAction({
        action: "stopPerfSample",
        source: null,
        copyMode: null,
        sessionId: null,
      }).catch(() => {})
    }
  }, [tab, sample])

  const approvals = tab === "sessions" ? (activity?.pendingApprovals ?? 0) : 0
  return (
    <main className="pet-panel-window">
      {issue && (
        <div className="px-3 pt-2">
          <Alert variant="destructive" className="py-1.5">
            <AlertDescription className="text-xs">{issue}</AlertDescription>
          </Alert>
        </div>
      )}
      <PetPanel
        phase={activity?.phase ?? "idle"}
        approvalText={approvals ? `${approvals} 项待审批 ›` : null}
        onApprovals={() =>
          void openPendingApprovals().catch(() => setIssue("无法打开待审批。"))
        }
        activeTab={tab}
        onTabChange={(value) => {
          setIssue("")
          setTab(value)
        }}
        efficiency={
          tab === "clipboard" ? (
            <ClipboardTab />
          ) : tab === "snippets" ? (
            <SnippetsTab />
          ) : null
        }
        sourceFilter={source}
        onSourceChange={(value) => {
          setSource(value)
          refresh(value)
        }}
        sessions={sessions}
        copyMode={copyMode}
        onCopyModeChange={(value) =>
          void dispatchOverlayAction({
            action: "setCopyMode",
            source: null,
            copyMode: value,
            sessionId: null,
          }).catch(() => setIssue("复制模式保存失败。"))
        }
        onRefreshSessions={() => refresh(source)}
        onCopySession={async (item, mode) => {
          try {
            await copyEfficiencyText(
              mode === "prompt"
                ? `请基于会话 ${item.sessionId}（${item.title || "未命名会话"}）继续交接处理。`
                : item.sessionId
            )
            return true
          } catch {
            return false
          }
        }}
        onOpenSession={(sessionId) =>
          void dispatchOverlayAction({
            action: "openSession",
            source: null,
            copyMode: null,
            sessionId,
          }).catch(() => setIssue("无法打开会话。"))
        }
        perf={perf}
        frontendPerf={frontend}
        onRefreshPerf={() => {
          const signal = monitoring.current?.signal
          if (signal) void sample(signal)
        }}
        onShowMain={() =>
          void showMainWindow().catch(() => setIssue("无法打开 Moon 主窗口。"))
        }
        onCollapse={() =>
          void invoke("pet_panel_hide").catch(() => setIssue("无法收起面板。"))
        }
      />
    </main>
  )
}
