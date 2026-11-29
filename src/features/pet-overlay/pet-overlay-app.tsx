import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import type { PetOverlayPerfSnapshot } from "@/contracts/desktop.generated"
import { PetAvatar } from "./pet-avatar"
import { PetContextMenu } from "./pet-context-menu"
import {
  closeOverlayWindow,
  dispatchOverlayAction,
  fetchOverlayPerf,
  isDesktopOverlay,
  resizeOverlayWindow,
  setOverlayAvoidFullscreen,
  showMainWindow,
  subscribeOverlayEvents,
  type AgentStatePayload,
  type FrontendPerfPayload,
  type OverlaySessionItem,
  type OverlaySessionsPayload,
} from "./pet-overlay-bridge"
import { PetPanel, type OverlayTab } from "./pet-panel"
import { playPetSound } from "./pet-sound"
import {
  loadPetPreferences,
  pickFromList,
  pickMoodQuote,
  savePetPreferences,
  SHIMA_RIN_PACK,
  type CopyMode,
  type DockSide,
  type PetMood,
  type PetPreferences,
  type PetSize,
  type SessionSource,
} from "./pet-state"

const IDLE_TO_SLEEP_MS = 5 * 60 * 1000

const PREVIEW_SESSIONS: OverlaySessionsPayload = {
  available: true,
  source: "all",
  copyMode: "id",
  items: [
    {
      sessionId: "moon:demo-rin-overlay-01",
      shortId: "demo-rin",
      source: "moon",
      title: "志摩凛 Q 版头像式桌面浮窗重构",
      project: "nianagent",
      updatedAt: "刚刚",
    },
    {
      sessionId: "codex:demo-session-02",
      shortId: "codex-02",
      source: "codex",
      title: "跨工具会话索引与访问策略同步",
      project: "nianagent",
      updatedAt: "12 分钟前",
    },
    {
      sessionId: "antigravity:demo-session-03",
      shortId: "agy-03",
      source: "antigravity",
      title: "桌面透明副窗权限白名单梳理",
      project: "nianagent",
      updatedAt: "1 小时前",
    },
  ],
}

export function PetOverlayApp() {
  const [prefs, setPrefs] = useState<PetPreferences>(() => loadPetPreferences())
  const [expanded, setExpanded] = useState(false)
  const [activeTab, setActiveTab] = useState<OverlayTab>("sessions")
  const [hovered, setHovered] = useState(false)
  const [pageHidden, setPageHidden] = useState(false)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
  } | null>(null)

  const [baseMood, setBaseMood] = useState<PetMood>("idle")
  const [transientMood, setTransientMood] = useState<PetMood | null>(null)
  const [bubbleText, setBubbleText] = useState<string | null>(null)
  const [hasAlert, setHasAlert] = useState(false)

  const [sourceFilter, setSourceFilter] = useState<SessionSource>("all")
  const [copyMode, setCopyMode] = useState<CopyMode>("id")
  const [sessions, setSessions] = useState<OverlaySessionsPayload | null>(() =>
    isDesktopOverlay() ? null : PREVIEW_SESSIONS
  )
  const [perf, setPerf] = useState<PetOverlayPerfSnapshot | null>(null)
  const [frontendPerf, setFrontendPerf] = useState<FrontendPerfPayload | null>(
    null
  )

  const transientTimer = useRef<number | null>(null)
  const bubbleTimer = useRef<number | null>(null)
  const sleepTimer = useRef<number | null>(null)
  const rhythmTimer = useRef<number | null>(null)
  const pokeCount = useRef(0)
  const ruaCount = useRef(0)
  const bubbleClicks = useRef(0)

  const currentMood: PetMood = transientMood ?? baseMood

  const updatePrefs = useCallback(
    (updater: (prev: PetPreferences) => PetPreferences) => {
      setPrefs((prev) => {
        const next = updater(prev)
        savePetPreferences(next)
        return next
      })
    },
    []
  )

  const dismissBubble = useCallback(() => {
    setBubbleText(null)
    bubbleClicks.current = 0
    if (bubbleTimer.current !== null) {
      window.clearTimeout(bubbleTimer.current)
      bubbleTimer.current = null
    }
  }, [])

  const showBubble = useCallback(
    (text: string, durationMs = 2800, force = false) => {
      if (prefs.muteBubbles && !force) return
      bubbleClicks.current = 0
      setBubbleText(text)
      if (bubbleTimer.current !== null) window.clearTimeout(bubbleTimer.current)
      bubbleTimer.current = window.setTimeout(() => {
        setBubbleText(null)
        bubbleClicks.current = 0
        bubbleTimer.current = null
      }, durationMs)
    },
    [prefs.muteBubbles]
  )

  const triggerTransientMood = useCallback(
    (mood: PetMood, durationMs: number, customQuote?: string) => {
      setTransientMood(mood)
      showBubble(customQuote ?? pickMoodQuote(mood), durationMs)
      if (transientTimer.current !== null)
        window.clearTimeout(transientTimer.current)
      transientTimer.current = window.setTimeout(() => {
        setTransientMood(null)
        transientTimer.current = null
      }, durationMs)
    },
    [showBubble]
  )

  const scheduleSleep = useCallback(() => {
    if (sleepTimer.current !== null) window.clearTimeout(sleepTimer.current)
    sleepTimer.current = window.setTimeout(() => {
      setBaseMood((prev) => (prev === "idle" ? "sleep" : prev))
    }, IDLE_TO_SLEEP_MS)
  }, [])

  const resetSleepTimer = useCallback(() => {
    setBaseMood((prev) => (prev === "sleep" ? "idle" : prev))
    scheduleSleep()
  }, [scheduleSleep])

  // 同步全屏避让设置到 Rust 宿主
  useEffect(() => {
    void setOverlayAvoidFullscreen(prefs.avoidFullscreen)
  }, [prefs.avoidFullscreen])

  // 页面不可见时暂停动画省电
  useEffect(() => {
    const onVisibility = () => setPageHidden(document.hidden)
    document.addEventListener("visibilitychange", onVisibility)
    return () => document.removeEventListener("visibilitychange", onVisibility)
  }, [])

  // 非对称自主生命节律（借鉴 grok-bot-study 43.8s 循环 + dafeiyu 闲置碎碎念）
  useEffect(() => {
    if (baseMood !== "idle" || expanded || pageHidden) return

    const scheduleNext = () => {
      const delayMs = 24000 + Math.floor(Math.random() * 20000)
      rhythmTimer.current = window.setTimeout(() => {
        const roll = Math.random()
        if (roll < 0.36) {
          triggerTransientMood("thinking", 3400, "顺手看看露营地图……")
        } else if (roll < 0.62) {
          triggerTransientMood("success", 2600, "热茶刚好温着呢")
        } else {
          showBubble(pickFromList(SHIMA_RIN_PACK.idleChatter), 3200)
        }
        scheduleNext()
      }, delayMs)
    }

    scheduleNext()
    return () => {
      if (rhythmTimer.current !== null) {
        window.clearTimeout(rhythmTimer.current)
        rhythmTimer.current = null
      }
    }
  }, [baseMood, expanded, pageHidden, showBubble, triggerTransientMood])

  // 动态调整透明窗口包围盒，收起态紧贴桌宠与漫画泡泡不挡桌面
  useEffect(() => {
    if (!isDesktopOverlay()) return
    const mascotPx = prefs.size === "lg" ? 176 : prefs.size === "sm" ? 108 : 140
    const collapsedW = Math.max(mascotPx + 40, bubbleText ? 236 : mascotPx + 40)
    const collapsedH = mascotPx + 76
    const width = expanded
      ? 356 + mascotPx + 32
      : contextMenu
        ? Math.max(collapsedW, 240)
        : collapsedW
    const height = expanded
      ? 416
      : contextMenu
        ? Math.max(collapsedH, 348)
        : collapsedH
    void resizeOverlayWindow(width, height, prefs.dockSide)
  }, [expanded, contextMenu, bubbleText, prefs.dockSide, prefs.size])

  const onSessions = useEffectEvent((payload: OverlaySessionsPayload) => {
    if (payload.source !== sourceFilter) return
    setSessions(payload)
    if (payload.copyMode) setCopyMode(payload.copyMode)
    if (!payload.available) {
      setBaseMood("error")
    } else if (payload.changed) {
      setHasAlert(true)
      setBaseMood("attention")
      showBubble("会话有新动态", 3000)
    } else {
      setBaseMood((prev) => (prev === "error" ? "idle" : prev))
    }
  })

  const onCopyMode = useEffectEvent(
    (payload: { copyMode?: CopyMode; error?: string }) => {
      if (payload.copyMode) setCopyMode(payload.copyMode)
      if (payload.error) {
        triggerTransientMood("error", 2400, payload.error)
      }
    }
  )

  const onAgentState = useEffectEvent((payload: AgentStatePayload) => {
    scheduleSleep()
    if (payload.phase === "attention") {
      setHasAlert(true)
      setBaseMood("attention")
      playPetSound("alert", prefs.muteSounds)
      showBubble(
        payload.pendingApprovals > 1
          ? `有 ${payload.pendingApprovals} 项审批等你确认`
          : "这边等你确认审批",
        3600
      )
    } else if (payload.phase === "working") {
      setHasAlert(false)
      setBaseMood("working")
    } else if (payload.phase === "thinking") {
      setHasAlert(false)
      setBaseMood("thinking")
    } else if (payload.phase === "error") {
      setBaseMood("error")
      showBubble("任务好像出状况了", 3200)
    } else {
      setHasAlert(false)
      setBaseMood("idle")
      if (payload.justFinished) {
        playPetSound("success", prefs.muteSounds)
        triggerTransientMood("success", 2800, "任务完成了，喝口热茶吧")
      }
    }
  })

  const sourceRequest = useRef(0)
  const requestSessions = useCallback((source: SessionSource) => {
    const request = ++sourceRequest.current
    void dispatchOverlayAction({
      action: "refreshSessions",
      source,
      copyMode: null,
      sessionId: null,
    }).catch(() => {
      if (request === sourceRequest.current)
        setSessions({
          available: false,
          source,
          reason: "无法同步会话，请重试。",
        })
    })
  }, [])
  const refreshCurrentSource = useEffectEvent(() =>
    requestSessions(sourceFilter)
  )
  const onActionError = useEffectEvent((reason: string) => {
    triggerTransientMood("error", 3000, reason)
  })

  useEffect(() => {
    scheduleSleep()
    const unsubscribe = subscribeOverlayEvents({
      onSessions,
      onCopyMode,
      onAgentState,
      onFrontendPerf: setFrontendPerf,
      onReady: refreshCurrentSource,
      onActionError,
      onError: (reason) => setSessions({ available: false, reason }),
    })
    return () => {
      unsubscribe()
      if (transientTimer.current !== null)
        window.clearTimeout(transientTimer.current)
      if (bubbleTimer.current !== null) window.clearTimeout(bubbleTimer.current)
      if (sleepTimer.current !== null) window.clearTimeout(sleepTimer.current)
      if (rhythmTimer.current !== null) window.clearTimeout(rhythmTimer.current)
    }
  }, [scheduleSleep])

  // 展开“实例状态”页签时周期采样
  const samplePerf = useCallback(async () => {
    try {
      const snapshot = await fetchOverlayPerf()
      setPerf(snapshot)
      const highLoad =
        snapshot.totalCpuTenths >= 750 ||
        snapshot.totalMemoryBytes >= 2.5 * 1024 * 1024 * 1024
      if (highLoad) {
        setBaseMood("error")
      } else if (snapshot.totalCpuTenths >= 250) {
        setBaseMood((prev) => (prev === "idle" ? "working" : prev))
      }
      if (isDesktopOverlay()) {
        await dispatchOverlayAction({
          action: "requestPerfSample",
          source: null,
          copyMode: null,
          sessionId: null,
        })
      }
    } catch {
      setBaseMood("error")
    }
  }, [])

  useEffect(() => {
    if (pageHidden || !expanded || activeTab !== "perf") return
    const immediate = window.setTimeout(() => {
      void samplePerf()
    }, 0)
    const id = window.setInterval(() => {
      void samplePerf()
    }, 2500)
    return () => {
      window.clearTimeout(immediate)
      window.clearInterval(id)
    }
  }, [pageHidden, expanded, activeTab, samplePerf])

  const handleTogglePanel = useCallback(() => {
    resetSleepTimer()
    setContextMenu(null)
    setHasAlert(false)
    if (!expanded && isDesktopOverlay()) requestSessions(sourceFilter)
    setExpanded(!expanded)
  }, [expanded, requestSessions, resetSleepTimer, sourceFilter])

  const handlePoke = useCallback(() => {
    resetSleepTimer()
    pokeCount.current += 1
    triggerTransientMood(
      "poked",
      2400,
      pickMoodQuote("poked", pokeCount.current)
    )
  }, [resetSleepTimer, triggerTransientMood])

  const handleRua = useCallback(() => {
    resetSleepTimer()
    ruaCount.current += 1
    triggerTransientMood(
      "success",
      2600,
      pickFromList(SHIMA_RIN_PACK.ruaQuotes, ruaCount.current)
    )
  }, [resetSleepTimer, triggerTransientMood])

  const handleBubbleClick = useCallback(() => {
    resetSleepTimer()
    bubbleClicks.current += 1
    if (bubbleClicks.current >= 2) {
      dismissBubble()
      return
    }
    setBubbleText(pickFromList(SHIMA_RIN_PACK.idleChatter))
  }, [dismissBubble, resetSleepTimer])

  const handleSourceChange = useCallback(
    (source: SessionSource) => {
      resetSleepTimer()
      if (isDesktopOverlay()) setSessions(null)
      setSourceFilter(source)
      triggerTransientMood("thinking", 1200, "查一下记录……")
      if (isDesktopOverlay()) {
        requestSessions(source)
      } else {
        setSessions({
          ...PREVIEW_SESSIONS,
          source,
          items:
            source === "all"
              ? PREVIEW_SESSIONS.items
              : PREVIEW_SESSIONS.items?.filter(
                  (item) => item.source === source
                ),
        })
      }
    },
    [requestSessions, resetSleepTimer, triggerTransientMood]
  )

  const handleCopyModeChange = useCallback(
    (mode: CopyMode) => {
      resetSleepTimer()
      if (isDesktopOverlay()) {
        void dispatchOverlayAction({
          action: "setCopyMode",
          source: null,
          copyMode: mode,
          sessionId: null,
        }).catch(() => triggerTransientMood("error", 2400, "复制模式保存失败"))
      } else setCopyMode(mode)
    },
    [resetSleepTimer, triggerTransientMood]
  )

  const handleCopySession = useCallback(
    async (item: OverlaySessionItem, mode: CopyMode) => {
      resetSleepTimer()
      const text =
        mode === "prompt"
          ? `请基于会话 ${item.sessionId}（${item.title || "未命名会话"}）继续交接处理。`
          : item.sessionId
      try {
        await navigator.clipboard.writeText(text)
        playPetSound("success", prefs.muteSounds)
        triggerTransientMood("success", 2400, "已复制，去交接吧")
        return true
      } catch {
        triggerTransientMood("error", 2200, "剪贴板写入失败")
        return false
      }
    },
    [prefs.muteSounds, resetSleepTimer, triggerTransientMood]
  )

  const handleOpenSession = useCallback(
    (sessionId: string) => {
      resetSleepTimer()
      if (isDesktopOverlay()) {
        void dispatchOverlayAction({
          action: "openSession",
          source: null,
          copyMode: null,
          sessionId,
        }).catch(() =>
          triggerTransientMood("error", 3000, "打开会话失败，请重试。")
        )
      }
    },
    [resetSleepTimer, triggerTransientMood]
  )

  const handlePreviewMood = useCallback(
    (mood: PetMood) => {
      resetSleepTimer()
      if (mood === "idle" || mood === "sleep") {
        setTransientMood(null)
        setBaseMood(mood)
        showBubble(pickMoodQuote(mood), 2400, true)
      } else {
        triggerTransientMood(mood, 3200)
      }
    },
    [resetSleepTimer, showBubble, triggerTransientMood]
  )

  const handleDockChange = useCallback(
    (side: DockSide) => {
      updatePrefs((prev) =>
        prev.dockSide === side ? prev : { ...prev, dockSide: side }
      )
    },
    [updatePrefs]
  )

  const peeking =
    prefs.edgePeek && !expanded && !hovered && !bubbleText && !hasAlert

  const avatarNode = (
    <PetAvatar
      mood={currentMood}
      size={prefs.size}
      dockSide={prefs.dockSide}
      peeking={peeking}
      muteSounds={prefs.muteSounds}
      bubbleText={expanded ? null : bubbleText}
      hasAlert={hasAlert}
      onTogglePanel={handleTogglePanel}
      onPoke={handlePoke}
      onRua={handleRua}
      onBubbleClick={handleBubbleClick}
      onContextMenu={(x, y) => {
        resetSleepTimer()
        setContextMenu({ x, y })
      }}
      onDockChange={handleDockChange}
      onHoverChange={setHovered}
    />
  )

  const panelNode = expanded ? (
    <PetPanel
      mood={currentMood}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      sourceFilter={sourceFilter}
      onSourceChange={handleSourceChange}
      sessions={sessions}
      copyMode={copyMode}
      onCopyModeChange={handleCopyModeChange}
      onRefreshSessions={() => handleSourceChange(sourceFilter)}
      onCopySession={handleCopySession}
      onOpenSession={handleOpenSession}
      perf={perf}
      frontendPerf={frontendPerf}
      onRefreshPerf={() => void samplePerf()}
      onShowMain={() => void showMainWindow()}
      onCollapse={() => setExpanded(false)}
    />
  ) : null

  return (
    <main
      className="pet-stage"
      data-dock={prefs.dockSide}
      data-paused={pageHidden ? "true" : undefined}
    >
      {prefs.dockSide === "right" ? (
        <>
          {panelNode}
          {avatarNode}
        </>
      ) : (
        <>
          {avatarNode}
          {panelNode}
        </>
      )}

      {contextMenu && (
        <PetContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          prefs={prefs}
          onClose={() => setContextMenu(null)}
          onSizeChange={(size: PetSize) =>
            updatePrefs((prev) => ({ ...prev, size }))
          }
          onToggleEdgePeek={() =>
            updatePrefs((prev) => ({ ...prev, edgePeek: !prev.edgePeek }))
          }
          onToggleAvoidFullscreen={() =>
            updatePrefs((prev) => ({
              ...prev,
              avoidFullscreen: !prev.avoidFullscreen,
            }))
          }
          onToggleMuteBubbles={() =>
            updatePrefs((prev) => ({ ...prev, muteBubbles: !prev.muteBubbles }))
          }
          onToggleMuteSounds={() =>
            updatePrefs((prev) => ({ ...prev, muteSounds: !prev.muteSounds }))
          }
          onPreviewMood={handlePreviewMood}
          onShowMain={() => void showMainWindow()}
          onCloseOverlay={() =>
            void closeOverlayWindow().catch(() =>
              triggerTransientMood(
                "error",
                3000,
                "未能停用浮窗，请在插件页核对状态"
              )
            )
          }
        />
      )}
    </main>
  )
}
