import { useEffect, useEffectEvent, useState } from "react"
import { isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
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
    window.addEventListener("moon-pending-approvals", reload)
    const subscription = listen("moon://open-pending-approvals", () => {
      if (!disposed) reload()
    })
    return () => {
      window.removeEventListener("moon-pending-approvals", reload)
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
          <div
            className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground"
            role="status"
          >
            <Spinner className="size-3.5" />
            <span>正在读取待审批会话…</span>
          </div>
        ) : status === "error" ? (
          <Alert variant="destructive">
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>读取失败，请重试</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={reload}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : items.length === 0 ? (
          <Empty className="min-h-24 py-4">
            <EmptyHeader>
              <EmptyDescription className="text-xs">
                当前没有待审批事项。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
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
                <Badge variant="secondary" className="tabular-nums">
                  {item.pending?.approvals} 项
                </Badge>
              </Button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
