export declare const RESOURCE_REF_VERSION = 1

export type ResourceResolvePurpose = "preview" | "read" | "attach" | "open"

export type ResourceResolveStatus =
  | "available"
  | "moved"
  | "missing"
  | "disabled"
  | "modified"
  | "ambiguous"
  | "offline"
  | "error"

export declare const RESOURCE_RESOLVE_PURPOSES: readonly ResourceResolvePurpose[]
export declare const RESOURCE_RESOLVE_STATUSES: readonly ResourceResolveStatus[]

export interface ResourceRefSnapshot {
  title: string
  mimeType?: string
  thumbnail?: string
}

export interface ResourceRef {
  version: 1
  provider: string
  kind: string
  id: string
  revision?: string
  snapshot?: ResourceRefSnapshot
}

export interface ResourceResolveOptions {
  purpose: ResourceResolvePurpose
  maxEdge?: number
}

export interface ResourceResolveResult {
  status: ResourceResolveStatus
  ref: ResourceRef
  purpose: ResourceResolvePurpose
  path?: string
  url?: string
  mimeType?: string
  size?: number
  width?: number
  height?: number
  sha256?: string
  data?: string
  message?: string
  candidates?: string[]
  meta?: Record<string, unknown>
}

export declare function isResourceRef(value: unknown): value is ResourceRef
export declare function validateResourceRef(value: unknown): ResourceRef
export declare function createResourceRef(input: {
  provider: string
  kind: string
  id: string
  revision?: string
  snapshot?: ResourceRefSnapshot
}): ResourceRef
export declare function validateResourcePurpose(
  purpose: unknown
): ResourceResolvePurpose
export declare function isResourceUsableStatus(
  status: string | undefined
): boolean
export declare function validateResourceResolveResult(
  result: unknown
): ResourceResolveResult

export declare function resourceRefFromMaterial(
  material: {
    id: string
    name?: string
    type?: string
    mimeType?: string
    thumbnail?: string
  },
  provider?: string
): ResourceRef

export declare function materialFromResolvedResource(
  resolved: ResourceResolveResult
): {
  id: string
  name: string
  kind: "附件" | "Skill"
  type: "file" | "directory" | "image" | "skill" | "selection"
  status: "ready" | "failed"
  source: string
  mimeType?: string
  bytes?: number
  thumbnail?: string
  error?: string
  retryable?: boolean
}

export declare function resourceRefFromDelivery(delivery: {
  originId?: string
  pluginId?: string
  source?: string
  summary?: string
  kind?: string
  version?: number
  payload?: string
}): ResourceRef
