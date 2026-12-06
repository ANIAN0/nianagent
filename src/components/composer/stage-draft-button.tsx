import { useState, type RefObject } from "react"
import { Archive } from "lucide-react"
import { composerEditor } from "@/components/composer/composer-editor-contract"
import { Button } from "@/components/ui/button"
import { notifyToast } from "@/components/ui/notification-toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { stageConversationDraft } from "@/lib/rpc/resource-monitor"

export function StageDraftButton({
  text,
  anchorRef,
}: {
  text: string
  anchorRef: RefObject<HTMLDivElement | null>
}) {
  const [pending, setPending] = useState(false)
  async function stage() {
    setPending(true)
    try {
      await stageConversationDraft(text, composerEditor(anchorRef.current))
      notifyToast("已暂存到浮窗", {
        tone: "success",
        anchor: anchorRef.current,
      })
    } catch (error) {
      notifyToast(
        error instanceof Error
          ? error.message
          : "暂存失败，请确认桌面浮窗插件已启用。",
        {
          tone: "error",
          anchor: anchorRef.current,
        }
      )
    } finally {
      setPending(false)
    }
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="暂存到浮窗"
            disabled={pending || !text.trim()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void stage()}
          />
        }
      >
        <Archive aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>暂存到浮窗</TooltipContent>
    </Tooltip>
  )
}
