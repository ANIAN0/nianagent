export interface WorkspaceProjectMetadata {
  workspaceId?: string
  label?: string
  tags?: string[]
  plugins?: Record<string, Record<string, unknown>>
  updatedAt?: string
}

export interface ProjectEntry {
  id: string
  path: string
  name?: string
  workspaceId?: string
  metadata?: WorkspaceProjectMetadata
}

export interface WorkspaceDocument {
  items: ProjectEntry[]
}

export interface RegisteredProject {
  id: string
  name: string
  path: string
  sources: ("custom" | "workspace")[]
  aliases: string[]
  available: boolean
  workspaceId?: string
  metadata?: WorkspaceProjectMetadata
}

export interface ProjectRegistryWorkspaces {
  list(signal?: AbortSignal): Promise<WorkspaceDocument>
}

export interface ProjectRegistryIO {
  lock(
    file: string,
    options?: {
      realpath?: boolean
      retries?: { retries: number; minTimeout: number; maxTimeout: number }
    }
  ): Promise<() => Promise<void>>
  replaceJson(
    file: string,
    value: unknown,
    options?: { signal?: AbortSignal; pretty?: boolean }
  ): Promise<void>
  withAcquiredLock<T>(
    unlock: () => Promise<void>,
    action: (committed: () => void) => Promise<T>
  ): Promise<T>
}

export interface ProjectRegistry {
  list(signal?: AbortSignal): Promise<RegisteredProject[]>
  register(path: string, signal?: AbortSignal): Promise<string>
  relocate(
    id: string,
    newPath: string,
    options?: { expectedOldPath?: string },
    signal?: AbortSignal
  ): Promise<string>
  unregister(id: string, signal?: AbortSignal): Promise<void>
  match(
    directory: string,
    signal?: AbortSignal
  ): Promise<{ id: string; name: string } | undefined>
  updateMetadata(
    id: string,
    patch: Omit<WorkspaceProjectMetadata, "workspaceId">,
    signal?: AbortSignal
  ): Promise<WorkspaceProjectMetadata>
}

export declare function readRegisteredProjects(
  directory: string | null | undefined,
  readWorkspaceDocument: (
    file: string
  ) => Promise<WorkspaceDocument | null | undefined>,
  signal?: AbortSignal
): Promise<RegisteredProject[]>

export declare function createProjectRegistry(
  directory: string,
  workspaces: ProjectRegistryWorkspaces,
  io: ProjectRegistryIO
): ProjectRegistry
