import { isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./features/pet-overlay/pet-overlay.css"
import { PetBubbleWindow } from "./features/pet-overlay/pet-bubble-window"
import { PetPanelWindow } from "./features/pet-overlay/pet-panel-window"

const container = document.getElementById("overlay-root")
if (container && isTauri()) {
  const label = getCurrentWindow().label
  if (label === "pet-overlay-panel") {
    createRoot(container).render(
      <StrictMode>
        <PetPanelWindow />
      </StrictMode>
    )
  } else if (label === "pet-overlay-bubble") {
    createRoot(container).render(
      <StrictMode>
        <PetBubbleWindow />
      </StrictMode>
    )
  }
}
