/**
 * @remarks Host-only / Frozen: 仅限 Moon 宿主内扩展使用，独立工具不得新增依赖。
 */

export declare const OBSERVE_EVENT_TYPES: Readonly<{
  SNAPSHOT: "snapshot"
  STATUS: "status"
  CLOSED: "closed"
}>

export interface ObserveEvent {
  type: string
  [key: string]: unknown
}

export interface ObserveOptions {
  signal?: AbortSignal
  targetPluginId?: string
  onChange: (event: ObserveEvent) => void
}

export interface ObserveSubscription {
  readonly id: string
  readonly topic: string
  readonly provider: string
  readonly capability: string
  close(): Promise<void> | void
}

export interface ObserveProviderContext {
  readonly signal: AbortSignal
  emit(event: ObserveEvent): void
}

export type ObserveProviderHandler = (
  topic: string,
  params: Record<string, unknown>,
  context: ObserveProviderContext
) =>
  | Promise<(() => Promise<void> | void) | void>
  | (() => Promise<void> | void)
  | void

export declare function isObserveTopic(value: unknown): value is string

export declare function parseObserveTopic(topic: string): {
  topic: string
  namespace: string
  kind: string
}

export declare function normalizeObserveEvent(
  event: Record<string, unknown>
): ObserveEvent

export declare function resolveObserveProvider(
  capabilityRegistry: {
    providers(
      capability: string,
      options?: { includeInactive?: boolean }
    ): import("./capabilities.mjs").CapabilityProviderDescriptor[]
    defaultProvider(
      capability: string,
      options?: { includeInactive?: boolean }
    ): import("./capabilities.mjs").CapabilityProviderDescriptor | null
    providerFor(
      pluginId: string,
      capability: string,
      options?: { includeInactive?: boolean }
    ): import("./capabilities.mjs").CapabilityProviderDescriptor | null
  },
  topic: string,
  options?: { targetPluginId?: string; includeInactive?: boolean }
): {
  provider: import("./capabilities.mjs").CapabilityProviderDescriptor
  capability: string
} | null
