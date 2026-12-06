import { createElement, useEffect, useState } from "react"
import {
  Activity,
  ExternalLink,
  FileText,
  FolderOpen,
  Folders,
  GitBranch,
  Kanban,
  KeyRound,
  Languages,
  LoaderCircle,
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
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
    <div className="relative min-w-0 flex-[1_1_15rem]">
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        variant="compact"
        aria-label={label}
        placeholder={label}
        value={value}
        className="pr-8 pl-8"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault()
            onChange("")
          }
        }}
      />
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="清除搜索"
          className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          onClick={() => onChange("")}
        >
          <X />
        </Button>
      )}
    </div>
  )
}

export type PluginStatusTone =
  | "destructive"
  | "warning"
  | "update"
  | "pending"
  | "dev"

const statusToneClasses: Record<PluginStatusTone, string> = {
  destructive: "bg-destructive/12 text-destructive dark:bg-destructive/20",
  warning:
    "bg-amber-500/12 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  update: "bg-primary/10 text-primary dark:bg-primary/20",
  pending: "bg-muted text-muted-foreground",
  dev: "bg-violet-500/12 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300",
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
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] leading-none font-medium select-none",
        statusToneClasses[tone]
      )}
    >
      {tone === "pending" && (
        <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
      )}
      {label}
    </span>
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
      {pending && (
        <LoaderCircle data-icon="inline-start" className="animate-spin" />
      )}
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
  return (
    <span
      className="relative inline-flex shrink-0 items-center"
      aria-busy={toggling || undefined}
      onClick={(event) => event.stopPropagation()}
    >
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
        <LoaderCircle
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 size-3 -translate-x-1/2 animate-spin text-foreground"
        />
      )}
    </span>
  )
}
