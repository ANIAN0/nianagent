export type { NavigationTarget, PluginOpenResult } from "./page-open.mjs"
import type * as React from "react"
import type {
  ConversationChatTool,
  InstalledEditor,
  PluginRuntimeSnapshot,
} from "./host-types"
export type {
  ConversationChatTool,
  InstalledEditor,
  PluginRuntimeSnapshot,
} from "./host-types"

export type PluginWebConfiguration = {
  enabled: boolean
  revision: number
  configuration: string
}

export interface PluginWebSDK {
  apiVersion: 1
  pluginId: string
  React: typeof React
  portalContainer: HTMLElement
  ui: Record<
    | "Spinner"
    | "SettingsConfirmDialog"
    | "ActionGroup"
    | "ConfigurationForm"
    | "OperationFeedback"
    | "ServiceControls"
    | "SettingRow"
    | "SoftwareControls"
    | "Alert"
    | "AlertDescription"
    | "AlertTitle"
    | "AlertDialog"
    | "AlertDialogAction"
    | "AlertDialogCancel"
    | "AlertDialogContent"
    | "AlertDialogDescription"
    | "AlertDialogFooter"
    | "AlertDialogHeader"
    | "AlertDialogTitle"
    | "Button"
    | "Checkbox"
    | "Dialog"
    | "DialogContent"
    | "DialogFooter"
    | "DialogHeader"
    | "DialogTitle"
    | "DialogDescription"
    | "DialogTrigger"
    | "DialogClose"
    | "DropdownMenu"
    | "DropdownMenuContent"
    | "DropdownMenuItem"
    | "DropdownMenuSeparator"
    | "DropdownMenuTrigger"
    | "DropdownMenuGroup"
    | "Empty"
    | "EmptyContent"
    | "EmptyHeader"
    | "EmptyTitle"
    | "EmptyDescription"
    | "Input"
    | "Textarea"
    | "Select"
    | "SelectContent"
    | "SelectItem"
    | "SelectTrigger"
    | "SelectValue"
    | "SelectGroup"
    | "SelectLabel"
    | "SelectSeparator"
    | "Skeleton"
    | "Table"
    | "TableBody"
    | "TableCell"
    | "TableCellText"
    | "TableHead"
    | "TableHeader"
    | "TableRow"
    | "Tabs"
    | "TabsContent"
    | "TabsList"
    | "TabsTrigger"
    | "Field"
    | "FieldLabel"
    | "FieldDescription"
    | "FieldGroup"
    | "FieldLegend"
    | "FieldSet"
    | "Badge"
    | "Switch"
    | "Collapsible"
    | "CollapsibleContent"
    | "CollapsibleTrigger"
    | "Sheet"
    | "SheetContent"
    | "SheetHeader"
    | "SheetTitle"
    | "Separator"
    | "MarkdownEditor"
    | "ReadOnlyPatch"
    | "ButtonPrimitive",
    React.ElementType
  >
  call<T>(
    operation: string,
    input: object,
    sessionId?: string,
    signal?: AbortSignal
  ): Promise<T>
  host: {
    features: readonly string[]
    isRemote: boolean
    isDesktop: boolean
    readConfiguration(
      signal?: AbortSignal
    ): Promise<PluginWebConfiguration | undefined>
    configure(
      configuration: PluginWebConfiguration,
      signal?: AbortSignal
    ): Promise<PluginWebConfiguration>
    onConfigurationChange(listener: () => void): () => void
    storage: {
      getItem(key: string): string | null
      setItem(key: string, value: string): void
    }
    runtimeSnapshot?: (signal?: AbortSignal) => Promise<PluginRuntimeSnapshot>
    files?: {
      copyPath(path: string): Promise<void>
      tools(
        sessionId: string,
        signal: AbortSignal
      ): Promise<ConversationChatTool[]>
      desktop?: {
        editors(): Promise<InstalledEditor[]>
        chooseEditor(): Promise<string | null>
        exportFile(path: string, name: string): Promise<string | null>
        open(path: string, program: string | null): Promise<void>
      }
    }

    openLocalUrl(url: string): Promise<void>
    notify(
      message: string,
      options?: { tone?: "success" | "warning" | "error" }
    ): void
    refresh(): void
  }
  resource(path: string, signal?: AbortSignal): Promise<string>
  onEvent(event: string, listener: (payload: unknown) => void): () => void
}

/** Protocol v2 fields exposed on an installed plugin descriptor. */
export type PluginRecord = {
  id: string
  schemaVersion?: 2
  state:
    | "disabled"
    | "loading"
    | "active"
    | "stopping"
    | "failed"
    | "incompatible"
  incompatibleReason?: string
  capabilityDenied?: string[]
  ui?: {
    summary: string
    icon?: string
    category?: string
    repository?: string
  }
  capabilities?: {
    backend?: string[]
    web?: string[]
    interPluginCall?: string[]
  }
  compatibility?: { webSdk: string; backend?: string }
  dependencies?: string[]
  contributions: Array<{
    id: string
    kind: "page" | "session-tab" | "delivery"
    title: string
    version: number
    remote: boolean
    host?: "workbench" | "app"
    path?: string
    default?: boolean
    deepLinkAliases?: string[]
    icon?: string
  }>
}

export type PluginPageProps = {
  pluginId: string
  navigationTarget?: import("./page-open.mjs").NavigationTarget
  openPlugin?: (pluginId: string) => void
}
export type PluginDelivery = {
  kind: string
  version: number
  payload: string
  summary?: string
  originId?: string
  pluginId?: string
  source?: string
}
export type MaterialReference = {
  id: string
  name: string
  kind: "附件" | "Skill"
  type: "file" | "directory" | "image" | "skill" | "selection"
  status: "preparing" | "ready" | "failed"
  source: string
  description?: string
  mimeType?: string
  bytes?: number
  error?: string
  retryable?: boolean
  thumbnail?: string
  selectionKind?: "source" | "markdown" | "pdf"
  lineStart?: number
  lineEnd?: number
  columnStart?: number
  columnEnd?: number
  pageStart?: number
  pageEnd?: number
}
export type PluginContext = {
  pluginId: string
  sessionId: string
  cwd: string
  active: boolean
  payload?: unknown
  resource?: string
  signal: AbortSignal
  openTab(id: string, payload?: unknown): void
  closeTab(id?: string, resource?: string): void
  reference: (material: MaterialReference) => "added" | "existing" | "rejected"
  call<T>(operation: string, input: object, signal?: AbortSignal): Promise<T>
  onEvent?(event: string, listener: (payload: unknown) => void): () => void
}
export type PluginDeliveryProps = {
  delivery: PluginDelivery
  deliveries?: PluginDelivery[]
  context: PluginContext
}
export type PluginWebModule = {
  id: string
  apiVersion: 1
  ownsConfiguration?: boolean
  pages?: { id: string; component: React.ComponentType<PluginPageProps> }[]
  tabs?: {
    id: string
    component: React.ComponentType<PluginContext>
    icon?: React.ComponentType<{ className?: string }>
    description?: string
    resourceKey?(payload: unknown): string
    title?(resource: string): string
  }[]
  deliveries?: {
    id: string
    version: number
    component: React.ComponentType<PluginDeliveryProps>
  }[]
  connectSession?(context: PluginContext): void | (() => void)
  dispose?(): void
}
export type PluginWebFactory = (
  sdk: PluginWebSDK
) => PluginWebModule | Promise<PluginWebModule>
