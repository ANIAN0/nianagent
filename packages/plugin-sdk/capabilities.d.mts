/**
 * @remarks Host-only / Frozen: 仅限 Moon 宿主内扩展使用，独立工具不得新增依赖。
 */

export declare const CAPABILITY_PROJECTION_FILE = "capability-registry.json"
export declare const CAPABILITY_PROJECTION_VERSION = 1

export interface ProvidedCapabilitySpec {
  capability: string
  priority?: number
  kinds?: string[]
  operations?: Record<string, string>
}

export interface NormalizedProvidedCapability {
  capability: string
  priority: number
  kinds: string[]
  operations: Record<string, string>
}

export interface CapabilityProviderDescriptor {
  pluginId: string
  capability: string
  priority: number
  kinds: string[]
  operations: Record<string, string>
  enabled: boolean
  active: boolean
  version?: string
  executable?: string
  source: "host" | "projection"
}

export interface CapabilityProjectionDocument {
  schemaVersion: 1
  defaults: Record<string, string>
  providers: CapabilityProviderDescriptor[]
}

export declare function isCapabilityName(value: unknown): value is string
export declare function normalizeProvidedCapability(
  entry: string | ProvidedCapabilitySpec
): NormalizedProvidedCapability
export declare function normalizeProvidedCapabilities(
  provides?: (string | ProvidedCapabilitySpec)[]
): NormalizedProvidedCapability[]
export declare function normalizeConsumedCapabilities(
  consumes?: string[]
): string[]
export declare function rankCapabilityProviders(
  providers: readonly CapabilityProviderDescriptor[],
  capability: string,
  defaults?: Record<string, string>
): CapabilityProviderDescriptor[]
export declare function readCapabilityProjection(
  directory: string
): Promise<CapabilityProjectionDocument | null>
