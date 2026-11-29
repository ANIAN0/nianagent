import {
  AppWindow,
  BellOff,
  Check,
  MonitorOff,
  PanelRightClose,
  Power,
  Sparkles,
  VolumeX,
} from "lucide-react"
import { useEffect, useRef } from "react"
import {
  PET_MOODS,
  PET_MOOD_LIST,
  type PetMood,
  type PetPreferences,
  type PetSize,
} from "./pet-state"

interface PetContextMenuProps {
  x: number
  y: number
  prefs: PetPreferences
  onClose: () => void
  onSizeChange: (size: PetSize) => void
  onToggleEdgePeek: () => void
  onToggleMuteBubbles: () => void
  onToggleMuteSounds: () => void
  onToggleAvoidFullscreen: () => void
  onPreviewMood: (mood: PetMood) => void
  onShowMain: () => void
  onCloseOverlay: () => void
}

const SIZE_LABELS: { id: PetSize; label: string }[] = [
  { id: "sm", label: "小" },
  { id: "md", label: "中" },
  { id: "lg", label: "大" },
]

export function PetContextMenu({
  x,
  y,
  prefs,
  onClose,
  onSizeChange,
  onToggleEdgePeek,
  onToggleMuteBubbles,
  onToggleMuteSounds,
  onToggleAvoidFullscreen,
  onPreviewMood,
  onShowMain,
  onCloseOverlay,
}: PetContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose()
      }
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("pointerdown", handlePointerDown)
    window.addEventListener("keydown", handleKey)
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown)
      window.removeEventListener("keydown", handleKey)
    }
  }, [onClose])

  const left = Math.max(8, Math.min(x, window.innerWidth - 188))
  const top = Math.max(8, Math.min(y, window.innerHeight - 336))

  return (
    <div
      ref={menuRef}
      className="pet-context-menu"
      style={{ left, top }}
      role="menu"
    >
      {/* 尺寸切换 */}
      <div className="flex items-center justify-between px-2 py-1.5 text-xs">
        <span style={{ color: "var(--pet-muted)" }}>桌宠尺寸</span>
        <div className="flex items-center gap-1">
          {SIZE_LABELS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSizeChange(item.id)
                onClose()
              }}
              className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor:
                  prefs.size === item.id
                    ? "var(--pet-primary)"
                    : "var(--pet-surface-subtle)",
                color: prefs.size === item.id ? "#ffffff" : "var(--pet-muted)",
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* 表情快捷切换 */}
      <div
        className="my-1 px-2 py-1"
        style={{
          borderTop: "1px solid var(--pet-border)",
          borderBottom: "1px solid var(--pet-border)",
        }}
      >
        <div
          className="mb-1 flex items-center gap-1 text-[10.5px]"
          style={{ color: "var(--pet-muted)" }}
        >
          <Sparkles className="h-3 w-3" />
          <span>志摩凛表情</span>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {PET_MOOD_LIST.map((mood) => (
            <button
              key={mood}
              type="button"
              onClick={() => {
                onPreviewMood(mood)
                onClose()
              }}
              className="cursor-pointer rounded px-1 py-1 text-[10.5px] transition-colors hover:opacity-80"
              style={{
                backgroundColor: "var(--pet-surface-subtle)",
                color: "var(--pet-foreground)",
              }}
            >
              {PET_MOODS[mood].label}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={prefs.edgePeek}
        onClick={() => {
          onToggleEdgePeek()
          onClose()
        }}
        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors hover:opacity-80"
      >
        <span className="flex items-center gap-1.5">
          <PanelRightClose className="h-3.5 w-3.5" />
          <span>贴边探头</span>
        </span>
        {prefs.edgePeek && <Check className="h-3.5 w-3.5 text-[#3aa675]" />}
      </button>

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={prefs.avoidFullscreen}
        onClick={() => {
          onToggleAvoidFullscreen()
          onClose()
        }}
        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors hover:opacity-80"
      >
        <span className="flex items-center gap-1.5">
          <MonitorOff className="h-3.5 w-3.5" />
          <span>全屏避让</span>
        </span>
        {prefs.avoidFullscreen && (
          <Check className="h-3.5 w-3.5 text-[#3aa675]" />
        )}
      </button>

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={prefs.muteBubbles}
        onClick={() => {
          onToggleMuteBubbles()
          onClose()
        }}
        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors hover:opacity-80"
      >
        <span className="flex items-center gap-1.5">
          <BellOff className="h-3.5 w-3.5" />
          <span>静默气泡</span>
        </span>
        {prefs.muteBubbles && <Check className="h-3.5 w-3.5 text-[#3aa675]" />}
      </button>

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={prefs.muteSounds}
        onClick={() => {
          onToggleMuteSounds()
          onClose()
        }}
        className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors hover:opacity-80"
      >
        <span className="flex items-center gap-1.5">
          <VolumeX className="h-3.5 w-3.5" />
          <span>静音音效</span>
        </span>
        {prefs.muteSounds && <Check className="h-3.5 w-3.5 text-[#3aa675]" />}
      </button>

      <div
        className="my-1"
        style={{ borderTop: "1px solid var(--pet-border)" }}
      />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onShowMain()
          onClose()
        }}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition-colors hover:opacity-80"
      >
        <AppWindow className="h-3.5 w-3.5" />
        <span>打开 Moon 主窗口</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onCloseOverlay()
          onClose()
        }}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-rose-500 transition-colors hover:opacity-80"
      >
        <Power className="h-3.5 w-3.5" />
        <span>停用桌面浮窗插件</span>
      </button>
    </div>
  )
}
