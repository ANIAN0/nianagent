import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./features/pet-overlay/pet-overlay.css"
import { PetOverlayApp } from "./features/pet-overlay/pet-overlay-app"

// 禁用 WebView2 页面缩放：缩放会导致原生 Region 与命中区坐标错位。
for (const ev of ["wheel", "mousewheel"] as const) {
  window.addEventListener(
    ev,
    (e) => {
      if ((e as WheelEvent).ctrlKey) e.preventDefault()
    },
    { passive: false, capture: true }
  )
}
window.addEventListener(
  "keydown",
  (e) => {
    if (!e.ctrlKey) return
    if (
      ["+", "-", "=", "0", "_"].includes(e.key) ||
      /^Numpad(Add|Subtract|0)$/.test(e.code)
    ) {
      e.preventDefault()
    }
  },
  true
)
for (const ev of ["gesturestart", "gesturechange", "gestureend"] as const) {
  window.addEventListener(ev, (e) => e.preventDefault(), { passive: false })
}

const container = document.getElementById("overlay-root")
if (container) {
  createRoot(container).render(
    <StrictMode>
      <PetOverlayApp />
    </StrictMode>
  )
}
