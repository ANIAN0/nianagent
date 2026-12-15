import { Archive, Pencil, Pin, PinOff } from "lucide-react"
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu"
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { conversationIsRunning } from "./conversation-history-layout"
import type { Conversation } from "@/lib/composer/types"

/** 行操作回调；由应用层提供实现，行内只负责呈现与转发。 */
export type ConversationRowActions = {
  onTogglePin: (conversation: Conversation) => void
  onRename: (conversation: Conversation) => void
  onArchive: (conversation: Conversation) => void
}

type RowMenuSpec = {
  key: string
  label: string
  Icon: typeof Pin
  select: () => void
}

// 活跃行按 置顶/重命名/归档 组织，与运行状态联动措辞。
function rowMenuSpecs(
  conversation: Conversation,
  actions: ConversationRowActions
): RowMenuSpec[] {
  return [
    {
      key: "pin",
      label: conversation.pinned ? "取消置顶" : "置顶",
      Icon: conversation.pinned ? PinOff : Pin,
      select: () => actions.onTogglePin(conversation),
    },
    {
      key: "rename",
      label: "重命名",
      Icon: Pencil,
      select: () => actions.onRename(conversation),
    },
    {
      key: "archive",
      label: conversationIsRunning(conversation) ? "停止并归档" : "归档",
      Icon: Archive,
      select: () => actions.onArchive(conversation),
    },
  ]
}

export function ContextRowMenuItems({
  conversation,
  actions,
}: {
  conversation: Conversation
  actions: ConversationRowActions
}) {
  const specs = rowMenuSpecs(conversation, actions)
  const primary = specs.slice(0, 2)
  const secondary = specs.slice(2)
  return (
    <>
      {primary.map((spec) => (
        <ContextMenuItem key={spec.key} onSelect={spec.select}>
          <spec.Icon />
          {spec.label}
        </ContextMenuItem>
      ))}
      <ContextMenuSeparator />
      {secondary.map((spec) => (
        <ContextMenuItem key={spec.key} onSelect={spec.select}>
          <spec.Icon />
          {spec.label}
        </ContextMenuItem>
      ))}
    </>
  )
}

export function DropdownRowMenuItems({
  conversation,
  actions,
}: {
  conversation: Conversation
  actions: ConversationRowActions
}) {
  const specs = rowMenuSpecs(conversation, actions)
  const primary = specs.slice(0, 2)
  const secondary = specs.slice(2)
  return (
    <>
      <DropdownMenuGroup>
        {primary.map((spec) => (
          <DropdownMenuItem key={spec.key} onSelect={spec.select}>
            <spec.Icon />
            {spec.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        {secondary.map((spec) => (
          <DropdownMenuItem key={spec.key} onSelect={spec.select}>
            <spec.Icon />
            {spec.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
    </>
  )
}
