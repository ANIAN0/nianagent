import { useEffect, useEffectEvent, useState } from "react"
import { isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { rpcCall } from "@/lib/rpc/client"
import type { ConversationSummary } from "@/contracts/rpc.generated"

export function PendingApprovalsDialog({
  onSelect,
}: {
  onSelect: (id: string) => void
}) {
  const [request, setRequest] = useState(0)
  const [items, setItems] = useState<ConversationSummary[]>([])
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const select = useEffectEvent((id: string) => onSelect(id))
  const reload = () => {
    setStatus("loading")
    setRequest((value) => value + 1)
  }
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    const subscription = listen("moon://open-pending-approvals", () => {
      if (!disposed) reload()
    })
    return () => {
      disposed = true
      void subscription.then((stop) => stop())
    }
  }, [])
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    let timer: number
    async function read(first: boolean) {
      try {
        const rows = (
          await rpcCall("conversationList", { filter: {} }, controller.signal)
        ).filter((row) => (row.pending?.approvals ?? 0) > 0)
        if (controller.signal.aborted) return
        if (first && rows.length === 1) {
          setRequest(0)
          select(rows[0].id)
          return
        }
        setItems(rows)
        setStatus("ready")
        timer = window.setTimeout(() => void read(false), 3000)
      } catch {
        if (!controller.signal.aborted) setStatus("error")
      }
    }
    void read(true)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [request])
  return (
    <Dialog
      open={request > 0}
      onOpenChange={(open) => {
        if (!open) setRequest(0)
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>待审批会话</DialogTitle>
        </DialogHeader>
        {status === "loading" ? (
          <p role="status">正在读取待审批会话…</p>
        ) : status === "error" ? (
          <Button onClick={reload}>读取失败，重试</Button>
        ) : items.length === 0 ? (
          <p>当前没有待审批事项。</p>
        ) : (
          <div className="grid max-h-72 gap-1 overflow-auto">
            {items.map((item) => (
              <Button
                key={item.id}
                variant="ghost"
                className="justify-between"
                onClick={() => {
                  setRequest(0)
                  onSelect(item.id)
                }}
              >
                <span className="truncate">{item.title || "未命名会话"}</span>
                <span>{item.pending?.approvals} 项</span>
              </Button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
