import {
  AppWindow,
  ArrowLeft,
  ChevronRight,
  Coffee,
  MessageSquare,
  Moon,
  Power,
  RotateCcw,
  Settings2,
  Star,
  X,
} from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  PET_MOODS,
  PET_MOOD_LIST,
  type DockMode,
  type PetMood,
  type PetPreferences,
  type PetSize,
  type PowerSaveMode,
} from "./pet-state"

interface PetContextMenuProps {
  x: number
  y: number
  quiet: boolean
  taskActive: boolean
  onQuiet: () => void
  onSessions: () => void
  prefs: PetPreferences
  onClose: () => void
  onSizeChange: (size: PetSize) => void
  onDockModeChange: (mode: DockMode) => void
  onPowerSaveChange: (mode: PowerSaveMode) => void
  onOpacityChange: (opacity: number) => void
  onToggleRoam: () => void
  onTogglePinMood: (mood: PetMood) => void
  onResetPosition: () => void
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

const DOCK_MODE_LABELS: { id: DockMode; label: string }[] = [
  { id: "edge", label: "贴边" },
  { id: "free", label: "自由" },
]

const POWER_SAVE_LABELS: { id: PowerSaveMode; label: string }[] = [
  { id: "auto", label: "自动" },
  { id: "on", label: "开" },
  { id: "off", label: "关" },
]

const OPACITY_LABELS: { value: number; label: string }[] = [
  { value: 1, label: "100%" },
  { value: 0.85, label: "85%" },
  { value: 0.7, label: "70%" },
]

const ACTION_LABELS: Partial<Record<PetMood, string>> = {
  idle: "喝茶",
  working: "看地图",
  petted: "摸头",
  sleep: "打盹",
  poked: "戳一戳",
}

export function PetContextMenu({
  x,
  y,
  quiet,
  taskActive,
  onQuiet,
  onSessions,
  prefs,
  onClose,
  onSizeChange,
  onDockModeChange,
  onPowerSaveChange,
  onOpacityChange,
  onToggleRoam,
  onTogglePinMood,
  onResetPosition,
  onToggleEdgePeek,
  onToggleMuteBubbles,
  onToggleMuteSounds,
  onToggleAvoidFullscreen,
  onPreviewMood,
  onShowMain,
  onCloseOverlay,
}: PetContextMenuProps) {
  const [page, setPage] = useState<"menu" | "settings" | "actions">("menu")
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose()
      }
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        if (page === "menu") onClose()
        else setPage("menu")
      }
    }
    window.addEventListener("pointerdown", handlePointerDown)
    window.addEventListener("keydown", handleKey)
    window.addEventListener("blur", onClose)
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown)
      window.removeEventListener("keydown", handleKey)
      window.removeEventListener("blur", onClose)
    }
  }, [onClose, page])

  const [position, setPosition] = useState({ left: 8, top: 8 })
  useLayoutEffect(() => {
    const place = () => {
      const bounds = menuRef.current?.getBoundingClientRect()
      if (!bounds) return
      const left = Math.max(
        8,
        Math.min(x - window.screenX, innerWidth - bounds.width - 8)
      )
      const top = Math.max(
        8,
        Math.min(y - window.screenY, innerHeight - bounds.height - 8)
      )
      setPosition((old) =>
        old.left === left && old.top === top ? old : { left, top }
      )
    }
    place()
    const observer = new ResizeObserver(place)
    if (menuRef.current) observer.observe(menuRef.current)
    window.addEventListener("pet-window-placed", place)
    window.addEventListener("resize", place)
    return () => {
      observer.disconnect()
      window.removeEventListener("pet-window-placed", place)
      window.removeEventListener("resize", place)
    }
  }, [x, y, page])
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const focusFirst = () =>
      menu
        .querySelector<HTMLButtonElement>("button")
        ?.focus({ preventScroll: true })
    if (menu.closest("[data-canvas]")) {
      menu.removeAttribute("data-region-ready")
      menu.addEventListener("pet-region-ready", focusFirst, { once: true })
      return () => menu.removeEventListener("pet-region-ready", focusFirst)
    }
    focusFirst()
  }, [page, x, y])

  const settings = [
    ...(prefs.dockMode === "edge"
      ? [
          {
            label: "贴边探头",
            checked: prefs.edgePeek,
            toggle: onToggleEdgePeek,
          },
        ]
      : [
          {
            label: "空闲漫游",
            checked: prefs.roamEnabled,
            toggle: onToggleRoam,
          },
        ]),
    {
      label: "全屏时隐藏",
      checked: prefs.avoidFullscreen,
      toggle: onToggleAvoidFullscreen,
    },
    {
      label: "日常气泡",
      checked: !prefs.muteBubbles,
      toggle: onToggleMuteBubbles,
    },
    {
      label: "互动音效",
      checked: !prefs.muteSounds,
      toggle: onToggleMuteSounds,
    },
  ]
  const sortedMoods = [...PET_MOOD_LIST].sort((a, b) => {
    const aPin = prefs.pinnedMoods.includes(a) ? 0 : 1
    const bPin = prefs.pinnedMoods.includes(b) ? 0 : 1
    return aPin - bPin
  })
  const run = (action: () => void) => {
    onClose()
    action()
  }
  return (
    <div
      ref={menuRef}
      className="pet-context-menu"
      style={position}
      role={page === "menu" ? "menu" : "dialog"}
      aria-label={
        page === "menu"
          ? "桌宠菜单"
          : page === "settings"
            ? "桌宠设置"
            : "播放动作"
      }
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (
          page !== "menu" ||
          !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
        )
          return
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("button")
        )
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement
        )
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : (index +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  buttons.length) %
                buttons.length
        event.preventDefault()
        buttons[next]?.focus()
      }}
    >
      {page === "menu" ? (
        <>
          <button
            role="menuitem"
            className="pet-menu-action"
            onClick={() => run(onSessions)}
          >
            <MessageSquare />
            最近会话
          </button>
          <button
            role="menuitem"
            className="pet-menu-action"
            onClick={() => run(onShowMain)}
          >
            <AppWindow />
            打开 Moon 主窗口
          </button>
          {taskActive && (
            <button
              role="menuitem"
              className="pet-menu-action"
              onClick={() => run(onQuiet)}
            >
              <Moon />
              {quiet ? "恢复日常提醒" : "安静到任务结束"}
            </button>
          )}
          <div className="pet-menu-divider" role="separator" />
          <button
            role="menuitem"
            className="pet-menu-action"
            onClick={() => setPage("actions")}
          >
            <Coffee />
            播放动作
            <ChevronRight className="pet-menu-next" />
          </button>
          <button
            role="menuitem"
            className="pet-menu-action"
            onClick={() => setPage("settings")}
          >
            <Settings2 />
            桌宠设置
            <ChevronRight className="pet-menu-next" />
          </button>
        </>
      ) : (
        <>
          <header className="pet-menu-head">
            <button aria-label="返回桌宠菜单" onClick={() => setPage("menu")}>
              <ArrowLeft />
            </button>
            <strong>{page === "settings" ? "桌宠设置" : "播放动作"}</strong>
            <button aria-label="关闭" onClick={onClose}>
              <X />
            </button>
          </header>
          {page === "actions" ? (
            <div className="pet-action-grid">
              {sortedMoods.map((mood) => {
                const pinned = prefs.pinnedMoods.includes(mood)
                const label = ACTION_LABELS[mood] ?? PET_MOODS[mood].label
                return (
                  <div key={mood} className="pet-action-cell">
                    <button onClick={() => run(() => onPreviewMood(mood))}>
                      {label}
                    </button>
                    <button
                      type="button"
                      className="pet-action-pin"
                      data-pinned={pinned ? "true" : undefined}
                      aria-label={pinned ? `取消收藏${label}` : `收藏${label}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        onTogglePinMood(mood)
                      }}
                    >
                      <Star
                        className="h-2.5 w-2.5"
                        fill={pinned ? "currentColor" : "none"}
                      />
                    </button>
                  </div>
                )
              })}
            </div>
          ) : (
            <>
              <div className="pet-setting-row">
                <span>桌宠大小</span>
                <div
                  className="pet-size-options"
                  role="group"
                  aria-label="桌宠大小"
                >
                  {SIZE_LABELS.map((item) => (
                    <button
                      key={item.id}
                      aria-pressed={prefs.size === item.id}
                      onClick={() => onSizeChange(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pet-setting-row">
                <span>停靠模式</span>
                <div
                  className="pet-size-options"
                  role="group"
                  aria-label="停靠模式"
                >
                  {DOCK_MODE_LABELS.map((item) => (
                    <button
                      key={item.id}
                      aria-pressed={prefs.dockMode === item.id}
                      onClick={() => onDockModeChange(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pet-setting-row">
                <span>透明度</span>
                <div
                  className="pet-size-options"
                  role="group"
                  aria-label="透明度"
                >
                  {OPACITY_LABELS.map((item) => (
                    <button
                      key={item.value}
                      aria-pressed={Math.abs(prefs.opacity - item.value) < 0.02}
                      onClick={() => onOpacityChange(item.value)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pet-setting-row">
                <span>省电模式</span>
                <div
                  className="pet-size-options"
                  role="group"
                  aria-label="省电模式"
                >
                  {POWER_SAVE_LABELS.map((item) => (
                    <button
                      key={item.id}
                      aria-pressed={prefs.powerSave === item.id}
                      onClick={() => onPowerSaveChange(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pet-menu-divider" />
              {settings.map((item) => (
                <button
                  key={item.label}
                  role="switch"
                  aria-checked={item.checked}
                  className="pet-setting-row"
                  onClick={item.toggle}
                >
                  {item.label}
                  <span className="pet-switch-track" aria-hidden="true" />
                </button>
              ))}
              <div className="pet-menu-divider" />
              <button
                className="pet-menu-action"
                onClick={() => run(onResetPosition)}
              >
                <RotateCcw />
                重置位置到右下角
              </button>
              <button
                className="pet-menu-action pet-disable"
                onClick={() => run(onCloseOverlay)}
              >
                <Power />
                停用桌面浮窗插件
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}
