import test from "node:test"
import assert from "node:assert/strict"
import { gunzipSync } from "node:zlib"
import { createServer } from "node:http"
import { WebSocketServer } from "ws"
import {
  createTunnelManager,
  rewriteCssText,
  rewriteHtmlText,
  rewriteRootPath,
  validateLoopbackTarget,
} from "./tunnel.mjs"

function createMemoryStorage() {
  const store = new Map()
  const secretStore = new Map()
  return {
    storage: {
      async readJson(file, fallback) {
        return store.has(file)
          ? structuredClone(store.get(file))
          : structuredClone(fallback)
      },
      async updateJson(file, _current, _rev, updater) {
        const next = updater(store.get(file))
        store.set(file, structuredClone(next))
        return next
      },
    },
    secrets: {
      async getGroup(id) {
        return secretStore.get(id) ?? null
      },
      async setGroup(id, value) {
        secretStore.set(id, structuredClone(value))
      },
    },
  }
}

async function createBroker(t) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost")
    const id = url.pathname.split("/").at(-1)
    if (
      req.method !== "POST" ||
      url.pathname !== "/moon/tunnel/v1/response/" + id ||
      req.headers.authorization !== "Bearer upload-" + id
    ) {
      res.writeHead(403).end()
      return
    }
    const peer = [...wss.clients].find(
      (socket) => socket.serverId === url.searchParams.get("serverId")
    )
    if (!peer) return res.writeHead(404).end()
    const chunks = []
    try {
      for await (const data of req) {
        if (!chunks.length) peer.emit("uploadStart", id)
        chunks.push(data)
      }
    } catch {
      res.destroy()
      return
    }
    peer.emit("upload", id, Buffer.concat(chunks))
    res.writeHead(204).end()
  })
  const wss = new WebSocketServer({ server })
  wss.on("connection", (peer, req) => {
    peer.serverId = new URL(req.url, "http://localhost").searchParams.get(
      "serverId"
    )
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => {
    for (const peer of wss.clients) peer.terminate()
    wss.close()
    server.close()
    server.closeAllConnections()
  })
  return wss
}

async function sendTunnelRequest(ws, frame) {
  const id = frame.id || "req-1"
  const result = new Promise((resolve, reject) => {
    let start
    const chunks = []
    let uploaded
    const timer = setTimeout(() => finish("timeout: " + id), 10000)
    const closed = () => finish("broker disconnected")
    const finish = (error) => {
      clearTimeout(timer)
      ws.off("close", closed)
      ws.off("message", onMessage)
      ws.off("upload", onUpload)
      if (error) return reject(new Error(error))
      const bytes = uploaded ?? Buffer.concat(chunks)
      resolve({
        stream: Boolean(start?.stream),
        bytes,
        status: start?.status ?? 0,
        headers: start?.headers ?? {},
        body: bytes.toString("utf8"),
      })
    }
    const onUpload = (requestId, data) => {
      if (requestId !== id) return
      uploaded = data
      if (start?.stream) finish()
    }
    const onMessage = (raw) => {
      const msg = JSON.parse(raw.toString("utf8"))
      if (msg.id !== id) return
      if (msg.type === "res_start") {
        start = msg
        if (msg.stream && uploaded) finish()
      } else if (msg.type === "res_chunk")
        chunks.push(Buffer.from(msg.data, "base64"))
      else if (msg.type === "res_end")
        finish(
          msg.error || (start?.stream ? "unexpected stream end" : undefined)
        )
    }
    ws.once("close", closed)
    ws.on("upload", onUpload)
    ws.on("message", onMessage)
  })
  ws.send(
    JSON.stringify({
      type: "req_start",
      uploadToken: "upload-" + id,
      ...frame,
      id,
    })
  )
  if (frame.body) {
    ws.send(
      JSON.stringify({
        type: "req_chunk",
        id,
        data: Buffer.from(frame.body, "utf8").toString("base64"),
      })
    )
  }
  ws.send(JSON.stringify({ type: "req_end", id }))
  return result
}

test("validateLoopbackTarget enforces loopback HTTP only", () => {
  assert.equal(
    validateLoopbackTarget("http://127.0.0.1:3000/"),
    "http://127.0.0.1:3000"
  )
  assert.equal(
    validateLoopbackTarget("http://localhost:8080/api/"),
    "http://localhost:8080/api"
  )
  assert.throws(() => validateLoopbackTarget("http://192.168.1.5:3000"))
  assert.throws(() => validateLoopbackTarget("https://example.com"))
})

test("tunnel closed loop: web share-key unlock, HMAC cookie, redirect rewrite, and MCP bearer", async (t) => {
  // 1. Local mock HTTP target (serves both /mcp and web routes).
  const localApp = createServer((req, res) => {
    if (req.url === "/mcp") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          host: req.headers.host,
          auth: req.headers.authorization || "",
        })
      )
      return
    }
    if (req.url === "/go-dash") {
      res.writeHead(302, {
        location: "/dashboard",
        "set-cookie": "app_sid=abc123; Path=/; HttpOnly",
      })
      res.end()
      return
    }
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
    res.end(`ok:${req.url}:cookie=${req.headers.cookie || ""}`)
  })
  await new Promise((resolve) => localApp.listen(0, "127.0.0.1", resolve))
  const localPort = localApp.address().port
  t.after(() => localApp.close())

  const wss = await createBroker(t)
  const wsPort = wss.address().port

  let serverSideSocket
  const connected = new Promise((resolve) => {
    wss.on("connection", (socket) => {
      serverSideSocket = socket
      socket.on("message", (raw) => {
        if (JSON.parse(raw).type === "register") {
          socket.send(JSON.stringify({ type: "registered" }))
          resolve(socket)
        }
      })
    })
  })

  const mem = createMemoryStorage()
  const manager = createTunnelManager({
    ...mem,
    mcpGatewayStatus: async () => ({
      url: `http://127.0.0.1:${localPort}/mcp`,
      running: true,
      enabled: true,
    }),
    getContext: () => ({
      enabled: true,
      origin: `http://127.0.0.1:${wsPort}`,
      serverId: "moon-srv-1",
    }),
  })
  t.after(() => manager.close())

  let st = await manager.status()
  st = await manager.configureMcp({ enabled: true, revision: st.revision })
  st = await manager.saveMount({
    revision: st.revision,
    name: "web",
    targetUrl: `http://127.0.0.1:${localPort}`,
    enabled: true,
    accessToken: "secret-key-999",
    description: "本地开发站",
  })
  await connected
  for (let i = 0; i < 50 && !st.online; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    st = await manager.status()
  }
  const link = new URL(st.mounts[0].publicUrl)
  assert.equal(link.origin, `http://127.0.0.1:${wsPort}`)
  assert.equal(link.search, "")
  const prefix = link.pathname.slice(0, -1)

  // A. Browser GET without key -> HTML unlock page (401)
  const unlockRes = await sendTunnelRequest(serverSideSocket, {
    id: "r-unlock",
    service: "web",
    method: "GET",
    path: "/",
    headers: { accept: ["text/html"] },
  })
  assert.equal(unlockRes.status, 401)
  assert.match(unlockRes.body, /_moon_tunnel_key/)

  // B. API GET without key -> JSON 401
  const apiRes = await sendTunnelRequest(serverSideSocket, {
    id: "r-api",
    service: "web",
    method: "GET",
    path: "/api/data",
    headers: { accept: ["application/json"] },
  })
  assert.equal(apiRes.status, 401)

  // C. Browser form POST -> 303 clean redirect + HttpOnly cookie
  const keyRes = await sendTunnelRequest(serverSideSocket, {
    id: "r-key",
    service: "web",
    method: "POST",
    path: "/",
    body: "_moon_tunnel_key=secret-key-999",
    headers: {
      "content-type": ["application/x-www-form-urlencoded"],
      accept: ["text/html"],
    },
  })
  assert.equal(keyRes.status, 303)
  assert.equal(keyRes.headers.location?.[0], prefix + "/")
  const setCookie = keyRes.headers["set-cookie"]?.[0] || ""
  assert.match(setCookie, /moon_tunnel_key=/)
  assert.match(setCookie, new RegExp("Path=" + prefix))
  const cookiePair = setCookie.split(";")[0]

  // D. Subsequent GET with Cookie -> 200 OK & tunnel cookie stripped from local app
  const authedRes = await sendTunnelRequest(serverSideSocket, {
    id: "r-authed",
    service: "web",
    method: "GET",
    path: "/hello",
    headers: { cookie: [cookiePair] },
  })
  assert.equal(authedRes.status, 200)
  assert.equal(authedRes.body, "ok:/hello:cookie=")

  // E. Local redirect + Set-Cookie path rewriting under mount prefix
  const redirRes = await sendTunnelRequest(serverSideSocket, {
    id: "r-redir",
    service: "web",
    method: "GET",
    path: "/go-dash",
    headers: { cookie: [cookiePair] },
  })
  assert.equal(redirRes.status, 302)
  assert.equal(redirRes.headers.location?.[0], prefix + "/dashboard")
  assert.match(
    redirRes.headers["set-cookie"]?.[0] || "",
    new RegExp("Path=" + prefix)
  )

  // F. Built-in MCP mount forwards Bearer header & rewrites Host
  const mcpRes = await sendTunnelRequest(serverSideSocket, {
    id: "r-mcp",
    service: "mcp",
    method: "POST",
    path: "/",
    headers: {
      authorization: ["Bearer mcp-agent-token"],
      "content-type": ["application/json"],
    },
    body: "{}",
  })
  assert.equal(mcpRes.status, 200)
  const mcpPayload = JSON.parse(mcpRes.body)
  assert.equal(mcpPayload.host, `127.0.0.1:${localPort}`)
  assert.equal(mcpPayload.auth, "Bearer mcp-agent-token")
  const direct = new URL(st.mounts[0].shareUrl)
  assert.equal(direct.searchParams.get("__moon_key"), "secret-key-999")
  const legacy = await sendTunnelRequest(serverSideSocket, {
    id: "legacy",
    service: "web",
    method: "GET",
    path: "/invite?token=app%20value&key=secret-key-999&key=business",
    headers: { accept: ["text/html"] },
  })
  assert.equal(
    legacy.headers.location[0],
    prefix + "/invite?token=app%20value&key=business"
  )
  for (const [auth, expected] of [
    ["Bearer business", "Bearer business"],
    ["Bearer secret-key-999", ""],
  ]) {
    const response = await sendTunnelRequest(serverSideSocket, {
      id: "app-auth-" + expected,
      service: "web",
      method: "GET",
      path: "/mcp",
      headers: { cookie: [cookiePair], authorization: [auth] },
    })
    assert.equal(JSON.parse(response.body).auth, expected)
  }
  const unlocked = await sendTunnelRequest(serverSideSocket, {
    id: "direct",
    service: "web",
    method: "GET",
    path: "/" + direct.search,
    headers: { accept: ["text/html"] },
  })
  assert.equal(unlocked.status, 302)
  assert.equal(unlocked.headers.location[0], prefix + "/")
  const mcpQuery = await sendTunnelRequest(serverSideSocket, {
    id: "query",
    service: "mcp",
    method: "POST",
    path: "/?key=abc",
    headers: {},
    body: "{}",
  })
  assert.equal(JSON.parse(mcpQuery.body).auth, "Bearer abc")
  st = await manager.saveMount({
    ...st.mounts[0],
    revision: st.revision,
    accessToken: "",
  })
  assert.equal(st.mounts[0].shareUrl, st.mounts[0].publicUrl)
  const open = await sendTunnelRequest(serverSideSocket, {
    id: "open",
    service: "web",
    method: "GET",
    path: "/hello",
    headers: {},
  })
  assert.equal(open.status, 200)
})

test("rewriteHtmlText and rewriteCssText prefix root-absolute assets and inject runtime shim", () => {
  const base = "/moon/t/abc123/parking"
  assert.equal(rewriteRootPath("/assets/app.js", base), `${base}/assets/app.js`)
  assert.equal(
    rewriteRootPath("//cdn.example.com/a.js", base),
    "//cdn.example.com/a.js"
  )
  assert.equal(
    rewriteRootPath(`${base}/assets/app.js`, base),
    `${base}/assets/app.js`
  )

  const app = new URL("http://127.0.0.1:3000/admin")
  assert.equal(
    rewriteRootPath("http://localhost:3000/admin/login?next=x#tab", base, app),
    base + "/login?next=x#tab"
  )
  assert.equal(
    rewriteRootPath("/admin/assets/a.js", base, app),
    base + "/assets/a.js"
  )
  assert.equal(
    rewriteRootPath("/administrator", base, app),
    base + "/administrator"
  )
  assert.equal(
    rewriteRootPath("https://example.org/login", base, app),
    "https://example.org/login"
  )
  const css = `body{background:url("/bg.png")}@import '/theme.css';`
  assert.equal(
    rewriteCssText(css, base),
    `body{background:url("${base}/bg.png")}@import '${base}/theme.css';`
  )

  const html = `<!doctype html><html><head><title>App</title><script type="module" src="/assets/index.js"></script><link rel="stylesheet" href="/assets/index.css"><style>.a{background:url(/img/a.svg)}</style></head><body><img src="/logo.png" srcset="/a.png 1x, /b.png 2x"></body></html>`
  const rewritten = rewriteHtmlText(html, base)
  assert.match(rewritten, /<head><script data-moon-tunnel-shim="1">/)
  assert.match(rewritten, new RegExp(`src="${base}/assets/index\\.js"`))
  assert.match(rewritten, new RegExp(`href="${base}/assets/index\\.css"`))
  assert.match(rewritten, new RegExp(`url\\(${base}/img/a\\.svg\\)`))
  assert.match(
    rewritten,
    new RegExp(`srcset="${base}/a\\.png 1x, ${base}/b\\.png 2x"`)
  )
})

test("native imports stay inside the mount before the first module", () => {
  const base = "/moon/t/host/web"
  const target = new URL("http://localhost:5173/app/")
  const html = rewriteHtmlText(
    '<head><script type="module">import "/@react-refresh"</script></head>',
    base,
    target
  )
  const map = html.match(/<script type="importmap"[^>]*>(.*?)<\/script>/)
  assert.ok(map && html.indexOf(map[0]) < html.indexOf('type="module"'))
  const { imports } = JSON.parse(map[1])
  for (const key of [
    "/",
    base + "/",
    "/app/",
    target.origin + "/",
    target.href,
  ]) {
    assert.equal(imports[key], base + "/")
  }
})

test("site import maps keep their precedence, scopes and null entries", () => {
  const base = "/moon/t/host/web"
  const site = {
    imports: {
      "/": "/vendor/",
      lib: "/lib.js",
      remote: "https://cdn.example/lib.js",
      blocked: null,
    },
    scopes: { "/src/": { lib: "/local.js" } },
  }
  const html = rewriteHtmlText(
    `<head><!-- <script type="importmap">{}</script> --><script type="importmap">${JSON.stringify(site)}</script><script type="module"></script></head>`,
    base
  )
  assert.ok(!html.includes("data-moon-tunnel-importmap"))
  const map = html.match(/--><script type="importmap">(.*?)<\/script>/)
  assert.ok(map)
  assert.deepEqual(JSON.parse(map[1]), {
    imports: {
      ...site.imports,
      "/": base + "/vendor/",
      [base + "/"]: base + "/",
      lib: base + "/lib.js",
    },
    scopes: { [base + "/src/"]: { lib: base + "/local.js" } },
  })
})

test("late or malformed maps cannot suppress the early fallback", () => {
  for (const body of [
    '<script type="module"></script><script type="importmap">{}</script>',
    '<script type="importmap">invalid</script>',
  ]) {
    const html = rewriteHtmlText(
      "<head>" + body + "</head>",
      "/moon/t/host/web"
    )
    assert.ok(html.includes("data-moon-tunnel-importmap"))
    assert.ok(html.endsWith(body + "</head>"))
  }
})

test("tunnel rewrites proxied 2xx text/html and text/css responses", async (t) => {
  const cancelled = Promise.withResolvers()
  const large = "x".repeat(128 * 1024 + 1)
  const html = '<img src="/asset">'
  const local = createServer((req, res) => {
    if (req.url === "/cancel") {
      res.once("close", () => cancelled.resolve())
      res.write("pending")
      return
    }
    if (req.url === "/large") {
      res.setHeader("Content-Type", "text/plain")
      res.setHeader("Vary", "Origin")
      res.setHeader("Content-Length", large.length)
      return res.end(large)
    }
    if (req.url === "/unknown" || req.url === "/events") {
      if (req.url === "/events")
        res.setHeader("Content-Type", "text/event-stream")
      res.write("data: ok")
      return res.end("\n\n")
    }
    if (req.url === "/overflow") {
      res.setHeader("Content-Type", "text/html")
      res.write(html)
      for (let i = 0; i < 64; i++) res.write(large)
      return res.end("tail")
    }
    if (req.url === "/original" || req.url === "/protected") {
      res.setHeader("Content-Type", "text/html")
      if (req.url === "/protected")
        res.setHeader("Cache-Control", "no-transform")
      return res.end(html + large)
    }
    if (req.url === "/app.css") {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8" })
      res.end(`.hero{background:url(/img/hero.png)}`)
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(
      `<!doctype html><html><head><script src="/assets/main.js"></script></head><body>ok</body></html>`
    )
  })
  await new Promise((resolve) => local.listen(0, "127.0.0.1", resolve))
  t.after(() => local.close())
  const localPort = /** @type {import("node:net").AddressInfo} */ (
    local.address()
  ).port

  const wss = await createBroker(t)
  const wssPort = /** @type {import("node:net").AddressInfo} */ (wss.address())
    .port

  let serverSideSocket
  const connected = new Promise((resolve) => {
    wss.once("connection", (ws) => {
      serverSideSocket = ws
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString("utf8"))
        if (frame.type === "register") {
          ws.send(
            JSON.stringify({ type: "registered", services: frame.services })
          )
          resolve()
        }
      })
    })
  })

  const mem = createMemoryStorage()
  const manager = createTunnelManager({
    ...mem,
    getContext: () => ({
      enabled: true,
      origin: `http://127.0.0.1:${wssPort}`,
      serverId: "test-server",
    }),
    mcpGatewayStatus: async () => ({
      enabled: false,
      running: false,
      url: "http://127.0.0.1:0/mcp",
    }),
  })
  t.after(() => manager.close())

  let st = await manager.status()
  st = await manager.saveMount({
    revision: st.revision,
    name: "spa",
    targetUrl: `http://127.0.0.1:${localPort}`,
    enabled: true,
    accessToken: "",
  })
  await connected
  for (let i = 0; i < 50 && !st.online; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    st = await manager.status()
  }
  const basePath = new URL(st.mounts[0].publicUrl).pathname.replace(/\/$/, "")

  const htmlRes = await sendTunnelRequest(serverSideSocket, {
    id: "html-1",
    service: "spa",
    method: "GET",
    path: "/",
    headers: {},
  })
  assert.equal(htmlRes.status, 200)
  assert.match(htmlRes.body, new RegExp(`src="${basePath}/assets/main\\.js"`))
  assert.match(htmlRes.body, /data-moon-tunnel-shim="1"/)

  const cssRes = await sendTunnelRequest(serverSideSocket, {
    id: "css-1",
    service: "spa",
    method: "GET",
    path: "/app.css",
    headers: {},
  })
  assert.equal(cssRes.status, 200)
  assert.equal(cssRes.body, `.hero{background:url(${basePath}/img/hero.png)}`)

  assert.equal(cssRes.stream, false)
  let seq = 0
  const request = (path, options = {}) =>
    sendTunnelRequest(serverSideSocket, {
      id: path.slice(1) + ++seq,
      service: "spa",
      method: "GET",
      path,
      ...options,
    })
  const gzip = { "Accept-Encoding": ["gzip"] }
  const compressed = await request("/large", { headers: gzip })
  assert.equal(compressed.stream, true)
  assert.equal(compressed.headers["content-encoding"][0], "gzip")
  assert.equal(gunzipSync(compressed.bytes).toString(), large)
  for (const value of ["gzip;q=0", "gzip;q=bad", "gzip;level=1;q=0"]) {
    const plain = await request("/large", {
      headers: { "accept-encoding": [value] },
    })
    assert.equal(plain.stream, true)
    assert.equal(plain.headers["content-encoding"], undefined)
    assert.deepEqual(plain.headers.vary, ["Origin", "Accept-Encoding"])
    assert.equal(plain.body, large)
  }
  const legacy = await request("/large", { uploadToken: undefined })
  assert.equal(legacy.stream, false)
  assert.equal(legacy.body, large)
  const unknown = await request("/unknown")
  assert.equal(unknown.stream, true)
  assert.equal(unknown.body, "data: ok\n\n")
  const events = await request("/events", { headers: gzip })
  assert.equal(events.stream, false)
  assert.equal(events.body, unknown.body)
  for (const path of ["/original", "/protected"]) {
    const headers =
      path === "/original"
        ? { ...gzip, "Cache-Control": ["no-transform"] }
        : gzip
    const original = await request(path, { headers })
    assert.equal(original.headers["content-encoding"], undefined)
    assert.equal(original.body, html + large)
  }
  const overflow = await request("/overflow")
  assert.equal(overflow.stream, true)
  assert.equal(overflow.body, html + large.repeat(64) + "tail")
  await assert.rejects(
    request("/large", { uploadToken: "invalid", id: "rejected" }),
    /上游响应中断/
  )
  const abortUpload = (id) => {
    if (id === "cancel")
      serverSideSocket.send(JSON.stringify({ type: "abort", id }))
  }
  serverSideSocket.on("uploadStart", abortUpload)
  const timer = setTimeout(
    () => cancelled.reject(new Error("upstream still open")),
    5000
  )
  try {
    serverSideSocket.send(
      JSON.stringify({
        type: "req_start",
        id: "cancel",
        service: "spa",
        path: "/cancel",
        uploadToken: "upload-cancel",
      })
    )
    serverSideSocket.send(JSON.stringify({ type: "req_end", id: "cancel" }))
    await cancelled.promise
  } finally {
    clearTimeout(timer)
    serverSideSocket.off("uploadStart", abortUpload)
  }
})
