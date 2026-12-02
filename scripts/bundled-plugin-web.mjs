import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import { build } from "vite"
import { moonPluginWeb } from "../packages/plugin-sdk/vite.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const bundled = ["logs", "mcp-service", "remote-access"]

const sourceDirectory = (id) => join(root, "backend", "plugins", id, "web-app")

async function webBuild(
  id,
  directory,
  { watch = false, sourcemap = false } = {}
) {
  return build({
    root: sourceDirectory(id),
    configFile: false,
    logLevel: "warn",
    plugins: [
      tailwindcss(),
      moonPluginWeb({
        id,
        entry: join(sourceDirectory(id), "web.tsx"),
        directory,
        sourcemap,
      }),
    ],
    build: { watch: watch ? {} : null },
  })
}

export async function assembleBundledPluginWeb(output) {
  const stagingRoot = join(root, ".dev")
  await mkdir(stagingRoot, { recursive: true })
  for (const id of bundled) {
    const stage = await mkdtemp(join(stagingRoot, `moon-builtin-${id}-`))
    try {
      await webBuild(id, stage)
      const ready = JSON.parse(
        await readFile(join(stage, ".moon-ready.json"), "utf8")
      )
      const source = sourceDirectory(id)
      const metadata = JSON.parse(
        await readFile(join(source, "package.json"), "utf8")
      )
      const published = {
        ...metadata,
        moon: {
          ...metadata.moon,
          buildId: ready.buildId,
          web: ready.web,
          ...(ready.style && { style: ready.style }),
        },
      }
      const directory = join(output, "official-plugins", id)
      await mkdir(dirname(directory), { recursive: true })
      await mkdir(directory)
      await cp(
        join(stage, ready.directory, ready.web),
        join(directory, ready.web)
      )
      if (ready.style)
        await cp(
          join(stage, ready.directory, ready.style),
          join(directory, ready.style)
        )
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify(published, null, 2)
      )
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const id = process.argv[2]
  if (!bundled.includes(id)) throw new Error("请选择一个同仓基础设施插件前端。")
  await webBuild(id, sourceDirectory(id), {
    watch: process.argv.includes("--watch"),
    sourcemap: true,
  })
}
