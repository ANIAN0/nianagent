import {
  callPlugin,
  subscribePluginEvent,
} from "@/features/plugins/plugin-service"

function sampleFrameRate() {
  if (document.hidden) return Promise.resolve(-1)
  return new Promise<number>((resolve) => {
    let frame = 0
    let first = 0
    let count = 0
    const timeout = window.setTimeout(() => {
      cancelAnimationFrame(frame)
      resolve(-1)
    }, 750)
    const tick = (now: number) => {
      if (!count) first = now
      if (now - first >= 250) {
        clearTimeout(timeout)
        resolve(Math.round((count * 1000) / (now - first)))
      } else {
        count++
        frame = requestAnimationFrame(tick)
      }
    }
    frame = requestAnimationFrame(tick)
  })
}

export function observeMonitorRequests() {
  return subscribePluginEvent("resource-monitor", "sample", async (payload) => {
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
    const fps = await sampleFrameRate()
    await callPlugin(
      "resource-monitor",
      "frontend",
      {
        fps,
        heap: perf.memory?.usedJSHeapSize ?? -1,
        resources: perf.getEntriesByType("resource").length,
      },
      undefined,
      undefined,
      payload.generation
    ).catch(() => {})
  })
}
