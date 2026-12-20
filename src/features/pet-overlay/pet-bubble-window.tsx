import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { X } from "lucide-react"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"

type TypingBubble = {
  kind: "typing"
  id: string
  text: string
  committed?: boolean
}

type ActiveProjectBubble = {
  kind: "active-project"
  id: string
  source: string
  sourceLabel: string
  projectId?: string
  projectName: string
  cwd?: string
  title?: string
  phase?: string
  activeCount?: number
}

type ReplyDoneBubble = {
  kind: "reply-done"
  id: string
  sessionId: string
  source: string
  sourceLabel: string
  projectId?: string
  projectName: string
  cwd?: string
  title?: string
  preview: string
}

type BubblePayload =
  | ((TypingBubble | ActiveProjectBubble | ReplyDoneBubble) & {
      placement: "above" | "below"
      anchorOffset: number
    })
  | null

function sendBubbleAction(payload: Record<string, unknown>) {
  void invoke("pet_bubble_action", { payload }).catch(() => {})
}

export function PetBubbleWindow() {
  const [bubble, setBubble] = useState<BubblePayload>(null)

  useEffect(() => {
    // Keep the native canvas transparent even when the cards use dark theme colors.
    document.documentElement.style.colorScheme = "only light"
    document.documentElement.style.background = "transparent"
    document.body.style.background = "transparent"
    let active = true
    let receivedUpdate = false
    const unlistenPromise = listen<BubblePayload>(
      "moon://pet-bubble-update",
      (event) => {
        if (!active) return
        receivedUpdate = true
        setBubble(event.payload ?? null)
      }
    )

    void unlistenPromise
      .then(async () => {
        if (!active) return
        const initial = await invoke<BubblePayload>("pet_bubble_state")
        if (active && !receivedUpdate) setBubble(initial)
      })
      .catch(() => {})

    return () => {
      active = false
      void unlistenPromise.then((unlisten) => unlisten())
    }
  }, [])

  if (!bubble) return null

  const anchor = Number.isFinite(bubble.anchorOffset)
    ? bubble.anchorOffset
    : 152
  const innerWidth = Math.max(1, window.innerWidth - 20)
  return (
    <div className="pet-speech" data-side={bubble.placement}>
      <div className="pet-speech-row">
        <div style={{ flexGrow: Math.max(0, anchor - 10) }} />
        <div className="pet-speech-card" data-kind={bubble.kind}>
          {bubble.kind === "typing" ? (
            <p className="pet-speech-text">{bubble.text}</p>
          ) : bubble.kind === "active-project" ? (
            <Button
              type="button"
              variant="ghost"
              className="pet-speech-project h-auto flex-col items-start justify-start gap-0 p-0 font-normal whitespace-normal hover:bg-transparent"
              onClick={() =>
                sendBubbleAction({
                  action: "bubbleClickProject",
                  projectId: bubble.projectId,
                  cwd: bubble.cwd,
                })
              }
            >
              <strong className="pet-speech-text" title={bubble.projectName}>
                <i data-attention={bubble.phase === "attention"} />
                {bubble.projectName}
              </strong>
              <small>
                {bubble.sourceLabel} ·{" "}
                {bubble.phase === "working"
                  ? "正在执行工具"
                  : bubble.phase === "attention"
                    ? "等待审批"
                    : "正在回复"}
                {(bubble.activeCount ?? 1) > 1 &&
                  ` · 另有 ${Number(bubble.activeCount) - 1} 个会话`}
              </small>
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="pet-speech-close"
                aria-label="关闭气泡"
                onClick={() =>
                  sendBubbleAction({ action: "bubbleDismiss", id: bubble.id })
                }
              >
                <X />
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="pet-speech-reply h-auto flex-col items-start justify-start gap-0 p-0 font-normal whitespace-normal hover:bg-transparent"
                onClick={() =>
                  sendBubbleAction({
                    action: "bubbleClickSession",
                    id: bubble.id,
                    sessionId: bubble.sessionId,
                  })
                }
              >
                <strong title={bubble.projectName}>
                  <span className="truncate">{bubble.projectName}</span>
                  <span className="shrink-0">
                    · {bubble.sourceLabel} 已回复
                  </span>
                </strong>
                <p className="pet-speech-text">{bubble.preview}</p>
              </Button>
            </>
          )}
        </div>
        <div style={{ flexGrow: Math.max(0, innerWidth - anchor + 10) }} />
        <span
          className="pet-speech-tip"
          style={{ left: `clamp(13px, ${anchor - 10}px, calc(100% - 13px))` }}
        />
      </div>
    </div>
  )
}
