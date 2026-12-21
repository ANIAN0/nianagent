import { maxSelectedTools } from "./mcp-gateway-contract.mjs"
import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import {
  createMcpHandler,
  Server,
  isLegacyRequest,
  isInitializeRequest,
  CLIENT_INFO_META_KEY,
} from "@modelcontextprotocol/server"
import {
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
  localhostHostValidation,
  localhostOriginValidation,
} from "@modelcontextprotocol/node"
import { join } from "node:path"
import { mkdir } from "node:fs/promises"
import { redactSensitive } from "./redact.mjs"
import { createPluginStorage } from "./plugin-storage.mjs"
import { createPluginScope } from "./plugin-scope.mjs"
import {
  activeCredential,
  authenticate,
  loadRegistry,
  registerAgent,
  revokeCredential,
  rotateActor,
  summarize,
} from "./mcp-gateway-identity.mjs"

const MAX_REQUEST_BYTES = 8 * 1024 * 1024
const MAX_SESSIONS_PER_CREDENTIAL = 8

const clientName = (name) =>
  typeof name === "string" && /^[\p{L}\p{N}_. -]{1,64}$/u.test(name)
    ? name
    : "未提供"
export async function activate(host, { startListening = true } = {}) {
  const scope = host.scope ?? createPluginScope().scope
  const storage = host.storage ?? createPluginStorage(host.directory).storage
  const settingsFile = "settings.json"
  let settings = await storage.readJson(
    settingsFile,
    {
      revision: 0,
      port: 19826,
      selected: [],
    },
    "MCP 服务"
  )
  if (
    !Number.isSafeInteger(settings.revision) ||
    !Number.isInteger(settings.port) ||
    settings.port < 1024 ||
    settings.port > 65535 ||
    !Array.isArray(settings.selected) ||
    settings.selected.length > maxSelectedTools ||
    settings.selected.some((item) => typeof item !== "string")
  )
    throw new Error("MCP 服务配置无效，原文件保留。")
  settings = { ...settings, enabled: settings.enabled === true }
  const registry = await loadRegistry(host.directory)
  const principalContext = new AsyncLocalStorage()
  let listener,
    issue = "",
    closed = false,
    frozen = false,
    changing,
    protocolClosing,
    closing
  const lifecycle = new AbortController()
  const sessions = new Map(),
    pending = new Map(),
    sockets = new Set()
  const event = (status, error = "", extra = {}) =>
    host.logs.append({
      source: "mcp",
      plugin: "mcp-service",
      status,
      error,
      ...extra,
    })
  const allowed = (name) =>
    !closed &&
    !frozen &&
    settings.enabled &&
    host.isActive() &&
    settings.selected.includes(name)
  const catalog = () =>
    host.sharedTools
      .list()
      .filter(
        (tool) =>
          tool.available !== false && settings.selected.includes(tool.name)
      )
  const validPrincipal = (principal) =>
    registry.credentials.some(
      (item) =>
        item.credentialId === principal.credentialId &&
        item.actorId === principal.actorId &&
        !item.revokedAt
    )
  const execute = async (request, ctx, server) => {
    const principal = principalContext.getStore()
    const descriptor = catalog().find(
      (tool) => tool.name === request.params.name
    )
    if (!principal) {
      void event("rejected", "工具调用缺少身份上下文。")
      return {
        isError: true,
        content: [
          { type: "text", text: "身份上下文缺失（identity_denied）。" },
        ],
      }
    }
    // 撤销接受边界（Q10）：执行前以登记表现值复核凭据有效性；
    // 撤销已持久化后不再有新的领域接受；已在途调用按原生命周期收尾，不伪造回滚。
    if (!validPrincipal(principal)) {
      void event("rejected", "凭据已撤销，拒绝接受新工具调用。", {
        credentialId: principal.credentialId,
      })
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "凭据已撤销，不能接受新调用（identity_denied）。",
          },
        ],
      }
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    ctx.mcpReq.signal.addEventListener("abort", abort, { once: true })
    if (ctx.mcpReq.signal.aborted) abort()
    const task = host.sharedTools.call(
      request.params.name,
      request.params.arguments || {},
      {
        allowed,
        credentialValid: () => validPrincipal(principal),
        generation: descriptor?.generation,
        client: clientName(
          server.getClientVersion()?.name ||
            ctx.mcpReq.envelope?.[CLIENT_INFO_META_KEY]?.name
        ),
        actorId: principal.actorId,
        credentialId: principal.credentialId,
        signal: controller.signal,
      }
    )
    pending.set(task, { controller, name: request.params.name })
    try {
      return await task
    } catch (error) {
      // AC13：MCP 工具错误文本出口统一脱敏——令牌/授权头/密钥形态不回传给客户端
      return {
        isError: true,
        content: [{ type: "text", text: redactSensitive(error.message) }],
      }
    } finally {
      pending.delete(task)
      ctx.mcpReq.signal.removeEventListener("abort", abort)
    }
  }
  const build = () => {
    const server = new Server(
      { name: "Moon", version: "0.1.0" },
      {
        capabilities: { tools: { listChanged: true } },
        instructions:
          "Moon 提供本机应用能力，按工具授权。同一插件的工具共享名称前缀。支持内置帮助的聚合工具传 {} 查看本入口目录，传 {operation, help:true} 查参数，传 {operation, args} 执行。独立工具和旧版插件按各自 Schema 使用。写入前核对目标，结果不明时先查状态。",
      }
    )
    server.setRequestHandler("tools/list", async () => ({
      tools: catalog().map(
        ({ name, description, inputSchema, annotations }) => ({
          name,
          description,
          inputSchema,
          annotations,
        })
      ),
    }))
    server.setRequestHandler("tools/call", (request, ctx) =>
      execute(request, ctx, server)
    )
    server.onerror = () =>
      void event("error", "MCP 协议连接发生错误；未保存原始载荷。")
    return server
  }
  const makeModern = () =>
    createMcpHandler(build, {
      legacy: "reject",
      maxSubscriptions: 64,
      onerror: () => void event("error", "MCP 协议请求失败；未保存原始载荷。"),
    })
  let modern = makeModern()
  const notify = () => {
    host.sharedTools.pruneSessions?.(allowed, validPrincipal)
    modern.notify.toolsChanged()
    for (const item of sessions.values())
      void item.server.sendToolListChanged().catch(() => {})
  }
  const unsubscribe = host.sharedTools.subscribe(notify)
  /** 关闭已撤销凭据名下的有状态 session；在途已接受操作按各自生命周期收尾。 */
  const closeRevokedSessions = () => {
    host.sharedTools.pruneSessions?.(allowed, validPrincipal)
    const revokedIds = new Set(
      registry.credentials
        .filter((credential) => credential.revokedAt)
        .map((credential) => credential.credentialId)
    )
    for (const item of sessions.values())
      if (revokedIds.has(item.credentialId)) void item.server.close()
  }
  const cancelCalls = async (matches = (_name) => true) => {
    const cancelled = []
    for (const [task, { controller, name }] of pending) {
      if (!matches(name)) continue
      controller.abort()
      cancelled.push(task)
    }
    await Promise.allSettled(cancelled)
  }
  const closeProtocols = () => {
    if (protocolClosing) return protocolClosing
    protocolClosing = (async () => {
      await cancelCalls()
      await Promise.all([
        modern.close(),
        ...[...sessions.values()].map((item) => item.server.close()),
      ])
      sessions.clear()
      if (!closed) modern = makeModern()
    })().finally(() => {
      protocolClosing = undefined
    })
    return protocolClosing
  }
  const validateHost = localhostHostValidation(),
    validateOrigin = localhostOriginValidation()
  /** 按原始字节计的请求体上限读取（含无 content-length 的分块请求）；超限返回 null（Q10）。 */
  const readCapped = (req, cap) =>
    new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      req.on("data", (chunk) => {
        size += chunk.length
        if (size > cap) {
          // AC21-二轮：不在此处 destroy——抢先关闭让 413 响应无法完成；
          // 暂停流入，由 route 发送协议可识别拒绝后在 res finish 时断开。
          finish(null)
          req.pause()
          return
        }
        chunks.push(chunk)
      })
      req.on("end", () => finish(Buffer.concat(chunks)))
      req.on("error", (error) => {
        settled = true
        reject(error)
      })
      req.on("close", () => finish(null))
    })
  const accepting = (server) =>
    server === listener &&
    settings.enabled &&
    !protocolClosing &&
    !closed &&
    !frozen &&
    host.isActive()
  const route = async (req, res, server) => {
    if (!validateHost(req, res) || !validateOrigin(req, res)) {
      void event("rejected", "Host 或 Origin 不允许。")
      return
    }
    if (req.url !== "/mcp") {
      res.writeHead(404).end()
      return
    }
    const principal = authenticate(registry, req.headers.authorization)
    if (!principal) {
      void event("rejected", "缺少或无效的 MCP bearer token。")
      res.writeHead(401, { "WWW-Authenticate": "Bearer realm=Moon" }).end()
      return
    }
    if (!accepting(server)) {
      res.writeHead(503).end()
      return
    }
    const controller = new AbortController()
    const disconnected = () => {
      if (!res.writableEnded) controller.abort()
    }
    res.on("close", disconnected)
    try {
      await principalContext.run(principal, async () => {
        // 两条协议路径统一在分发前按原始字节限流；超限 413，不进入协议处理（Q10）
        let bodyBytes
        if (req.method === "POST") {
          // AC21-二轮：content-length 已知超限直接拒绝（不消耗 body）
          const declared = Number(req.headers["content-length"] ?? 0)
          if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
            res.writeHead(413, {
              "content-type": "application/json; charset=utf-8",
            })
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                error: {
                  code: -32600,
                  message: `请求体超过 ${Math.round(MAX_REQUEST_BYTES / 1048576)}MiB 上限。`,
                },
                id: null,
              })
            )
            return
          }
          bodyBytes = await readCapped(req, MAX_REQUEST_BYTES)
          if (bodyBytes === null) {
            // AC21：协议可识别拒绝——先发送 413+JSON 说明，再在响应结束后断开；
            // 客户端得到明确错误而非 UND_ERR_SOCKET 网络断裂。
            if (!res.headersSent) {
              res.writeHead(413, {
                "content-type": "application/json; charset=utf-8",
              })
              res.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  error: {
                    code: -32600,
                    message: `请求体超过 ${Math.round(MAX_REQUEST_BYTES / 1048576)}MiB 上限。`,
                  },
                  id: null,
                })
              )
            }
            res.on("finish", () => req.destroy())
            return
          }
        }
        if (!accepting(server)) return res.writeHead(503).end()
        if (!validPrincipal(principal)) return res.writeHead(401).end()
        const web = new Request(
          `http://${req.headers.host || "127.0.0.1"}${req.url}`,
          {
            method: req.method,
            headers: req.headers,
            body: req.method === "POST" ? bodyBytes : undefined,
            duplex: "half",
            signal: controller.signal,
          }
        )
        // The SDK owns era classification, framing, initialization and cancellation.
        const legacyTransport = await isLegacyRequest(web.clone())
        if (!accepting(server)) return res.writeHead(503).end()
        if (!validPrincipal(principal)) return res.writeHead(401).end()
        if (!legacyTransport) {
          await toNodeHandler({ fetch: () => modern.fetch(web) })(req, res, {})
          return
        }
        const id = req.headers["mcp-session-id"]
        let item = typeof id === "string" ? sessions.get(id) : undefined
        if (item && item.credentialId !== principal.credentialId) {
          res.writeHead(404).end()
          return
        }
        let body
        if (req.method === "POST") {
          try {
            body = JSON.parse(bodyBytes.toString("utf8"))
          } catch {
            res.writeHead(400).end()
            return
          }
        }
        if (
          !item &&
          !id &&
          req.method === "POST" &&
          isInitializeRequest(body)
        ) {
          const perCredential = [...sessions.values()].filter(
            (entry) => entry.credentialId === principal.credentialId
          ).length
          if (
            perCredential >= MAX_SESSIONS_PER_CREDENTIAL ||
            sessions.size >= 64
          ) {
            res.writeHead(503).end()
            return
          }
          const server = build()
          const transport = new NodeStreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sessionId) => {
              if (!validPrincipal(principal)) {
                void item.server.close()
                return
              }
              sessions.set(sessionId, item)
            },
          })
          item = {
            server,
            transport,
            open: 0,
            lastActive: Date.now(),
            credentialId: principal.credentialId,
          }
          await server.connect(transport)
          server.onclose = () => {
            if (transport.sessionId) sessions.delete(transport.sessionId)
          }
          void event("connected", "", { credentialId: principal.credentialId })
        }
        if (!item) {
          res.writeHead(id ? 404 : 400).end()
          return
        }
        item.open++
        res.once("close", () => {
          item.open--
          item.lastActive = Date.now()
        })
        await item.transport.handleRequest(req, res, body)
      })
    } catch (error) {
      void event("error", "MCP 请求未完成；未保存原始错误内容。")
      if (!res.headersSent)
        res.writeHead(error.status === 413 ? 413 : 400).end()
      else res.end()
    } finally {
      res.off("close", disconnected)
    }
  }
  const open = async (port) => {
    const server = createServer((req, res) => {
      void route(req, res, server)
    })
    server.on("connection", (socket) => {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
    })
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject)
        server.listen(port, "127.0.0.1", resolve)
      })
    } catch (error) {
      server.close()
      throw new Error(
        error.code === "EADDRINUSE"
          ? "端口已占用，请选择其他固定端口。"
          : "MCP 服务监听失败，请检查端口。",
        { cause: error }
      )
    }
    server.on("error", () => {
      issue = "MCP 监听发生错误，请重新保存端口或重启插件。"
      void event("error", issue)
    })
    return server
  }
  const stopListener = async (server) => {
    if (!server) return
    await closeProtocols()
    server.closeAllConnections()
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
  scope.onDispose(() => listener?.listening && stopListener(listener))
  if (startListening && settings.enabled) {
    try {
      listener = await open(settings.port)
      if (scope.isClosed()) {
        await stopListener(listener)
        throw new Error("服务已停止。")
      }
      await event("started")
    } catch (error) {
      issue = error.message
      await event("error", issue)
    }
  }
  const cancelTimer = scope.setInterval(() => {
    for (const item of sessions.values())
      if (!item.open && item.lastActive < Date.now() - 30 * 60000)
        void item.server.close()
  }, 60000)
  const status = () => ({
    enabled: settings.enabled === true,
    running: !!listener?.listening && !frozen,
    port: settings.port,
    url: `http://127.0.0.1:${settings.port}/mcp`,
    revision: settings.revision,
    selected: settings.selected,
    tools: host.sharedTools.list(),
    issue,
    logIssue: host.logs.issue,
    identity: summarize(registry),
    protocol:
      "2026-07-28 + SDK 原生 2025 Streamable HTTP；协议连接不关联浏览器 session。",
  })
  const change = (action) => {
    if (changing || closed || frozen)
      throw new Error("MCP 服务正在变更或停止。")
    changing = Promise.resolve()
      .then(action)
      .finally(() => {
        changing = undefined
      })
    return changing
  }
  const credentialResult = ({ actor, credential, token }) => ({
    actorId: actor.actorId,
    displayName: actor.displayName,
    credentialId: credential.credentialId,
    token,
    revision: registry.revision,
  })
  const operation = (_name, action) => ({
    execute: async (input, _context, signal) => ({
      value: await action(input, signal),
    }),
  })
  return {
    operations: {
      status: operation("status", status),
      setEnabled: operation("setEnabled", (input, signal) =>
        change(async () => {
          signal = AbortSignal.any([
            lifecycle.signal,
            ...(signal ? [signal] : []),
          ])
          if (input.revision !== settings.revision)
            throw new Error("MCP 配置已变化，请重新读取。")
          const targetEnabled = Boolean(input.enabled)
          const next = {
            ...settings,
            enabled: targetEnabled,
            revision: settings.revision + 1,
          }
          let replacement
          if (targetEnabled && !listener?.listening)
            replacement = await open(next.port)
          try {
            signal.throwIfAborted()
            await storage.updateJson(
              settingsFile,
              settings,
              input.revision,
              () => next,
              { signal }
            )
          } catch (error) {
            if (replacement)
              await new Promise((resolve) => replacement.close(resolve))
            throw error
          }
          settings = next
          if (!targetEnabled && listener) {
            const previous = listener
            listener = undefined
            await stopListener(previous)
            issue = ""
            await event("stopped")
          } else if (replacement) {
            listener = replacement
            issue = ""
            await event("started")
          }
          notify()
          return status()
        })
      ),
      reveal: operation("reveal", (input) =>
        credentialResult(
          activeCredential(registry, input.actorId, input.credentialId)
        )
      ),
      register: operation("register", (input) =>
        change(async () =>
          credentialResult(
            await registerAgent(host.directory, registry, input.displayName)
          )
        )
      ),
      rotate: operation("rotate", (input) =>
        change(async () => {
          const issued = await rotateActor(
            host.directory,
            registry,
            input.actorId,
            input.credentialId
          )
          closeRevokedSessions()
          return credentialResult(issued)
        })
      ),
      revoke: operation("revoke", (input) =>
        change(async () => {
          await revokeCredential(host.directory, registry, input.credentialId)
          closeRevokedSessions()
          return status()
        })
      ),
      credentials: operation("credentials", () => ({
        credentials: registry.credentials.map((credential) => {
          const actor = registry.actors.find(
            (item) => item.actorId === credential.actorId
          )
          return {
            actorId: credential.actorId,
            displayName: actor?.displayName || "",
            kind: actor?.kind || "agent",
            credentialId: credential.credentialId,
            createdAt: credential.createdAt,
            revokedAt: credential.revokedAt || "",
            valid: !credential.revokedAt,
          }
        }),
      })),
      save: operation("save", (input, signal) =>
        change(async () => {
          signal = AbortSignal.any([
            lifecycle.signal,
            ...(signal ? [signal] : []),
          ])
          if (input.revision !== settings.revision)
            throw new Error("MCP 配置已变化，请重新读取。")
          const names = host.sharedTools
            .list()
            .filter((tool) => tool.available !== false)
            .map((tool) => tool.name)
          if (
            input.selected.some(
              (name) =>
                !settings.selected.includes(name) && !names.includes(name)
            )
          )
            throw new Error("只能选择已启用插件中当前可共享的工具。")
          signal?.throwIfAborted()
          const next = {
            enabled: settings.enabled === true,
            port: input.port,
            selected: [...new Set(input.selected)],
            revision: settings.revision + 1,
          }
          const replacement =
            settings.enabled &&
            (input.port !== settings.port || !listener?.listening)
              ? await open(input.port)
              : undefined
          try {
            signal.throwIfAborted()
            await storage.updateJson(
              settingsFile,
              settings,
              input.revision,
              () => next,
              { signal }
            )
          } catch (error) {
            if (replacement)
              await new Promise((resolve) => replacement.close(resolve))
            throw error
          }
          settings = next
          if (!replacement)
            await cancelCalls((name) => !next.selected.includes(name))
          if (replacement) {
            const previous = listener
            listener = undefined
            try {
              await stopListener(previous)
              issue = ""
            } catch (error) {
              // 配置已生效；仅旧监听释放未确认，如实提示而非抛错造成状态视图分叉。
              issue = `原端口监听释放未确认：${
                error instanceof Error ? error.message : "未知原因"
              }`
            } finally {
              listener = replacement
            }
          } else issue = ""
          notify()
          return status()
        })
      ),
    },
    status: () =>
      issue ||
      (listener?.listening && !frozen
        ? `本机服务 ${settings.port}；共享 ${catalog().length} 个工具`
        : "服务已暂停"),
    async quiesce() {
      frozen = true
      await changing?.catch(() => {})
      await cancelCalls()
      await closeProtocols()
    },
    resume() {
      frozen = false
    },
    close() {
      if (closing) return closing
      closed = true
      frozen = true
      host.sharedTools.pruneSessions?.(allowed, validPrincipal)
      lifecycle.abort()
      cancelTimer()
      unsubscribe()
      closing = (async () => {
        await changing?.catch(() => {})
        await stopListener(listener)
        await closeProtocols()
        for (const socket of sockets) socket.destroy()
        await event("stopped")
      })()
      return closing
    },
  }
}

export function createMcpGatewayService(dataDir, { sharedTools, logs }) {
  const directory = join(dataDir, "plugins", "mcp-service")
  let instance
  let starting
  let closed = false
  const timers = new Set()
  const disposers = new Set()
  let paused = false
  const ensure = async () => {
    if (paused) throw new Error("MCP 服务正在维护。")
    if (closed) throw new Error("MCP 服务已关闭。")
    if (instance) return instance
    starting ??= (async () => {
      await mkdir(directory, { recursive: true })
      const { storage } = createPluginStorage(directory)
      const created = await activate({
        directory,
        storage,
        sharedTools,
        logs,
        isActive: () => !closed && !paused,
        scope: {
          isClosed: () => closed,
          onDispose: (fn) => disposers.add(fn),
          setInterval: (fn, ms) => {
            const id = setInterval(fn, ms)
            id.unref?.()
            timers.add(id)
            return () => {
              clearInterval(id)
              timers.delete(id)
            }
          },
        },
      })
      instance = created
      return created
    })().finally(() => {
      starting = undefined
    })
    return starting
  }
  const run = async (op, input, signal) => {
    const svc = await ensure()
    if (paused || closed) throw new Error("MCP 服务正在维护或关闭。")
    return (await svc.operations[op].execute(input, undefined, signal)).value
  }
  return {
    initialize: () => ensure(),
    status: (signal) => run("status", {}, signal),
    setEnabled: (enabled, revision, signal) =>
      run("setEnabled", { enabled, revision }, signal),
    save: (input, signal) => run("save", input, signal),
    reveal: (input, signal) => run("reveal", input, signal),
    register: (input, signal) => run("register", input, signal),
    rotate: (input, signal) => run("rotate", input, signal),
    revoke: (input, signal) => run("revoke", input, signal),
    credentials: (signal) => run("credentials", {}, signal),
    async quiesce() {
      paused = true
      await starting?.catch(() => {})
      await instance?.quiesce()
    },
    resume() {
      instance?.resume()
      paused = false
    },
    async close() {
      closed = true
      for (const id of timers) clearInterval(id)
      timers.clear()
      for (const fn of disposers) {
        try {
          fn()
        } catch {
          // ignore
        }
      }
      disposers.clear()
      await starting?.catch(() => {})
      await instance?.close?.()
    },
  }
}
