import { mkdir } from "node:fs/promises"
import { join, resolve } from "node:path"
import { replaceJson } from "../backend/atomic-file.mjs"

const root = resolve(import.meta.dirname, "../.dev/official-runtime")
await mkdir(root, { recursive: true })
await replaceJson(join(root, "current.json"), {
  web: {},
  app: {},
  workbench: "",
})
