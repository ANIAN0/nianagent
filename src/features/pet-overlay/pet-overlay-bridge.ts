import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import {
  currentMonitor,
  getCurrentWindow,
  LogicalPosition,
  LogicalSize,
} from "@tauri-apps/api/window"
import type {
  PetOverlayActionInput,
  PetOverlayPerfSnapshot,
} from "@/contracts/desktop.generated"
import type { CopyMode, DockSide, SessionSource } from "./pet-state"

export interface OverlaySessionItem {
  sessionId: string
  shortId: string
  source: string
  title: string
  project: string
  updatedAt: string
}

export interface OverlaySessionsPayload {
  available: boolean
  source?: SessionSource
  copyMode?: CopyMode
  items?: OverlaySessionItem[]
  reason?: string
  changed?: boolean
}

export interface FrontendPerfPayload {
  fps: number
  heap: number
  resources: number
}

export interface AgentStatePayload {
  phase: "attention" | "working" | "thinking" | "error" | "idle"
  activeRuns: number
  runningTools: number
  pendingApprovals: number
  justFinished?: boolean
}

interface PluginStateMessage {
  type?: string
  pluginId?: string
  event?: string
  payload?: unknown
}

export function isDesktopOverlay(): boolean {
  return isTauri()
}

export async function fetchOverlayPerf(): Promise<PetOverlayPerfSnapshot> {
  if (!isTauri()) {
    return {
      totalCpuTenths: 42,
      totalMemoryBytes: 248 * 1024 * 1024,
      processCount: 3,
      processes: [
        {
          pid: 1024,
          name: "moon.exe",
          cpuTenths: 14,
          memoryBytes: 112 * 1024 * 1024,
        },
        {
          pid: 2048,
          name: "msedgewebview2.exe",
          cpuTenths: 18,
          memoryBytes: 86 * 1024 * 1024,
        },
        {
          pid: 3072,
          name: "node.exe",
          cpuTenths: 10,
          memoryBytes: 50 * 1024 * 1024,
        },
      ],
    }
  }
  return await invoke<PetOverlayPerfSnapshot>("pet_overlay_get_perf")
}

export async function dispatchOverlayAction(
  input: PetOverlayActionInput
): Promise<void> {
  if (!isTauri()) return
  await invoke("pet_overlay_action", { input })
}

export async function showMainWindow(): Promise<void> {
  if (!isTauri()) return
  await invoke("pet_overlay_show_main")
}

export async function closeOverlayWindow(): Promise<void> {
  if (!isTauri()) return
  await invoke("pet_overlay_close")
}

export async function setOverlayAvoidFullscreen(
  enabled: boolean
): Promise<void> {
  if (!isTauri()) return
  await invoke("pet_overlay_set_avoid_fullscreen", { input: { enabled } })
}

export async function resizeOverlayWindow(
  width: number,
  height: number,
  dockSide: DockSide
): Promise<void> {
  if (!isTauri()) return
  const win = getCurrentWindow()
  try {
    const scale = await win.scaleFactor()
    const pos = await win.outerPosition()
    const size = await win.outerSize()
    const monitor = await currentMonitor()

    const oldW = size.width / scale
    const oldX = pos.x / scale
    let nextX = dockSide === "right" ? oldX + oldW - width : oldX
    let nextY = pos.y / scale

    if (monitor) {
      const mScale = monitor.scaleFactor
      const work = monitor.workArea
      const minX = work.position.x / mScale
      const minY = work.position.y / mScale
      const maxX = (work.position.x + work.size.width) / mScale - width
      const maxY = (work.position.y + work.size.height) / mScale - height
      nextX = Math.max(minX, Math.min(nextX, maxX))
      nextY = Math.max(minY, Math.min(nextY, maxY))
    }

    await win.setSize(new LogicalSize(Math.round(width), Math.round(height)))
    await win.setPosition(
      new LogicalPosition(Math.round(nextX), Math.round(nextY))
    )
  } catch {
    // ignore transient window resize errors
  }
}

export async function snapWindowToEdge(): Promise<DockSide | null> {
  if (!isTauri()) return null
  const win = getCurrentWindow()
  try {
    const monitor = await currentMonitor()
    if (!monitor) return null
    const scale = await win.scaleFactor()
    const pos = await win.outerPosition()
    const size = await win.outerSize()
    const mScale = monitor.scaleFactor
    const work = monitor.workArea

    const x = pos.x / scale
    const y = pos.y / scale
    const w = size.width / scale
    const h = size.height / scale
    const minX = work.position.x / mScale
    const minY = work.position.y / mScale
    const maxX = (work.position.x + work.size.width) / mScale - w
    const maxY = (work.position.y + work.size.height) / mScale - h

    const distLeft = Math.abs(x - minX)
    const distRight = Math.abs(maxX - x)
    const center = x + w / 2
    const mid = minX + work.size.width / mScale / 2
    const side: DockSide = center < mid ? "left" : "right"

    const clampedY = Math.max(minY, Math.min(y, maxY))
    const SNAP_THRESHOLD = 44
    let targetX = Math.max(minX, Math.min(x, maxX))
    if (distLeft <= SNAP_THRESHOLD) targetX = minX
    else if (distRight <= SNAP_THRESHOLD) targetX = maxX

    if (Math.abs(targetX - x) > 1 || Math.abs(clampedY - y) > 1) {
      await win.setPosition(
        new LogicalPosition(Math.round(targetX), Math.round(clampedY))
      )
    }
    return side
  } catch {
    return null
  }
}

export async function startNativeDragging(): Promise<void> {
  if (!isTauri()) return
  await getCurrentWindow().startDragging()
}

export function subscribeOverlayEvents(handlers: {
  onActionError: (reason: string) => void
  onReady: () => void
  onError: (reason: string) => void
  onSessions: (payload: OverlaySessionsPayload) => void
  onCopyMode: (payload: { copyMode?: CopyMode; error?: string }) => void
  onFrontendPerf: (payload: FrontendPerfPayload) => void
  onAgentState: (payload: AgentStatePayload) => void
}): () => void {
  if (!isTauri()) return () => {}
  let unlisten: UnlistenFn | null = null
  let disposed = false

  void listen<PluginStateMessage>("moon://plugins-state", (event) => {
    const data = event.payload
    if (
      !data ||
      data.type !== "plugin-event" ||
      data.pluginId !== "resource-monitor"
    )
      return
    if (data.event === "recent-sessions" && data.payload) {
      handlers.onSessions(data.payload as OverlaySessionsPayload)
    } else if (data.event === "copy-mode" && data.payload) {
      handlers.onCopyMode(
        data.payload as { copyMode?: CopyMode; error?: string }
      )
    } else if (data.event === "action-error" && data.payload) {
      handlers.onActionError((data.payload as { error: string }).error)
    } else if (data.event === "frontend-perf" && data.payload) {
      handlers.onFrontendPerf(data.payload as FrontendPerfPayload)
    } else if (data.event === "agent-state" && data.payload) {
      handlers.onAgentState(data.payload as AgentStatePayload)
    }
  })
    .then((fn) => {
      if (disposed) fn()
      else {
        unlisten = fn
        handlers.onReady()
      }
    })
    .catch(() => {
      if (!disposed) handlers.onError("浮窗事件订阅失败，请重新启用插件。")
    })

  return () => {
    disposed = true
    unlisten?.()
  }
}
