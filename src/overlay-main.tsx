import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./features/pet-overlay/pet-overlay.css"
import { PetOverlayApp } from "./features/pet-overlay/pet-overlay-app"

const container = document.getElementById("overlay-root")
if (container) {
  createRoot(container).render(
    <StrictMode>
      <PetOverlayApp />
    </StrictMode>
  )
}
