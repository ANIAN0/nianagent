import { RotateCcw } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { SubmissionReceipt } from "@/components/feedback/submission-receipt"
import { UserMessage } from "./messages/user-message"
import type { ConversationSubmissionEchoValue } from "./conversation-submission"

export function ConversationSubmissionEcho({
  submission,
  workspacePath,
  pending = false,
  unconfirmed = false,
  checking = false,
  onCheck,
}: {
  submission: ConversationSubmissionEchoValue
  workspacePath?: string
  pending?: boolean
  unconfirmed?: boolean
  checking?: boolean
  onCheck?: () => void
}) {
  const receipt = unconfirmed ? (
    <SubmissionReceipt checking={checking} onCheck={onCheck} />
  ) : null
  if (submission.kind === "retry") {
    return (
      <div
        role="status"
        aria-label={pending ? "正在请求继续回复" : "继续请求结果待核对"}
        className="flex items-start gap-2 px-1 py-2 text-sm text-muted-foreground"
      >
        {pending ? (
          <Spinner
            aria-hidden="true"
            className="mt-0.5 shrink-0 motion-reduce:animate-none"
          />
        ) : (
          <RotateCcw aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        )}
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium text-foreground">
            {pending ? "正在继续上次回复…" : "继续上次回复的接收结果待核对"}
          </p>
          <p>输入框中的下一稿和材料已保留，未随此次继续请求发送。</p>
          {receipt}
        </div>
      </div>
    )
  }
  return (
    <div
      className="conversation-pending-submission"
      role="status"
      aria-label={unconfirmed ? "发送结果待核对" : "正在提交消息"}
    >
      <UserMessage
        showActions={false}
        workspacePath={workspacePath}
        message={{
          id: submission.id,
          role: "user",
          status: "sending",
          text: submission.draft.text,
          attachments: submission.draft.materials.map((material) => ({
            ...material,
            kind:
              material.type === "image"
                ? ("image" as const)
                : ("file" as const),
            materialType: material.type,
          })),
        }}
      />
      {receipt}
    </div>
  )
}
