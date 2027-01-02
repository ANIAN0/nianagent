export interface NavigationTarget {
  pluginId: string
  pageId: string
  context?: Record<string, unknown>
}

export type PluginOpenResult =
  | { kind: "url"; url: string }
  | { kind: "settings"; message?: string }

export declare const pluginOpenOutput: {
  readonly type: "object"
  readonly additionalProperties: false
  readonly properties: Record<"kind" | "url" | "message", object>
  readonly required: readonly ["kind"]
  readonly oneOf: readonly object[]
}
export declare function parsePluginOpenResult(value: unknown): PluginOpenResult
