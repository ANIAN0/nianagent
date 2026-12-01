import { useEffect } from "react"
import { invoke } from "@tauri-apps/api/core"
import type { PetOverlayRegionInput } from "@/contracts/desktop.generated"

import { usesPetCanvas } from "./pet-overlay-bridge"

const selectors =
  ".pet-mascot, .pet-comic-bubble, .pet-hover-dot, .pet-panel, .pet-context-menu"

// Coalesce layout changes and send only a changed region to the native window.
export function usePetRegion() {
  useEffect(() => {
    if (!usesPetCanvas) return
    let frame = 0
    let disposed = false
    let previous = ""
    let busy = false
    let retry = 0
    const schedule = () => {
      if (!disposed && !frame) frame = requestAnimationFrame(update)
    }
    const sizes = new ResizeObserver(schedule)
    const observed = new Set<Element>()
    function measure() {
      const elements = Array.from(document.querySelectorAll(selectors))
      for (const el of observed) {
        if (!el.isConnected) {
          sizes.unobserve(el)
          observed.delete(el)
        }
      }
      const rectangles: PetOverlayRegionInput["rectangles"] = []
      for (const el of elements) {
        if (!observed.has(el)) {
          observed.add(el)
          sizes.observe(el)
        }
        const box = el.getBoundingClientRect()
        const pad = el.matches(".pet-panel, .pet-context-menu") ? 6 : 2
        const scale = window.devicePixelRatio
        const left = Math.max(0, Math.floor((box.left - pad) * scale))
        const top = Math.max(0, Math.floor((box.top - pad) * scale))
        const right = Math.ceil(Math.min(innerWidth, box.right + pad) * scale)
        const bottom = Math.ceil(
          Math.min(innerHeight, box.bottom + pad) * scale
        )
        if (right > left && bottom > top)
          rectangles.push({ left, top, right, bottom })
      }
      return { elements, rectangles, key: JSON.stringify(rectangles) }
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
    async function update() {
      frame = 0
      if (busy || retry || disposed) return
      const { elements, rectangles, key } = measure()
      if (!rectangles.length) return
      if (key === previous) {
        reveal(elements)
        return
      }
      busy = true
      try {
        await invoke("pet_overlay_set_region", { input: { rectangles } })
        previous = key
        // A close, resize, or second click may have superseded the pending layout.
        if (!disposed) {
          const latest = measure()
          if (latest.key === key) reveal(latest.elements)
        }
      } catch (error) {
        console.warn("浮窗区域更新失败", error)
        if (!disposed)
          retry = window.setTimeout(() => {
            retry = 0
            schedule()
          }, 1500)
        return
      } finally {
        busy = false
      }
      schedule()
    }
    const tree = new MutationObserver(schedule)
    tree.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
    })
    window.addEventListener("resize", schedule)
    document.addEventListener("transitionend", schedule)
    document.addEventListener("animationend", schedule)
    schedule()
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      window.clearTimeout(retry)
      sizes.disconnect()
      tree.disconnect()
      window.removeEventListener("resize", schedule)
      document.removeEventListener("transitionend", schedule)
      document.removeEventListener("animationend", schedule)
    }
  }, [])
}
