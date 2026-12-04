import { MoreHorizontal } from "lucide-react"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { computeBubbleEdgeShift } from "./bubble-layout"
import { playPetSound } from "./pet-sound"
import {
  HEAD_PAT_MS,
  MAP_CYCLE_MS,
  PET_MOODS,
  PET_SIZE_PX,
  type DockSide,
  type PetMood,
  type PetSize,
} from "./pet-state"
import {
  isDesktopOverlay,
  snapWindowToEdge,
  placePetCanvas,
  beginCanvasDrag,
  usesPetCanvas,
  startNativeDragging,
} from "./pet-overlay-bridge"

interface PetAvatarProps {
  mood: PetMood
  size: PetSize
  dockSide: DockSide
  freeMove: boolean
  opacity: number
  roamX: number
  roamFacing: 1 | -1 | null
  peeking: boolean
  muteSounds: boolean
  bubbleText: string | null
  hasAlert: boolean
  onTogglePanel: () => void
  onPoke: () => void
  onRua: () => void
  onBubbleClick: () => void
  onContextMenu: (x: number, y: number) => void
  onDockChange: (side: DockSide) => void
  onHoverChange: (hovered: boolean) => void
  onDragStateChange: (dragging: boolean) => void
}

export function PetAvatar({
  mood,
  size,
  dockSide,
  freeMove,
  opacity,
  roamX,
  roamFacing,
  peeking,
  muteSounds,
  bubbleText,
  hasAlert,
  onTogglePanel,
  onPoke,
  onRua,
  onBubbleClick,
  onContextMenu,
  onDockChange,
  onHoverChange,
  onDragStateChange,
}: PetAvatarProps) {
  const [pressed, setPressed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [tilt, setTilt] = useState(0)
  const [lean, setLean] = useState<{ deg: number; x: number }>({ deg: 0, x: 0 })
  const bubbleRef = useRef<HTMLDivElement | null>(null)

  const dragOrigin = useRef<{ x: number; y: number } | null>(null)
  const grabPoint = useRef({ x: 0, y: 0 })
  const canvasDrag = useRef<ReturnType<typeof beginCanvasDrag> | null>(null)
  const didDrag = useRef(false)
  const clickTimer = useRef<number | null>(null)
  const clickCount = useRef(0)

  // 摸头（Rua 丸子头）手势追踪状态
  const ruaState = useRef<{
    lastX: number
    lastDir: number
    reversals: number
    travel: number
    startedAt: number
    cooldownUntil: number
  }>({
    lastX: 0,
    lastDir: 0,
    reversals: 0,
    travel: 0,
    startedAt: 0,
    cooldownUntil: 0,
  })

  useLayoutEffect(() => {
    const bubble = bubbleRef.current
    if (!bubble) return
    let shift = 0
    function align() {
      if (!bubble) return
      const rect = bubble.getBoundingClientRect()
      shift = Math.round(
        computeBubbleEdgeShift(
          { left: rect.left - shift, right: rect.right - shift },
          window.innerWidth
        )
      )
      bubble.style.setProperty("--bubble-shift-x", `${shift}px`)
      window.dispatchEvent(new Event("pet-region-sync"))
    }
    const anchor = bubble.parentElement
    const settled = (event: TransitionEvent) => {
      if (event.target === anchor && event.propertyName === "transform") align()
    }
    align()
    const sizes = new ResizeObserver(align)
    sizes.observe(bubble)
    anchor?.addEventListener("transitionend", settled)
    window.addEventListener("pet-window-placed", align)
    window.addEventListener("resize", align)
    return () => {
      sizes.disconnect()
      anchor?.removeEventListener("transitionend", settled)
      window.removeEventListener("pet-window-placed", align)
      window.removeEventListener("resize", align)
      bubble.style.removeProperty("--bubble-shift-x")
    }
  }, [bubbleText, dockSide])

  useLayoutEffect(() => {
    window.dispatchEvent(new Event("pet-region-sync"))
  }, [peeking, roamX])

  useEffect(
    () => () => {
      if (clickTimer.current !== null) window.clearTimeout(clickTimer.current)
      void canvasDrag.current?.finish()
    },
    []
  )

  const meta = PET_MOODS[mood]
  const px = PET_SIZE_PX[size]
  const flip = roamFacing ?? (dockSide === "left" ? -1 : 1)

  const mascotStyle = {
    width: `${px}px`,
    height: `${px}px`,
    opacity,
    "--pet-aura-color": meta.auraColor,
    "--pet-flip": String(flip),
    "--pet-pat-duration": `${HEAD_PAT_MS}ms`,
    "--pet-map-duration": `${MAP_CYCLE_MS}ms`,
    transform:
      !pressed && (tilt !== 0 || roamX !== 0)
        ? `translateX(${roamX.toFixed(1)}px) rotate(${tilt}deg)`
        : undefined,
  } as CSSProperties

  const leanStyle: CSSProperties = {
    transform:
      !pressed && (lean.deg !== 0 || lean.x !== 0)
        ? `translateX(${lean.x.toFixed(1)}px) rotate(${lean.deg.toFixed(2)}deg)`
        : undefined,
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if (usesPetCanvas) event.currentTarget.setPointerCapture(event.pointerId)
    grabPoint.current = { x: event.clientX, y: event.clientY }
    setPressed(true)
    playPetSound("press", muteSounds)
    didDrag.current = false
    dragOrigin.current = { x: event.screenX, y: event.screenY }
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (canvasDrag.current) {
      canvasDrag.current.move()
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const relX =
      (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)
    const relY = (event.clientY - rect.top) / rect.height

    // 1. 鼠标靠近平滑微倾身（底边为轴）
    if (!pressed && !didDrag.current) {
      const clampedX = Math.max(-1, Math.min(1, relX))
      setLean({
        deg: clampedX * 4.5,
        x: clampedX * 3,
      })

      // 2. 摸头（Rua 丸子头）检测：光标在头部中央区域内连续左右轻扫
      const now = performance.now()
      const st = ruaState.current
      if (
        Math.abs(relX) <= 0.5 &&
        relY >= 0 &&
        relY <= 0.4 &&
        now >= st.cooldownUntil
      ) {
        if (st.startedAt === 0 || now - st.startedAt > 1100) {
          st.startedAt = now
          st.lastX = event.clientX
          st.lastDir = 0
          st.reversals = 0
          st.travel = 0
        } else {
          const dx = event.clientX - st.lastX
          if (Math.abs(dx) >= 4) {
            const dir = dx > 0 ? 1 : -1
            if (st.lastDir !== 0 && dir !== st.lastDir) {
              st.reversals += 1
            }
            st.lastDir = dir
            st.lastX = event.clientX
            st.travel += Math.abs(dx)
            if (st.reversals >= 2 && st.travel >= 28) {
              st.cooldownUntil = now + 2600
              st.startedAt = 0
              st.reversals = 0
              st.travel = 0
              onRua()
            }
          }
        }
      }
    }

    // 3. 拖拽判定
    const origin = dragOrigin.current
    if (!origin || didDrag.current) return
    const dx = event.screenX - origin.x
    const dy = event.screenY - origin.y
    if (Math.hypot(dx, dy) < 4) return

    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current)
    clickCount.current = 0
    didDrag.current = true
    setDragging(true)
    onDragStateChange(true)
    setPressed(false)
    setTilt(Math.max(-8, Math.min(8, dx * 0.4)))

    if (usesPetCanvas) {
      canvasDrag.current = beginCanvasDrag(
        grabPoint.current.x,
        grabPoint.current.y
      )
      canvasDrag.current.move()
    } else if (isDesktopOverlay()) {
      void startNativeDragging().finally(() => {
        dragOrigin.current = null
        setDragging(false)
        onDragStateChange(false)
        setTilt(0)
        if (!freeMove) {
          void snapWindowToEdge().then((side) => {
            if (side) onDockChange(side)
          })
        }
      })
    }
  }

  const finishCanvasDrag = () => {
    const drag = canvasDrag.current
    canvasDrag.current = null
    setDragging(false)
    onDragStateChange(false)
    if (drag)
      void drag
        .finish()
        .then(() => placePetCanvas(px, dockSide, !freeMove, freeMove))
        .then(onDockChange)
  }

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if (pressed) playPetSound("release", muteSounds)
    setPressed(false)
    setTilt(0)
    const dragged = didDrag.current
    dragOrigin.current = null
    didDrag.current = false
    if (dragged) {
      finishCanvasDrag()
      return
    }

    clickCount.current += 1
    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current)

    if (clickCount.current >= 2) {
      clickCount.current = 0
      onPoke()
      return
    }

    clickTimer.current = window.setTimeout(() => {
      clickCount.current = 0
      clickTimer.current = null
      onTogglePanel()
    }, 200)
  }

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    onContextMenu(event.clientX, event.clientY)
  }

  return (
    <div
      className="pet-anchor"
      data-dock={dockSide}
      data-peek={peeking ? dockSide : undefined}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => {
        onHoverChange(false)
        setPressed(false)
        setLean({ deg: 0, x: 0 })
      }}
    >
      {/* 二次元漫画风思想泡泡（单击切台词，再次点击收起） */}
      {bubbleText && (
        <div
          ref={bubbleRef}
          className="pet-comic-bubble"
          data-dock={dockSide}
          role="button"
          tabIndex={0}
          aria-label={bubbleText}
          onClick={(event) => {
            event.stopPropagation()
            onBubbleClick()
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault()
              onBubbleClick()
            }
          }}
        >
          <div className="pet-comic-pill">{bubbleText}</div>
          <div className="pet-comic-dots" aria-hidden="true">
            <span className="pet-comic-dot-lg" />
            <span className="pet-comic-dot-sm" />
          </div>
        </div>
      )}

      {/* 悬停才显露的角落极简菜单豆 */}
      <button
        type="button"
        className="pet-hover-dot"
        aria-label="打开志摩凛浮窗菜单"
        onClick={(event) => {
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          onContextMenu(rect.left, rect.bottom + 6)
        }}
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>

      {/* 纯透明无边框志摩凛桌宠本尊 */}
      <div
        className="pet-mascot"
        style={mascotStyle}
        data-mood={mood}
        data-pressed={pressed ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        role="button"
        tabIndex={0}
        aria-label={`Moon 志摩凛桌面宠物（${meta.label}），单击展开面板，双击互动，摸头触发彩蛋，右键菜单`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onLostPointerCapture={() => {
          finishCanvasDrag()
          dragOrigin.current = null
          setPressed(false)
          setTilt(0)
        }}
        onContextMenu={handleContextMenu}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            onTogglePanel()
          }
        }}
      >
        <div className="pet-ground-shadow" aria-hidden="true" />
        {(mood === "attention" || mood === "error") && (
          <div className="pet-aura" aria-hidden="true" />
        )}
        <div className="pet-lean-layer" style={leanStyle}>
          <div className="pet-motion-layer">
            <div className="pet-mood-swap" key={mood} data-pulse="true">
              {meta.media.kind === "strip" ? (
                <div
                  className="pet-cutout-img pet-action-strip"
                  style={{ backgroundImage: `url(${meta.media.src})` }}
                  aria-hidden="true"
                />
              ) : meta.media.kind === "video" ? (
                <video
                  src={meta.media.src}
                  poster={meta.media.poster}
                  className="pet-cutout-img"
                  autoPlay
                  loop
                  muted
                  playsInline
                />
              ) : (
                <img
                  src={meta.media.src}
                  alt={`志摩凛-${meta.label}`}
                  className="pet-cutout-img"
                  draggable={false}
                />
              )}
            </div>
            {hasAlert && (
              <span
                className="absolute top-2 right-2 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[#e05a4f] text-[10px] font-bold text-white shadow-md"
                aria-hidden="true"
              >
                !
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
