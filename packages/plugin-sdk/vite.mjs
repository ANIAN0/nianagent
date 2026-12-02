import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"

const reactModules = new Set([
  "react",
  "react-dom",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
])
const prefix = "\0moon-runtime:"

async function writeJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(value), { flag: "wx" })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

export function moonPluginWeb({
  id,
  entry,
  directory,
  application,
  sourcemap = true,
}) {
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(id))
    throw new Error("Moon 插件 ID 无效。")
  let root
  let require
  let diagnostic
  let applicationSource
  let previousApplication
  const recordError = async (error) => {
    if (!error || !diagnostic) return
    const location =
      error.loc &&
      `${error.loc.file || error.id || ""}:${error.loc.line}:${error.loc.column}`
    const message = [location || error.id, error.message, error.frame]
      .filter(Boolean)
      .join("\n")
    await writeJson(diagnostic, { message, at: new Date().toISOString() })
  }
  return {
    name: "moon-plugin-web",
    enforce: "pre",
    apply: "build",
    config(config) {
      const source = resolve(directory || config.root || process.cwd(), entry)
      return {
        oxc: { jsx: { runtime: "automatic" } },
        build: {
          write: false,
          target: "chrome131",
          sourcemap: sourcemap ? "inline" : false,
          cssCodeSplit: false,
          assetsInlineLimit: () => true,
          lib: {
            entry: source,
            formats: ["es"],
            fileName: () => "index.mjs",
            cssFileName: "styles",
          },
          rolldownOptions: { output: { inlineDynamicImports: true } },
        },
      }
    },
    configResolved(config) {
      root = resolve(directory || config.root)
      require = createRequire(join(root, "package.json"))
      diagnostic = join(root, ".moon-build-error.json")
      applicationSource = application && resolve(root, application)
    },
    buildStart() {
      if (applicationSource) this.addWatchFile(applicationSource)
      this.addWatchFile(join(root, "package.json"))
    },
    resolveId(source) {
      if (reactModules.has(source)) return prefix + source
    },
    load(moduleId) {
      if (!moduleId.startsWith(prefix)) return
      const name = moduleId.slice(prefix.length)
      const exports = Object.keys(require(name)).filter(
        (key) => key !== "default" && /^[A-Za-z_$][\w$]*$/.test(key)
      )
      return [
        `const shared = globalThis.__MOON_PLUGIN_RUNTIME__[${JSON.stringify(name)}];`,
        "export default shared.default ?? shared;",
        ...exports.map((key) => `export const ${key} = shared.${key};`),
      ].join("\n")
    },
    buildEnd: recordError,
    renderError: recordError,
    generateBundle: {
      order: "post",
      async handler(_output, bundle) {
        const files = Object.values(bundle)
        const script = files.find(
          (file) => file.type === "chunk" && file.isEntry
        )
        const style = files.find(
          (file) => file.type === "asset" && file.fileName.endsWith(".css")
        )
        if (
          !script ||
          script.imports.length ||
          script.dynamicImports.length ||
          files.some((file) => file !== script && file !== style)
        )
          throw new Error(
            "Moon 前端须输出单一可执行模块与可选 CSS，依赖和资源须内联。"
          )
        const buildId = `${Date.now()}-${randomUUID().slice(0, 12)}`
        const directory = `.moon-builds/${buildId}`
        const destination = join(root, directory)
        const staging = join(root, ".moon-builds", `.incoming-${buildId}`)
        await mkdir(staging, { recursive: true })
        let renamed = false
        try {
          const app = applicationSource && (await readFile(applicationSource))
          const changedEntries = ["web"]
          if (app) {
            if (!previousApplication?.equals(app)) changedEntries.push("app")
            await writeFile(join(staging, "app.mjs"), app)
          }
          await writeFile(join(staging, "index.mjs"), script.code)
          if (style) {
            const css = Buffer.from(style.source)
              .toString("utf8")
              .replace(/^\s*@charset\s+["'][^"']+["'];/i, "")
            if (/@import\b/i.test(css))
              throw new Error("Moon 插件 CSS 须在构建时内联所有 @import。")
            await writeFile(
              join(staging, "styles.css"),
              `@scope ([data-moon-plugin-root="${id}"]) {\n${css}\n}\n`
            )
          }
          await writeFile(join(staging, ".moon-generated"), buildId)
          await rename(staging, destination)
          renamed = true
          await rm(diagnostic, { force: true })
          await writeJson(join(root, ".moon-ready.json"), {
            buildId,
            directory,
            web: "index.mjs",
            ...(style ? { style: "styles.css" } : {}),
            ...(app ? { app: "app.mjs" } : {}),
            changedEntries,
          })
          previousApplication = app
        } catch (error) {
          await rm(renamed ? destination : staging, {
            recursive: true,
            force: true,
          })
          await recordError(error)
          throw error
        }
      },
    },
  }
}
