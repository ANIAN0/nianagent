import { useEffect, useLayoutEffect, useRef } from "react"
import { invoke } from "@tauri-apps/api/core"
import type { PetOverlayRegionInput } from "@/contracts/desktop.generated"

import { notifyOverlayReady, usesPetCanvas } from "./pet-overlay-bridge"

const selectors =
  ".pet-mascot, .pet-comic-bubble, .pet-hover-dot, .pet-panel, .pet-context-menu"
const REGION_THROTTLE_MS = 80

// 合并布局变更并以 80ms 节流 + 尾随补刷同步原生窗口 Region；展开态直接置空为整窗。
export function usePetRegion(fullRegion = false) {
  const fullRef = useRef(fullRegion)
  useLayoutEffect(() => {
    fullRef.current = fullRegion
    window.dispatchEvent(new Event("pet-region-sync"))
  }, [fullRegion])

  useEffect(() => {
    if (!usesPetCanvas) return
    let frame = 0
    let disposed = false
    let previous = ""
    let busy = false
    let retry = 0
    let trailing = 0
    let lastSentAt = -Infinity
    let placed = false
    let notified = false
    const moving = new Set<HTMLElement>()
    const onPlaced = () => {
      placed = true
      schedule()
    }
    const onTransition = (event: TransitionEvent) => {
      const el = event.target
      if (
        !(el instanceof HTMLElement) ||
        event.propertyName !== "transform" ||
        !el.matches(".pet-anchor, .pet-mascot")
      )
        return
      if (event.type === "transitionrun") moving.add(el)
      else moving.delete(el)
      // Cover the travel immediately; tighten once the transition settles.
      lastSentAt = -Infinity
      schedule()
    }

    const schedule = () => {
      if (disposed) return
      if (!frame) frame = requestAnimationFrame(run)
    }

    const sizes = new ResizeObserver(schedule)
    const observed = new Set<Element>()

    function measure() {
      if (fullRef.current) {
        return {
          elements: Array.from(
            document.querySelectorAll(".pet-panel, .pet-context-menu")
          ),
          rectangles: [],
          key: "full",
        }
      }
      for (const el of moving) {
        if (!el.isConnected) moving.delete(el)
      }
      const elements = Array.from(document.querySelectorAll(selectors))
      for (const el of observed) {
        if (!el.isConnected) {
          sizes.unobserve(el)
          observed.delete(el)
        }
      }
      const rectangles: PetOverlayRegionInput["rectangles"] = []
      const scale = window.devicePixelRatio || 1
      for (const el of elements) {
        if (!observed.has(el)) {
          observed.add(el)
          sizes.observe(el)
        }
        const box = el.getBoundingClientRect()
        const pad = el.matches(".pet-panel, .pet-context-menu") ? 6 : 3
        // A peek or roam travels less than the moving element's layout width.
        let horizontalPad = pad
        for (const target of moving) {
          if (target.contains(el)) horizontalPad += target.offsetWidth
        }
        const left = Math.max(0, Math.floor((box.left - horizontalPad) * scale))
        const top = Math.max(0, Math.floor((box.top - pad) * scale))
        const right = Math.ceil(
          Math.min(innerWidth, box.right + horizontalPad) * scale
        )
        const bottom = Math.ceil(
          Math.min(innerHeight, box.bottom + pad) * scale
        )
        if (right > left && bottom > top)
          rectangles.push({ left, top, right, bottom })
      }
      return {
        elements,
        rectangles,
        key: JSON.stringify(rectangles),
      }
    }

    function reveal(elements: Element[]) {
      for (const el of elements) {
        if (
          el.matches(".pet-panel, .pet-context-menu") &&
          !el.hasAttribute("data-region-ready")
        ) {
          el.setAttribute("data-region-ready", "")
          el.dispatchEvent(new Event("pet-region-ready"))
        }
      }
    }

    async function run() {
      frame = 0
      if (busy || retry || disposed) return

      const now = performance.now()
      const elapsed = now - lastSentAt
      if (!fullRef.current && elapsed < REGION_THROTTLE_MS) {
        if (!trailing) {
          trailing = window.setTimeout(() => {
            trailing = 0
            schedule()
          }, REGION_THROTTLE_MS - elapsed)
        }
        return
      }

      const { elements, rectangles, key } = measure()
      if (!fullRef.current && !rectangles.length) return
      if (key === previous) {
        reveal(elements)
        if (placed && !notified) {
          notified = true
          void notifyOverlayReady().catch((error) =>
            console.warn("浮窗就绪通知失败", error)
          )
        }
        return
      }

      busy = true
      try {
        const input: PetOverlayRegionInput = fullRef.current
          ? { rectangles: [], full: true }
          : { rectangles, full: false }
        await invoke("pet_overlay_set_region", { input })
        previous = key
        lastSentAt = performance.now()
      } catch (error) {
        console.warn("浮窗区域更新失败", error)
        if (!disposed) {
          retry = window.setTimeout(() => {
            retry = 0
            schedule()
          }, 1500)
        }
        return
      } finally {
        busy = false
      }
      schedule()
    }

    const rootTarget =
      document.getElementById("overlay-root") ?? document.documentElement
    const tree = new MutationObserver(schedule)
    tree.observe(rootTarget, {
      subtree: true,
      childList: true,
    })
    window.addEventListener("resize", schedule)
    document.addEventListener("transitionrun", onTransition)
    document.addEventListener("transitionend", onTransition)
    document.addEventListener("transitioncancel", onTransition)
    window.addEventListener("pet-window-placed", onPlaced)
    window.addEventListener("pet-region-sync", schedule)
    schedule()

    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      window.clearTimeout(retry)
      window.clearTimeout(trailing)
      sizes.disconnect()
      tree.disconnect()
      window.removeEventListener("resize", schedule)
      document.removeEventListener("transitionrun", onTransition)
      document.removeEventListener("transitionend", onTransition)
      document.removeEventListener("transitioncancel", onTransition)
      window.removeEventListener("pet-window-placed", onPlaced)
      window.removeEventListener("pet-region-sync", schedule)
    }
  }, [])
}
