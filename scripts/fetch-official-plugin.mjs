import { readFile } from "node:fs/promises"
import { resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { fetchPinnedPlugin } from "../backend/plugin-artifacts.mjs"
const root = resolve(import.meta.dirname, "..")
const registered = JSON.parse(
  await readFile(join(root, "official-plugin-releases.json"), "utf8")
)
export const officialPluginPins = Object.freeze(registered.plugins)
export const officialPluginBackendPins = Object.freeze(
  registered.backends || {}
)
export function fetchOfficialPlugin(id, destination, kind = "plugin") {
  const pins =
    kind === "backend" ? officialPluginBackendPins : officialPluginPins
  return fetchPinnedPlugin(pins[id], id, destination, kind, true)
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(
    await fetchOfficialPlugin(process.argv[2], process.argv[3], process.argv[4])
  )
