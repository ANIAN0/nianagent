import type { SharedToolResult } from "../plugin-app.mjs"
export type * from "../plugin-app.mjs"

type JsonSchema = Record<string, unknown>
export const schema: {
  object(
    properties?: Record<string, JsonSchema>,
    required?: string[]
  ): JsonSchema
  string(description?: string, extra?: JsonSchema): JsonSchema
  integer(description?: string, minimum?: number, maximum?: number): JsonSchema
  boolean(description?: string): JsonSchema
  number(description?: string, extra?: JsonSchema): JsonSchema
  array(items: JsonSchema, extra?: JsonSchema): JsonSchema
}
export function createToolRegistry<T, U = T>(
  specs: T[],
  options?: { adapt: (spec: T) => U }
): { tools: U[]; sharedTools: (U & { shareable?: true })[] }
export function formatToolResult(
  payload: unknown,
  options?: { maxChars?: number; overflowHint?: string; overflowError?: string }
): SharedToolResult
export function formatToolError(
  error: unknown,
  fallback?: string
): SharedToolResult
export function resolveLocalFilePath(
  rawPath: string,
  context?: { workspace?: string; cwd?: string }
): string
export function readSavedJson<T>(
  file: string,
  fallback: T,
  label: string
): Promise<T>
export function createJsonStore<T>(options: {
  file: string
  fallback: T
  label: string
  validate?: (value: T) => boolean | void
}): {
  read(): Promise<T>
  write(value: T, options?: { signal?: AbortSignal }): Promise<void>
}
export function isFile(path: string): Promise<boolean>
export function executable(names: string[]): Promise<string | undefined>
export function findExecutable(
  names: string[],
  options?: { customDirs?: string[]; packageManagerDirs?: string[] }
): Promise<{
  path: string
  source: "custom" | "path" | "package-manager"
} | null>
export function resolveNpmRuntime(): Promise<{
  node: string
  script: string
  wrapper: string
} | null>
export function formatCliFailure(
  result: { code: number; stdout?: string; stderr?: string },
  label?: string
): string

export { inspectSkills } from "../project-skill-inventory.mjs"
