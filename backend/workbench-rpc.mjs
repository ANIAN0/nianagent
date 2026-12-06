import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import { readJsonBody } from "./http-body.mjs"
import { publicFailure } from "./operation-issue.mjs"
import { withRequestContext } from "./request-context.mjs"

const path = "/pluginCall"
const pluginIdentifier = /^[a-z][a-z0-9-]{0,63}$/

export async function startWorkbenchRpc(call) {
  const token = randomBytes(32).toString("base64url")
  const expected = Buffer.from(token)
  let closed = false
  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      if (!res.destroyed)
        res
          .writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          })
          .end(JSON.stringify(body))
    }
    const auth = Buffer.from(String(req.headers["x-moon-core-rpc-token"] ?? ""))
    if (
      closed ||
      req.headers.origin !== undefined ||
      req.headers.host !== `127.0.0.1:${server.address()?.port}` ||
      auth.length !== expected.length ||
      !timingSafeEqual(auth, expected)
    )
      return reply(403, { error: "核心工作台 RPC 访问被拒绝。" })

    const url = URL.parse(req.url, "http://127.0.0.1")
    if (req.method !== "POST" || url?.pathname !== path)
      return reply(404, { error: "未知的工作台 RPC 入口。" })
    if (
      req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !==
      "application/json"
    )
      return reply(415, { error: "插件操作需要 JSON 请求体。" })
    const id = url.searchParams.get("id")
    const operation = url.searchParams.get("operation")
    if (
      !pluginIdentifier.test(id ?? "") ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(operation ?? "")
    )
      return reply(400, { error: "插件或操作标识无效。" })

    const controller = new AbortController()
    res.once("close", () => {
      if (!res.writableEnded) controller.abort()
    })
    let payload
    try {
      payload = JSON.stringify(await readJsonBody(req, 16 * 1024 * 1024))
    } catch {
      return reply(400, { error: "插件操作请求体无效或超过 16 MiB。" })
    }
    try {
      const result = await withRequestContext(
        { source: "local", clientId: "workbench" },
        () => call(id, operation, payload, controller.signal)
      )
      if (result === undefined)
        return reply(404, { error: "插件未启用或协议版本不兼容。" })
      reply(200, { result })
    } catch (error) {
      reply(400, publicFailure(error, "pluginCall", controller.signal.aborted))
    }
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  return {
    env: {
      MOON_CORE_RPC_URL: `http://127.0.0.1:${server.address().port}${path}`,
      MOON_CORE_RPC_TOKEN: token,
    },
    close() {
      if (closed) return
      closed = true
      server.close()
      server.closeAllConnections()
    },
  }
}
