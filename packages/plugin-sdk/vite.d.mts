import type { Plugin } from "vite"

export type PluginBuildOptions = {
  id: string
  entry: string
  directory?: string
  sourcemap?: boolean
  application?: string
}
export function moonPluginWeb(options: PluginBuildOptions): Plugin
