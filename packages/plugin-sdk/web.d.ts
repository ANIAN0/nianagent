import type * as React from "react"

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
    | "Button"
    | "Input"
    | "Field"
    | "FieldLabel"
    | "FieldDescription"
    | "Badge"
    | "Alert"
    | "AlertTitle"
    | "AlertDescription"
    | "Skeleton"
    | "Switch"
    | "Select"
    | "SelectContent"
    | "SelectItem"
    | "SelectTrigger"
    | "SelectValue"
    | "Dialog"
    | "DialogContent"
    | "DialogDescription"
    | "DialogFooter"
    | "DialogHeader"
    | "DialogTitle"
    | "DialogClose"
    | "DialogTrigger"
    | "SelectGroup"
    | "SelectLabel"
    | "SelectSeparator",
    React.ElementType
  >
  call<T>(
    operation: string,
    input: object,
    sessionId?: string,
    signal?: AbortSignal
  ): Promise<T>
  host: {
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
    openLocalUrl(url: string): Promise<void>
    notify(message: string, options?: { tone?: "success" | "error" }): void
    refresh(): void
  }
  resource(path: string, signal?: AbortSignal): Promise<string>
  onEvent(event: string, listener: (payload: unknown) => void): () => void
}

export type PluginPageProps = {
  pluginId: string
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
  reference(material: MaterialReference): void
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
