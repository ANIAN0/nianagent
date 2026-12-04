import { invoke, isTauri } from "@tauri-apps/api/core"
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event"
import {
  cursorPosition,
  currentMonitor,
  availableMonitors,
  PhysicalSize,
  PhysicalPosition,
  getCurrentWindow,
  LogicalPosition,
  LogicalSize,
} from "@tauri-apps/api/window"
import type {
  PetOverlayActionInput,
  PetOverlayPerfSnapshot,
  PetOverlayPowerState,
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
  snapshot?: boolean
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

export async function notifyOverlayReady(): Promise<void> {
  if (!isTauri()) return
  await invoke("pet_overlay_ready")
}

export async function fetchOverlayPowerState(): Promise<PetOverlayPowerState> {
  if (!isTauri()) return { onAc: true, known: false }
  return await invoke<PetOverlayPowerState>("pet_overlay_get_power_state")
}

export async function openPendingApprovals() {
  if (!isTauri()) return
  await showMainWindow()
  await emitTo("main", "moon://open-pending-approvals")
}

export const usesPetCanvas = isTauri() && navigator.platform.startsWith("Win")

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max))

// The foot is a screen point in physical pixels. Only the final CSS offsets
// are logical. In particular, a secondary monitor may have a negative origin.
export function placePetCanvas(
  mascot: number,
  dock: DockSide,
  snap = false,
  freeMove = false
) {
  let side = dock
  resizeQueue = resizeQueue
    .then(async () => {
      const seat = document.querySelector<HTMLElement>(".pet-seat")
      if (!seat || activeCanvasDrag !== null) return
      const win = getCurrentWindow()
      const [position, size, scale, monitors] = await Promise.all([
        win.outerPosition(),
        win.outerSize(),
        win.scaleFactor(),
        availableMonitors(),
      ])
      const seatBox = seat.getBoundingClientRect()
      const x = position.x + (seatBox.left + seatBox.width / 2) * scale
      const y = position.y + (seatBox.bottom - 12) * scale
      const monitor =
        monitors.find(
          (m) =>
            x >= m.position.x &&
            x < m.position.x + m.size.width &&
            y >= m.position.y &&
            y < m.position.y + m.size.height
        ) ?? (await currentMonitor())
      if (!monitor) return
      const work = monitor.workArea
      const dpi = monitor.scaleFactor
      const left = work.position.x
      const top = work.position.y
      const right = left + work.size.width
      const bottom = top + work.size.height
      const width = Math.min(Math.ceil((388 + mascot) * dpi), work.size.width)
      const height = Math.min(Math.ceil(416 * dpi), work.size.height)
      const inset = (12 + mascot / 2) * dpi
      const footX = clamp(x, left + inset, right - inset)
      const footY = clamp(y, top + (mascot + 12) * dpi, bottom - 12 * dpi)
      side = footX < (left + right) / 2 ? "left" : "right"
      let center = footX
      if (!freeMove && snap && footX - inset - left <= 44 * dpi)
        center = left + inset
      if (!freeMove && snap && right - footX - inset <= 44 * dpi)
        center = right - inset
      const wx = Math.round(
        clamp(
          center - (side === "left" ? inset : width - inset),
          left,
          right - width
        )
      )
      const wy = Math.round(
        clamp(footY + 12 * dpi - height, top, bottom - height)
      )
      const root = document.documentElement
      root.style.setProperty("--seat-x", `${(center - wx) / dpi}px`)
      root.style.setProperty("--seat-y", `${(footY - wy) / dpi}px`)
      root.toggleAttribute(
        "data-bubble-below",
        footY - wy < (mascot + 60) * dpi
      )
      if (size.width !== width || size.height !== height)
        await win.setSize(new PhysicalSize(width, height))
      if (position.x !== wx || position.y !== wy)
        await win.setPosition(new PhysicalPosition(wx, wy))
      window.dispatchEvent(new Event("pet-window-placed"))
    })
    .catch((error) => console.warn("桌宠定位失败", error))
  return resizeQueue.then(() => side)
}

export function resetPetCanvasPosition(mascot: number) {
  if (!isTauri()) return Promise.resolve("right" as DockSide)
  resizeQueue = resizeQueue
    .then(async () => {
      const monitor = await currentMonitor()
      if (!monitor) return
      const win = getCurrentWindow()
      const dpi = monitor.scaleFactor
      const work = monitor.workArea
      const width = Math.min(Math.ceil((388 + mascot) * dpi), work.size.width)
      const height = Math.min(Math.ceil(416 * dpi), work.size.height)
      const wx = Math.round(
        work.position.x + work.size.width - width - 16 * dpi
      )
      const wy = Math.round(
        work.position.y + work.size.height - height - 24 * dpi
      )
      const root = document.documentElement
      const inset = (12 + mascot / 2) * dpi
      root.style.setProperty("--seat-x", `${(width - inset) / dpi}px`)
      root.style.setProperty("--seat-y", `${(height - 12 * dpi) / dpi}px`)
      root.removeAttribute("data-bubble-below")
      await win.setSize(new PhysicalSize(width, height))
      await win.setPosition(new PhysicalPosition(wx, wy))
      window.dispatchEvent(new Event("pet-window-placed"))
    })
    .catch((error) => console.warn("重置桌宠位置失败", error))
  return resizeQueue.then(() => "right" as DockSide)
}

// Pointer capture supplies a real end-of-drag event. Windows' startDragging()
// returns after posting WM_NCLBUTTONDOWN, before the native move loop ends.
let activeCanvasDrag: symbol | null = null
export function beginCanvasDrag(grabX: number, grabY: number) {
  const id = Symbol()
  activeCanvasDrag = id
  const win = getCurrentWindow()
  let pending = false
  let writing: Promise<void> | null = null
  let rafId = 0
  let lastX = NaN
  let lastY = NaN
  async function flush() {
    while (pending) {
      pending = false
      const [cursor, scale] = await Promise.all([
        cursorPosition(),
        win.scaleFactor(),
      ])
      const x = Math.round(cursor.x - grabX * scale)
      const y = Math.round(cursor.y - grabY * scale)
      if (
        Number.isNaN(lastX) ||
        Math.abs(x - lastX) >= 1 ||
        Math.abs(y - lastY) >= 1
      ) {
        await win.setPosition(new PhysicalPosition(x, y))
        lastX = x
        lastY = y
      }
    }
  }
  return {
    move() {
      pending = true
      if (rafId || writing) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        if (!pending) return
        writing ??= flush()
          .catch((error) => console.warn("无法移动桌宠", error))
          .finally(() => {
            writing = null
          })
      })
    },
    async finish() {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      if (pending && !writing) {
        writing = flush()
          .catch((error) => console.warn("无法移动桌宠", error))
          .finally(() => {
            writing = null
          })
      }
      await writing
      if (activeCanvasDrag === id) activeCanvasDrag = null
    },
  }
}

// Resizes must use the position left by the previous resize.
let resizeQueue = Promise.resolve()
let anchorY = 0
export function resizeOverlayWindow(
  width: number,
  height: number,
  dockSide: DockSide
) {
  resizeQueue = resizeQueue.then(() =>
    applyOverlaySize(width, height, dockSide)
  )
  return resizeQueue
}

async function applyOverlaySize(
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
    const preferredX = oldX + (dockSide === "right" ? oldW - width : 0)
    const preferredY = pos.y / scale + size.height / scale - height + anchorY
    let nextX = preferredX
    let nextY = preferredY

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

    anchorY = Math.round(preferredY - nextY)
    document.documentElement.style.setProperty("--chair-y", `${anchorY}px`)
    await win.setSize(new LogicalSize(Math.round(width), Math.round(height)))
    await win.setPosition(
      new LogicalPosition(Math.round(nextX), Math.round(nextY))
    )
    window.dispatchEvent(new Event("pet-window-placed"))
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
