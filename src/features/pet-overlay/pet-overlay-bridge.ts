import { invoke } from "@tauri-apps/api/core"
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event"
import type {
  PetOverlayActionInput,
  PetOverlayPerfSnapshot,
} from "@/contracts/desktop.generated"
import type { CopyMode, SessionSource } from "./pet-state"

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
}

interface PluginStateMessage {
  type?: string
  pluginId?: string
  generation?: number
  event?: string
  payload?: unknown
}

export async function listenOverlayEvent(
  handler: (data: PluginStateMessage) => void
) {
  const provider = await invoke<{ id: string; generation: number }>(
    "pet_panel_library",
    {
      operation: "provider",
      input: {},
    }
  )
  return listen<PluginStateMessage>("moon://plugins-state", ({ payload }) => {
    if (
      payload?.type === "plugin-event" &&
      payload.pluginId === provider.id &&
      payload.generation === provider.generation
    )
      handler(payload)
  })
}

function validSessions(value: Record<string, unknown>) {
  if (
    typeof value.source !== "string" ||
    !["moon", "codex", "antigravity", "all"].includes(value.source)
  )
    return false
  if (value.available === false) return typeof value.reason === "string"
  return (
    value.available === true &&
    (value.copyMode === "id" || value.copyMode === "prompt") &&
    Array.isArray(value.items) &&
    value.items.length <= 8 &&
    value.items.every(
      (item) =>
        item &&
        [
          "sessionId",
          "shortId",
          "source",
          "title",
          "project",
          "updatedAt",
        ].every((key) => typeof item[key] === "string")
    )
  )
}

export async function fetchOverlayPerf(): Promise<PetOverlayPerfSnapshot> {
  return await invoke<PetOverlayPerfSnapshot>("pet_overlay_get_perf")
}

export async function dispatchOverlayAction(
  input: PetOverlayActionInput
): Promise<void> {
  await invoke("pet_overlay_action", { input })
}

export async function showMainWindow(): Promise<void> {
  await invoke("pet_overlay_show_main")
}

export async function openPendingApprovals() {
  await showMainWindow()
  await emitTo("main", "moon://open-pending-approvals")
}

export function subscribeOverlayEvents(handlers: {
  onActionError: (reason: string) => void
  onReady?: () => void
  onError: (reason: string) => void
  onSessions?: (payload: OverlaySessionsPayload) => void
  onCopyMode?: (payload: { copyMode?: CopyMode; error?: string }) => void
  onFrontendPerf?: (payload: FrontendPerfPayload) => void
  onAgentState?: (payload: AgentStatePayload) => void
}): () => void {
  let unlisten: UnlistenFn | null = null
  let disposed = false

  void listenOverlayEvent((data) => {
    if (!data.payload || typeof data.payload !== "object") return
    const value = data.payload as Record<string, unknown>
    if (data.event === "recent-sessions" && validSessions(value)) {
      handlers.onSessions?.(data.payload as OverlaySessionsPayload)
    } else if (
      data.event === "copy-mode" &&
      (value.copyMode === "id" ||
        value.copyMode === "prompt" ||
        typeof value.error === "string")
    ) {
      handlers.onCopyMode?.(
        data.payload as { copyMode?: CopyMode; error?: string }
      )
    } else if (
      data.event === "action-error" &&
      typeof value.error === "string"
    ) {
      handlers.onActionError((data.payload as { error: string }).error)
    } else if (
      data.event === "frontend-perf" &&
      ["fps", "heap", "resources"].every((key) => Number.isFinite(value[key]))
    ) {
      handlers.onFrontendPerf?.(data.payload as FrontendPerfPayload)
    } else if (
      data.event === "agent-state" &&
      typeof value.phase === "string" &&
      ["activeRuns", "runningTools", "pendingApprovals"].every((key) =>
        Number.isFinite(value[key])
      )
    ) {
      handlers.onAgentState?.(data.payload as AgentStatePayload)
    }
  })
    .then((fn) => {
      if (disposed) fn()
      else {
        unlisten = fn
        handlers.onReady?.()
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
