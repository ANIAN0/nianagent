import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import type { PetOverlayPerfSnapshot } from "@/contracts/desktop.generated"
import { usePetRegion } from "./use-pet-region"
import { PetAvatar } from "./pet-avatar"
import { PetContextMenu } from "./pet-context-menu"
import {
  closeOverlayWindow,
  dispatchOverlayAction,
  fetchOverlayPerf,
  fetchOverlayPowerState,
  isDesktopOverlay,
  notifyOverlayReady,
  resizeOverlayWindow,
  placePetCanvas,
  resetPetCanvasPosition,
  usesPetCanvas,
  openPendingApprovals,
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
  HEAD_PAT_MS,
  MAP_CYCLE_MS,
  loadPetPreferences,
  pickFromList,
  pickMoodQuote,
  savePetPreferences,
  PET_SIZE_PX,
  SHIMA_RIN_PACK,
  type CopyMode,
  type DockMode,
  type DockSide,
  type PetMood,
  type PetPreferences,
  type PetSize,
  type PowerSaveMode,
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
  const [pendingApprovals, setPendingApprovals] = useState(0)
  const activitySeen = useRef(false)
  const [taskActive, setTaskActive] = useState(false)
  const [quiet, setQuiet] = useState(false)
  const [prefs, setPrefs] = useState<PetPreferences>(() => loadPetPreferences())
  const [expanded, setExpanded] = useState(false)
  const [activeTab, setActiveTab] = useState<OverlayTab>("sessions")
  const [hovered, setHovered] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [pageHidden, setPageHidden] = useState(false)
  const [onAcPower, setOnAcPower] = useState(true)
  const [powerKnown, setPowerKnown] = useState(false)
  const [roam, setRoam] = useState<{ x: number; facing: 1 | -1 | null }>({
    x: 0,
    facing: null,
  })
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
  } | null>(null)

  usePetRegion(expanded || Boolean(contextMenu) || dragging)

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

  const urgent = baseMood === "attention" || baseMood === "error"
  const currentMood: PetMood = urgent ? baseMood : (transientMood ?? baseMood)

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
      if ((prefs.muteBubbles || quiet) && !force) return
      bubbleClicks.current = 0
      setBubbleText(text)
      if (bubbleTimer.current !== null) window.clearTimeout(bubbleTimer.current)
      bubbleTimer.current = window.setTimeout(() => {
        setBubbleText(null)
        bubbleClicks.current = 0
        bubbleTimer.current = null
      }, durationMs)
    },
    [prefs.muteBubbles, quiet]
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

  const interruptForAlert = useCallback(
    (mood: "error" | "attention") => {
      if (transientTimer.current !== null)
        window.clearTimeout(transientTimer.current)
      setTransientMood(null)
      dismissBubble()
      setBaseMood(mood)
    },
    [dismissBubble]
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

  const powerSaving =
    prefs.powerSave === "on" ||
    (prefs.powerSave === "auto" && powerKnown && !onAcPower)

  // 电源状态轮询（15s 一次，轻量探测是否使用电池供电）
  useEffect(() => {
    if (!isDesktopOverlay() || prefs.powerSave !== "auto") return
    let active = true
    const poll = () => {
      void fetchOverlayPowerState().then(
        (st) => {
          if (!active) return
          setOnAcPower(st.onAc)
          setPowerKnown(st.known)
        },
        () => {
          if (active) setPowerKnown(false)
        }
      )
    }
    poll()
    const id = window.setInterval(poll, 15000)
    return () => {
      active = false
      window.clearInterval(id)
    }
  }, [prefs.powerSave])

  // 非对称自主生命节律（省电/不可见时暂停）
  useEffect(() => {
    if (
      baseMood !== "idle" ||
      transientMood ||
      expanded ||
      pageHidden ||
      powerSaving
    )
      return

    const scheduleNext = () => {
      const delayMs = 24000 + Math.floor(Math.random() * 20000)
      rhythmTimer.current = window.setTimeout(() => {
        showBubble(pickFromList(SHIMA_RIN_PACK.idleChatter), 3200)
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
  }, [baseMood, transientMood, expanded, pageHidden, powerSaving, showBubble])

  // 自由模式下轻度空闲踱步漫游
  const canRoam =
    prefs.dockMode === "free" &&
    prefs.roamEnabled &&
    baseMood === "idle" &&
    !transientMood &&
    !expanded &&
    !hovered &&
    !dragging &&
    !pageHidden &&
    !powerSaving
  if (!canRoam && (roam.x !== 0 || roam.facing !== null))
    setRoam({ x: 0, facing: null })
  useEffect(() => {
    if (!canRoam) return
    const timer = window.setInterval(() => {
      const next = Math.round((Math.random() * 2 - 1) * 18)
      setRoam((prev) =>
        prev.x === next ? prev : { x: next, facing: next > prev.x ? 1 : -1 }
      )
    }, 6500)
    return () => window.clearInterval(timer)
  }, [canRoam])

  const mascotPx = PET_SIZE_PX[prefs.size]
  // Platforms without native window regions keep their compact window.
  const width = usesPetCanvas
    ? 388 + mascotPx
    : expanded
      ? 388 + mascotPx
      : contextMenu
        ? 260
        : Math.max(mascotPx + 40, bubbleText || pendingApprovals ? 236 : 0)
  const height =
    usesPetCanvas || expanded ? 416 : contextMenu ? 356 : mascotPx + 76
  const revealedRef = useRef(false)
  const placeCanvas = useEffectEvent(async () => {
    const side = await placePetCanvas(
      mascotPx,
      prefs.dockSide,
      false,
      prefs.dockMode === "free"
    )
    updatePrefs((prev) =>
      prev.dockSide === side ? prev : { ...prev, dockSide: side }
    )
  })
  useEffect(() => {
    if (!usesPetCanvas) {
      if (isDesktopOverlay() && !revealedRef.current) {
        revealedRef.current = true
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            void notifyOverlayReady()
          })
        })
      }
      return
    }
    const frame = requestAnimationFrame(() => void placeCanvas())
    // Re-arm because the query refers to the previous monitor's pixel ratio.
    let density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`)
    const changed = () => {
      density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`)
      density.addEventListener("change", changed, { once: true })
      void placeCanvas()
    }
    density.addEventListener("change", changed, { once: true })
    return () => {
      cancelAnimationFrame(frame)
      density.removeEventListener("change", changed)
    }
  }, [mascotPx, prefs.dockMode])
  useEffect(() => {
    if (!usesPetCanvas && isDesktopOverlay())
      void resizeOverlayWindow(width, height, prefs.dockSide)
  }, [width, height, prefs.dockSide])

  const onSessions = useEffectEvent((payload: OverlaySessionsPayload) => {
    if (payload.source !== sourceFilter) return
    setSessions(payload)
    if (payload.copyMode) setCopyMode(payload.copyMode)
    if (!payload.available) {
      interruptForAlert("error")
    } else if (payload.changed) {
      setHasAlert(true)
      interruptForAlert("attention")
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
    if (payload.snapshot && activitySeen.current) return
    activitySeen.current = true
    scheduleSleep()
    setPendingApprovals(payload.pendingApprovals)
    const active = payload.activeRuns > 0 || payload.pendingApprovals > 0
    setTaskActive(active)
    if (!active) setQuiet(false)
    if (payload.phase === "attention") {
      setHasAlert(true)
      interruptForAlert("attention")
      if (!payload.snapshot) playPetSound("alert", prefs.muteSounds || quiet)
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
      interruptForAlert("error")
      showBubble("任务好像出状况了", 3200)
    } else {
      setHasAlert(false)
      setBaseMood("idle")
      if (payload.justFinished || (quiet && !active)) {
        playPetSound("success", prefs.muteSounds || quiet)
        triggerTransientMood("success", 2800, "任务完成了，喝口热茶吧")
        if (quiet && !prefs.muteBubbles) showBubble("任务已结束", 2800, true)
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
        interruptForAlert("error")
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
      interruptForAlert("error")
    }
  }, [interruptForAlert])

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
    setExpanded((open) => !open)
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
    if (urgent || transientMood === "error" || transientMood === "attention")
      return
    if (transientMood === "petted") return
    playPetSound("rua", prefs.muteSounds || quiet)
    ruaCount.current += 1
    triggerTransientMood(
      "petted",
      HEAD_PAT_MS,
      pickMoodQuote("petted", ruaCount.current)
    )
  }, [
    prefs.muteSounds,
    quiet,
    resetSleepTimer,
    transientMood,
    triggerTransientMood,
    urgent,
  ])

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
        playPetSound("success", prefs.muteSounds || quiet)
        triggerTransientMood("success", 2400, "已复制，去交接吧")
        return true
      } catch {
        triggerTransientMood("error", 2200, "剪贴板写入失败")
        return false
      }
    },
    [prefs.muteSounds, quiet, resetSleepTimer, triggerTransientMood]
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
      if (mood === "petted" && transientMood === "petted") return
      const duration =
        mood === "working"
          ? MAP_CYCLE_MS
          : mood === "petted"
            ? HEAD_PAT_MS
            : 3200
      triggerTransientMood(mood, duration)
    },
    [resetSleepTimer, transientMood, triggerTransientMood]
  )

  const handleDockChange = useCallback(
    (side: DockSide) => {
      updatePrefs((prev) =>
        prev.dockSide === side ? prev : { ...prev, dockSide: side }
      )
    },
    [updatePrefs]
  )

  const approvalText =
    pendingApprovals > 0 ? `${pendingApprovals} 项待审批 ›` : null
  const readApprovals = () => {
    void openPendingApprovals().catch(() => {
      showBubble("无法打开主窗口，请重试", 2800, true)
    })
  }
  const peeking =
    prefs.edgePeek &&
    prefs.dockMode === "edge" &&
    !contextMenu &&
    !expanded &&
    !hovered &&
    !dragging &&
    !bubbleText &&
    !hasAlert &&
    !pendingApprovals

  const avatarNode = (
    <PetAvatar
      mood={currentMood}
      size={prefs.size}
      dockSide={prefs.dockSide}
      freeMove={prefs.dockMode === "free"}
      opacity={prefs.opacity}
      roamX={roam.x}
      roamFacing={roam.facing}
      peeking={peeking}
      muteSounds={prefs.muteSounds || quiet}
      bubbleText={expanded ? null : (approvalText ?? bubbleText)}
      hasAlert={hasAlert || pendingApprovals > 0}
      onTogglePanel={handleTogglePanel}
      onPoke={handlePoke}
      onRua={handleRua}
      onBubbleClick={pendingApprovals ? readApprovals : handleBubbleClick}
      onContextMenu={(x, y) => {
        scheduleSleep()
        setContextMenu({ x: window.screenX + x, y: window.screenY + y })
      }}
      onDockChange={handleDockChange}
      onHoverChange={setHovered}
      onDragStateChange={setDragging}
    />
  )

  const panelNode = expanded ? (
    <PetPanel
      mood={currentMood}
      approvalText={approvalText}
      onApprovals={readApprovals}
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
      data-canvas={usesPetCanvas || undefined}
      style={{ "--mascot-size": `${mascotPx}px` } as CSSProperties}
      data-paused={pageHidden ? "true" : undefined}
      data-power-save={powerSaving ? "true" : undefined}
    >
      <div className="pet-seat">{avatarNode}</div>
      {panelNode}

      {contextMenu && (
        <PetContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          prefs={prefs}
          quiet={quiet}
          taskActive={taskActive}
          onQuiet={() => {
            dismissBubble()
            setQuiet(!quiet)
          }}
          onSessions={() => {
            setActiveTab("sessions")
            setExpanded(true)
            if (isDesktopOverlay()) requestSessions(sourceFilter)
          }}
          onClose={() => setContextMenu(null)}
          onSizeChange={(size: PetSize) =>
            updatePrefs((prev) => ({ ...prev, size }))
          }
          onDockModeChange={(dockMode: DockMode) =>
            updatePrefs((prev) => ({ ...prev, dockMode }))
          }
          onPowerSaveChange={(powerSave: PowerSaveMode) =>
            updatePrefs((prev) => ({ ...prev, powerSave }))
          }
          onOpacityChange={(opacity: number) =>
            updatePrefs((prev) => ({ ...prev, opacity }))
          }
          onToggleRoam={() =>
            updatePrefs((prev) => ({
              ...prev,
              roamEnabled: !prev.roamEnabled,
            }))
          }
          onTogglePinMood={(mood: PetMood) =>
            updatePrefs((prev) => {
              const exists = prev.pinnedMoods.includes(mood)
              return {
                ...prev,
                pinnedMoods: exists
                  ? prev.pinnedMoods.filter((m) => m !== mood)
                  : [...prev.pinnedMoods, mood],
              }
            })
          }
          onResetPosition={() => {
            void resetPetCanvasPosition(mascotPx).then((side) => {
              updatePrefs((prev) => ({
                ...prev,
                dockMode: "edge",
                dockSide: side,
              }))
            })
          }}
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
