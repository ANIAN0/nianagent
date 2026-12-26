export declare const MOON_PROJECT_CONFIG_FILE = ".moon-project.json"

export interface MoonProjectInheritance {
  instructions: boolean
  skills: boolean
  mcp: boolean
}

export interface MoonProjectConfig {
  exists: boolean
  version: number
  purpose: string
  inheritGlobal: MoonProjectInheritance & Record<string, unknown>
  [extension: string]: unknown
}

export interface MoonProjectConfigPatch {
  purpose?: string
  inheritGlobal?: Partial<MoonProjectInheritance>
}

export declare function normalizeMoonProjectConfig(raw: unknown): MoonProjectConfig

export declare function resolveEffectiveProjectContext(
  config: Pick<MoonProjectConfig, "exists" | "inheritGlobal">
): MoonProjectInheritance

export declare function readMoonProjectConfig(
  projectDir: string
): Promise<MoonProjectConfig>

export declare function mergeMoonProjectConfig(
  projectDir: string,
  patch?: MoonProjectConfigPatch
): Promise<MoonProjectConfig>
