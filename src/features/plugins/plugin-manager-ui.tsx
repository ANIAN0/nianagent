import { createElement, useEffect, useState } from "react"
import {
  Activity,
  ChevronDown,
  ExternalLink,
  FileText,
  FolderOpen,
  Folders,
  GitBranch,
  Images,
  Kanban,
  KeyRound,
  Languages,
  MessagesSquare,
  Monitor,
  NotebookPen,
  PanelsTopLeft,
  Pin,
  Puzzle,
  Search,
  Smartphone,
  Sparkles,
  StickyNote,
  Terminal,
  X,
} from "lucide-react"
import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import type {
  PluginDescriptor,
  PluginPackageTask,
} from "@/contracts/rpc.generated"
import { rpcCall } from "@/lib/rpc/client"
import { configurationReadable, taskLabel } from "./plugin-settings-state"
import type { ActionKind } from "./plugin-store"

const icons = new Map([
  ["activity", Activity],
  ["file-text", FileText],
  ["folder", FolderOpen],
  ["folders", Folders],
  ["git-branch", GitBranch],
  ["images", Images],
  ["kanban", Kanban],
  ["key-round", KeyRound],
  ["languages", Languages],
  ["messages-square", MessagesSquare],
  ["monitor", Monitor],
  ["notebook", NotebookPen],
  ["notebook-pen", NotebookPen],
  ["panels-top-left", PanelsTopLeft],
  ["pin", Pin],
  ["smartphone", Smartphone],
  ["sparkles", Sparkles],
  ["sticky-note", StickyNote],
  ["terminal", Terminal],
])

export function PluginIcon({
  icon,
  plugin,
  size = "md",
}: {
  icon?: string
  plugin?: PluginDescriptor
  size?: "md" | "lg"
}) {
  const [image, setImage] = useState<{ key: string; url: string }>()
  const id = plugin?.id
  const generation = plugin?.generation
  const webGeneration = plugin?.webGeneration
  const path =
    plugin?.state === "active" && icon && /\.svg$/i.test(icon)
      ? icon
      : undefined
  const key = JSON.stringify([id, generation, webGeneration, path])
  useEffect(() => {
    if (!id || generation === undefined || !path) return
    const controller = new AbortController()
    let url: string | undefined
    void rpcCall(
      "pluginResource",
      { id, path, generation, webGeneration },
      controller.signal
    )
      .then(({ mime, data }) => {
        if (controller.signal.aborted || mime !== "image/svg+xml") return
        url = URL.createObjectURL(
          new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], {
            type: mime,
          })
        )
        setImage({ key, url })
      })
      .catch(() => {})
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, path, generation, webGeneration, key])
  const boxClass = size === "lg" ? "size-11 rounded-xl" : "size-9 rounded-lg"
  const iconClass = size === "lg" ? "size-5" : "size-[18px]"
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center border border-border/60 bg-muted/50 text-foreground/75",
        boxClass
      )}
      aria-hidden="true"
    >
      {path && image?.key === key ? (
        <img
          src={image.url}
          alt=""
          className={cn("object-contain", iconClass)}
        />
      ) : (
        createElement(icons.get(icon ?? "") ?? Puzzle, { className: iconClass })
      )}
    </span>
  )
}

export function HiddenPluginSelection({ names }: { names: string[] }) {
  if (!names.length) return null
  return (
    <Collapsible className="col-span-full min-w-0 basis-full">
      <CollapsibleTrigger
        render={<Button type="button" size="sm" variant="ghost" />}
        className="group text-muted-foreground"
      >
        另有 {names.length} 项已选，当前筛选未显示
        <ChevronDown
          aria-hidden="true"
          className="transition-transform group-aria-expanded:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-2 py-1 text-sm wrap-anywhere">
        {names.join("、")}
      </CollapsibleContent>
    </Collapsible>
  )
}

export function PluginSearch({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <InputGroup className="min-w-0 flex-[1_1_15rem]">
      <InputGroupAddon>
        <Search aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault()
            onChange("")
          }
        }}
      />
      {value && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="清除搜索"
            onClick={() => onChange("")}
          >
            <X />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}

export type PluginStatusTone =
  | "muted"
  | "destructive"
  | "warning"
  | "update"
  | "pending"
  | "dev"

const statusToneVariants: Record<
  PluginStatusTone,
  {
    variant: "destructive" | "outline" | "default" | "secondary"
    className?: string
  }
> = {
  muted: { variant: "secondary", className: "text-muted-foreground" },
  destructive: { variant: "destructive" },
  warning: {
    variant: "outline",
    className: "border-status-warning/35 bg-status-warning/10 text-foreground",
  },
  update: { variant: "default" },
  pending: { variant: "secondary" },
  dev: { variant: "secondary" },
}

export function PluginStatusTag({
  tone,
  label,
  title,
}: {
  tone: PluginStatusTone
  label: string
  title?: string
}) {
  const { variant, className } = statusToneVariants[tone]
  return (
    <Badge title={title} variant={variant} className={className}>
      {tone === "pending" && (
        <Spinner data-icon="inline-start" aria-hidden="true" />
      )}
      {label}
    </Badge>
  )
}

export function PluginOpenButton({
  external,
  pending,
  disabled,
  variant = "outline",
  size = "sm",
  onClick,
}: {
  external: boolean
  pending: boolean
  disabled: boolean
  variant?: "default" | "outline" | "secondary"
  size?: "sm" | "default"
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={disabled}
      aria-busy={pending || undefined}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
    >
      {pending && <Spinner data-icon="inline-start" />}
      {pending ? "正在打开…" : "打开"}
      {!pending && external && <ExternalLink data-icon="inline-end" />}
    </Button>
  )
}

export function PluginEnableSwitch({
  plugin,
  pending,
  task,
  onToggle,
}: {
  plugin: PluginDescriptor
  pending?: ActionKind
  task?: PluginPackageTask
  onToggle: (enabled: boolean) => void
}) {
  const toggling = pending === "configure"
  const building = task?.action === "build" && !!taskLabel(task)
  return (
    <span
      className="relative inline-flex shrink-0 items-center"
      aria-busy={toggling || undefined}
      onClick={(event) => event.stopPropagation()}
    >
      {toggling && building && (
        <span className="mr-2 text-xs text-muted-foreground">构建中…</span>
      )}
      <span className="relative inline-flex items-center">
        <Switch
          aria-label={`启用${plugin.name}`}
          checked={plugin.enabled}
          disabled={
            !!pending ||
            !!taskLabel(task) ||
            plugin.state === "incompatible" ||
            (!plugin.enabled &&
              (!plugin.installed || !configurationReadable(plugin)))
          }
          onCheckedChange={onToggle}
        />
        {toggling && (
          <Spinner
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 size-3 -translate-x-1/2 text-foreground"
          />
        )}
      </span>
    </span>
  )
}
