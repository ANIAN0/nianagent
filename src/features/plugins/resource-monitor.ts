import {
  callPlugin,
  subscribePluginEvent,
} from "@/features/plugins/plugin-service"
import {
  findPluginByCapability,
  subscribePluginByCapability,
} from "./plugin-store"

const PET_OVERLAY_CAPABILITY = "desktop.petOverlay"

function sampleFrameRate(signal: AbortSignal) {
  if (document.hidden || signal.aborted) return Promise.resolve(-1)
  return new Promise<number>((resolve) => {
    let frame = 0
    let first = 0
    let count = 0
    const finish = (fps: number) => {
      cancelAnimationFrame(frame)
      clearTimeout(timeout)
      signal.removeEventListener("abort", abort)
      resolve(fps)
    }
    const abort = () => finish(-1)
    const timeout = window.setTimeout(abort, 750)
    signal.addEventListener("abort", abort, { once: true })
    const tick = (now: number) => {
      if (!count) first = now
      if (now - first >= 250) {
        finish(Math.round((count * 1000) / (now - first)))
      } else {
        count++
        frame = requestAnimationFrame(tick)
      }
    }
    frame = requestAnimationFrame(tick)
  })
}

const LEGACY_PREFS_KEY = "moon.pet-overlay.prefs.v1"
let migration: Promise<void> | undefined

async function migrateLegacyPreferences() {
  const raw = window.localStorage.getItem(LEGACY_PREFS_KEY)
  if (raw === null) return
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== "object" || !("size" in parsed)) return
  const stored = Object.fromEntries(Object.entries(parsed))
  const prefs: Record<string, unknown> = {}
  for (const key of [
    "edgePeek",
    "muteBubbles",
    "muteSounds",
    "avoidFullscreen",
    "roamEnabled",
  ]) {
    if (typeof stored[key] === "boolean") prefs[key] = stored[key]
  }
  if (stored.size === "sm" || stored.size === "md" || stored.size === "lg")
    prefs.size = stored.size
  if (
    stored.powerSave === "auto" ||
    stored.powerSave === "on" ||
    stored.powerSave === "off"
  )
    prefs.powerSave = stored.powerSave
  if (
    typeof stored.opacity === "number" &&
    stored.opacity >= 0.55 &&
    stored.opacity <= 1
  ) {
    prefs.opacity = stored.opacity
  }
  const position: Record<string, unknown> = {}
  if (stored.dockSide === "left" || stored.dockSide === "right")
    position.dockSide = stored.dockSide
  if (stored.dockMode === "edge" || stored.dockMode === "free")
    position.dockMode = stored.dockMode

  const plugin = findPluginByCapability(PET_OVERLAY_CAPABILITY)
  if (plugin?.state !== "active") return
  await callPlugin(
    plugin.id,
    "prefsMigrate",
    { ...prefs, position },
    undefined,
    undefined,
    plugin.generation,
    plugin.webGeneration
  )
  if (window.localStorage.getItem(LEGACY_PREFS_KEY) === raw) {
    window.localStorage.removeItem(LEGACY_PREFS_KEY)
  }
}

export function observeMonitorRequests() {
  let sample: AbortController | undefined
  const cancelSample = () => {
    sample?.abort()
    sample = undefined
  }
  const migrateLegacy = () => {
    migration ??= migrateLegacyPreferences()
      .catch(() => {})
      .finally(() => {
        migration = undefined
      })
  }
  let activePluginId: string | undefined
  let stopPluginEvents: (() => void) | undefined

  const bindPluginEvents = (pluginId: string | undefined) => {
    if (pluginId === activePluginId) return
    stopPluginEvents?.()
    stopPluginEvents = undefined
    activePluginId = pluginId
    if (!pluginId) {
      cancelSample()
      return
    }
    const stopStatus = subscribePluginEvent(
      pluginId,
      "overlay-status",
      migrateLegacy
    )
    const stopSampling = subscribePluginEvent(
      pluginId,
      "sample",
      async (payload) => {
        if (
          !payload ||
          typeof payload !== "object" ||
          !("generation" in payload) ||
          typeof payload.generation !== "number"
        )
          return
        const perf = performance as Performance & {
          memory?: { usedJSHeapSize: number }
        }
        cancelSample()
        const controller = new AbortController()
        sample = controller
        const fps = await sampleFrameRate(controller.signal)
        if (controller.signal.aborted) return
        const plugin = findPluginByCapability(PET_OVERLAY_CAPABILITY)
        if (
          plugin?.id !== pluginId ||
          plugin.state !== "active" ||
          plugin.generation !== payload.generation ||
          controller.signal.aborted
        )
          return
        await callPlugin(
          plugin.id,
          "frontend",
          {
            fps,
            heap: perf.memory?.usedJSHeapSize ?? -1,
            resources: perf.getEntriesByType("resource").length,
          },
          undefined,
          controller.signal,
          plugin.generation,
          plugin.webGeneration
        ).catch(() => {})
      }
    )
    const stopCancel = subscribePluginEvent(
      pluginId,
      "sample-stop",
      cancelSample
    )
    stopPluginEvents = () => {
      stopStatus()
      stopSampling()
      stopCancel()
    }
  }

  const syncOverlayPlugin = () => {
    const plugin = findPluginByCapability(PET_OVERLAY_CAPABILITY)
    bindPluginEvents(plugin?.id)
    migrateLegacy()
  }

  const stopDescriptor = subscribePluginByCapability(
    PET_OVERLAY_CAPABILITY,
    syncOverlayPlugin
  )
  syncOverlayPlugin()
  return () => {
    stopDescriptor()
    stopPluginEvents?.()
    cancelSample()
  }
}
