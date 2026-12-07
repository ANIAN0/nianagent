import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useState } from "react"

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

type BubblePayload = TypingBubble | ActiveProjectBubble | ReplyDoneBubble | null

function sendBubbleAction(payload: Record<string, unknown>) {
  void invoke("pet_bubble_action", { payload }).catch(() => {})
}

export function PetBubbleWindow() {
  const [bubble, setBubble] = useState<BubblePayload>(null)

  useEffect(() => {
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

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
        alignItems: "center",
        padding: "4px 6px 8px",
        boxSizing: "border-box",
        background: "transparent",
        fontFamily:
          '"Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      }}
    >
      {bubble.kind === "typing" ? (
        <div
          style={{
            maxWidth: "100%",
            background: "rgba(24, 24, 27, 0.88)",
            color: "#fafafa",
            border: "1px solid rgba(255, 255, 255, 0.14)",
            borderRadius: "14px",
            padding: "8px 12px",
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.28)",
            backdropFilter: "blur(12px)",
            fontSize: "12.5px",
            lineHeight: "1.45",
            wordBreak: "break-word",
            overflow: "hidden",
            display: "-webkit-box",
            WebkitLineClamp: 3,
            WebkitBoxOrient: "vertical",
          }}
        >
          <span
            style={{
              opacity: 0.65,
              marginRight: "6px",
              fontSize: "11px",
            }}
          >
            ⌨
          </span>
          {bubble.text}
        </div>
      ) : bubble.kind === "active-project" ? (
        <button
          type="button"
          onClick={() =>
            sendBubbleAction({
              action: "bubbleClickProject",
              projectId: bubble.projectId,
              cwd: bubble.cwd,
            })
          }
          style={{
            width: "100%",
            textAlign: "left",
            cursor: "pointer",
            background: "rgba(24, 24, 27, 0.92)",
            color: "#fafafa",
            border: "1px solid rgba(129, 140, 248, 0.45)",
            borderRadius: "14px",
            padding: "9px 12px",
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.3)",
            backdropFilter: "blur(12px)",
            display: "flex",
            flexDirection: "column",
            gap: "3px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                minWidth: 0,
              }}
            >
              <span
                style={{
                  width: "8px",
                  height: "8px",
                  borderRadius: "9999px",
                  background:
                    bubble.phase === "attention" ? "#f59e0b" : "#818cf8",
                  flexShrink: 0,
                  boxShadow: "0 0 8px rgba(129, 140, 248, 0.8)",
                }}
              />
              <span
                style={{
                  fontSize: "12.5px",
                  fontWeight: 600,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {bubble.projectName}
              </span>
            </div>
            {(bubble.activeCount ?? 1) > 1 ? (
              <span
                style={{
                  fontSize: "10.5px",
                  padding: "1px 6px",
                  borderRadius: "9999px",
                  background: "rgba(129, 140, 248, 0.22)",
                  color: "#c7d2fe",
                  flexShrink: 0,
                }}
              >
                +{Number(bubble.activeCount) - 1}
              </span>
            ) : null}
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: "11px",
              color: "rgba(228, 228, 231, 0.78)",
            }}
          >
            <span>
              {bubble.sourceLabel}{" "}
              {bubble.phase === "working"
                ? "正在执行工具…"
                : bubble.phase === "attention"
                  ? "等待审批…"
                  : "正在回复…"}
            </span>
            <span style={{ color: "#a5b4fc" }}>打开项目 ↗</span>
          </div>
        </button>
      ) : (
        <div
          style={{
            width: "100%",
            background: "rgba(24, 24, 27, 0.94)",
            color: "#fafafa",
            border: "1px solid rgba(52, 211, 153, 0.45)",
            borderRadius: "14px",
            padding: "9px 12px",
            boxShadow: "0 10px 26px rgba(0, 0, 0, 0.32)",
            backdropFilter: "blur(12px)",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "6px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                minWidth: 0,
              }}
            >
              <span
                style={{
                  width: "7px",
                  height: "7px",
                  borderRadius: "9999px",
                  background: "#34d399",
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: "11.5px",
                  fontWeight: 600,
                  color: "#a7f3d0",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {bubble.projectName} · {bubble.sourceLabel} 已回复
              </span>
            </div>
            <button
              type="button"
              aria-label="关闭气泡"
              onClick={(event) => {
                event.stopPropagation()
                sendBubbleAction({ action: "bubbleDismiss", id: bubble.id })
              }}
              style={{
                background: "transparent",
                border: "none",
                color: "rgba(228, 228, 231, 0.65)",
                cursor: "pointer",
                fontSize: "13px",
                lineHeight: 1,
                padding: "0 2px",
                flexShrink: 0,
              }}
            >
              ×
            </button>
          </div>
          <button
            type="button"
            onClick={() =>
              sendBubbleAction({
                action: "bubbleClickSession",
                id: bubble.id,
                sessionId: bubble.sessionId,
              })
            }
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              textAlign: "left",
              cursor: "pointer",
              color: "#f4f4f5",
              display: "flex",
              flexDirection: "column",
              gap: "4px",
            }}
          >
            <div
              style={{
                fontSize: "12px",
                lineHeight: "1.42",
                wordBreak: "break-word",
                overflow: "hidden",
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
              }}
            >
              {bubble.preview}
            </div>
            <div
              style={{
                fontSize: "10.5px",
                color: "#6ee7b7",
                textAlign: "right",
              }}
            >
              点击打开会话详情 ↗
            </div>
          </button>
        </div>
      )}
      <div
        style={{
          width: 0,
          height: 0,
          borderLeft: "6px solid transparent",
          borderRight: "6px solid transparent",
          borderTop: "6px solid rgba(24, 24, 27, 0.92)",
          marginTop: "-1px",
        }}
      />
    </div>
  )
}
