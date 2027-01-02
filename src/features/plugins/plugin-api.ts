import type * as React from "react"
import type { ComponentType } from "react"
import type { notifyToast } from "@/components/ui/notification-toast"
import type {
  MaterialReference,
  PluginDelivery,
  PluginDescriptor,
  ConversationChatTool,
  PluginRuntimeSnapshot,
} from "@/contracts/rpc.generated"

import type { InstalledEditor } from "@/contracts/desktop.generated"
import type { pluginWebUi } from "./plugin-web-ui"

export type PluginRecord = PluginDescriptor

/** Moon Web API 1. Only plugin-owned context crosses the public boundary. */
export type PluginContext = {
  pluginId: string
  sessionId: string
  cwd: string
  active: boolean
  payload?: unknown
  /** Plugin-owned resource identity retained with this host tab. */
  resource?: string
  signal: AbortSignal
  openTab: (id: string, payload?: unknown) => void
  /** Close only this plugin's tab; omitted id means the current owned tab. */
  closeTab: (id?: string, resource?: string) => void
  reference: (material: MaterialReference) => "added" | "existing" | "rejected"
  call: <T>(
    operation: string,
    input: object,
    signal?: AbortSignal
  ) => Promise<T>
  onEvent?: (event: string, listener: (payload: unknown) => void) => () => void
}
export type PluginPageProps = {
  pluginId: string
  navigationTarget?: import("@moon/plugin-sdk").NavigationTarget
  openPlugin?: (pluginId: string) => void
}
export type PluginDeliveryProps = {
  delivery: PluginDelivery
  deliveries?: PluginDelivery[]
  context: PluginContext
}
export type PluginWebModule = {
  id: string
  apiVersion: 1
  /** When true, the plugin's custom page manages all configuration fields. */
  ownsConfiguration?: boolean
  pages?: { id: string; component: ComponentType<PluginPageProps> }[]
  tabs?: {
    id: string
    component: ComponentType<PluginContext>
    icon?: ComponentType<{ className?: string }>
    description?: string
    /** Resource tabs open from content; page tabs appear in the host guide. */
    resourceKey?: (payload: unknown) => string
    title?: (resource: string) => string
  }[]
  deliveries?: {
    id: string
    version: number
    component: ComponentType<PluginDeliveryProps>
  }[]
  connectSession?: (context: PluginContext) => void | (() => void)
  dispose?: () => void
}
type PluginWebConfiguration = Pick<
  PluginDescriptor,
  "revision" | "enabled" | "configuration"
>

export type PluginWebSDK = {
  apiVersion: 1
  pluginId: string
  React: typeof React
  /** Use as the container for React/Radix portals. */
  portalContainer: HTMLElement
  ui: typeof pluginWebUi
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
    notify: typeof notifyToast
    refresh(): void
  }
  call: <T>(
    operation: string,
    input: object,
    sessionId?: string,
    signal?: AbortSignal
  ) => Promise<T>
  resource: (path: string, signal?: AbortSignal) => Promise<string>
  onEvent: (event: string, listener: (payload: unknown) => void) => () => void
}
export type PluginWebFactory = (
  sdk: PluginWebSDK
) => PluginWebModule | Promise<PluginWebModule>
