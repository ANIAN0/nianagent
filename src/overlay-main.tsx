import { isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./features/pet-overlay/pet-overlay.css"
import { PetPanelWindow } from "./features/pet-overlay/pet-panel-window"

const container = document.getElementById("overlay-root")
if (
  container &&
  isTauri() &&
  getCurrentWindow().label === "pet-overlay-panel"
) {
  createRoot(container).render(
    <StrictMode>
      <PetPanelWindow />
    </StrictMode>
  )
}
