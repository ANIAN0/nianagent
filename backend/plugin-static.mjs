import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { createServer } from "node:http"
import { extname } from "node:path"
import { inside } from "./plugin-builds.mjs"

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
}

export class PluginStaticServices {
  #servers = new Map()

  async open(id, buildId, root) {
    const key = `${id}:${buildId}:${root}`
    const existing = this.#servers.get(key)
    if (existing) return existing.ready
    const server = createServer(async (request, response) => {
      if (
        request.headers.host !== `127.0.0.1:${server.address()?.port}` ||
        !["GET", "HEAD"].includes(request.method)
      ) {
        response.writeHead(404).end()
        return
      }
      try {
        const encoded = (request.url || "/").split("?", 1)[0]
        const path = decodeURIComponent(encoded).replace(/^\/+/, "")
        if (
          path.includes("\\") ||
          path.split("/").some((segment) => segment.startsWith("."))
        )
          throw new Error("路径不可访问。")
        const local = !path || path.endsWith("/") ? `${path}index.html` : path
        const file = await inside(root, local).catch(async () => {
          if (extname(local)) throw new Error("静态文件不存在。")
          return inside(root, `${local}.html`).catch(() =>
            inside(root, `${local}/index.html`)
          )
        })
        const { size } = await stat(file)
        response.writeHead(200, {
          "content-type":
            mime[extname(file).toLowerCase()] || "application/octet-stream",
          "content-length": size,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        })
        if (request.method === "HEAD") response.end()
        else {
          const stream = createReadStream(file)
          response.once("close", () => stream.destroy())
          stream.on("error", () => response.destroy())
          stream.pipe(response)
        }
      } catch {
        response.writeHead(404).end()
      }
    })
    const ready = new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => {
        server.unref()
        resolve(`http://127.0.0.1:${server.address().port}/`)
      })
    })
    this.#servers.set(key, { id, buildId, server, ready })
    try {
      return await ready
    } catch (error) {
      this.#servers.delete(key)
      throw error
    }
  }

  async retire(id, keepBuildId) {
    const retiring = []
    for (const [key, item] of this.#servers) {
      if (
        (id && item.id !== id) ||
        (keepBuildId && item.buildId === keepBuildId)
      )
        continue
      this.#servers.delete(key)
      retiring.push(
        item.ready.then(
          () =>
            new Promise((resolve) => {
              item.server.close(resolve)
              item.server.closeAllConnections()
            }),
          () => {}
        )
      )
    }
    await Promise.all(retiring)
  }
}
